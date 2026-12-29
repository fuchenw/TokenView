"""HTTP integration tests & real-data reconciliation checks against local agent logs."""

import json
import os
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from tokenview import config, db
from tokenview.http_server import make_server
from tokenview.ingest import ensure_fresh


class TestHTTPServer(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "http_test.db"
        db.init_db(self.db_path)
        conn = db.open_db(self.db_path)
        db.insert_events(conn, [
            db.make_event("e1", "claude", "s1", "Claude Code", "anthropic", "claude-opus-5-5", "turn", 1795500000000, 1000, 9000, 500, 200, cache_write_1h=500),
            db.make_event("e2", "antigravity", "s2", "Antigravity", "google", "gemini-4-neon-xhigh", "compaction", 1795500100000, 2000, 8000, 0, 300),
        ])
        db.upsert_sessions(conn, [
            ("claude", "s1", "Claude Session", "/Users/demo/projects/TokenView"),
            ("antigravity", "s2", "AG Session", "/Users/demo/projects/TokenView"),
        ])
        conn.commit()
        conn.close()

        self.server = make_server("127.0.0.1", 0, db_path=self.db_path, allow_ingest=False)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def _get(self, path, headers=None):
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", headers=headers or {})
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, resp.read()

    def test_agy_refresh_is_explicit_and_keeps_last_good_sample(self):
        from tokenview.agy_limits import UsageReader
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}/api/agy/refresh",
                                     data=b"{}", headers={"Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as blocked:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(blocked.exception.code, 403)
        blocked.exception.close()
        self.server.allow_ingest = True
        self.server.agy_reader = UsageReader(__file__)
        group = {"name": "A", "description": "private", "buckets": [
            {"window": "weekly", "remaining_fraction": 0.25, "reset_time": "2027-01-01T00:00:00Z"},
            {"window": "5h", "remaining_fraction": 0},
        ]}
        sample = {"command": {"name": "usage", "data": {"groups": [group]}}}
        with mock.patch("tokenview.agy_limits.subprocess.run") as run:
            run.return_value.stdout = json.dumps(sample)
            with urllib.request.urlopen(req, timeout=5) as resp:
                snap = json.load(resp)
            self.assertNotIn("private", str(snap))
            self.assertEqual(snap["groups"][0]["windows"]["5h"], {"left": 0, "end": None})
            self.assertEqual(snap["groups"][0]["windows"]["weekly"]["left"], 25)
            for _ in range(2):
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(req, timeout=5)
                self.assertEqual(error.exception.code, 400)
                error.exception.close()
                self.server.agy_reader.last_attempt = None
                run.return_value.stdout = "{}"
            with mock.patch("tokenview.http_server.ensure_fresh"):
                cached = json.loads(self._get("/api/overview")[1])["agy_limits"]
            self.assertEqual(run.call_count, 2)
            self.assertEqual(cached["at"], snap["at"])
            self.assertEqual(cached["groups"], snap["groups"])

    def test_endpoints_and_dns_rebinding_guard(self):
        st, body = self._get("/api/health")
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["version"], config.VERSION)

        st, body = self._get("/api/overview?range=all")
        self.assertEqual(st, 200)
        ov = json.loads(body)
        self.assertEqual(ov["totals"]["calls"], 2)
        for bucket in ov["buckets"]:
            for agent, models in bucket["agent_models"].items():
                self.assertEqual(sum(pair["tokens"] for pair in models.values()), bucket["by_agent"][agent])
                self.assertAlmostEqual(sum(pair["cost"] for pair in models.values()), bucket["cost_by_agent"][agent], places=5)
        self.assertEqual(ov["sessions_total"], 2)
        self.assertIn("heatmap", ov)
        self.assertIn("insights", ov)
        self.assertIn("label_en", ov["timezone"])
        self.assertTrue(all("detail_en" in s for s in ov["sources"]))

        st, body = self._get("/api/overview?range=all&lang=en")
        self.assertEqual(st, 200)
        ov_en = json.loads(body)
        self.assertTrue(ov_en["insights"])
        self.assertTrue(all(ord(ch) < 128 or ch in "–≥·" for ch in ov_en["insights"][0]["title"]))

        st, body = self._get("/api/config")
        self.assertEqual(st, 200)
        cfg = json.loads(body)
        self.assertIn("label_en", cfg)
        self.assertIn("all_zones", cfg)
        self.assertIn("offset", cfg)
        self.assertTrue(all("label_en" in z for z in cfg["zones"]))

        # Custom date range HTTP endpoint + 400 validation on reversed dates
        st, body = self._get("/api/overview?range=custom&from=2026-11-20&to=2026-11-25")
        self.assertEqual(st, 200)
        ov_custom = json.loads(body)
        self.assertEqual(ov_custom["range"], "custom")
        self.assertEqual(ov_custom["from"], "2026-11-20")
        self.assertEqual(ov_custom["to"], "2026-11-25")
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._get("/api/overview?range=custom&from=2026-11-25&to=2026-11-20")
        self.assertEqual(ctx.exception.code, 400)
        ctx.exception.close()

        st, body = self._get("/api/calls?range=all&kind=compaction")
        self.assertEqual(st, 200)
        calls = json.loads(body)
        self.assertEqual(calls["total"], 1)
        self.assertEqual(calls["rows"][0]["kind"], "compaction")

        st, body = self._get("/api/session?source=antigravity&id=s2")
        self.assertEqual(st, 200)
        sess = json.loads(body)
        self.assertEqual(sess["id"], "s2")
        self.assertEqual(len(sess["turns"]), 1)

        # Nested static asset served cleanly
        st, body = self._get("/js/api.js")
        self.assertEqual(st, 200)
        self.assertIn(b"fetchOverview", body)

        # Path traversal rejected
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self._get("/../server.py")
        self.assertEqual(ctx.exception.code, 404)
        ctx.exception.close()

        # Foreign Host & malformed IPv6 Host rejected (DNS rebinding guard)
        for bad_host in ("evil.example.com", "[::1"):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                self._get("/api/health", headers={"Host": bad_host})
            self.assertEqual(ctx.exception.code, 403)
            ctx.exception.close()

        # Cross-origin browser POSTs rejected (CSRF protection on local writes)
        for bad_headers in (
            {"Origin": "https://evil.example.com"},
            {"Origin": f"http://127.0.0.1:{self.port + 1}"},
            {"Origin": "http://127.0.0.1"},
            {"Origin": "null"},
            {"Sec-Fetch-Site": "cross-site"},
        ):
            headers = {"Content-Type": "application/json", **bad_headers}
            req = urllib.request.Request(
                f"http://127.0.0.1:{self.port}/api/config",
                data=b'{"timezone":"UTC"}',
                headers=headers,
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req, timeout=5)
            self.assertEqual(ctx.exception.code, 403)
            ctx.exception.close()

        # Same-origin browser POST succeeds and persists to USER_CONFIG_PATH only
        tmp_user_cfg = Path(self.tmp.name) / "user_config.json"
        with mock.patch.object(config, "USER_CONFIG_PATH", tmp_user_cfg), \
             mock.patch.dict(config.CONFIG, dict(config.CONFIG), clear=True):
            req = urllib.request.Request(
                f"http://127.0.0.1:{self.port}/api/config",
                data=b'{"timezone":"UTC"}',
                headers={
                    "Content-Type": "application/json",
                    "Origin": f"http://127.0.0.1:{self.port}",
                    "Sec-Fetch-Site": "same-origin",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                self.assertEqual(json.loads(resp.read())["timezone"], "UTC")
            self.assertEqual(json.loads(tmp_user_cfg.read_text(encoding="utf-8"))["timezone"], "UTC")

        # Non-dict JSON body on POST /api/config rejected cleanly with 400 (not 500)
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/config",
            data=b"[]",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(ctx.exception.code, 400)
        ctx.exception.close()


class TestRealLocalDataReconciliation(unittest.TestCase):
    """Opt-in end-to-end reconciliation against local agent logs (set TOKENVIEW_RECONCILE=1)."""

    def test_full_local_reconcile(self):
        if os.environ.get("TOKENVIEW_RECONCILE") != "1":
            self.skipTest("Set TOKENVIEW_RECONCILE=1 to run local-log reconciliation checks")

        with tempfile.TemporaryDirectory() as td:
            tmp_db = Path(td) / "reconcile.db"
            db.init_db(tmp_db)
            ensure_fresh(force=True, db_path=tmp_db)

            conn = db.open_db(tmp_db)
            try:
                # 1. Exact Codex reconciliation against latest state_*.sqlite (excluding originator='ds-bot')
                from tokenview.ingest import codex as codex_mod, dsbot as dsbot_mod

                codex_state = codex_mod._latest_state_db(config.HOME / ".codex")
                if codex_state and codex_state.exists():
                    sc = sqlite3.connect(f"file:{codex_state}?mode=ro", uri=True)
                    expected_codex = sc.execute(
                        "SELECT COALESCE(SUM(tokens_used), 0) FROM threads WHERE COALESCE(originator, '') <> 'ds-bot'"
                    ).fetchone()[0]
                    sc.close()
                    actual_codex = conn.execute(
                        "SELECT COALESCE(SUM(input + cache_read + cache_write + output), 0) FROM events WHERE source='codex'"
                    ).fetchone()[0]
                    self.assertEqual(
                        actual_codex,
                        expected_codex,
                        f"Codex mismatch: actual={actual_codex:,} expected={expected_codex:,}",
                    )

                # 2. Antigravity: zero garbage regex models
                bad_ag = conn.execute(
                    "SELECT COUNT(*) FROM events WHERE source='antigravity' AND model LIKE '%*?%'"
                ).fetchone()[0]
                self.assertEqual(bad_ag, 0)

                # 3. OpenCode: model is NOT 'unknown'
                oc_unknown = conn.execute(
                    "SELECT COUNT(*) FROM events WHERE source='opencode' AND model='unknown'"
                ).fetchone()[0]
                self.assertEqual(oc_unknown, 0)

                # 4. DS Bot exact reconciliation when local usage.sqlite exists
                dsb_db = dsbot_mod._resolve_db()
                if dsb_db and dsb_db.exists():
                    sc = sqlite3.connect(f"file:{dsb_db}?mode=ro", uri=True)
                    expected_dsb = sc.execute(
                        "SELECT COALESCE(SUM(input + cache_read + cache_write + output), 0) FROM calls"
                    ).fetchone()[0]
                    sc.close()
                    actual_dsb = conn.execute(
                        "SELECT COALESCE(SUM(input + cache_read + cache_write + output), 0) FROM events WHERE source='dsbot'"
                    ).fetchone()[0]
                    self.assertEqual(
                        actual_dsb,
                        expected_dsb,
                        f"DS Bot mismatch: actual={actual_dsb:,} expected={expected_dsb:,}",
                    )

                # 5. Pi exact reconciliation against ~/.pi/agent/sessions/**/*.jsonl
                pi_root = config.HOME / ".pi/agent/sessions"
                if pi_root.exists():
                    from tokenview.ingest.utils import is_dsbot_temp_dir

                    expected_pi = 0
                    for p in pi_root.rglob("*.jsonl"):
                        try:
                            rel = str(p.relative_to(pi_root))
                        except ValueError:
                            rel = str(p)
                        if is_dsbot_temp_dir(rel):
                            continue
                        excl = False
                        file_tot = 0
                        for raw in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                            if not raw.strip():
                                continue
                            obj = json.loads(raw)
                            t = obj.get("type")
                            if t == "session" and is_dsbot_temp_dir(obj.get("cwd") or ""):
                                excl = True
                                break
                            u = None
                            if t == "message":
                                m = obj.get("message") or {}
                                if m.get("role") in ("assistant", "toolResult"):
                                    u = m.get("usage")
                            elif t in ("compaction", "branch_summary", "usage"):
                                u = obj.get("usage")
                            if isinstance(u, dict):
                                file_tot += (
                                    int(u.get("input") or 0)
                                    + int(u.get("cacheRead") or 0)
                                    + int(u.get("cacheWrite") or 0)
                                    + int(u.get("output") or 0)
                                )
                        if not excl:
                            expected_pi += file_tot
                    actual_pi = conn.execute(
                        "SELECT COALESCE(SUM(input + cache_read + cache_write + output), 0) FROM events WHERE source='pi'"
                    ).fetchone()[0]
                    self.assertEqual(
                        actual_pi,
                        expected_pi,
                        f"Pi mismatch: actual={actual_pi:,} expected={expected_pi:,}",
                    )

                # 6. Heatmap matches total calls
                from tokenview import analytics
                ov = analytics.build_overview(conn, {"range": ["all"]})
                hm_calls = sum(c["calls"] for row in ov["heatmap"] for c in row)
                self.assertEqual(hm_calls, ov["totals"]["calls"])
            finally:
                conn.close()


if __name__ == "__main__":
    unittest.main()

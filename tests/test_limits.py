import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tokenview import db, limits
from tokenview.ingest import codex


class LimitsTest(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript(db.SCHEMA)
        self.start = 1798517953
        self.reset = self.start + 604800
        self.data = {
            "limit_id": "codex", "credits": "private",
            "secondary": {"window_minutes": 10080, "used_percent": 0, "resets_at": self.reset},
            "primary": {"window_minutes": 300, "used_percent": 12, "resets_at": self.start + 18000},
        }

    def test_windows_and_exclusions(self):
        current = limits.sample(self.data, self.start * 1000, None)
        self.assertNotIn("credits", current)
        self.assertEqual(current["week"]["used"], 0)
        self.assertEqual(current["short"]["used"], 12)
        self.assertIs(limits.sample(self.data, 1, current), current)
        for bad in (None, {}, {"limit_id": "other"}, {"limit_id": "codex", "primary": "x"}):
            self.assertIs(limits.sample(bad, self.reset * 1000, current), current)
        db.meta_set_json(self.conn, "codex_limits_v1", current)
        rows = [(self.start - 1, "codex"), (self.start, "codex"), (self.start, "other"),
                (self.reset - 1, "codex"), (self.reset, "codex")]
        for i, (at, source) in enumerate(rows):
            db.insert_events(self.conn, [db.make_event(str(i), source, "s", "agent", "p",
                                                       "m", "turn", at * 1000, 1, 2, 0, 3)])
        with patch("tokenview.limits.time.time", return_value=self.reset):
            week = limits.overview(self.conn)["week"]
        self.assertTrue(week["expired"])
        self.assertEqual((week["tokens"], week["cached"], week["output"]), (12, 4, 6))

    def test_upgrade_and_new_samples_without_token_delta(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "sessions" / "rollout.jsonl"
            path.parent.mkdir()
            def append(at):
                with path.open("a", encoding="utf-8") as f:
                    f.write(json.dumps({"timestamp": at, "type": "event_msg",
                                        "payload": {"type": "token_count", "rate_limits": self.data}}) + "\n")
            append(self.start)
            db.meta_set_json(self.conn, "codex_file_v4:" + str(path), {"offset": path.stat().st_size})
            codex.ingest(self.conn, root)
            self.assertEqual(limits.overview(self.conn)["week"]["used"], 0)
            self.data["secondary"]["used_percent"] = 1
            append(self.start + 10)
            (path.parent / "broken.jsonl.zst").write_bytes(b"invalid")
            codex.ingest(self.conn, root)
            result = limits.overview(self.conn)
            self.assertEqual(result["week"]["used"], 1)
            self.assertEqual(result["archives"], {"total": 1, "failed": 1, "skipped": 0})

    def test_rollback_does_not_mix_component_peaks(self):
        prev = [100, 95, 0, 40]
        delta, counted = codex._usage_delta(prev, [60, 55, 0, 5])
        self.assertEqual((delta, counted), ([0] * 4, prev))
        delta, counted = codex._usage_delta(counted, [150, 140, 0, 10])
        self.assertEqual(delta, [20, 20, 0, 0])
        self.assertEqual(counted, [150, 140, 0, 10])

    def test_guardian_upgrade_defers_and_recovers(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "sessions" / "guardian.jsonl"
            path.parent.mkdir()
            usage = {"input_tokens": 50, "output_tokens": 2}
            path.write_text(json.dumps({
                "type": "event_msg", "timestamp": self.start,
                "payload": {"type": "token_count", "info": {"total_token_usage": usage}},
            }) + "\n", encoding="utf-8")
            codex.ingest(self.conn, root)
            def total():
                return self.conn.execute("SELECT coalesce(sum(input+output),0) FROM events").fetchone()[0]
            self.assertEqual(total(), 52)
            state = sqlite3.connect(Path(root) / "state_1.sqlite")
            try:
                state.execute("CREATE TABLE threads(id,title,cwd,source,tokens_used)")
                state.execute("INSERT INTO threads VALUES ('guardian','','',?,0)",
                              (json.dumps({"subagent": {"other": "guardian"}}),))
                state.commit()
                codex.ingest(self.conn, root)
                self.assertEqual(total(), 0)
                state.execute("UPDATE threads SET tokens_used=52")
                state.commit()
                codex.ingest(self.conn, root)
                codex.ingest(self.conn, root)
                self.assertEqual(total(), 52)
            finally:
                state.close()

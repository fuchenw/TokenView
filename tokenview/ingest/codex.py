"""Codex CLI / Desktop ingestor: .jsonl + .jsonl.zst, chronological order, DS Bot exclusion."""

import glob
import json
import os
import re
import shutil
import sqlite3
import subprocess
from pathlib import Path

try:
    from compression import zstd as _stdlib_zstd
except ImportError:  # Python < 3.14
    _stdlib_zstd = None

try:
    import zstandard as _zstandard_pkg
except ImportError:
    _zstandard_pkg = None

from ..config import HOME
from ..limits import sample
from ..db import (
    insert_events,
    make_event,
    meta_json,
    meta_set,
    meta_set_json,
    readonly_sqlite,
    upsert_sessions,
)
from .utils import is_dsbot_temp_dir, iso_ms, read_new_lines, rollout_sort_key

SESSION_RE = re.compile(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")
STATE_NUM_RE = re.compile(r"state_(\d+)\.sqlite$")

def _resolve_root(codex_root=None):
    if codex_root is not None:
        return Path(codex_root).expanduser()
    for var in ("TOKENVIEW_CODEX_DIR", "CODEX_HOME"):
        val = (os.environ.get(var) or "").strip()
        if val:
            return Path(val).expanduser()
    return HOME / ".codex"


SOURCE_META = [
    {
        "id": "codex",
        "label": "Codex",
        "paths_fn": lambda: [_resolve_root()],
        "missing": "无本地日志",
        "missing_en": "No local logs found",
        "meta_excluded_key": "codex_excluded_dsbot",
    }
]


def _state_db_sort_key(path_str):
    m = STATE_NUM_RE.search(path_str)
    return (int(m.group(1)) if m else -1, path_str)


def _latest_state_db(codex_root):
    candidates = sorted(glob.glob(str(Path(codex_root) / "state_*.sqlite")), key=_state_db_sort_key)
    return Path(candidates[-1]) if candidates else None


def _load_codex_thread_meta(codex_root):
    """Read thread titles, working directories, and originators from latest state_*.sqlite.

    Returns session rows, DS Bot IDs and usage counters for reconciliation.
    """
    db_path = _latest_state_db(codex_root)
    if not db_path:
        return [], set(), {}
    rows = []
    excluded = set()
    counters = {}
    try:
        src = readonly_sqlite(db_path, timeout=5)
        try:
            cols = {r[1] for r in src.execute("PRAGMA table_info(threads)")}
            optional = [name if name in cols else "NULL AS " + name
                        for name in ("originator", "source", "tokens_used")]
            sql = "SELECT id, title, cwd, " + ", ".join(optional) + " FROM threads"
            for r in src.execute(sql):
                sid = r["id"]
                cwd = r["cwd"] or ""
                orig = (r["originator"] or "").strip().lower()
                if orig == "ds-bot" or is_dsbot_temp_dir(cwd):
                    excluded.add(sid)
                else:
                    rows.append(("codex", sid, r["title"] or "", cwd))
                    if r["tokens_used"] is not None:
                        counters[sid] = (r["tokens_used"], r["source"])
        finally:
            src.close()
    except sqlite3.Error:
        return [], set(), {}
    return rows, excluded, counters


def _usage_delta(counted, cur):
    # A rollback can reduce output while input catches up. Independent maxima
    # then combine counters from different turns and overstate the total.
    growth = cur[0] + cur[3] - counted[0] - counted[3]
    if growth <= 0:
        return [0] * 4, counted
    output = min(growth, max(0, cur[3] - counted[3]))
    inp = growth - output
    return [inp, min(inp, max(0, cur[1] - counted[1])), max(0, cur[2] - counted[2]), output], cur


def _read_zst_lines(path):
    """Decompress a .jsonl.zst rollout file using stdlib compression.zstd, zstandard, or zstd CLI."""
    if _stdlib_zstd is not None:
        raw = _stdlib_zstd.decompress(Path(path).read_bytes())
    elif _zstandard_pkg is not None:
        raw = _zstandard_pkg.ZstdDecompressor().decompress(Path(path).read_bytes())
    else:
        zstd_bin = shutil.which("zstd")
        if not zstd_bin:
            raise OSError("zstd decompressor unavailable (upgrade to Python 3.14+ or install zstd CLI)")
        raw = subprocess.check_output([zstd_bin, "-dc", str(path)])
    return raw.splitlines()


def _base_rollout_id(path):
    """Canonical filename stem shared between foo.jsonl and foo.jsonl.zst."""
    name = Path(path).name
    if name.endswith(".zst"):
        name = name[:-4]
    if name.endswith(".jsonl"):
        name = name[:-6]
    return name


def _discover_rollout_files(codex_dirs):
    files = []
    for root in codex_dirs:
        root_path = Path(root)
        if not root_path.exists():
            continue
        files.extend(root_path.rglob("*.jsonl"))
        files.extend(root_path.rglob("*.jsonl.zst"))
    files.sort(key=rollout_sort_key)
    return files


def _session_id_from_path(path):
    m = SESSION_RE.search(Path(path).name)
    return m.group(1) if m else _base_rollout_id(path)


def _seed_limits(files, excluded):
    """Read recent tails once when upgrading a cache with existing byte offsets."""
    recent = []
    for path in files:
        if path.suffix != ".jsonl" or _session_id_from_path(path) in excluded:
            continue
        try:
            recent.append((path.stat().st_mtime_ns, path))
        except OSError:
            continue
    latest = None
    for _, path in sorted(recent, reverse=True)[:10]:
        try:
            with path.open("rb") as stream:
                stream.seek(max(0, stream.seek(0, 2) - 1048576))
                lines = stream.readlines()
        except OSError:
            continue
        for line in lines:
            if b"rate_limits" not in line or not line.endswith(b"\n"):
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict) and obj.get("type") == "event_msg":
                payload = obj.get("payload")
                if isinstance(payload, dict) and payload.get("type") == "token_count":
                    latest = sample(payload.get("rate_limits"), iso_ms(obj.get("timestamp")), latest)
    return latest


def ingest(conn, codex_root=None):
    """Ingest Codex CLI / Desktop rollout logs (.jsonl and .jsonl.zst), excluding DS Bot threads."""
    root = _resolve_root(codex_root)
    codex_dirs = [root / "sessions", root / "archived_sessions"]
    files = _discover_rollout_files(codex_dirs)

    thread_rows, excluded_sessions, counters = _load_codex_thread_meta(root)
    upsert_sessions(conn, thread_rows)
    persisted_extra_excluded = set(meta_json(conn, "codex_extra_excluded_v1") or [])
    known_excluded = excluded_sessions | persisted_extra_excluded
    # Guardian child threads may contain only a copy of their parent's token
    # snapshot. Defer until the thread records usage; do not advance offsets.
    deferred = {sid for sid, (total, source) in counters.items()
                if total == 0 and (source or "").replace(" ", "") == '{"subagent":{"other":"guardian"}}'}
    repair = set()
    if not meta_json(conn, "codex_counter_v3") and counters:
        for sid, tokens in conn.execute(
            "SELECT session, SUM(input+cache_read+output) FROM events WHERE source='codex' GROUP BY session"
        ):
            if sid in counters and tokens > counters[sid][0]:
                repair.add(sid)
        meta_set_json(conn, "codex_counter_v3", True)
    for sid in repair & deferred:
        conn.execute("DELETE FROM events WHERE source='codex' AND session=?", (sid,))
        conn.execute("DELETE FROM meta WHERE k=?", ("codex_sess_v2:" + sid,))

    # Remove any previously stored events for now-excluded DS Bot sessions
    if known_excluded:
        placeholders = ",".join("?" * len(known_excluded))
        conn.execute(
            "DELETE FROM events WHERE source='codex' AND session IN (%s)" % placeholders,
            tuple(known_excluded),
        )
        conn.execute(
            "DELETE FROM sessions WHERE source='codex' AND id IN (%s)" % placeholders,
            tuple(known_excluded),
        )

    # Phase 1: check incremental state for both .jsonl and .jsonl.zst files
    pending = []
    rewritten = False
    for path in files:
        session = _session_id_from_path(path)
        if session in known_excluded:
            continue
        if session in repair:
            conn.execute("DELETE FROM meta WHERE k IN (?, ?)",
                         ("codex_zst_v1:" + str(path), "codex_file_v4:" + str(path)))
        if session in deferred:
            continue
        is_zst = path.name.endswith(".zst")
        if is_zst:
            key = "codex_zst_v1:" + str(path)
            try:
                st = path.stat()
            except OSError:
                continue
            sig = [int(st.st_mtime_ns), int(st.st_size)]
            if meta_json(conn, key) == sig:
                continue
            pending.append((path, True, {"line": 0}, None, sig))
        else:
            key = "codex_file_v4:" + str(path)
            state = meta_json(conn, key) or {"offset": 0, "line": 0, "model": None, "effort": None}
            try:
                lines, offset, reset = read_new_lines(path, state["offset"])
            except OSError:
                continue
            if reset:
                rewritten = True
            if lines or reset:
                pending.append((path, False, state, lines, offset))

    # If any active .jsonl log shrank/rewrote, cleanly rebuild ALL codex files (including .jsonl.zst!)
    if rewritten:
        conn.execute("DELETE FROM events WHERE source='codex'")
        conn.execute(
            "DELETE FROM meta WHERE k LIKE 'codex_file_v4:%' "
            "OR k LIKE 'codex_zst_v1:%' OR k LIKE 'codex_sess_v2:%' "
            "OR k = 'codex_extra_excluded_v1'"
        )
        persisted_extra_excluded = set()
        pending = []
        for path in files:
            session = _session_id_from_path(path)
            if session in excluded_sessions or session in deferred:
                continue
            is_zst = path.name.endswith(".zst")
            if is_zst:
                try:
                    st = path.stat()
                    sig = [int(st.st_mtime_ns), int(st.st_size)]
                except OSError:
                    continue
                pending.append((path, True, {"line": 0}, None, sig))
            else:
                try:
                    lines, offset, _ = read_new_lines(path, 0)
                except OSError:
                    continue
                if lines:
                    pending.append((path, False, {"offset": 0, "line": 0, "model": None, "effort": None}, lines, offset))

    total_events = 0
    seen_sessions = set()
    extra_excluded = set(persisted_extra_excluded)

    latest = meta_json(conn, "codex_limits_v1")
    failed = 0
    for path, is_zst, state, lines, marker in pending:
        # Only expand one archive at a time, including during a cache rebuild.
        if is_zst:
            try:
                lines = _read_zst_lines(path)
            except (OSError, subprocess.SubprocessError, ValueError,
                    getattr(_zstandard_pkg, "ZstdError", ValueError),
                    getattr(_stdlib_zstd, "ZstdError", ValueError)):
                failed += 1
                continue
        candidate = latest
        session = _session_id_from_path(path)
        base_id = _base_rollout_id(path)
        counted_key = "codex_sess_v2:" + session
        if session in repair:
            conn.execute("DELETE FROM events WHERE source='codex' AND session=?", (session,))
            conn.execute("DELETE FROM meta WHERE k=?", (counted_key,))
            repair.remove(session)
        counted = meta_json(conn, counted_key) or [0, 0, 0, 0]
        try:
            fallback_ms = int(path.stat().st_mtime * 1000)
        except OSError:
            fallback_ms = 0

        model = state.get("model")
        effort = state.get("effort")
        line_no = state.get("line") or 0
        events = []
        turn_ev_refs = []
        skip_session = False

        for raw in lines:
            idx = line_no
            line_no += 1
            if (
                b'"model' not in raw
                and b"token_count" not in raw
                and b"session_meta" not in raw
                and b"turn_context" not in raw
                and b"task_started" not in raw
                and b"task_complete" not in raw
            ):
                continue
            try:
                obj = json.loads(raw)
            except ValueError:
                continue
            typ = obj.get("type")
            payload = obj.get("payload") or {}
            if typ == "session_meta":
                meta_obj = payload.get("meta") or {}
                model = payload.get("model") or meta_obj.get("model") or model
                cwd = payload.get("cwd") or meta_obj.get("cwd") or ""
                orig = (payload.get("originator") or meta_obj.get("originator") or "").strip().lower()
                if orig == "ds-bot" or is_dsbot_temp_dir(cwd):
                    skip_session = True
                    extra_excluded.add(session)
                    break
                if cwd:
                    upsert_sessions(conn, [("codex", session, "", cwd)])
                continue
            if typ == "turn_context":
                model = payload.get("model") or payload.get("model_id") or model
                eff = payload.get("effort") or payload.get("reasoning_effort")
                if eff:
                    effort = str(eff).strip()
                continue
            if typ != "event_msg":
                continue
            ev_type = payload.get("type")
            if ev_type == "task_started":
                turn_ev_refs = []
                continue
            if ev_type == "task_complete":
                dur_ms = payload.get("duration_ms")
                ttft_ms = payload.get("time_to_first_token_ms")
                if len(turn_ev_refs) == 1 and dur_ms:
                    ev_pos, ev_args, ev_kw = turn_ev_refs[0]
                    events[ev_pos] = make_event(*ev_args, duration_ms=dur_ms, ttft_ms=ttft_ms, **ev_kw)
                turn_ev_refs = []
                continue
            if ev_type != "token_count":
                continue
            if payload.get("rate_limits"):
                candidate = sample(payload["rate_limits"], iso_ms(obj.get("timestamp")), candidate)
            total = (payload.get("info") or {}).get("total_token_usage")
            if not total:
                continue
            cur = [
                int(total.get("input_tokens") or 0),
                int(total.get("cached_input_tokens") or 0),
                int(total.get("cache_write_input_tokens") or 0),
                int(total.get("output_tokens") or 0),
            ]
            delta, counted = _usage_delta(counted, cur)
            if not any(delta):
                continue
            # OpenAI includes cached_input_tokens inside input_tokens; separate them cleanly.
            uncached_input = max(0, delta[0] - delta[1])
            ordinal = obj.get("ordinal")
            seq_part = str(ordinal) if ordinal is not None else ("line" + str(idx))
            base_model = model or "unknown"
            raw_m = ("%s (%s)" % (base_model, effort)) if (model and effort) else base_model
            ev_args = (
                "codex:%s:%s:%s" % (session, base_id, seq_part),
                "codex",
                session,
                "Codex",
                "openai",
                base_model,
                "turn",
                iso_ms(obj.get("timestamp")) or fallback_ms,
                uncached_input,
                delta[1],
                delta[2],
                delta[3],
            )
            ev_kw = {"raw_model": raw_m, "fingerprint": base_model}
            turn_ev_refs.append((len(events), ev_args, ev_kw))
            events.append(make_event(*ev_args, **ev_kw))

        if skip_session:
            conn.execute("DELETE FROM events WHERE source='codex' AND session=?", (session,))
            conn.execute("DELETE FROM sessions WHERE source='codex' AND id=?", (session,))
            if is_zst:
                meta_set_json(conn, "codex_zst_v1:" + str(path), marker)
            else:
                meta_set_json(conn, "codex_file_v4:" + str(path), {"offset": marker, "line": line_no, "model": model, "effort": effort})
            continue

        latest = candidate
        insert_events(conn, events)
        total_events += len(events)
        if events:
            seen_sessions.add(session)
        meta_set_json(conn, counted_key, counted)
        if is_zst:
            meta_set_json(conn, "codex_zst_v1:" + str(path), marker)
        else:
            meta_set_json(conn, "codex_file_v4:" + str(path), {"offset": marker, "line": line_no, "model": model, "effort": effort})

    meta_set_json(conn, "codex_extra_excluded_v1", sorted(extra_excluded))
    excluded_total = len(excluded_sessions | extra_excluded)
    if not latest and not meta_json(conn, "codex_archives_v1"):
        latest = _seed_limits(files, known_excluded | extra_excluded | deferred)
    if latest:
        meta_set_json(conn, "codex_limits_v1", latest)
    excluded = known_excluded | extra_excluded
    archives = [_session_id_from_path(p) for p in files if p.suffix == ".zst"]
    meta_set_json(conn, "codex_archives_v1", {
        "total": len(archives), "failed": failed,
        "skipped": sum(sid in excluded or sid in deferred for sid in archives),
    })
    meta_set(conn, "codex_excluded_dsbot", excluded_total)
    return {
        "files": len(files),
        "events": total_events,
        "sessions": len(seen_sessions),
        "excluded": excluded_total,
    }

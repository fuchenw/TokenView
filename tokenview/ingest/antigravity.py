"""Antigravity ingestor: IDE + CLI + T3 ACP multi-root, obj['model'], protobuf fallback, CHECKPOINT, workspace_uris."""

import json
import os
import re
import sqlite3
import tempfile
from pathlib import Path

from ..config import HOME
from ..db import (
    copy_sqlite_safe,
    insert_events,
    make_event,
    meta_json,
    meta_set_json,
    readonly_sqlite,
    upsert_sessions,
)
from .utils import dedupe_paths, env_paths, file_signature, iso_ms, parse_file_uri

MODEL_SWITCH_RE = re.compile(
    r"The user changed setting `Model Selection` from [^\n`]*? to ([^\n`]+?)\.(?:\s+No need|\s*(?:</USER_SETTINGS_CHANGE>|$))"
)
MODEL_BLOB_RE = re.compile(
    rb"(gemini-[0-9a-z.\-]+|claude-[0-9a-z.\-]+|gpt-[0-9a-z.\-]+|swe-[0-9a-z.\-]+)"
)
_IGNORE_BLOB_MODELS = {"gemini-code-assist", "gemini-api", "claude-code"}

def _t3_userdata_dirs():
    dirs = list(env_paths("T3_USERDATA_DIR"))
    dirs.append(HOME / ".t3/userdata")
    appdata = (os.environ.get("APPDATA") or "").strip()
    if appdata:
        dirs.append(Path(appdata).expanduser() / "t3/userdata")
    return dedupe_paths(dirs)


def _candidate_paths():
    out = []
    for p in env_paths("TOKENVIEW_ANTIGRAVITY_DIRS"):
        out.append(p if p.name == "brain" else (p / "brain"))
    out.extend([
        HOME / ".gemini/antigravity/brain",
        HOME / ".gemini/antigravity-cli/brain",
    ])
    for t3 in _t3_userdata_dirs():
        out.append(t3 / "providers/antigravity")
    return dedupe_paths(out)


SOURCE_META = [
    {
        "id": "antigravity",
        "label": "Antigravity",
        "paths_fn": _candidate_paths,
        "missing": "无本地记录",
        "missing_en": "No local logs found",
    }
]


def discover_roots(extra_roots=None):
    """Discover all Antigravity data roots on disk, deduplicated by resolved realpath.

    Returns list of (tag, root_path) tuples where each root contains `brain/`.
    """
    candidates = []
    if extra_roots is not None:
        candidates.extend(extra_roots)
    else:
        for idx, p in enumerate(env_paths("TOKENVIEW_ANTIGRAVITY_DIRS")):
            root_p = p.parent if p.name == "brain" else p
            candidates.append(("env_%d" % idx, root_p))
        candidates.append(("ide", HOME / ".gemini/antigravity"))
        candidates.append(("cli", HOME / ".gemini/antigravity-cli"))
        for t3 in _t3_userdata_dirs():
            t3_base = t3 / "providers/antigravity"
            if t3_base.exists():
                try:
                    for inst in sorted(t3_base.iterdir()):
                        acp = inst / "antigravity-acp"
                        if acp.is_dir():
                            candidates.append(("t3_" + inst.name[:8], acp))
                except OSError:
                    pass

    roots = []
    seen = set()
    for tag, root in candidates:
        root_path = Path(root)
        brain = root_path / "brain"
        if not brain.is_dir():
            continue
        try:
            real = str(brain.resolve())
        except OSError:
            real = str(brain)
        if real in seen:
            continue
        seen.add(real)
        roots.append((tag, root_path))
    return roots


def _read_varint(buf, pos):
    res = 0
    shift = 0
    n = len(buf)
    while pos < n:
        b = buf[pos]
        pos += 1
        res |= (b & 0x7F) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7
        if shift > 63:
            return None, n
    return None, n


def _parse_pb_duration_ms(chunk):
    """Parse google.protobuf.Duration (field 1=seconds, field 2=nanos) into integer milliseconds."""
    p, n = 0, len(chunk)
    seconds = 0
    nanos = 0
    while p < n:
        tag, p = _read_varint(chunk, p)
        if tag is None:
            break
        field, wire = tag >> 3, tag & 7
        if wire == 0:
            val, p = _read_varint(chunk, p)
            if val is None:
                break
            if field == 1:
                seconds = val
            elif field == 2:
                nanos = val
        elif wire == 2:
            ln, p = _read_varint(chunk, p)
            if ln is None or p + ln > n:
                break
            p += ln
        elif wire == 1:
            p += 8
        elif wire == 5:
            p += 4
        else:
            break
    total_ms = int(round(seconds * 1000 + nanos / 1_000_000.0))
    return total_ms if total_ms > 0 else None


def _parse_gen_metadata_blob(blob):
    """Fast, bounded protobuf wire parser extracting server model fingerprint and timing from gen_metadata.data.

    Top-level field 1 holds the compact generation metadata message (~1 KB) even when
    other top-level fields embed multi-megabyte request payloads.
    Returns dict with keys: actual_model, display_name, model_enum, last_step_index,
    in_tokens, out_tokens, ttft_ms, stream_ms, duration_ms.
    """
    info = {}
    pos = 0
    n = len(blob)
    f1_chunk = None
    while pos < n:
        tag, pos = _read_varint(blob, pos)
        if tag is None:
            break
        field, wire = tag >> 3, tag & 7
        if wire == 0:
            _, pos = _read_varint(blob, pos)
        elif wire == 1:
            pos += 8
        elif wire == 2:
            ln, pos = _read_varint(blob, pos)
            if ln is None or pos + ln > n:
                break
            if field == 1:
                f1_chunk = blob[pos : pos + ln]
                break
            pos += ln
        elif wire == 5:
            pos += 4
        else:
            break

    if f1_chunk:
        p = 0
        fn = len(f1_chunk)
        while p < fn:
            tag, p = _read_varint(f1_chunk, p)
            if tag is None:
                break
            field, wire = tag >> 3, tag & 7
            if wire == 0:
                _, p = _read_varint(f1_chunk, p)
            elif wire == 1:
                p += 8
            elif wire == 2:
                ln, p = _read_varint(f1_chunk, p)
                if ln is None or p + ln > fn:
                    break
                chunk = f1_chunk[p : p + ln]
                p += ln
                if field == 11:
                    ttft_ms = _parse_pb_duration_ms(chunk)
                    if ttft_ms is not None:
                        info["ttft_ms"] = ttft_ms
                elif field == 12:
                    stream_ms = _parse_pb_duration_ms(chunk)
                    if stream_ms is not None:
                        info["stream_ms"] = stream_ms
                elif field == 17:
                    ep, en = 0, len(chunk)
                    while ep < en:
                        etag, ep = _read_varint(chunk, ep)
                        if etag is None:
                            break
                        ef, ew = etag >> 3, etag & 7
                        if ew == 2:
                            eln, ep = _read_varint(chunk, ep)
                            if eln is None or ep + eln > en:
                                break
                            echunk = chunk[ep : ep + eln]
                            ep += eln
                            if ef == 3 and echunk.strip():
                                info["has_error"] = True
                        elif ew == 0:
                            _, ep = _read_varint(chunk, ep)
                        elif ew == 1:
                            ep += 8
                        elif ew == 5:
                            ep += 4
                        else:
                            break
                elif field == 19:
                    try:
                        s = chunk.decode("utf-8").strip()
                        if s and all(32 <= ord(c) < 127 for c in s):
                            info["actual_model"] = s
                    except UnicodeDecodeError:
                        pass
                elif field == 21:
                    try:
                        s = chunk.decode("utf-8").strip()
                        if s and all(32 <= ord(c) < 127 for c in s):
                            info["display_name"] = s
                    except UnicodeDecodeError:
                        pass
                elif field == 20:
                    mp, mn = 0, len(chunk)
                    mk = mv = None
                    while mp < mn:
                        mtag, mp = _read_varint(chunk, mp)
                        if mtag is None:
                            break
                        mf, mw = mtag >> 3, mtag & 7
                        if mw == 2:
                            mln, mp = _read_varint(chunk, mp)
                            if mln is None or mp + mln > mn:
                                break
                            mchunk = chunk[mp : mp + mln]
                            mp += mln
                            if mf == 1:
                                mk = mchunk.decode("utf-8", "ignore")
                            elif mf == 2:
                                mv = mchunk.decode("utf-8", "ignore")
                        elif mw == 0:
                            _, mp = _read_varint(chunk, mp)
                        elif mw == 1:
                            mp += 8
                        elif mw == 5:
                            mp += 4
                        else:
                            break
                    if mk == "last_step_index" and mv is not None:
                        try:
                            info["last_step_index"] = int(mv)
                        except ValueError:
                            pass
                    elif mk == "model_enum" and mv:
                        info["model_enum"] = mv
                elif field == 4:
                    info["has_usage"] = True
                    up, un = 0, len(chunk)
                    while up < un:
                        utag, up = _read_varint(chunk, up)
                        if utag is None:
                            break
                        uf, uw = utag >> 3, utag & 7
                        if uw == 0:
                            uval, up = _read_varint(chunk, up)
                            if uf == 2:
                                info["in_tokens"] = uval
                            elif uf == 3:
                                info["out_tokens"] = uval
                        elif uw == 2:
                            uln, up = _read_varint(chunk, up)
                            if uln is None:
                                break
                            up += uln
                        elif uw == 1:
                            up += 8
                        elif uw == 5:
                            up += 4
                        else:
                            break
            elif wire == 5:
                p += 4
            else:
                break

    ttft_ms = info.get("ttft_ms")
    stream_ms = info.get("stream_ms")
    if ttft_ms or stream_ms:
        info["duration_ms"] = (ttft_ms or 0) + (stream_ms or 0)

    if not info.get("actual_model"):
        # Legacy/fallback regex extraction for older or simplified gen_metadata blobs
        sample = f1_chunk if f1_chunk is not None else blob[:4096]
        for match in MODEL_BLOB_RE.findall(sample):
            cand = match.decode("ascii", "ignore").strip()
            if len(cand) > 7 and cand.lower() not in _IGNORE_BLOB_MODELS:
                info["actual_model"] = cand
                break
    return info


def _load_conv_gen_metadata(conv_db_path):
    """Load per-step server model fingerprints from Antigravity's conversations/<cid>.db."""
    if not conv_db_path or not Path(conv_db_path).is_file():
        return {"by_next_step": {}, "by_exact_step": {}, "by_tokens": {}, "fallback_model": None}
    try:
        src = readonly_sqlite(conv_db_path, timeout=2)
        try:
            rows = src.execute("SELECT idx, data FROM gen_metadata ORDER BY idx ASC").fetchall()
        finally:
            src.close()
    except sqlite3.Error:
        return {"by_next_step": {}, "by_exact_step": {}, "by_tokens": {}, "fallback_model": None}

    by_next_step = {}
    by_exact_step = {}
    by_tokens = {}
    fallback_model = None
    for row in rows:
        raw = row[1]
        if not raw:
            continue
        blob = raw if isinstance(raw, (bytes, bytearray)) else bytes(raw)
        info = _parse_gen_metadata_blob(blob)
        if not info:
            continue
        if not fallback_model and info.get("actual_model"):
            fallback_model = info["actual_model"]
        lsi = info.get("last_step_index")
        if lsi is not None:
            by_next_step[lsi + 1] = info
            by_exact_step[lsi] = info
        if "in_tokens" in info and "out_tokens" in info:
            by_tokens.setdefault((info["in_tokens"], info["out_tokens"]), []).append(info)
    return {
        "by_next_step": by_next_step,
        "by_exact_step": by_exact_step,
        "by_tokens": by_tokens,
        "fallback_model": fallback_model,
    }


def _extract_model_from_conv_db(conv_db_path):
    """Extract fallback model name from Antigravity's conversations/<cid>.db gen_metadata protobuf."""
    return _load_conv_gen_metadata(conv_db_path).get("fallback_model")


def _extract_project_from_uris(raw_uris):
    """Parse Antigravity conversation_summaries.workspace_uris JSON array into a project path."""
    if not raw_uris:
        return ""
    try:
        uris = json.loads(raw_uris)
    except (TypeError, ValueError):
        return parse_file_uri(raw_uris)
    if isinstance(uris, list):
        for uri in uris:
            parsed = parse_file_uri(uri)
            if parsed:
                return parsed
    elif isinstance(uris, str):
        return parse_file_uri(uris)
    return ""


def _gm_matches_tokens(entry, inp, out, require_usage=False):
    """Verify gen_metadata usage tokens against transcript tokens to prevent cross-step mismatches."""
    if not entry:
        return False
    if not entry.get("has_usage"):
        return not require_usage
    return entry.get("in_tokens", 0) == inp and entry.get("out_tokens", 0) == out


def parse_antigravity(path, conversation, conv_db_path=None, event_prefix="antigravity"):
    """Parse one Antigravity transcript.jsonl into event rows, enriched with gen_metadata fingerprints."""
    events = []
    seen_steps = {}
    current_model = None
    gm_data = _load_conv_gen_metadata(conv_db_path) if conv_db_path else None
    used_gm = set()
    fallback_ms = int(Path(path).stat().st_mtime * 1000)

    with open(path, "r", encoding="utf-8", errors="ignore") as handle:
        for idx, line in enumerate(handle):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue

            src = obj.get("source")
            typ = obj.get("type")

            # Only trust Model Selection text from genuine user/settings injection frames,
            # NEVER from MODEL responses or tool outputs (prevents regex matching code!).
            if src == "USER_EXPLICIT":
                content = obj.get("content")
                if isinstance(content, str) and "Model Selection" in content:
                    match = MODEL_SWITCH_RE.search(content)
                    if match:
                        picked = match.group(1).strip()
                        if picked and len(picked) < 80 and "*?" not in picked and "\\" not in picked:
                            current_model = picked

            is_model_turn = src == "MODEL"
            is_checkpoint = typ == "CHECKPOINT"
            if not is_model_turn and not is_checkpoint:
                continue
            if "input_tokens" not in obj and "output_tokens" not in obj:
                continue

            inp = int(obj.get("input_tokens") or 0)
            cr = int(obj.get("cache_read_tokens") or 0)
            out = int(obj.get("output_tokens") or 0)
            if not (inp or cr or out):
                continue

            step = obj.get("step_index")
            gm_entry = None
            if gm_data:
                if step is not None:
                    cand = gm_data["by_next_step"].get(step)
                    if cand is not None and id(cand) not in used_gm and _gm_matches_tokens(cand, inp, out):
                        gm_entry = cand
                    if gm_entry is None:
                        cand = gm_data["by_exact_step"].get(step)
                        if (
                            cand is not None
                            and id(cand) not in used_gm
                            and _gm_matches_tokens(cand, inp, out, require_usage=True)
                        ):
                            gm_entry = cand
                if gm_entry is None:
                    tok_bucket = gm_data["by_tokens"].get((inp, out))
                    if tok_bucket:
                        for idx_cand, cand in enumerate(tok_bucket):
                            if id(cand) not in used_gm:
                                gm_entry = tok_bucket.pop(idx_cand)
                                break
                if gm_entry is not None:
                    used_gm.add(id(gm_entry))

            # Model resolution priority:
            # 1. Explicit per-step obj["model"] (2026-11-19+ IDE, 100% of CLI and T3 ACP)
            # 2. Active current_model (from prior step's obj["model"] or USER_EXPLICIT switch)
            # 3. Pre-Nov-19 fallback from conversations/<cid>.db gen_metadata protobuf
            # 4. "unknown" (never blindly misattribute to Gemini 4 Argon!)
            step_model = (obj.get("model") or "").strip()
            if step_model:
                current_model = step_model
                chosen_model = step_model
            elif current_model:
                chosen_model = current_model
            elif gm_entry and (gm_entry.get("display_name") or gm_entry.get("actual_model")):
                chosen_model = gm_entry.get("display_name") or gm_entry.get("actual_model")
            elif gm_data and gm_data.get("fallback_model"):
                chosen_model = gm_data["fallback_model"]
            else:
                chosen_model = "unknown"

            # Server-returned backend model fingerprint (e.g. gemini-4-neon-s, gemini-4-neon-r)
            actual_fp = (gm_entry.get("actual_model") if gm_entry else None) or ""
            if not actual_fp and gm_data and gm_data.get("fallback_model") and chosen_model == gm_data["fallback_model"]:
                actual_fp = gm_data["fallback_model"]

            # If transcript logged a raw MODEL_PLACEHOLDER_* enum, normalize canonical model from backend fingerprint
            canon_source = actual_fp if (chosen_model.startswith("MODEL_PLACEHOLDER_") and actual_fp) else chosen_model

            kind = "compaction" if is_checkpoint else "turn"
            # Keep token/cost accounting for failed turns, but exclude error/timeout waits (e.g. 5m stream idle timeout) from speed telemetry.
            is_error_turn = bool(obj.get("error") or obj.get("error_code") or (gm_entry and gm_entry.get("has_error")))
            if is_error_turn:
                dur_ms = None
                ttft_ms = None
            else:
                dur_ms = gm_entry.get("duration_ms") if gm_entry else None
                ttft_ms = gm_entry.get("ttft_ms") if gm_entry else None
            if step is not None:
                occ = seen_steps.get(step, 0) + 1
                seen_steps[step] = occ
                step_key = str(step) if occ == 1 else "%s#r%d" % (step, occ)
            else:
                step_key = "line%d" % idx
            events.append(
                make_event(
                    "%s:%s:%s" % (event_prefix, conversation, step_key),
                    "antigravity",
                    conversation,
                    "Antigravity",
                    "google",
                    canon_source,
                    kind,
                    iso_ms(obj.get("created_at")) or fallback_ms,
                    inp,
                    cr,
                    0,
                    out,
                    raw_model=chosen_model,
                    fingerprint=actual_fp or chosen_model,
                    duration_ms=dur_ms,
                    ttft_ms=ttft_ms,
                )
            )
    return events


def _sync_root_summaries(conn, root, tag):
    """Sync conversation titles and workspace project paths using WAL-safe SQLite backup."""
    summaries_db = Path(root) / "conversation_summaries.db"
    if not summaries_db.is_file():
        return 0
    try:
        sig = file_signature(summaries_db)
    except OSError:
        return 0
    meta_key = "antigravity_titles_v2:" + tag
    if meta_json(conn, meta_key) == sig:
        return 0

    try:
        with tempfile.TemporaryDirectory(prefix="tv_ag_") as td:
            tmp = Path(td) / ("ag_summaries_%s.db" % tag)
            copy_sqlite_safe(summaries_db, tmp, timeout=5)
            src = readonly_sqlite(tmp, timeout=5)
            try:
                cols = {r[1] for r in src.execute("PRAGMA table_info(conversation_summaries)")}
                has_ws = "workspace_uris" in cols
                if has_ws:
                    query = "SELECT conversation_id, title, workspace_uris FROM conversation_summaries"
                else:
                    query = "SELECT conversation_id, title, '' AS workspace_uris FROM conversation_summaries"
                rows = [
                    ("antigravity", r["conversation_id"], r["title"], _extract_project_from_uris(r["workspace_uris"]))
                    for r in src.execute(query)
                ]
            finally:
                src.close()
    except (OSError, sqlite3.Error):
        return 0

    upsert_sessions(conn, rows)
    meta_set_json(conn, meta_key, sig)
    return len(rows)


def ingest(conn, roots=None):
    """Ingest all Antigravity roots (IDE, CLI, T3 ACP) incrementally."""
    discovered = discover_roots(roots)
    if not discovered:
        return {"files": 0, "events": 0, "sessions": 0, "excluded": 0, "roots": 0}

    # Re-ingest Antigravity once after preserving rolled-back duplicate step_index turns (v6) and prior v3/v4/v5 fixes.
    if conn.execute(
        "SELECT 1 FROM meta WHERE k LIKE 'antigravity_file_v3:%' OR k LIKE 'antigravity_file_v4:%' OR k LIKE 'antigravity_file_v5:%' LIMIT 1"
    ).fetchone():
        conn.execute(
            "DELETE FROM meta WHERE k LIKE 'antigravity_file_v3:%' OR k LIKE 'antigravity_file_v4:%' OR k LIKE 'antigravity_file_v5:%'"
        )

    total_files = 0
    total_events = 0
    total_sessions = 0

    for tag, root in discovered:
        brain_dir = root / "brain"
        convs_dir = root / "conversations"
        prefix = "antigravity" if tag == "ide" else ("antigravity_" + tag)

        files = sorted(brain_dir.glob("*/.system_generated/logs/transcript.jsonl"))
        total_files += len(files)

        for path in files:
            conversation = path.parts[-4]
            try:
                stat = path.stat()
            except OSError:
                continue
            conv_db = convs_dir / (conversation + ".db")
            db_sig = file_signature(conv_db) if conv_db.is_file() else None
            key = "antigravity_file_v6:%s:%s" % (tag, conversation)
            sig = [int(stat.st_mtime_ns), int(stat.st_size), db_sig]
            if meta_json(conn, key) == sig:
                continue

            try:
                events = parse_antigravity(
                    path,
                    conversation,
                    conv_db_path=conv_db if conv_db.is_file() else None,
                    event_prefix=prefix,
                )
            except OSError:
                continue

            conn.execute(
                "DELETE FROM events WHERE source='antigravity' AND session=? AND id LIKE ?",
                (conversation, prefix + ":%"),
            )
            insert_events(conn, events)
            upsert_sessions(conn, [("antigravity", conversation, "", "")])
            meta_set_json(conn, key, sig)
            total_events += len(events)
            total_sessions += 1

        _sync_root_summaries(conn, root, tag)

    meta_set_json(conn, "antigravity_roots", [tag for tag, _ in discovered])
    return {
        "files": total_files,
        "events": total_events,
        "sessions": total_sessions,
        "excluded": 0,
        "roots": len(discovered),
    }

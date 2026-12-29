"""Latest Codex rate-limit sample. Never persist account or credit fields."""
import math
import time

from .db import meta_json


def sample(limits, timestamp, previous):
    if not isinstance(limits, dict) or limits.get("limit_id") != "codex":
        return previous
    if not timestamp or timestamp < (previous or {}).get("at", 0):
        return previous
    result = {"at": timestamp}
    for key in ("primary", "secondary"):
        window = limits.get(key)
        if not isinstance(window, dict):
            continue
        minutes, used, reset = (window.get(k) for k in ("window_minutes", "used_percent", "resets_at"))
        if minutes not in (300, 10080) or type(reset) is not int or not 0 < reset < 10**11:
            continue
        if type(used) not in (int, float) or not 0 <= used <= 100 or not math.isfinite(used):
            continue
        result["week" if minutes == 10080 else "short"] = {
            "used": used, "end": reset * 1000, "start": (reset - minutes * 60) * 1000,
        }
    return result if len(result) > 1 else previous


def overview(conn):
    snapshot = meta_json(conn, "codex_limits_v1")
    archives = meta_json(conn, "codex_archives_v1")
    if not snapshot and not archives:
        return None
    result = {**(snapshot or {}), "archives": archives}
    now = int(time.time() * 1000)
    for name in ("short", "week"):
        window = result.get(name)
        if not window:
            continue
        window["expired"] = now >= window["end"]
        if name == "week":
            row = conn.execute(
                "SELECT SUM(input), SUM(cache_read), SUM(cache_write), SUM(output) "
                "FROM events WHERE source='codex' AND time>=? AND time<?",
                (window["start"], min(now + 1, window["end"])),
            ).fetchone()
            window["tokens"] = sum(x or 0 for x in row)
            window["output"] = row[3] or 0
            window["cached"] = row[1] or 0
    return result

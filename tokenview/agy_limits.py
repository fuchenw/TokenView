"""Opt-in Antigravity CLI usage snapshots. Store only group names and limits."""

import datetime as dt
import json
import subprocess
import threading
import time
from contextlib import closing
from pathlib import Path

from .db import meta_set_json, open_db


def parse_usage(payload):
    cmd = payload.get("command") if isinstance(payload, dict) else None
    if not isinstance(cmd, dict) or cmd.get("name") != "usage":
        raise ValueError("Unexpected usage response")
    data = cmd.get("data")
    groups = data.get("groups") if isinstance(data, dict) else None
    result = []
    for group in groups if isinstance(groups, list) else []:
        if not isinstance(group, dict) or not isinstance(group.get("buckets"), list):
            continue
        name = group.get("name")
        if not isinstance(name, str) or not name.strip():
            continue
        windows = {}
        for item in group["buckets"]:
            if not isinstance(item, dict) or item.get("window") not in ("5h", "weekly"):
                continue
            left = item.get("remaining_fraction")
            if type(left) not in (float, int) or not 0 <= left <= 1:
                continue
            reset = None
            raw = item.get("reset_time")
            if isinstance(raw, str):
                try:
                    stamp = dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
                    if stamp.tzinfo:
                        reset = int(stamp.timestamp() * 1000)
                except (ValueError, OverflowError, OSError):
                    pass
            windows[item["window"]] = {"left": round(left * 100, 2), "end": reset}
        if windows:
            result.append({"name": name.strip()[:100], "windows": windows})
    if not result:
        raise ValueError("No supported limits returned")
    return {"at": int(time.time() * 1000), "groups": result}


class UsageReader:
    def __init__(self, binary):
        self.binary = Path(binary).resolve(strict=True)
        self.lock = threading.Lock()
        self.last_attempt = None

    def refresh(self, db_path):
        with self.lock:
            now = time.monotonic()
            if self.last_attempt is not None and now - self.last_attempt < 30:
                raise ValueError("Wait 30 seconds between refreshes")
            self.last_attempt = now
        try:
            proc = subprocess.run(
                [str(self.binary), "usage", "--json"], cwd=self.binary.parent,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=35, check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            snapshot = parse_usage(json.loads(proc.stdout))
        except (OSError, subprocess.SubprocessError, ValueError):
            raise ValueError("AGY usage unavailable") from None
        with closing(open_db(db_path)) as conn, conn:
            meta_set_json(conn, "agy_limits_v1", snapshot)
        return snapshot

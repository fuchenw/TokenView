"""Local HTTP server for TokenView (zero third-party dependencies, 127.0.0.1 guarded)."""

import argparse
import json
import os
import tempfile
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from . import config as _cfg
from .analytics import arg, build_calls, build_overview, build_session
from .config import (
    LOCAL_HOSTS,
    VERSION,
    WEB,
    config_payload,
    save_model_price,
    save_timezone,
    set_data_dir,
)
from .db import init_db, open_db, meta_json
from .agy_limits import UsageReader
from .ingest import ensure_fresh, set_allow_ingest

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
}


def resolve_static(url_path, web_dir=None):
    """Safely resolve a URL path to a regular file inside WEB."""
    raw = unquote(url_path or "/")
    if "\x00" in raw or "\\" in raw:
        return None
    if raw == "/":
        rel_parts = ["index.html"]
    else:
        stripped = raw.lstrip("/")
        if not stripped:
            return None
        rel_parts = stripped.split("/")
        for part in rel_parts:
            if not part or part in (".", "..") or part.startswith("."):
                return None
    web_root = (web_dir or WEB).resolve()
    try:
        candidate = (web_root.joinpath(*rel_parts)).resolve()
    except OSError:
        return None
    try:
        if os.path.commonpath([str(web_root), str(candidate)]) != str(web_root) or candidate == web_root:
            return None
    except ValueError:
        return None
    if not candidate.is_file() or candidate.suffix.lower() not in MIME:
        return None
    return candidate


class TokenViewHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    agy_reader = None

    def __init__(self, server_address, handler_cls, local_only=True, db_path=None, allow_ingest=True):
        self.local_only = local_only
        self.db_path = db_path
        self.allow_ingest = allow_ingest
        super().__init__(server_address, handler_cls)


class Handler(BaseHTTPRequestHandler):
    server_version = "TokenView/" + VERSION

    def log_message(self, fmt, *args):
        pass

    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path):
        try:
            body = path.read_bytes()
        except OSError:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(path.suffix.lower(), "application/octet-stream"))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def host_allowed(self):
        """Refuse foreign Host headers so a web page cannot reach this server via DNS rebinding."""
        if not getattr(self.server, "local_only", True):
            return True
        try:
            host = urlparse("//" + (self.headers.get("Host") or "")).hostname or ""
        except ValueError:
            return False
        return host.lower() in LOCAL_HOSTS

    def origin_allowed(self):
        """Reject cross-site browser POST requests to protect local config and price overrides."""
        if not getattr(self.server, "local_only", True):
            return True
        sec_fetch = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sec_fetch and sec_fetch not in ("same-origin", "none"):
            return False
        origin = (self.headers.get("Origin") or "").strip()
        if origin:
            if origin.lower() == "null":
                return False
            try:
                parsed_origin = urlparse(origin)
                origin_host = (parsed_origin.hostname or "").lower()
                origin_port = parsed_origin.port
            except ValueError:
                return False
            if parsed_origin.scheme not in ("http", "https") or origin_host not in LOCAL_HOSTS:
                return False
            try:
                req_port = urlparse("//" + (self.headers.get("Host") or "")).port
            except ValueError:
                return False
            eff_origin_port = origin_port if origin_port is not None else (443 if parsed_origin.scheme == "https" else 80)
            eff_req_port = req_port if req_port is not None else 80
            if eff_origin_port != eff_req_port:
                return False
        return True

    def do_POST(self):
        if not self.host_allowed():
            self.send_error(403, "Forbidden host")
            return
        if not self.origin_allowed():
            self.send_error(403, "Forbidden origin")
            return
        parsed = urlparse(self.path)
        if parsed.path == "/api/agy/refresh":
            if not self.server.local_only or not self.server.allow_ingest or not self.server.agy_reader:
                self.send_json({"error": "AGY disabled"}, 403)
                return
            if self.headers.get_content_type() != "application/json":
                self.send_json({"error": "Expected JSON"}, 415)
                return
        elif parsed.path not in ("/api/config", "/api/prices"):
            self.send_json({"error": "not found"}, 404)
            return
        try:
            raw_len = self.headers.get("Content-Length") or "0"
            length = int(raw_len)
            if length < 0:
                raise ValueError("invalid Content-Length")
            if length > 1_048_576:
                self.send_json({"error": "payload too large"}, 413)
                return
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("JSON object required")
            if parsed.path == "/api/agy/refresh":
                payload = self.server.agy_reader.refresh(self.server.db_path)
            elif parsed.path == "/api/config":
                payload = save_timezone(body.get("timezone"))
            else:
                payload = save_model_price(body)
        except (BrokenPipeError, ConnectionResetError):
            return
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 400)
            return
        except Exception as exc:
            traceback.print_exc()
            self.send_json({"error": str(exc)}, 500)
            return
        try:
            self.send_json(payload)
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_GET(self):
        if not self.host_allowed():
            self.send_error(403, "Forbidden host")
            return
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/"):
            target = resolve_static(parsed.path)
            if target:
                self.send_file(target)
            else:
                self.send_error(404)
            return

        query = parse_qs(parsed.query)
        db_path = getattr(self.server, "db_path", None)
        allow_ingest = getattr(self.server, "allow_ingest", True)
        try:
            if parsed.path == "/api/health":
                payload = {"ok": True, "version": VERSION, "db": str(db_path or _cfg.DB_PATH)}
            elif parsed.path == "/api/config":
                payload = config_payload()
            elif parsed.path in ("/api/overview", "/api/calls", "/api/session"):
                if allow_ingest:
                    ensure_fresh(
                        force=parsed.path == "/api/overview" and arg(query, "force", "0") == "1",
                        db_path=db_path,
                    )
                conn = open_db(db_path=db_path)
                try:
                    if parsed.path == "/api/overview":
                        payload = build_overview(conn, query)
                        if self.server.agy_reader:
                            payload["agy_limits"] = meta_json(conn, "agy_limits_v1") or {}
                            payload["agy_limits"]["now"] = int(time.time() * 1000)
                    elif parsed.path == "/api/calls":
                        payload = build_calls(conn, query)
                    else:
                        payload = build_session(conn, query)
                finally:
                    conn.close()
            else:
                self.send_json({"error": "not found"}, 404)
                return
            self.send_json(payload)
        except (BrokenPipeError, ConnectionResetError):
            return
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 400)
        except LookupError as exc:
            self.send_json({"error": str(exc)}, 404)
        except Exception as exc:
            traceback.print_exc()
            self.send_json({"error": str(exc)}, 500)


def make_server(host="127.0.0.1", port=8787, db_path=None, allow_ingest=True):
    return TokenViewHTTPServer(
        (host, port),
        Handler,
        local_only=host in LOCAL_HOSTS,
        db_path=db_path,
        allow_ingest=allow_ingest,
    )


def main(argv=None):
    parser = argparse.ArgumentParser(description="TokenView local token usage server")
    parser.add_argument("--port", type=int, default=int(os.environ.get("TOKENVIEW_PORT", "8787")))
    parser.add_argument("--host", default=os.environ.get("TOKENVIEW_HOST", "127.0.0.1"))
    parser.add_argument("--no-ingest", action="store_true")
    parser.add_argument("--agy-cli", help="Enable manual quota checks via a trusted agy executable")
    parser.add_argument("--data-dir", default=None, help="Directory for tokenview.db and local config/price overrides")
    parser.add_argument("--db", default=None, help="Optional custom SQLite cache path")
    parser.add_argument("--demo", action="store_true", help="Serve an isolated synthetic demo dataset (no local logs read)")
    args = parser.parse_args(argv)

    demo_ctx = None
    db_target = args.db
    allow_ingest = not args.no_ingest
    try:
        if args.demo:
            from .demo import populate_demo_db

            demo_ctx = tempfile.TemporaryDirectory(prefix="tokenview_demo_")
            set_data_dir(demo_ctx.name)
            db_target = str(Path(demo_ctx.name) / "tokenview.db")
            allow_ingest = False
            stats = populate_demo_db(db_target)
            print(
                "TokenView demo dataset ready (%d events, %d sessions)"
                % (stats["events"], stats["sessions"]),
                flush=True,
            )
        else:
            if args.data_dir:
                set_data_dir(args.data_dir)
            init_db(db_path=db_target)
            if allow_ingest:
                started = time.time()
                ensure_fresh(force=True, db_path=db_target)
                print("TokenView ingest finished in %.1fs" % (time.time() - started), flush=True)

        set_allow_ingest(allow_ingest)
        server = make_server(
            host=args.host,
            port=args.port,
            db_path=db_target,
            allow_ingest=allow_ingest,
        )
        if args.agy_cli and allow_ingest and server.local_only:
            server.agy_reader = UsageReader(args.agy_cli)
        print("TokenView %s listening on http://%s:%d" % (VERSION, args.host, args.port), flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
    finally:
        if demo_ctx is not None:
            demo_ctx.cleanup()

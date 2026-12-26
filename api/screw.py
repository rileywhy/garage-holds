"""Screw Lab on Vercel: one Python function behind /api/screw.

POST a packed hold with its hole settings; the drilled hold comes back
packed the same way (see tools/screw_lab.py, which also runs it locally).
Nothing is stored.
"""

import json
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools import screw_lab  # noqa: E402

CONTENT_TYPE = "application/octet-stream"


class handler(BaseHTTPRequestHandler):  # noqa: N801 (Vercel's expected name)
    def send(self, status, body, content_type="application/json"):
        if isinstance(body, dict):
            body = json.dumps(body, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send(405, dict(error="POST a packed hold."))

    def do_POST(self):
        if self.headers.get("Content-Type", "").split(";")[0] != CONTENT_TYPE:
            self.send(415, dict(error="Send a packed hold."))
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= screw_lab.MAX_BODY:
                raise ValueError("This hold is too detailed to send.")
            self.send(200, screw_lab.drill(self.rfile.read(length)), CONTENT_TYPE)
        except (ValueError, TypeError, OverflowError) as error:
            self.send(400, dict(error=str(error)))
        except Exception:
            import traceback

            traceback.print_exc()
            self.send(500, dict(error="Drilling failed unexpectedly."))

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    from http.server import ThreadingHTTPServer

    ThreadingHTTPServer(("127.0.0.1", 8800), handler).serve_forever()

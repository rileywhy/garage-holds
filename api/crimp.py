"""Crimp Lab on Vercel: one Python function behind /api/crimp.

GET returns the control schema; POST takes {"action": "preview" | "stl" |
"validate", "parameters": {...}}. The geometry and parameter contract live
in tools/crimp-generator and are shared with the local tool, so a design
saved from one loads in the other.
"""

import json
import sys
from dataclasses import asdict
from functools import lru_cache
from http.server import BaseHTTPRequestHandler
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools/crimp-generator"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from geometry import build  # noqa: E402
from parameters import design_document, parse_parameters, schema  # noqa: E402

from tools import custom_mounting, mirror  # noqa: E402

MAX_BODY = 16384


# Parameters are a frozen dataclass, so equal settings share one build; the
# preview that is on screen and the export that follows it hit the cache.
@lru_cache(maxsize=8)
def cached_model(parameters, quality, holes="", mirrored=False):
    return mirror.build(build, parameters, quality, holes, mirrored)


class handler(BaseHTTPRequestHandler):  # noqa: N801 (Vercel's expected name)
    def send(self, status, body, content_type="application/json", filename=None):
        if isinstance(body, dict):
            body = json.dumps(body, allow_nan=False, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if filename:
            self.send_header(
                "Content-Disposition", f'attachment; filename="{filename}"'
            )
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send(200, mirror.schema(custom_mounting.schema(schema())))

    def do_POST(self):
        if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            self.send(415, dict(error="Send settings as JSON."))
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_BODY:
                raise ValueError("Settings must be between 1 byte and 16 KB.")
            request = json.loads(self.rfile.read(length))
            if not isinstance(request, dict):
                raise ValueError("Send an object with action and parameters.")
            action = request.get("action")
            if action not in {"preview", "stl", "validate"}:
                raise ValueError("Unknown action.")
            values, mirrored = mirror.split(request.get("parameters", {}))
            values, holes = custom_mounting.split(values)
            p = parse_parameters(values)
            if action == "validate":
                self.send(
                    200,
                    dict(
                        parameters=mirror.settings(
                            custom_mounting.settings(asdict(p), holes), mirrored
                        )
                    ),
                )
            elif action == "stl":
                mesh = cached_model(p, "export", holes, mirrored).mesh
                self.send(
                    200,
                    mesh.export(file_type="stl"),
                    "model/stl",
                    f"crimp-{p.edge_depth * (p.size / 100):g}mm-{p.incut:g}deg.stl",
                )
            else:
                model = cached_model(p, "preview", holes, mirrored)
                self.send(
                    200,
                    mirror.report(
                        custom_mounting.report(
                            model.preview()
                            | dict(design=design_document(model.parameters)),
                            model,
                            holes,
                        ),
                        mirrored,
                    ),
                )
        except (ValueError, TypeError, OverflowError, json.JSONDecodeError) as error:
            self.send(400, dict(error=str(error)))
        except Exception:
            import traceback

            traceback.print_exc()
            self.send(500, dict(error="The build failed unexpectedly."))

    def log_message(self, format, *args):
        pass

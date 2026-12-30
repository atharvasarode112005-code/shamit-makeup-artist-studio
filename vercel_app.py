"""Vercel WSGI adapter for Shamit Makeup Artist Studio."""
from __future__ import annotations
import io
import threading
import json
from flask import Flask, Response, request
from server import StudioHandler, initialize_database

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 * 1024
_initialized = False
_init_lock = threading.Lock()

class RequestHandler(StudioHandler):
    def __init__(self, flask_request):
        self.headers = flask_request.headers
        self.path = flask_request.full_path.rstrip("?")
        self.command = flask_request.method
        self.rfile = io.BytesIO(flask_request.get_data(cache=True) or b"")
        self.wfile = io.BytesIO()
        self._status = 200
        self._headers = []
    def send_response(self, code, message=None): self._status = code
    def send_header(self, keyword, value): self._headers.append((keyword, str(value)))
    def end_headers(self): pass
    def log_message(self, fmt, *args): pass

def dispatch():
    global _initialized
    path = request.path
    # Static files, homepage, favicon and robots must never wait on Neon.
    if path.startswith("/api/") and path not in ("/api/auth/me",):
        if not _initialized:
            with _init_lock:
                if not _initialized:
                    try:
                        initialize_database()
                        _initialized = True
                    except Exception as exc:
                        app.logger.exception("Database initialization failed")
                        return Response(
                            json.dumps({"error":"Database initialization failed. Check DATABASE_URL and Neon connectivity.",
                                        "detail":str(exc)}),
                            status=503, content_type="application/json")
    handler = RequestHandler(request)
    method = request.method.upper()
    if method in ("GET", "HEAD"):
        handler.do_HEAD() if method == "HEAD" else handler.do_GET()
    elif method == "POST": handler.do_POST()
    elif method == "PUT": handler.do_PUT()
    elif method == "DELETE": handler.do_DELETE()
    else: return Response("Method not allowed", status=405)
    excluded = {"content-length", "transfer-encoding", "connection"}
    headers = [(k, v) for k, v in handler._headers if k.lower() not in excluded]
    return Response(handler.wfile.getvalue(), status=handler._status, headers=headers)

@app.route("/", defaults={"path": ""}, methods=["GET", "HEAD", "POST", "PUT", "DELETE"])
@app.route("/<path:path>", methods=["GET", "HEAD", "POST", "PUT", "DELETE"])
def all_routes(path):
    return dispatch()

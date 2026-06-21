import os
from flask import Flask, Response, jsonify, request
import requests

from interview_shared.app_config import apply_cors
from interview_shared.logging_config import setup_logging


def create_proxy_app(
    service_name: str,
    upstream_env: str,
    allowed_prefixes: list[str] | None = None,
) -> Flask:
    app = Flask(service_name)
    setup_logging()
    apply_cors(app)

    upstream = (os.environ.get(upstream_env) or "http://127.0.0.1:5000").rstrip("/")

    @app.get("/health")
    @app.get("/api/health")
    def health():
        return jsonify({"status": "ok", "service": service_name, "upstream": upstream})

    @app.route("/", defaults={"path": ""}, methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    @app.route("/<path:path>", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    def proxy(path: str):
        req_path = f"/{path}" if path else "/"
        if allowed_prefixes:
            if not any(req_path.startswith(prefix) for prefix in allowed_prefixes):
                return jsonify({"status": "error", "message": f"Path not owned by {service_name}"}), 404

        target = f"{upstream}/{path}" if path else upstream
        if request.query_string:
            target = f"{target}?{request.query_string.decode('utf-8')}"

        hdrs = {k: v for k, v in request.headers.items() if k.lower() not in {"host", "content-length"}}
        method = request.method.upper()
        try:
            resp = requests.request(
                method=method,
                url=target,
                headers=hdrs,
                data=request.get_data(),
                cookies=request.cookies,
                timeout=180,
                allow_redirects=False,
            )
        except Exception as ex:
            return jsonify({"status": "error", "message": f"{service_name} upstream error: {ex}"}), 502

        excluded = {"content-encoding", "content-length", "transfer-encoding", "connection"}
        out_headers = [(k, v) for k, v in resp.raw.headers.items() if k.lower() not in excluded]
        return Response(resp.content, resp.status_code, out_headers)

    return app

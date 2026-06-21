"""Flask auth decorators."""
from __future__ import annotations

from functools import wraps

from flask import g, jsonify, request

from auth.jwt_utils import decode_access_token


def _bearer_token() -> str:
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return ""


def require_auth(f):
    @wraps(f)
    def wrapped(*args, **kwargs):
        payload = decode_access_token(_bearer_token())
        if not payload or not payload.get("sub"):
            return jsonify({"status": "error", "message": "Unauthorized"}), 401
        g.user_id = int(payload["sub"])
        g.user_role = payload.get("role", "user")
        return f(*args, **kwargs)

    return wrapped


def require_admin(f):
    @wraps(f)
    def wrapped(*args, **kwargs):
        payload = decode_access_token(_bearer_token())
        if not payload or not payload.get("sub"):
            return jsonify({"status": "error", "message": "Unauthorized"}), 401
        if payload.get("role") != "admin":
            return jsonify({"status": "error", "message": "Forbidden: admin access required"}), 403
        g.user_id = int(payload["sub"])
        g.user_role = "admin"
        return f(*args, **kwargs)

    return wrapped


def optional_auth(f):
    @wraps(f)
    def wrapped(*args, **kwargs):
        payload = decode_access_token(_bearer_token())
        g.user_id = int(payload["sub"]) if payload and payload.get("sub") else None
        g.user_role = payload.get("role") if payload else None
        return f(*args, **kwargs)

    return wrapped


def assert_user_id(body_user_id) -> tuple[bool, tuple | None]:
    """Ensure JSON user_id matches authenticated user."""
    if body_user_id is None:
        return True, None
    try:
        uid = int(body_user_id)
    except (TypeError, ValueError):
        return False, (jsonify({"status": "error", "message": "Invalid user_id"}), 400)
    if getattr(g, "user_id", None) is not None and uid != g.user_id:
        return False, (jsonify({"status": "error", "message": "Forbidden: user_id mismatch"}), 403)
    return True, None

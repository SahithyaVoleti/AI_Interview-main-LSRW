"""
OTP storage backed by Redis when REDIS_URL is set; in-memory fallback for local dev/tests.
"""
from __future__ import annotations

import json
import os
import time
from typing import Any, Optional

_memory: dict[str, dict[str, Any]] = {}
_redis = None


def _redis_client():
    global _redis
    if _redis is not None:
        return _redis
    url = (os.environ.get("REDIS_URL") or "").strip()
    if not url:
        return None
    import redis

    _redis = redis.Redis.from_url(url, decode_responses=True)
    return _redis


def _key(email: str) -> str:
    return f"otp:{email.lower().strip()}"


def set_otp(email: str, code: str, ttl_seconds: int = 600, **extra: Any) -> None:
    payload = {"code": code, "expires": time.time() + ttl_seconds, **extra}
    r = _redis_client()
    if r:
        r.setex(_key(email), ttl_seconds, json.dumps(payload, default=str))
        return
    _memory[email.lower().strip()] = payload


def get_otp(email: str) -> Optional[dict[str, Any]]:
    r = _redis_client()
    if r:
        raw = r.get(_key(email))
        if not raw:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return None
    return _memory.get(email.lower().strip())


def update_otp(email: str, **fields: Any) -> None:
    stored = get_otp(email) or {}
    stored.update(fields)
    ttl = max(60, int(stored.get("expires", time.time() + 600) - time.time()))
    set_otp(email, stored.get("code", ""), ttl_seconds=ttl, **{k: v for k, v in stored.items() if k != "code"})


def delete_otp(email: str) -> None:
    r = _redis_client()
    if r:
        r.delete(_key(email))
    _memory.pop(email.lower().strip(), None)


def set_reset_token(email: str, token: str, ttl_seconds: int = 900) -> None:
    r = _redis_client()
    key = f"reset:{email.lower().strip()}"
    if r:
        r.setex(key, ttl_seconds, token)
        return
    _memory[key] = {"token": token, "expires": time.time() + ttl_seconds}


def consume_reset_token(email: str, token: str) -> bool:
    r = _redis_client()
    key = f"reset:{email.lower().strip()}"
    if r:
        stored = r.get(key)
        if stored and stored == token:
            r.delete(key)
            return True
        return False
    entry = _memory.get(key)
    if not entry or time.time() > entry.get("expires", 0):
        return False
    if entry.get("token") != token:
        return False
    del _memory[key]
    return True

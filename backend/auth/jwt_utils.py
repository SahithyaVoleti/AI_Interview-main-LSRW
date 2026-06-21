"""JWT helpers for API authentication."""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import jwt


def _secret() -> str:
    secret = (os.environ.get("JWT_SECRET") or "").strip()
    if not secret:
        secret = "dev-insecure-jwt-secret-change-in-production"
    return secret


def create_access_token(user_id: int, role: str = "user", hours: int = 24) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "role": role,
        "iat": now,
        "exp": now + timedelta(hours=hours),
    }
    return jwt.encode(payload, _secret(), algorithm="HS256")


def decode_access_token(token: str) -> Optional[dict[str, Any]]:
    if not token:
        return None
    try:
        return jwt.decode(token, _secret(), algorithms=["HS256"])
    except jwt.PyJWTError:
        return None

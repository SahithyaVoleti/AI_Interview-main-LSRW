"""One ProctoringService instance per interview session (safe for concurrent users)."""
from __future__ import annotations

import threading
import time
from typing import Optional

from proctoring_engine.service import ProctoringService

_lock = threading.Lock()
_sessions: dict[str, ProctoringService] = {}
_last_used: dict[str, float] = {}
_MAX_SESSIONS = 128
_TTL_SECONDS = 8 * 3600


def _evict_stale(now: float) -> None:
    stale = [sid for sid, ts in _last_used.items() if now - ts > _TTL_SECONDS]
    for sid in stale:
        _sessions.pop(sid, None)
        _last_used.pop(sid, None)
    while len(_sessions) > _MAX_SESSIONS:
        oldest = min(_last_used, key=_last_used.get, default=None)
        if oldest is None:
            break
        _sessions.pop(oldest, None)
        _last_used.pop(oldest, None)


def get_proctor(session_id: Optional[str]) -> ProctoringService:
    sid = (session_id or "").strip() or "default"
    now = time.time()
    with _lock:
        _evict_stale(now)
        svc = _sessions.get(sid)
        if svc is None:
            svc = ProctoringService()
            svc.session_id = sid
            _sessions[sid] = svc
        _last_used[sid] = now
        return svc


def drop_proctor(session_id: Optional[str]) -> None:
    sid = (session_id or "").strip()
    if not sid:
        return
    with _lock:
        _sessions.pop(sid, None)
        _last_used.pop(sid, None)

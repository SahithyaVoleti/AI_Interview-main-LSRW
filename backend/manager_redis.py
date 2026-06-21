"""InterviewManager helpers: resume cache + Redis session snapshots."""
from __future__ import annotations

from typing import Optional, Tuple

import redis_cache


def load_resume_with_cache(manager, file_path: str, user_id=None) -> Tuple[bool, str]:
    """Load resume from Redis parsed cache or parse PDF and cache the result."""
    uid = user_id
    if uid is not None:
        cached = redis_cache.get_parsed_resume(uid, file_path)
        if cached and cached.get("resume_text"):
            redis_cache.apply_parsed_resume_to_manager(manager, cached)
            return True, "Resume loaded from cache"

    ok, msg = manager.load_resume(file_path)
    if ok and uid is not None:
        redis_cache.set_parsed_resume(uid, file_path, redis_cache.parsed_resume_from_manager(manager))
    return ok, msg


def persist_manager(session_id: Optional[str], manager) -> None:
    redis_cache.save_manager_state(session_id or "", manager)


def restore_manager(session_id: Optional[str], manager) -> bool:
    if not session_id:
        return False
    return redis_cache.load_manager_state(session_id, manager)

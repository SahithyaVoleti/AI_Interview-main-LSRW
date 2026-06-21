"""
Redis cache layer for hot reads and cross-instance shared state.

Gracefully no-ops when REDIS_URL is unset (local dev without Redis).
"""
from __future__ import annotations

import hashlib
import json
import os
from typing import Any, Callable, Optional, TypeVar

_redis = None

TTL_USER = int(os.environ.get("REDIS_TTL_USER", "600"))
TTL_PHOTO = int(os.environ.get("REDIS_TTL_PHOTO", "3600"))
TTL_INTERVIEWS = int(os.environ.get("REDIS_TTL_INTERVIEWS", "180"))
TTL_RESUME_TEXT = int(os.environ.get("REDIS_TTL_RESUME_TEXT", "86400"))
TTL_ATS = int(os.environ.get("REDIS_TTL_ATS", "86400"))
TTL_TTS = int(os.environ.get("REDIS_TTL_TTS", "604800"))
TTL_MANAGER = int(os.environ.get("REDIS_TTL_MANAGER", "28800"))

T = TypeVar("T")


def _client():
    global _redis
    if _redis is not None:
        return _redis
    url = (os.environ.get("REDIS_URL") or "").strip()
    if not url:
        return None
    import redis

    _redis = redis.Redis.from_url(url, decode_responses=True)
    return _redis


def available() -> bool:
    return _client() is not None


def _get(key: str) -> Optional[str]:
    r = _client()
    if not r:
        return None
    try:
        return r.get(key)
    except Exception:
        return None


def _set(key: str, value: str, ttl: int) -> None:
    r = _client()
    if not r:
        return
    try:
        r.setex(key, ttl, value)
    except Exception:
        pass


def _delete(*keys: str) -> None:
    r = _client()
    if not r or not keys:
        return
    try:
        r.delete(*keys)
    except Exception:
        pass


def _json_load(raw: Optional[str]) -> Any:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


def _json_dump(value: Any) -> str:
    return json.dumps(value, default=str)


# --- Key helpers ---

def user_key(user_id) -> str:
    return f"cache:user:{int(user_id)}"


def user_photo_key(user_id) -> str:
    return f"cache:user:{int(user_id)}:photo"


def user_interviews_key(user_id) -> str:
    return f"cache:user:{int(user_id)}:interviews"


def resume_text_key(user_id, file_path: str) -> str:
    sig = _file_signature(file_path)
    return f"cache:resume:text:{int(user_id)}:{sig}"


def ats_key(user_id, resume_text: str) -> str:
    digest = hashlib.sha256((resume_text or "").encode("utf-8")).hexdigest()[:24]
    return f"cache:ats:{int(user_id)}:{digest}"


def tts_key(text: str) -> str:
    voice = (os.environ.get("TTS_VOICE") or "en-US-BrianNeural").strip()
    rate = (os.environ.get("TTS_RATE") or "-10%").strip()
    pitch = (os.environ.get("TTS_PITCH") or "-4Hz").strip()
    digest = hashlib.sha256(f"{voice}|{rate}|{pitch}|{(text or '').strip()}".encode("utf-8")).hexdigest()
    return f"cache:tts:{digest}"


def manager_key(session_id: str) -> str:
    return f"cache:manager:{session_id}"


def _file_signature(file_path: str) -> str:
    try:
        st = os.stat(file_path)
        raw = f"{file_path}|{st.st_size}|{int(st.st_mtime)}"
    except OSError:
        raw = file_path or ""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


# --- Invalidation ---

def invalidate_user(user_id, *, interviews: bool = True, photo: bool = True, ats: bool = True, resume_text: bool = True) -> None:
    keys = [user_key(user_id)]
    if photo:
        keys.append(user_photo_key(user_id))
    if interviews:
        keys.append(user_interviews_key(user_id))
    if ats:
        _delete_ats_for_user(user_id)
    if resume_text:
        _delete_resume_text_for_user(user_id)
    _delete(*keys)


def _delete_ats_for_user(user_id) -> None:
    r = _client()
    if not r:
        return
    try:
        for key in r.scan_iter(match=f"cache:ats:{int(user_id)}:*", count=100):
            r.delete(key)
    except Exception:
        pass


def _delete_resume_text_for_user(user_id) -> None:
    r = _client()
    if not r:
        return
    try:
        for key in r.scan_iter(match=f"cache:resume:text:{int(user_id)}:*", count=100):
            r.delete(key)
    except Exception:
        pass


def invalidate_manager(session_id: Optional[str]) -> None:
    if session_id:
        _delete(manager_key(session_id))


# --- 1. User profile ---

def get_user_by_id_cached(
    user_id,
    fetch_fn: Callable[[Any], Optional[dict]],
    photo_fetch_fn: Optional[Callable[[Any], Optional[str]]] = None,
) -> Optional[dict]:
    cached = _json_load(_get(user_key(user_id)))
    if cached is not None:
        if photo_fetch_fn is not None:
            photo = get_user_photo_cached(user_id, photo_fetch_fn)
            if photo is not None:
                cached = {**cached, "photo": photo}
        return cached
    user = fetch_fn(user_id)
    if user:
        store = {k: v for k, v in user.items() if k != "photo"}
        _set(user_key(user_id), _json_dump(store), TTL_USER)
        if user.get("photo"):
            _set(user_photo_key(user_id), user["photo"], TTL_PHOTO)
    return user


# --- 3. User photo ---

def get_user_photo_cached(user_id, fetch_fn: Callable[[Any], Optional[str]]) -> Optional[str]:
    cached = _get(user_photo_key(user_id))
    if cached is not None:
        return cached if cached != "__NULL__" else None
    photo = fetch_fn(user_id)
    _set(user_photo_key(user_id), photo if photo is not None else "__NULL__", TTL_PHOTO)
    return photo


# --- 5. User interviews ---

def get_user_interviews_cached(user_id, fetch_fn: Callable[[Any], list]) -> list:
    cached = _json_load(_get(user_interviews_key(user_id)))
    if cached is not None:
        return cached
    rows = fetch_fn(user_id)
    _set(user_interviews_key(user_id), _json_dump(rows), TTL_INTERVIEWS)
    return rows


# --- 8. Parsed resume text ---

def get_parsed_resume(user_id, file_path: str) -> Optional[dict]:
    return _json_load(_get(resume_text_key(user_id, file_path)))


def set_parsed_resume(user_id, file_path: str, payload: dict) -> None:
    _set(resume_text_key(user_id, file_path), _json_dump(payload), TTL_RESUME_TEXT)


def apply_parsed_resume_to_manager(manager, payload: dict) -> None:
    manager.resume_text = payload.get("resume_text") or ""
    manager.resume_path = payload.get("resume_path")
    manager.candidate_name = payload.get("candidate_name") or manager.candidate_name
    manager.skills_mentioned = payload.get("skills_mentioned") or []
    manager.projects_mentioned = payload.get("projects_mentioned") or []
    manager.technologies_mentioned = payload.get("technologies_mentioned") or []
    manager.core_subjects = payload.get("core_subjects") or []
    if payload.get("candidate_photo"):
        manager.candidate_photo = payload.get("candidate_photo")


def parsed_resume_from_manager(manager) -> dict:
    return {
        "resume_text": manager.resume_text,
        "resume_path": manager.resume_path,
        "candidate_name": manager.candidate_name,
        "skills_mentioned": manager.skills_mentioned or [],
        "projects_mentioned": manager.projects_mentioned or [],
        "technologies_mentioned": manager.technologies_mentioned or [],
        "core_subjects": manager.core_subjects or [],
        "candidate_photo": getattr(manager, "candidate_photo", None),
    }


# --- 10. ATS analysis ---

def analyze_resume_ats_cached(user_id, resume_text: str, detected_skills, analyze_fn: Callable[..., dict]) -> dict:
    key = ats_key(user_id, resume_text)
    cached = _json_load(_get(key))
    if cached is not None:
        return cached
    result = analyze_fn(resume_text, detected_skills)
    _set(key, _json_dump(result), TTL_ATS)
    return result


# --- 11. TTS audio path ---

def get_tts_path_cached(text: str) -> Optional[str]:
    path = _get(tts_key(text))
    if not path or path == "__NULL__":
        return None
    if os.path.isfile(path) and os.path.getsize(path) > 100:
        return path
    _delete(tts_key(text))
    return None


def set_tts_path_cached(text: str, file_path: Optional[str]) -> None:
    if file_path:
        _set(tts_key(text), file_path, TTL_TTS)
    else:
        _delete(tts_key(text))


# --- 6. InterviewManager snapshot ---

MANAGER_STATE_FIELDS = (
    "candidate_name",
    "resume_text",
    "resume_path",
    "projects_mentioned",
    "skills_mentioned",
    "technologies_mentioned",
    "core_subjects",
    "history",
    "evaluations",
    "submitted_solutions",
    "session_db_id",
    "violations",
    "proctor_score",
    "credit_consumed",
    "module_topic",
    "resume_score",
    "resume_analysis_results",
    "icebreaker_stage",
    "icebreaker_count",
    "asked_topics",
    "session_coding_problems",
    "plan_id",
    "current_step",
    "interview_flow",
    "session_id",
    "is_practice",
)


def manager_to_state(manager) -> dict:
    state = {}
    for field in MANAGER_STATE_FIELDS:
        state[field] = getattr(manager, field, None if field != "is_practice" else False)
    start = getattr(manager, "start_time", None)
    if start is not None and hasattr(start, "isoformat"):
        state["start_time"] = start.isoformat()
    return state


def apply_manager_state(manager, state: dict) -> None:
    if not state:
        return
    for field in MANAGER_STATE_FIELDS:
        if field in state:
            setattr(manager, field, state[field])
    start_raw = state.get("start_time")
    if start_raw:
        try:
            from datetime import datetime

            manager.start_time = datetime.fromisoformat(str(start_raw))
        except (TypeError, ValueError):
            pass


def save_manager_state(session_id: str, manager) -> None:
    if not session_id:
        return
    _set(manager_key(session_id), _json_dump(manager_to_state(manager)), TTL_MANAGER)


def load_manager_state(session_id: str, manager) -> bool:
    if not session_id:
        return False
    state = _json_load(_get(manager_key(session_id)))
    if not state or not state.get("resume_text"):
        return False
    apply_manager_state(manager, state)
    return True

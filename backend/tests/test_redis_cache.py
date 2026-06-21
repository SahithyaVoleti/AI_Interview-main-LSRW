"""Redis cache layer tests (no Redis required — verifies graceful fallback)."""
from __future__ import annotations

import os
import sys

BACKEND = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND not in sys.path:
    sys.path.insert(0, BACKEND)

os.environ.pop("REDIS_URL", None)

import redis_cache  # noqa: E402


def test_cache_unavailable_is_safe():
    assert redis_cache.available() is False
    assert redis_cache.get_tts_path_cached("hello") is None
    assert redis_cache.load_manager_state("missing", object()) is False


def test_user_cache_miss_calls_fetch():
    calls = []

    def fetch(uid):
        calls.append(uid)
        return {"id": uid, "name": "Test", "photo": "pic"}

    user = redis_cache.get_user_by_id_cached(1, lambda uid: fetch(uid), lambda uid: "pic")
    assert user["name"] == "Test"
    assert calls == [1]

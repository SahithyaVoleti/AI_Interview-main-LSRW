"""Pull proctor violations from the standalone proctor-service (Docker split deployment)."""
from __future__ import annotations

import logging
import os
from typing import Any, Optional

import requests

log = logging.getLogger("proctor.remote_sync")


def proctor_service_base() -> str:
    return (os.environ.get("PROCTOR_SERVICE_URL") or "").strip().rstrip("/")


def fetch_remote_proctor_session(
    session_id: str,
    *,
    stop: bool = True,
    timeout: float = 45.0,
) -> Optional[dict[str, Any]]:
    """
    Return proctor payload from proctor-service for the given workflow session id.
    When stop=True, ends monitoring on the remote worker (used at interview finish).
    """
    base = proctor_service_base()
    sid = (session_id or "").strip()
    if not base or not sid:
        return None

    path = "/proctor/stop" if stop else "/proctor/export"
    try:
        resp = requests.post(
            f"{base}{path}",
            json={"session_id": sid},
            timeout=timeout,
        )
        if resp.ok:
            data = resp.json()
            if isinstance(data, dict):
                return data
        log.warning(
            "proctor remote %s failed for session %s: %s %s",
            path,
            sid,
            resp.status_code,
            (resp.text or "")[:240],
        )
    except Exception as exc:
        log.warning("proctor remote %s error for session %s: %s", path, sid, exc)
    return None


def apply_remote_proctor_payload(
    payload: Optional[dict[str, Any]],
    *,
    manager,
    proctor_service=None,
) -> int:
    """Merge remote events into manager (and optional local proctor mirror). Returns event count."""
    if not payload:
        return 0

    events = payload.get("events") or []
    merged = 0
    for ev in events:
        if not isinstance(ev, dict):
            continue
        if ev not in manager.violations:
            manager.violations.append(ev)
            merged += 1
        if proctor_service is not None and ev not in proctor_service.violations:
            proctor_service.violations.append(ev)

    score = payload.get("score")
    if score is not None:
        try:
            manager.proctor_score = int(score)
        except (TypeError, ValueError):
            manager.proctor_score = score
        if proctor_service is not None and hasattr(proctor_service, "get_score"):
            pass  # score derived from violations on next get_score()

    evidence_dir = (os.environ.get("EVIDENCE_DIR") or "").strip()
    if evidence_dir:
        manager.evidence_path = evidence_dir
        if proctor_service is not None:
            proctor_service.evidence_path = evidence_dir

    if payload.get("should_terminate") and proctor_service is not None:
        proctor_service.should_terminate = True
        if payload.get("termination_reason"):
            proctor_service.termination_reason = payload["termination_reason"]

    return merged

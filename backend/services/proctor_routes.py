"""
Proctoring HTTP routes — Flask blueprint.

Register on the main `api` app (default) or on a small standalone app (`run_proctor_server.py`)
for a two-container deployment where the proctor worker carries the heavier CV stack.
"""
from __future__ import annotations

from datetime import datetime
from flask import Blueprint, jsonify, request

from proctoring_engine.session_registry import get_proctor

proctor_bp = Blueprint("proctoring", __name__)


class ProctorRouteDeps:
    manager = None
    proctor_service = None
    database = None
    merge_proctor_into_manager = None


def configure_proctor_blueprint(manager, proctor_service, database_mod, merge_fn):
    """Wire shared singletons used by legacy api.py design."""
    ProctorRouteDeps.manager = manager
    ProctorRouteDeps.proctor_service = proctor_service
    ProctorRouteDeps.database = database_mod
    ProctorRouteDeps.merge_proctor_into_manager = merge_fn


def _m():
    return ProctorRouteDeps.manager


def _db():
    return ProctorRouteDeps.database


def _merge(proctor_svc):
    fn = ProctorRouteDeps.merge_proctor_into_manager
    if fn and proctor_svc is not None:
        saved = ProctorRouteDeps.proctor_service
        ProctorRouteDeps.proctor_service = proctor_svc
        try:
            fn()
        finally:
            ProctorRouteDeps.proctor_service = saved


def _session_id_from_request():
    data = request.get_json(silent=True) or {}
    return (
        request.headers.get("X-Session-ID")
        or data.get("session_id")
        or request.args.get("session_id")
    )


def _proctor():
    return get_proctor(_session_id_from_request())


@proctor_bp.route("/proctor/start", methods=["POST"])
@proctor_bp.route("/api/start_monitoring", methods=["POST"])
def start_proctoring():
    try:
        data = request.get_json(silent=True) or {}
        user_id = data.get("user_id")
        p = _proctor()
        if user_id:
            user_data = _db().get_user_by_id(user_id)
            plan_id = int(user_data.get("plan_id", 0)) if user_data else 0
            print(f"🎥 Proctoring start for user {user_id} (plan {plan_id}) session={p.session_id}")

        sid = _session_id_from_request()
        if sid:
            p.session_id = sid
        elif _m() is not None:
            p.session_id = _m().session_id
        p.start()
        return jsonify(
            {
                "status": "success",
                "message": f"Proctoring service started for session {p.session_id}",
                "session_id": p.session_id,
            }
        )
    except Exception as e:
        return jsonify({"status": "error", "message": str(e)}), 500


@proctor_bp.route("/proctor/identity", methods=["POST"])
def proctor_identity():
    data = request.get_json(silent=True) or {}
    user_id = data.get("user_id")
    image_data = data.get("image")
    p = _proctor()

    import base64
    import numpy as np
    import cv2

    try:
        frame = None
        if user_id:
            print(f"🔍 System: Fetching profile photo for user {user_id}...")
            profile_b64 = _db().get_user_photo(int(user_id))
            if profile_b64:
                if "," in profile_b64:
                    profile_b64 = profile_b64.split(",")[1]
                img_bytes = base64.b64decode(profile_b64)
                nparr = np.frombuffer(img_bytes, np.uint8)
                frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
                print(f"✅ Loaded profile photo for {user_id}")
            else:
                print(f"⚠️ No profile photo found for {user_id} in DB.")

        if frame is None and image_data:
            if "," in image_data:
                image_data = image_data.split(",")[1]
            img_bytes = base64.b64decode(image_data)
            nparr = np.frombuffer(img_bytes, np.uint8)
            frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
            print("✅ Using provided camera frame as identity baseline.")

        if frame is not None:
            p.set_reference_profile(frame)
            msg = "Identity verification baseline established against " + (
                "profile photo" if user_id else "current frame"
            )
            p.record_event("identity_baseline", msg, "LOW")
            return jsonify({"status": "success", "message": msg})

    except Exception as e:
        print(f"Error setting identity baseline: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500

    return (
        jsonify(
            {
                "status": "error",
                "message": "Failed to set identity baseline. No valid image source found.",
            }
        ),
        400,
    )


@proctor_bp.route("/proctor/status", methods=["GET"])
def proctor_status():
    p = _proctor()
    return jsonify(
        {
            "status": "active" if p.running else "stopped",
            "should_terminate": p.should_terminate,
            "termination_reason": getattr(p, "termination_reason", None),
            "violation_count": len(p.violations),
            "session_id": p.session_id,
        }
    )


@proctor_bp.route("/proctor/reset", methods=["POST"])
def proctor_reset():
    p = _proctor()
    p.prev_gray = None
    sid = _session_id_from_request()
    if sid:
        p.session_id = sid
    elif _m() is not None:
        p.session_id = _m().session_id
    p.start()
    if hasattr(p, "consecutive_yolo_people"):
        p.consecutive_yolo_people = 0
    if hasattr(p, "_identity_check_count"):
        p._identity_check_count = 0
    return jsonify(
        {
            "status": "success",
            "message": "Proctoring counters reset and monitoring (re)started",
            "session_id": p.session_id,
        }
    )


@proctor_bp.route("/proctor/stage", methods=["POST"])
def proctor_stage():
    data = request.get_json(silent=True) or {}
    p = _proctor()
    p.current_stage = data.get("stage", "interview")
    return jsonify({"status": "success", "session_id": p.session_id})


@proctor_bp.route("/proctor/event", methods=["POST"])
def proctor_event():
    data = request.get_json(silent=True) or {}
    event_type = data.get("type", "general")
    message = data.get("message", "UI Event detected")
    severity = data.get("severity", "MEDIUM")
    image_data = data.get("image")
    p = _proctor()

    frame = None
    if image_data:
        try:
            import base64
            import numpy as np
            import cv2

            if "," in image_data:
                image_data = image_data.split(",")[1]
            img_bytes = base64.b64decode(image_data)
            nparr = np.frombuffer(img_bytes, np.uint8)
            frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        except Exception as e:
            print(f"proctor_event: could not decode evidence image: {e}")
            frame = None

    p.record_event(event_type, message, severity, frame=frame)
    _merge(p)
    return jsonify({"status": "success", "session_id": p.session_id})


@proctor_bp.route("/proctor/export", methods=["POST"])
def export_proctoring():
    """Return violations without stopping monitoring (used by gateway when building reports)."""
    try:
        p = _proctor()
        _merge(p)
        return jsonify(
            {
                "status": "success",
                "events": list(p.violations),
                "score": p.get_score(),
                "session_id": p.session_id,
                "should_terminate": p.should_terminate,
                "termination_reason": getattr(p, "termination_reason", None),
            }
        )
    except Exception as e:
        return jsonify({"status": "error", "message": str(e)}), 500


@proctor_bp.route("/proctor/stop", methods=["POST"])
@proctor_bp.route("/api/stop_monitoring", methods=["POST"])
def stop_proctoring():
    try:
        p = _proctor()
        p.stop()
        _merge(p)
        if _m() is not None:
            _m().evidence_path = p.evidence_path
        sid = p.session_id
        return jsonify(
            {
                "status": "success",
                "events": p.violations,
                "score": p.get_score(),
                "session_id": sid,
                "should_terminate": p.should_terminate,
                "termination_reason": getattr(p, "termination_reason", None),
            }
        )
    except Exception as e:
        return jsonify({"status": "error", "message": str(e)}), 500


@proctor_bp.route("/proctor/process_frame", methods=["POST"])
def process_frame():
    try:
        data = request.get_json(silent=True) or {}
        image_data = data.get("image")
        p = _proctor()

        if not image_data:
            return jsonify({"status": "error", "message": "No image data"}), 400

        import base64
        import numpy as np
        import cv2

        if "," in image_data:
            image_data = image_data.split(",")[1]

        img_bytes = base64.b64decode(image_data)
        nparr = np.frombuffer(img_bytes, np.uint8)
        frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

        if frame is None:
            return jsonify({"status": "error", "message": "Failed to decode image"}), 400

        result = p.process_frame(frame)

        if result:
            print(
                f"[{datetime.now().strftime('%H:%M:%S')}] Proctor[{p.session_id}]: "
                f"FaceDetected={result.get('face_detected')} | "
                f"Warning={result.get('current_warning')} | Terminate={p.should_terminate}"
            )

        _merge(p)

        payload = {
            "status": "success",
            "face_detected": result.get("face_detected", False) if result else False,
            "warning": result.get("current_warning", None) if result else None,
            "should_terminate": p.should_terminate,
            "termination_reason": p.termination_reason,
            "session_id": p.session_id,
        }
        if result and "identity_match" in result:
            payload["identity_match"] = result["identity_match"]
        return jsonify(payload)
    except Exception as e:
        print(f"Frame Process Error: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500

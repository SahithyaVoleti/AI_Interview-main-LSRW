from flask import Flask, jsonify, request, send_file, g, redirect
import requests
import logging
from dotenv import load_dotenv
import threading
import webbrowser
import time
import os
import json
import sys
import razorpay
import hmac
import hashlib
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

# Add the current directory to sys.path to ensure local imports work
current_dir = os.path.dirname(os.path.abspath(__file__))
if current_dir not in sys.path:
    sys.path.append(current_dir)

from dotenv import load_dotenv
# Local dev: load .env files. In Docker, use Compose env only (avoids localhost baked into image).
if not os.path.exists("/.dockerenv"):
    load_dotenv(os.path.join(current_dir, ".env"))
    load_dotenv(os.path.join(os.path.dirname(current_dir), ".env"))

from app_config import (
    apply_cors,
    get_payment_test_mode,
    is_otp_file_enabled,
    is_production,
    is_testing,
    public_error_message,
    razorpay_env_keys_valid,
)
from logging_config import setup_logging
from auth.jwt_utils import create_access_token, decode_access_token
from auth.middleware import assert_user_id, optional_auth, require_admin, require_auth
import otp_store
from storage.s3 import (
    delete_object,
    is_s3_enabled,
    presigned_get_url,
    resolve_download_response,
    resolve_local_path,
    upload_bytes,
    upload_file_path,
)
from workflow import (
    STATE_CREATED,
    STATE_FACE_VERIFIED,
    STATE_INTERVIEW_FINISHED,
    STATE_INTERVIEW_IN_PROGRESS,
    STATE_RESUME_UPLOADED,
    can_transition,
)

import random

from werkzeug.utils import secure_filename
from datetime import datetime
import re
from manager import InterviewManager
from manager_redis import load_resume_with_cache, persist_manager, restore_manager
from proctoring_engine.service import ProctoringService
import database
import smtplib
from email.message import EmailMessage
import resume_analyzer
from pdfminer.high_level import extract_text

# ReportLab Imports for Resume Builder
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, ListFlowable, ListItem
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import inch
from io import BytesIO

app = Flask(__name__)

setup_logging()
log = logging.getLogger("api")
log.info("Interview.AI BACKEND INITIALIZED")

@app.errorhandler(500)
def internal_error(error):
    import traceback
    log.exception("500 error")
    traceback.print_exc()
    return jsonify({
        "status": "error",
        "message": "Internal Server Error",
        "details": public_error_message(error, "Internal Server Error"),
    }), 500

@app.errorhandler(404)
def not_found(error):
    log.warning("404: %s %s", request.method, request.path)
    return jsonify({"status": "error", "message": f"Endpoint not found: {request.path}"}), 404

apply_cors(app)

_redis_url = (os.environ.get("REDIS_URL") or "").strip()
if _redis_url:
    try:
        import redis

        _redis_probe = redis.from_url(_redis_url, socket_connect_timeout=1)
        _redis_probe.ping()
    except Exception as exc:
        log.warning("REDIS_URL unreachable (%s); rate limiter using memory://", exc)
        _redis_url = ""
limiter = Limiter(
    key_func=get_remote_address,
    storage_uri=_redis_url or "memory://",
    app=app,
    default_limits=[],
)

# Initialize DB (skip in pytest via SKIP_DB_INIT=1; still wire bcrypt for routes that use it)
if os.environ.get("SKIP_DB_INIT") == "1":
    from database import bcrypt
    bcrypt.init_app(app)
else:
    database.init_db(app)

# Configure upload settings
UPLOAD_FOLDER = os.path.join(current_dir, 'resumes')
ALLOWED_EXTENSIONS = {'pdf'}
MAX_CONTENT_LENGTH = 20 * 1024 * 1024  # 20MB
app.config['MAX_CONTENT_LENGTH'] = MAX_CONTENT_LENGTH

if not os.path.exists(UPLOAD_FOLDER):
    os.makedirs(UPLOAD_FOLDER)


app.config['UPLOAD_FOLDER'] = UPLOAD_FOLDER

@app.route('/resumes/<path:filename>')
def serve_resume(filename):
    stored = f"resumes/{filename}"
    url = presigned_get_url(stored)
    if url:
        return redirect(url)
    local = os.path.join(app.config['UPLOAD_FOLDER'], filename)
    if os.path.isfile(local):
        from flask import send_from_directory
        return send_from_directory(app.config['UPLOAD_FOLDER'], filename)
    return jsonify({"status": "error", "message": "Resume not found"}), 404

# Global storage
manager = InterviewManager()
proctor_service = ProctoringService()


def _merge_proctor_violations_into_manager():
    """Append proctor_service events to manager.violations for PDFs and the primary integrity log."""
    for ev in proctor_service.violations:
        if ev not in manager.violations:
            manager.violations.append(ev)


def _merge_session_proctor_violations(session_id=None):
    """Merge violations from the per-session proctor instance (workflow session_id)."""
    sid = (session_id or _request_session_id() or getattr(manager, "session_id", "") or "").strip()
    if not sid:
        return
    try:
        from proctoring_engine.session_registry import get_proctor

        p = get_proctor(sid)
        for ev in p.violations:
            if ev not in manager.violations:
                manager.violations.append(ev)
        if getattr(p, "evidence_path", None):
            manager.evidence_path = p.evidence_path
        if p.violations:
            manager.proctor_score = p.get_score()
        if getattr(p, "should_terminate", False):
            proctor_service.should_terminate = True
            proctor_service.termination_reason = getattr(p, "termination_reason", None) or proctor_service.termination_reason
    except Exception as ex:
        log.debug("_merge_session_proctor_violations: %s", ex)


def _sync_proctor_violations(session_id=None, *, stop=True):
    """
    In split Docker mode the browser talks to proctor-service directly; pull its events
    into the gateway manager so PDFs and finish_interview include gadget/multi-person proof.
    """
    from proctoring_engine.remote_sync import (
        apply_remote_proctor_payload,
        fetch_remote_proctor_session,
        proctor_service_base,
    )

    sid = (
        (session_id or "").strip()
        or (getattr(manager, "session_id", None) or "")
        or (_request_session_id() or "")
    ).strip()

    if sid:
        try:
            from proctoring_engine.session_registry import get_proctor

            if stop:
                get_proctor(sid).stop()
        except Exception:
            pass

    _merge_session_proctor_violations(sid)

    if not proctor_service_base():
        try:
            if stop:
                proctor_service.stop()
            _merge_proctor_violations_into_manager()
        except Exception:
            pass
        manager.evidence_path = getattr(proctor_service, "evidence_path", None) or manager.evidence_path
        return

    payload = fetch_remote_proctor_session(sid, stop=stop)
    if payload:
        apply_remote_proctor_payload(payload, manager=manager, proctor_service=proctor_service)
        if payload.get("score") is not None:
            manager.proctor_score = payload["score"]
    else:
        try:
            if stop:
                proctor_service.stop()
            _merge_proctor_violations_into_manager()
        except Exception:
            pass

    evidence_dir = (os.environ.get("EVIDENCE_DIR") or "").strip()
    if evidence_dir:
        manager.evidence_path = evidence_dir
        proctor_service.evidence_path = evidence_dir
    elif getattr(proctor_service, "evidence_path", None):
        manager.evidence_path = proctor_service.evidence_path


from services.proctor_routes import proctor_bp, configure_proctor_blueprint

configure_proctor_blueprint(manager, proctor_service, database, _merge_proctor_violations_into_manager)
app.register_blueprint(proctor_bp)


current_problems = []
submitted_solutions = []
violations = []
interview_active = False
resume_uploaded = False
current_candidate_info = {}


def _resolve_stored_file(stored_path):
    """Return local path for reading a stored file (legacy path or S3 key)."""
    if not stored_path:
        return None
    if os.path.isfile(stored_path):
        return stored_path
    return resolve_local_path(stored_path)


def _request_session_id():
    sid = (
        request.headers.get("X-Session-ID")
        or request.args.get("session_id")
        or request.form.get("session_id")
    )
    if not sid and request.is_json:
        payload = request.get_json(silent=True) or {}
        sid = payload.get("session_id")
    return sid


def _persist_manager_session(wf_session=None, session_id=None):
    sid = session_id or (wf_session or {}).get("session_id") or _request_session_id()
    if sid:
        persist_manager(sid, manager)


def _ensure_manager_resume_loaded(user_id, wf_session=None):
    """Reload resume from Redis snapshot, parsed cache, or DB/disk."""
    sid = (wf_session or {}).get("session_id") or _request_session_id()
    if sid and restore_manager(sid, manager):
        if manager.resume_text and str(manager.resume_text).strip():
            log.info("[RESUME] Restored InterviewManager from Redis for session %s", sid)
            return True

    if manager.resume_text and str(manager.resume_text).strip():
        return True
    path = None
    if wf_session:
        ctx = wf_session.get("context") or {}
        path = ctx.get("resume_path")
    if user_id and not path:
        try:
            user_data = database.get_user_by_id(int(user_id))
            if user_data:
                path = user_data.get("resume_path")
                if user_data.get("name"):
                    manager.candidate_name = user_data["name"]
        except Exception as e:
            log.warning("[RESUME] user lookup failed: %s", e)
    if path and os.path.isfile(path):
        ok, msg = load_resume_with_cache(manager, path, user_id)
        manager.resume_path = path
        if ok:
            log.info("[RESUME] Re-loaded resume for user %s from %s", user_id, path)
            _persist_manager_session(wf_session, sid)
            return True
        log.warning("[RESUME] Re-load failed: %s", msg)
    elif path:
        local = _resolve_stored_file(path)
        if local and os.path.isfile(local):
            ok, msg = load_resume_with_cache(manager, local, user_id)
            manager.resume_path = path
            if ok:
                log.info("[RESUME] Re-loaded resume for user %s from storage %s", user_id, path)
                _persist_manager_session(wf_session, sid)
                return True
            log.warning("[RESUME] Re-load failed: %s", msg)
    return False


def _load_workflow_session(required_states=None):
    sid = _request_session_id()
    if not sid:
        return None, (
            jsonify({"status": "error", "message": "session_id is required"}),
            400,
        )
    sess = database.get_workflow_session(sid)
    if not sess:
        return None, (jsonify({"status": "error", "message": "Invalid session_id"}), 404)
    if required_states and sess.get("current_state") not in set(required_states):
        return None, (
            jsonify(
                {
                    "status": "error",
                    "message": f"Invalid workflow state '{sess.get('current_state')}'. Expected one of: {', '.join(required_states)}",
                    "current_state": sess.get("current_state"),
                }
            ),
            409,
        )
    return sess, None


def _reset_workflow_after_photo_change(user_id, session_id=None):
    """Profile photo changed — prior face match is invalid; require re-authentication."""
    sid = (session_id or _request_session_id() or "").strip()
    if not sid:
        return
    wf = database.get_workflow_session(sid)
    if not wf:
        return
    wf_uid = wf.get("user_id")
    if wf_uid is not None and int(wf_uid) != int(user_id):
        log.warning(
            "[AUTH] photo reset skipped: session user=%s != profile user=%s",
            wf_uid,
            user_id,
        )
        return
    st = wf.get("current_state")
    # Never invalidate an interview already in progress — avoids false "profile changed" kicks.
    if st == STATE_INTERVIEW_IN_PROGRESS:
        log.info(
            "[AUTH] Profile photo update ignored during active interview for session %s",
            sid[:16],
        )
        return
    if st == STATE_FACE_VERIFIED and can_transition(st, STATE_RESUME_UPLOADED):
        ctx = dict(wf.get("context") or {})
        ctx["face_verified"] = False
        ctx.pop("face_verified_at", None)
        database.update_workflow_session(sid, state=STATE_RESUME_UPLOADED, context=ctx)
        log.info("[AUTH] Workflow %s reset to RESUME_UPLOADED after profile photo change", sid[:16])


# Load default problems from code_engine
DEFAULT_PROBLEMS = []
try:
    from code_engine.problem_loader import load_problems
    DEFAULT_PROBLEMS = load_problems()
except Exception as e:
    print(f"Warning: Could not load code_engine problems: {e}")
    DEFAULT_PROBLEMS = [
        {
            "id": 1,
            "title": "Reverse a String",
            "description": "Write a function that reverses a string. The input string is given as an array of characters.",
            "difficulty": "Easy",
            "test_cases": [{"input": "hello", "output": "olleh"}]
        },
        {
            "id": 2,
            "title": "Palindrome Check",
            "description": "Determine if a given string is a palindrome (reads the same forwards and backwards).",
            "difficulty": "Easy",
            "test_cases": [{"input": "racecar", "output": "true"}]
        }
    ]

def send_otp_email(to_email, otp):
    """
    Sends a real email using Brevo API using .env credentials.
    Optional file sink when ENABLE_OTP_FILE=true (development only). Returns (success, message).
    """
    api_key = os.environ.get("BREVO_API_KEY")
    sender_email = os.environ.get("BREVO_SENDER_EMAIL")
    app_name = os.environ.get("BREVO_APP_NAME", "Interview.AI")
    otp_file = "latest_otp.txt"

    if is_otp_file_enabled():
        try:
            with open(otp_file, "w", encoding="utf-8") as f:
                f.write(
                    f"OTP: {otp}\nTo: {to_email}\nTime: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}"
                )
            log.info("OTP file written to %s (dev only)", otp_file)
        except OSError as e:
            log.warning("OTP file write failed: %s", e)
    if not api_key or "your_real_api_key" in (api_key or ""):
        log.info("EMAIL not sent: BREVO_API_KEY not configured")
        if (not is_production() or is_testing()) and not is_otp_file_enabled():
            log.debug("Dev OTP (no email provider): to=%s", to_email)
        if is_otp_file_enabled():
            return True, f"Code generated. Check {otp_file} for code."
        return (
            True,
            "Code generated. Email is not configured; contact the administrator or enable email in the server environment.",
        )

    # Send real email via Brevo
    print(f"\n[EMAIL] Attempting to send OTP via Brevo to: {to_email}")
    import requests as _req
    url = "https://api.brevo.com/v3/smtp/email"
    headers = {
        "accept": "application/json",
        "content-type": "application/json",
        "api-key": api_key
    }
    payload = {
        "sender": {"name": app_name, "email": sender_email},
        "to": [{"email": to_email}],
        "subject": f"{otp} is your verification code",
        "htmlContent": f"""
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 10px;">
                <div style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
                    <h1 style="color: white; margin: 0;">{app_name}</h1>
                </div>
                <div style="padding: 20px; text-align: center;">
                    <h2 style="color: #333;">Security Verification</h2>
                    <p style="color: #666; font-size: 16px;">Your verification code is:</p>
                    <div style="background: #f3f4f6; padding: 20px; border-radius: 8px; font-size: 32px; font-weight: bold; letter-spacing: 5px; color: #4f46e5; margin: 20px 0;">
                        {otp}
                    </div>
                    <p style="color: #999; font-size: 12px;">This code expires in 10 minutes.</p>
                </div>
                <hr style="border: 0; border-top: 1px solid #eee;">
                <div style="text-align: center; padding-top: 10px;">
                    <p style="color: #aaa; font-size: 10px;">If you didn't request this, please ignore this email.</p>
                    <p style="color: #aaa; font-size: 10px;">&copy; 2026 {app_name} Team</p>
                </div>
            </div>
        """
    }
    try:
        response = _req.post(url, json=payload, headers=headers, timeout=10)
        if response.status_code in [200, 201, 202]:
            print(f"[EMAIL] OTP sent successfully to {to_email}")
            return True, "Code sent to your email."
        else:
            print(f"[EMAIL] Brevo API Error ({response.status_code}): {response.text}")
            return False, "Email delivery failed. Check server console."
    except Exception as e:
        print(f"[EMAIL] Connection Error: {e}")
        return False, "Could not connect to email service."


def send_subscription_email(to_email, user_name, plan_name, credits):
    """
    Sends a subscription confirmation email using Brevo API.
    """
    api_key = os.environ.get("BREVO_API_KEY")
    sender_email = os.environ.get("BREVO_SENDER_EMAIL")
    app_name = os.environ.get("BREVO_APP_NAME", "Interview.AI")

    if not api_key or "your_real_api_key" in api_key:
        print(f"\n[INFO] SUBSCRIPTION EMAIL NOT SENT: BREVO_API_KEY not configured.")
        return False, "API key missing"

    print(f"\n[EMAIL] Sending subscription confirmation to: {to_email}")
    import requests as _req
    url = "https://api.brevo.com/v3/smtp/email"
    headers = {
        "accept": "application/json",
        "content-type": "application/json",
        "api-key": api_key
    }
    payload = {
        "sender": {"name": app_name, "email": sender_email},
        "to": [{"email": to_email}],
        "subject": f"Welcome to the {plan_name} Plan!",
        "htmlContent": f"""
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 10px;">
                <div style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%); padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
                    <h1 style="color: white; margin: 0;">Subscription Confirmed</h1>
                </div>
                <div style="padding: 20px; text-align: center;">
                    <h2 style="color: #333;">Welcome aboard, {user_name}!</h2>
                    <p style="color: #666; font-size: 16px;">You are now on the <strong>{plan_name}</strong> plan.</p>
                    <div style="background: #f3f4f6; padding: 20px; border-radius: 8px; font-size: 24px; font-weight: bold; color: #4f46e5; margin: 20px 0;">
                        {credits} Interview Credit(s) Added
                    </div>
                    <p style="color: #666; font-size: 16px;">Log in to start your interview.</p>
                </div>
            </div>
        """
    }
    try:
        response = _req.post(url, json=payload, headers=headers)
        if response.status_code in [200, 201, 202]:
            return True, "Email sent successfully"
        else:
            return False, response.text
    except Exception as e:
        return False, str(e)


def _plan_display_name(plan_id):
    names = {0: "Free Demo", 1: "Starter", 2: "ATS Pro", 3: "Proctor Elite", 4: "Ultimate Bundle"}
    try:
        return names.get(int(plan_id), "Interview")
    except (TypeError, ValueError):
        return "Interview"


def send_interview_report_email(to_email, user_name, plan_name, score, interview_id, pdf_base64, pdf_filename="Interview_Report.pdf"):
    """
    Sends the completed interview PDF via Brevo transactional email (attachment).
    """
    api_key = os.environ.get("BREVO_API_KEY")
    sender_email = os.environ.get("BREVO_SENDER_EMAIL")
    app_name = os.environ.get("BREVO_APP_NAME", "Interview.AI")

    if not api_key or "your_real_api_key" in api_key or not to_email:
        print(f"\n[INFO] REPORT EMAIL NOT SENT: BREVO_API_KEY missing or no recipient.")
        return False, "Email skipped"

    print(f"\n[EMAIL] Sending interview report to: {to_email}")
    import requests as _req
    url = "https://api.brevo.com/v3/smtp/email"
    headers = {
        "accept": "application/json",
        "content-type": "application/json",
        "api-key": api_key
    }
    safe_name = (user_name or "Candidate").replace("<", "").replace(">", "")
    payload = {
        "sender": {"name": app_name, "email": sender_email},
        "to": [{"email": to_email}],
        "subject": f"Your interview report — {plan_name} ({score}% overall)",
        "htmlContent": f"""
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 10px;">
                <div style="background: linear-gradient(135deg, #0f172a 0%, #334155 100%); padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
                    <h1 style="color: white; margin: 0;">{app_name}</h1>
                </div>
                <div style="padding: 24px;">
                    <p style="color: #333; font-size: 16px;">Hi {safe_name},</p>
                    <p style="color: #666; font-size: 15px;">Your session is complete. Your performance report was generated using your <strong>{plan_name}</strong> report layout.</p>
                    <p style="color: #666; font-size: 15px;"><strong>Overall score:</strong> {score}%</p>
                    <p style="color: #666; font-size: 14px;">Interview reference: <code>#{interview_id}</code></p>
                    <p style="color: #999; font-size: 13px;">The PDF is attached to this message. You can also download it anytime from your dashboard.</p>
                </div>
                <hr style="border: 0; border-top: 1px solid #eee;">
                <div style="text-align: center; padding-top: 10px;">
                    <p style="color: #aaa; font-size: 10px;">&copy; 2026 {app_name}</p>
                </div>
            </div>
        """,
        "attachment": [{"name": pdf_filename, "content": pdf_base64}],
    }
    try:
        response = _req.post(url, json=payload, headers=headers, timeout=60)
        if response.status_code in [200, 201, 202]:
            print(f"[EMAIL] Interview report sent to {to_email}")
            return True, "Report emailed"
        print(f"[EMAIL] Brevo report error ({response.status_code}): {response.text}")
        return False, response.text
    except Exception as e:
        print(f"[EMAIL] Report send failed: {e}")
        return False, str(e)


# --- AUTH ENDPOINTS ---

def _normalize_email(raw):
    if not raw or not isinstance(raw, str):
        return ""
    return raw.strip().lower()


@app.route('/api/auth/signup', methods=['POST'])
@limiter.limit("5/minute")
def signup():
    data = request.json
    name = data.get('name')
    email = _normalize_email(data.get('email'))
    phone = (data.get('phone') or "").strip()
    password = data.get('password')
    year = data.get('year')
    branch = data.get('branch')
    domain = data.get('domain')
    college_name = data.get('college_name') # New field
    photo = data.get('photo') # Live captured image
    
    # STRICT: Check for Photo presence
    if not all([name, email, phone, password, photo]):
        return jsonify({"status": "error", "message": "All fields including live photo are mandatory."}), 400
        
    user_id, error = database.create_user(name, email, phone, password, photo, year=year, college_name=college_name, branch=branch, domain=domain)
    if error:
        return jsonify({"status": "error", "message": error}), 400

    token = create_access_token(int(user_id), "user")
    return jsonify({"status": "success", "user_id": user_id, "name": name, "email": email, "token": token})

@app.route('/api/admin/signup', methods=['POST'])
def admin_signup():
    data = request.json
    name = data.get('name')
    email = data.get('email')
    phone = data.get('phone')
    password = data.get('password')
    photo = data.get('photo')
    
    if not all([name, email, phone, password, photo]):
        return jsonify({"status": "error", "message": "All fields including photo are required for admin registration."}), 400
        
    user_id, error = database.create_user(
        name=name, 
        email=email, 
        phone=phone, 
        password=password, 
        photo=photo, 
        role='admin'
    )
    
    if error:
        return jsonify({"status": "error", "message": error}), 400
        
    return jsonify({"status": "success", "user_id": user_id, "message": "Admin account created successfully"})

@app.route('/api/auth/login', methods=['POST'])
@limiter.limit("10/minute")
def login():
    try:
        data = request.json or {}
        identifier = (data.get('identifier') or "").strip()
        password = data.get('password')

        log.info("[LOGIN ATTEMPT] Identifier=%s", identifier[:64])

        if not identifier or not password:
            return jsonify({"status": "error", "message": "Email and password are required."}), 400

        if not database.find_user_by_identifier(identifier):
            log.info("[LOGIN FAILED] Account not found for %s", identifier[:64])
            return jsonify({
                "status": "error",
                "message": "No account found with this email. Please sign up first.",
            }), 401

        user = database.authenticate_user(identifier, password)
        if user:
            log.info("[LOGIN SUCCESS] User id=%s email=%s", user.get("id"), user.get("email"))
            token = create_access_token(user["id"], user.get("role", "user"))
            return jsonify({"status": "success", "user": user, "token": token})

        log.info("[LOGIN FAILED] Wrong password for %s", identifier[:64])
        return jsonify({
            "status": "error",
            "message": "Incorrect password. Use Forgot Password to reset it.",
        }), 401
    except Exception as e:
        log.exception("login")
        return jsonify({"status": "error", "message": "Login temporarily unavailable. Please try again."}), 500


@app.route('/api/auth/session-bootstrap', methods=['POST'])
@limiter.limit("30/minute")
def session_bootstrap():
    """
    Issue a fresh JWT when the browser has user_session but lost auth_token
    (common after refresh or older builds). Requires matching user_id + email.
    """
    data = request.json or {}
    try:
        uid = int(data.get("user_id"))
    except (TypeError, ValueError):
        return jsonify({"status": "error", "message": "Session expired. Please log in again."}), 401
    email = (data.get("email") or "").strip().lower()
    if not email:
        return jsonify({"status": "error", "message": "Session expired. Please log in again."}), 401
    acc = database.get_user_by_id(uid)
    if not acc:
        return jsonify({"status": "error", "message": "Session expired. Please log in again."}), 401
    if (acc.get("email") or "").strip().lower() != email:
        return jsonify({"status": "error", "message": "Session expired. Please log in again."}), 401
    token = create_access_token(uid, acc.get("role", "user"))
    return jsonify({"status": "success", "token": token})


def _resolve_upload_user_id(form_user_id, form_email):
    """JWT user wins; otherwise accept form user_id when email matches the account."""
    if getattr(g, "user_id", None):
        if form_user_id and str(form_user_id).strip() not in ("", "undefined", "null"):
            try:
                if int(form_user_id) != int(g.user_id):
                    return None, (
                        jsonify({"status": "error", "message": "Forbidden: user_id mismatch"}),
                        403,
                    )
            except (TypeError, ValueError):
                return None, (jsonify({"status": "error", "message": "Invalid user_id"}), 400)
        return int(g.user_id), None

    if not form_user_id or str(form_user_id).strip() in ("", "undefined", "null"):
        return None, (
            jsonify({"status": "error", "message": "Session expired. Please log in again."}),
            401,
        )
    try:
        uid = int(form_user_id)
    except (TypeError, ValueError):
        return None, (jsonify({"status": "error", "message": "Invalid user_id"}), 400)

    acc = database.get_user_by_id(uid)
    if not acc:
        return None, (
            jsonify({"status": "error", "message": "Session expired. Please log in again."}),
            401,
        )
    fe = (form_email or "").strip().lower()
    ae = (acc.get("email") or "").strip().lower()
    if fe and ae and fe != ae:
        return None, (
            jsonify({"status": "error", "message": "Session expired. Please log in again."}),
            401,
        )
    return uid, None

# RAZORPAY CONFIG (no placeholder defaults — use real keys + PAYMENT_TEST_MODE=false in production)
RAZORPAY_KEY_ID = (os.environ.get("RAZORPAY_KEY_ID") or "").strip()
RAZORPAY_KEY_SECRET = (os.environ.get("RAZORPAY_KEY_SECRET") or "").strip()
rzp_client = None
if razorpay_env_keys_valid():
    try:
        rzp_client = razorpay.Client(auth=(RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET))
    except Exception as e:
        log.warning("Razorpay client init failed: %s", e)

@app.route('/api/payment/create-order', methods=['POST'])
@require_auth
def create_payment_order():
    """Generates a Razorpay Order ID for a specified plan."""
    data = request.json
    user_id = data.get('user_id')
    ok, err = assert_user_id(user_id)
    if not ok:
        return err
    user_id = g.user_id
    plan_name = data.get('plan_name')
    amount = float(data.get('amount', 0))

    is_test_mode = get_payment_test_mode() and not is_production()

    if is_test_mode and not rzp_client:
        log.info("PAYMENT SIMULATOR: mock order for %s (%.2f)", plan_name, amount)
        return jsonify({
            "status": "success",
            "simulated": True,
            "order_id": f"simulated_order_{int(time.time())}",
            "amount": int(amount * 100),
            "key_id": "rzp_test_simulated_key"
        })

    if not rzp_client:
        return jsonify({"status": "error", "message": "Razorpay not configured on server."}), 503

    if not user_id or amount <= 0:
        return jsonify({"status": "error", "message": "Invalid request parameters."}), 400

    try:
        # Amount must be in paise (₹1 = 100 paise)
        order_data = {
            "amount": int(amount * 100),
            "currency": "INR",
            "receipt": f"receipt_user_{user_id}_{int(time.time())}",
            "payment_capture": 1
        }
        order = rzp_client.order.create(data=order_data)
        
        # Log to DB
        database.create_order_log(user_id, order['id'], amount)
        
        return jsonify({
            "status": "success",
            "order_id": order['id'],
            "amount": order['amount'],
            "key_id": RAZORPAY_KEY_ID
        })
    except Exception as e:
        log.exception("Razorpay order error")
        return (
            jsonify(
                {
                    "status": "error",
                    "message": public_error_message(e, "Order creation failed"),
                }
            ),
            500,
        )

@app.route('/api/payment/verify', methods=['POST'])
@require_auth
def verify_payment():
    """Verifies Razorpay signature and updates user credits."""
    data = request.json
    user_id = data.get('user_id')
    ok, err = assert_user_id(user_id)
    if not ok:
        return err
    user_id = g.user_id
    plan_id = data.get('plan_id')
    razorpay_order_id = data.get('razorpay_order_id')
    razorpay_payment_id = data.get('razorpay_payment_id')
    razorpay_signature = data.get('razorpay_signature')

    is_test_mode = get_payment_test_mode() and not is_production()
    order_id = razorpay_order_id

    if is_test_mode and order_id and order_id.startswith('simulated_'):
        plan_credits = {"1": 5, "2": 15, "3": 25, "4": 40}
        credits_to_add = plan_credits.get(str(plan_id), 5)
        database.finalize_order(user_id, order_id or "sim_order", "sim_pay", credits_to_add, plan_id)
        updated_user = database.get_user_by_id(int(user_id))
        plan_names = {"1": "Starter", "2": "ATS Pro", "3": "Proctor Elite", "4": "Ultimate Bundle"}
        plan_name = plan_names.get(str(plan_id), "Premium")
        if updated_user and updated_user.get('email'):
            send_subscription_email(updated_user['email'], updated_user.get('name', 'User'), plan_name, credits_to_add)
        return jsonify({
            "status": "success",
            "message": "Simulated payment verified and credits added.",
            "user": updated_user
        })

    if not all([user_id, razorpay_order_id, razorpay_payment_id, razorpay_signature]):
        return jsonify({"status": "error", "message": "Missing verification details."}), 400

    if not rzp_client:
        return jsonify({"status": "error", "message": "Razorpay not configured on server."}), 503

    try:
        params_dict = {
            'razorpay_order_id': razorpay_order_id,
            'razorpay_payment_id': razorpay_payment_id,
            'razorpay_signature': razorpay_signature
        }
        rzp_client.utility.verify_payment_signature(params_dict)
        # Determine credits based on plan_id
        plan_credits = {"1": 5, "2": 15, "3": 25, "4": 40}
        credits_to_add = plan_credits.get(str(plan_id), 5)
        
        # Update User in DB
        database.finalize_order(user_id, razorpay_order_id, razorpay_payment_id, credits_to_add, plan_id)
        
        # Fetch updated user to sync frontend context immediately
        updated_user = database.get_user_by_id(int(user_id))
        
        # Send subscription confirmation email
        plan_names = {"1": "Starter", "2": "ATS Pro", "3": "Proctor Elite", "4": "Ultimate Bundle"}
        plan_name = plan_names.get(str(plan_id), "Premium")
        if updated_user and updated_user.get('email'):
            send_subscription_email(updated_user['email'], updated_user.get('name', 'User'), plan_name, credits_to_add)
        
        return jsonify({
            "status": "success", 
            "message": "Payment verified. Credits added.",
            "user": updated_user
        })
    except Exception as e:
        print(f"Payment Verification Failed: {e}")
        return jsonify({"status": "error", "message": "Invalid payment signature."}), 400

@app.route('/api/admin/login', methods=['POST'])
@limiter.limit("10/minute")
def admin_login():
    data = request.json
    identifier = data.get('identifier')
    password = data.get('password')
    
    user = database.authenticate_user(identifier, password)
    if user:
        if user.get('role') == 'admin':
            email = user.get('email')
            otp = str(random.randint(100000, 999999))
            otp_store.set_otp(email, otp, user=user)
            
            sent, msg = send_otp_email(email, otp)
            
            return jsonify({
                "status": "requires_otp", 
                "email": email, 
                "message": "Security verification required. " + msg
            })
        else:
            return jsonify({"status": "error", "message": "Access denied: Unauthorized role"}), 403
            
    return jsonify({"status": "error", "message": "Invalid credentials"}), 401

@app.route('/api/admin/verify_otp', methods=['POST'])
@limiter.limit("10/minute")
def verify_admin_otp():
    data = request.get_json(silent=True) or {}
    email = data.get('email')
    otp = data.get('otp')
    
    if not email or not otp:
        return jsonify({"status": "error", "message": "Email and OTP are required"}), 400
        
    stored = otp_store.get_otp(email)
    if not stored or "user" not in stored:
        return jsonify({"status": "error", "message": "No login session found"}), 400
        
    if time.time() > stored['expires']:
        return jsonify({"status": "error", "message": "OTP expired. Please login again."}), 400
        
    if stored['code'] != otp:
        return jsonify({"status": "error", "message": "Invalid verification code"}), 400
        
    user = stored['user']
    otp_store.delete_otp(email)
    token = create_access_token(user["id"], "admin")
    
    return jsonify({"status": "success", "user": user, "token": token})


def _workflow_session_candidate_name(wf_ctx) -> str:
    """Name typed at resume upload — stored as ``name`` or ``candidate_name`` in workflow context."""
    ctx = wf_ctx or {}
    for key in ("candidate_name", "name"):
        val = ctx.get(key)
        if val and str(val).strip():
            return str(val).strip()
    return ""


def _session_name_matches_registered_profile(registered_name, session_candidate_name):
    """
    Ensure the name typed at resume upload aligns with the signed-in account name,
    so interviews cannot proceed under another person's resume label.
    """
    from name_match import names_partially_match

    if not session_candidate_name or not str(session_candidate_name).strip():
        return False, "Enter your name on the interview setup form (must match your account profile)."
    if not registered_name or not str(registered_name).strip():
        return True, None
    if names_partially_match(str(registered_name), str(session_candidate_name)):
        return True, None
    return (
        False,
        "Your account name does not closely match the name on this interview resume. "
        "Use the same person’s name (first name or main parts are enough) or re-upload your resume.",
    )


def _verify_name_on_resume_pdf(candidate_name: str, user_id=None, wf_session=None, profile_name=None):
    """Ensure typed/profile name partially matches the uploaded resume PDF."""
    from name_match import name_appears_in_resume_text, normalize_name, profile_name_matches_resume

    name_clean = (candidate_name or "").strip()
    typ = normalize_name(name_clean)
    if not typ or typ in ("unknown", "n/a", "na", "none"):
        return False, "Enter your full name as it appears on your resume PDF."

    _ensure_manager_resume_loaded(user_id, wf_session)
    resume_text = (getattr(manager, "resume_text", None) or "").strip()
    if not resume_text:
        return False, (
            "Could not read text from your resume PDF. "
            "Upload a text-based PDF (not a scanned image) with your name visible at the top."
        )
    if name_appears_in_resume_text(name_clean, resume_text):
        return True, None
    prof = (profile_name or "").strip()
    if prof and profile_name_matches_resume(prof, resume_text):
        return True, None
    return (
        False,
        f"The name \"{name_clean}\" does not match the name on your resume PDF. "
        "Use the same name as your profile (first + last or main parts are enough).",
    )


def _upload_form_name_matches_account_profile(registered_name: str, typed_name: str):
    """
    Full Name on the interview form must align with the signed-in user's profile name
    (same person — prevents uploading someone else's resume under a different label).
    """
    from name_match import names_partially_match, normalize_name

    typ = normalize_name(typed_name)
    if not typ or typ in ("unknown", "n/a", "na", "none"):
        return False, "Enter your name as on your account profile (first + last is enough)."
    if not (registered_name or "").strip():
        return True, None
    if names_partially_match(registered_name, typed_name):
        return True, None
    return (
        False,
        f"The name you entered should match your account profile ({registered_name.strip()}) — "
        "first name or main name parts are enough. Update Account Settings or type a closer match.",
    )


def _safe_remove_file_under_upload_root(path, upload_root):
    """Delete a file only if its real path is inside upload_root (avoids path traversal)."""
    if not path or not upload_root:
        return
    try:
        root_abs = os.path.realpath(os.path.abspath(upload_root))
        file_abs = os.path.realpath(os.path.abspath(path))
        if file_abs == root_abs or not file_abs.startswith(root_abs + os.sep):
            return
        if os.path.isfile(file_abs):
            os.remove(file_abs)
            log.info("Removed previous upload file: %s", file_abs)
    except OSError as e:
        log.debug("safe_remove_file_under_upload_root: %s", e)


@app.route('/api/auth/invalidate_face_verification', methods=['POST'])
def invalidate_face_verification():
    """Force re-authentication (e.g. user returned to verification with a stale FACE_VERIFIED session)."""
    data = request.json or {}
    sid = (data.get("session_id") or _request_session_id() or "").strip()
    if not sid:
        return jsonify({"status": "error", "message": "session_id is required"}), 400
    wf = database.get_workflow_session(sid)
    if not wf:
        return jsonify({"status": "error", "message": "Invalid session_id"}), 404
    uid = wf.get("user_id")
    if uid is not None:
        _reset_workflow_after_photo_change(int(uid), sid)
    wf = database.get_workflow_session(sid)
    return jsonify(
        {
            "status": "success",
            "message": "Face verification cleared — authenticate again.",
            "current_state": (wf or {}).get("current_state", STATE_RESUME_UPLOADED),
        }
    )


@app.route('/api/auth/verify_face', methods=['POST'])
def verify_face():
    data = request.json or {}
    user_id = data.get('user_id')
    live_images = data.get('images')
    live_image = data.get('image')
    if live_images is None and live_image:
        live_images = [live_image]
    try:
        user_id_int = int(user_id) if user_id is not None else None
    except (TypeError, ValueError):
        user_id_int = None
    wf_session, wf_err = _load_workflow_session(
        required_states=[STATE_RESUME_UPLOADED, STATE_FACE_VERIFIED]
    )
    if wf_err:
        return wf_err
    
    if not user_id_int or not live_images or not isinstance(live_images, list) or not live_images:
         return jsonify({"status": "error", "message": "Missing ID or Image"}), 400
         
    stored_photo = database.get_user_photo(user_id_int)
    if not stored_photo:
         print(f"🚨 CRITICAL: No profile photo found for {user_id_int}. Blocking verification.")
         return jsonify({
             "status": "error",
             "code": "NO_PROFILE_PHOTO",
             "message": "Identity Error: No registered profile photo found. Upload a clear front-facing photo below, then authenticate again.",
             "allow_profile_reupload": True,
         }), 403
    
    import base64, numpy as np, cv2
    try:
        def _decode_b64_frame(b64_img):
            raw = b64_img
            if "," in raw:
                raw = raw.split(",")[1]
            img_bytes = base64.b64decode(raw)
            nparr = np.frombuffer(img_bytes, np.uint8)
            return cv2.imdecode(nparr, cv2.IMREAD_COLOR)

        live_frames = []
        for idx, img_b64 in enumerate(live_images):
            frame = _decode_b64_frame(img_b64)
            if frame is None:
                return jsonify({
                    "status": "error",
                    "code": "BAD_LIVE_IMAGE",
                    "message": f"Failed to decode camera capture {idx + 1}. Please try again.",
                    "allow_profile_reupload": False,
                }), 400
            live_frames.append(frame)

        min_captures = int(os.environ.get("FACE_VERIFY_MIN_CAPTURES", "2"))
        if len(live_frames) < min_captures:
            return jsonify({
                "status": "error",
                "code": "BAD_LIVE_IMAGE",
                "message": f"At least {min_captures} camera captures are required for authentication.",
                "allow_profile_reupload": False,
            }), 400

        # Decode Profile Image
        if "," in stored_photo: p_data = stored_photo.split(",")[1]
        else: p_data = stored_photo
        p_bytes = base64.b64decode(p_data)
        p_nparr = np.frombuffer(p_bytes, np.uint8)
        p_frame = cv2.imdecode(p_nparr, cv2.IMREAD_COLOR)
        
        if p_frame is None:
             print("Error: verify_face: Failed to decode stored profile photo.")
             return jsonify({
                 "status": "error",
                 "code": "BAD_PROFILE_IMAGE",
                 "message": "Corrupt profile photo. Please upload a new front-facing photo below.",
                 "allow_profile_reupload": True,
             }), 400

        # 0. Name consistency: account holder vs resume session name (global manager may carry prior session)
        user_row = database.get_user_by_id(user_id_int)
        reg_name = (user_row or {}).get("name")
        wf_ctx = wf_session.get("context") or {}
        session_name = _workflow_session_candidate_name(wf_ctx)
        if not session_name:
            session_name = (reg_name or "").strip()
        if not session_name:
            session_name = (
                getattr(manager, "candidate_name", None)
                or current_candidate_info.get("name")
                or ""
            ).strip()
        name_ok, name_msg = _session_name_matches_registered_profile(reg_name, session_name)
        if not name_ok:
            log.warning(
                "[AUTH] Name mismatch for user %s: registered=%r session=%r",
                user_id_int,
                reg_name,
                session_name,
            )
            return jsonify({
                "status": "error",
                "code": "NAME_MISMATCH",
                "message": name_msg,
                "allow_profile_reupload": False,
            }), 403

        resume_ok, resume_msg = _verify_name_on_resume_pdf(
            session_name,
            user_id=user_id_int,
            wf_session=wf_session,
            profile_name=reg_name,
        )
        if not resume_ok:
            log.warning("[AUTH] Resume name mismatch for user %s: %r", user_id_int, session_name)
            return jsonify({
                "status": "error",
                "code": "RESUME_NAME_MISMATCH",
                "message": resume_msg,
                "allow_profile_reupload": False,
            }), 403

        # 1. Majority of captures must match profile (eyes + face, lighting tolerant)
        import identity_compare
        import threading

        profile_enc, _profile_enc_code = identity_compare.encode_profile_face(p_frame)

        min_passes = max(1, (len(live_frames) + 1) // 2)
        passed_frames = []
        last_fail = None

        for cap_idx, frame in enumerate(live_frames):
            log.info("[AUTH] Comparing capture %s/%s to profile", cap_idx + 1, len(live_frames))
            matched, fb, fc_i, ee_i, comb_i, code_i = identity_compare.compare_histogram_identity(
                p_frame, frame, mode="verify", profile_enc=profile_enc
            )
            enc_i = None
            if identity_compare._face_recognition_available() and profile_enc is not None:
                enc_i, _ = identity_compare._face_encoding_distance(
                    p_frame, frame, profile_enc=profile_enc
                )
            log.info(
                "[AUTH] Capture %s scores face=%s eye=%s combined=%s enc=%s code=%s matched=%s",
                cap_idx + 1,
                f"{fc_i:.3f}" if fc_i is not None else "n/a",
                f"{ee_i:.3f}" if ee_i is not None else "n/a",
                f"{comb_i:.3f}" if comb_i is not None else "n/a",
                f"{enc_i:.3f}" if enc_i is not None else "n/a",
                code_i,
                matched,
            )
            if matched:
                comb_score = float(comb_i) if comb_i is not None else float(fc_i or 0.0)
                passed_frames.append((frame, fc_i, ee_i, comb_i, enc_i, comb_score))
                if len(passed_frames) >= min_passes:
                    break
            else:
                last_fail = (fb, fc_i, ee_i, comb_i, enc_i, code_i, cap_idx + 1)

        if len(passed_frames) < min_passes:
            fb, fc, ee, combined, enc_dist, match_code, cap_idx = last_fail or (
                "Identity not matched.", 0.0, None, None, None, "FACE_MISMATCH", 1
            )
            log.warning(
                "[AUTH] Identity verification failed for user %s: %s passes of %s required",
                user_id_int,
                len(passed_frames),
                min_passes,
            )
            allow_reupload = match_code in ("FACE_MISMATCH", "NO_FACE_PROFILE")
            return jsonify({
                "status": "error",
                "code": match_code,
                "message": (
                    f"Identity not confirmed ({len(passed_frames)}/{len(live_frames)} captures matched): {fb} "
                    "The same person as your profile photo must face the camera with eyes visible."
                ),
                "allow_profile_reupload": allow_reupload,
                "detail": fb,
                "scores": {
                    "face": round(fc, 4) if fc is not None else None,
                    "eye": round(ee, 4) if ee is not None else None,
                    "combined": round(combined, 4) if combined is not None else None,
                    "encoding_distance": round(enc_dist, 4) if enc_dist is not None else None,
                    "capture_index": cap_idx,
                    "captures_required": len(live_frames),
                    "captures_passed": len(passed_frames),
                },
            }), 403

        passed_frames.sort(key=lambda x: x[5], reverse=True)
        frame, fc, ee, combined, enc_dist, _ = passed_frames[0]
        proctor_service.set_reference_profile(frame)
        manager.profile_identity_bgr = frame.copy()
        manager.session_id = wf_session["session_id"]
        proctor_service.session_id = wf_session["session_id"]
        log.info("[AUTH] Identity baseline established for user %s", user_id_int)

        def _persist_evidence():
            try:
                proctor_service.save_evidence(frame, "Identity Verified")
                id_paths = proctor_service.save_identity_pair_evidence(p_frame, frame)
                manager.identity_evidence_paths = {
                    k: v for k, v in (id_paths or {}).items() if v and os.path.isfile(v)
                }
            except Exception as ev_err:
                log.warning("[AUTH] Evidence save failed: %s", ev_err)

        threading.Thread(target=_persist_evidence, daemon=True).start()

        # High confidence success — all captures matched
        log.info("[AUTH] Identity verified for user %s (%s captures)", user_id_int, len(live_frames))
        if can_transition(wf_session.get("current_state"), STATE_FACE_VERIFIED):
            wf_ctx["face_verified"] = True
            wf_ctx["face_verified_at"] = datetime.now().isoformat()
            database.update_workflow_session(
                wf_session["session_id"], state=STATE_FACE_VERIFIED, context=wf_ctx
            )

        conf = float(combined) if combined is not None else float(fc or 0.0)
        return jsonify(
            {
                "status": "success",
                "message": "Identity Verified",
                "code": "MATCH",
                "confidence": round(min(0.999, max(0.5, conf)), 4),
                "session_id": wf_session["session_id"],
                "current_state": STATE_FACE_VERIFIED,
                "captures_verified": len(live_frames),
                "should_terminate": proctor_service.should_terminate,
                "termination_reason": proctor_service.termination_reason,
            }
        )
    except Exception as e:
        import traceback
        traceback_str = traceback.format_exc()
        print(f"Face Verify Error: {e}")
        print(traceback_str)
        
        # Log to file
        with open("debug_error.log", "a") as f:
            f.write(f"\n[{datetime.now()}] Verify Face Error: {e}\n{traceback_str}\n")
            
        return jsonify({"status": "error", "message": f"Image processing failed: {str(e)}", "should_terminate": proctor_service.should_terminate}), 500



@app.route('/api/auth/forgot-password', methods=['POST'])
@limiter.limit("5/minute")
def forgot_password():
    # CORS is handled globally
    
    log.info(
        "[FORGOT PASSWORD] Request payload: %s",
        json.dumps(request.get_json(silent=True) or {}, ensure_ascii=True),
    )
    data = request.get_json(silent=True) or {}
    email = _normalize_email(data.get('email'))
    
    if not email:
        return jsonify({"status": "error", "message": "Email required"}), 400
        
    user = database.get_user_by_email(email)
    if not user:
         return jsonify({
             "status": "error",
             "message": "No account found with this email. Please sign up first.",
         }), 404
         
    # Generate OTP
    otp = str(random.randint(100000, 999999))
    otp_store.set_otp(email, otp)
    
    # Attempt to send real email
    sent_successfully, msg = send_otp_email(email, otp)
    
    if sent_successfully:
        return jsonify({"status": "success", "message": "OTP sent to your email address."})
    else:
        # If it failed due to missing config, we still 'succeed' in the demo but warn in console
        return jsonify({
            "status": "success", 
            "message": "OTP generated. (Internal: Real mail requires SMTP setup, check console for code)",
            "warning": msg
        })

@app.route('/api/auth/resend-otp', methods=['POST'])
@limiter.limit("5/minute")
def resend_otp():
    """Generic endpoint to resend OTP for both Admin and Password Recovery."""
    log.info(
        "[RESEND OTP] Request payload: %s",
        json.dumps(request.get_json(silent=True) or {}, ensure_ascii=True),
    )
    data = request.json
    email = _normalize_email(data.get('email'))
    
    if not email:
        return jsonify({"status": "error", "message": "Email address is required to resend code."}), 400
        
    # Generate new OTP (Standard 6-digit)
    otp = str(random.randint(100000, 999999))
    stored = otp_store.get_otp(email)
    if stored:
        otp_store.update_otp(email, code=otp, expires=time.time() + 600)
    else:
        otp_store.set_otp(email, otp)
        
    # Attempt to send real email
    sent_successfully, msg = send_otp_email(email, otp)
    
    if sent_successfully:
        return jsonify({"status": "success", "message": "A new verification code has been dispatched."})
    else:
        return jsonify({
            "status": "success", 
            "message": "New code generated. Check local console/txt log.",
            "warning": msg
        })


@app.route('/api/auth/verify-otp', methods=['POST'])
@limiter.limit("10/minute")
def verify_otp():
    data = request.get_json(silent=True) or {}
    email = _normalize_email(data.get('email'))
    otp = (data.get('otp') or "").strip()
    
    if not email or not otp:
         return jsonify({"status": "error", "message": "Missing fields"}), 400
         
    stored = otp_store.get_otp(email)
    if not stored:
         return jsonify({"status": "error", "message": "No OTP request found"}), 400
         
    if time.time() > stored['expires']:
         return jsonify({"status": "error", "message": "OTP expired"}), 400
         
    if stored['code'] != otp:
         return jsonify({"status": "error", "message": "Invalid OTP"}), 400

    import secrets
    reset_token = secrets.token_urlsafe(32)
    otp_store.set_reset_token(email, reset_token)
    otp_store.delete_otp(email)
         
    return jsonify({"status": "success", "message": "OTP verified", "reset_token": reset_token})

@app.route('/api/user/<int:user_id>', methods=['GET'])
def get_user_profile(user_id):
    user_data = database.get_user_by_id(user_id)
    if user_data:
        return jsonify({"status": "success", "user": user_data})
    return jsonify({"status": "error", "message": "User not found"}), 404

@app.route('/api/init_session', methods=['POST'])
@require_auth
def init_session():
    """Initializes the manager with a pre-existing resume from the DB."""
    data = request.json
    user_id = data.get('user_id')
    ok, err = assert_user_id(user_id)
    if not ok:
        return err
    user_id = g.user_id
    topic = data.get('topic')
    mode = data.get('mode') # New: practice or interview
    is_practice = mode == 'practice'
    practice_section = data.get('practice_section') # New: For focused drills
    
    if not user_id: return jsonify({"status": "error", "message": "Missing user_id"}), 400
    
    manager.is_practice = is_practice
    # --- CREDIT GATING ---
    if not is_practice:
        if not database.has_interview_credits(int(user_id)):
             return jsonify({"status": "error", "message": "No interview credits remaining. Please upgrade your plan."}), 402
    
    # Get user plan from DB
    user_info = database.get_user_by_id(user_id)
    plan_id = user_info.get('plan_id', 0) if user_info else 0
    
    if topic:
        manager.set_module_topic(topic)
        print(f" 🎯 [MODULE] Express Initiation for: {topic}")
    else:
        manager.set_module_topic(None)

    # Initialize flow with plan and optional practice section
    manager.update_flow_for_plan(plan_id, practice_section=practice_section)
    
    user_data = database.get_user_by_id(int(user_id))
    if not user_data or not user_data.get('resume_path'):
        return jsonify({"status": "error", "message": "No stored resume found"}), 404
        
    filepath = user_data['resume_path']
    if not os.path.exists(filepath):
        return jsonify({"status": "error", "message": "Resume file not found on server"}), 404
        
    # Process with Manager
    success, msg = load_resume_with_cache(manager, filepath, user_id)
    manager.resume_path = filepath
    manager.candidate_name = user_data['name']
    manager.update_flow_for_plan(user_data.get('plan_id', 1))
    
    # NEW: Create a database record for this session
    session_db_id = database.start_interview_session(user_id, topic)
    manager.session_db_id = session_db_id
    
    # Reset proctoring
    proctor_service.should_terminate = False
    proctor_service.violations = []
    manager.history = []
    manager.current_step = 0
    manager.credit_consumed = False
    
    if success:
        wf_context = {
            "user_id": int(user_id),
            "topic": topic,
            "mode": mode,
            "practice_section": practice_section,
            "candidate_name": user_data.get("name"),
            "resume_path": filepath,
            "interview_db_id": session_db_id,
        }
        wf_session_id = database.create_workflow_session(
            user_id=int(user_id),
            state=STATE_RESUME_UPLOADED,
            context=wf_context,
        )
        _persist_manager_session(session_id=wf_session_id)
        return jsonify(
            {
                "status": "success",
                "message": "Session initialized from profile",
                "session_id": wf_session_id,
                "current_state": STATE_RESUME_UPLOADED,
            }
        )
    return jsonify({"status": "error", "message": msg}), 500

@app.route('/api/auth/reset-password', methods=['POST'])
@limiter.limit("5/minute")
def reset_password():
    data = request.get_json(silent=True) or {}
    email = _normalize_email(data.get('email'))
    new_password = data.get('new_password')
    reset_token = data.get('reset_token')
    
    if not email or not new_password or not reset_token:
        return jsonify({"status": "error", "message": "Email, new password, and reset token are required"}), 400

    if not otp_store.consume_reset_token(email, reset_token):
        return jsonify({"status": "error", "message": "Invalid or expired reset token. Verify OTP again."}), 403
        
    success = database.update_password(email, new_password)
    if success:
         return jsonify({"status": "success", "message": "Password updated successfully"})
    else:
         return jsonify({"status": "error", "message": "Email not found"}), 404

@app.route('/api/user/profile/update', methods=['POST'])
def update_profile():
    try:
        data = request.json
        user_id = data.get('id')
        name = data.get('name')
        email = data.get('email')
        phone = data.get('phone')
        college_name = data.get('college_name')
        photo = data.get('photo') # Base64
        resume_base64 = data.get('resume') # Base64 PDF
        
        year = data.get('year')
        
        if not user_id or not name or not email:
            return jsonify({"status": "error", "message": "Required fields: name, email"}), 400

        upload_root = app.config["UPLOAD_FOLDER"]
        old_resume_path = None
        try:
            uid_key = int(user_id)
            row = database.get_user_row_by_id(uid_key)
            if row:
                old_resume_path = dict(row).get("resume_path")
        except (TypeError, ValueError):
            pass

        resume_path = None
        if resume_base64:
            try:
                import base64
                if "," in resume_base64:
                    resume_base64 = resume_base64.split(",")[1]
                resume_bytes = base64.b64decode(resume_base64)

                filename = secure_filename(f"resume_{user_id}_{int(time.time())}.pdf")
                resume_path = os.path.join(upload_root, filename)

                with open(resume_path, "wb") as f:
                    f.write(resume_bytes)
            except Exception as e:
                print(f"Resume Save Error: {e}")
                return jsonify({"status": "error", "message": f"Failed to save resume: {e}"}), 500

        register_no = data.get('register_no')
        branch = data.get('branch')
        domain = data.get('domain')

        success, error = database.update_user_profile(user_id, name, email, phone, college_name, year, photo, resume_path, register_no, branch, domain)
        if not success:
            if resume_path and os.path.isfile(resume_path):
                _safe_remove_file_under_upload_root(resume_path, upload_root)
            return jsonify({"status": "error", "message": error}), 400

        if resume_path and old_resume_path and str(old_resume_path) != str(resume_path):
            _safe_remove_file_under_upload_root(old_resume_path, upload_root)

        if photo:
            log.info("[profile] user %s profile photo payload replaced in database", user_id)
            session_id = data.get("session_id")
            try:
                _reset_workflow_after_photo_change(int(user_id), session_id)
            except (TypeError, ValueError):
                pass

        updated_user = database.get_user_by_id(user_id)
        if not updated_user:
            return jsonify({"status": "error", "message": "User not found after update"}), 404
        return jsonify({"status": "success", "user": updated_user})
    except Exception as e:
        print(f"Profile Update Critical Error: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500


@app.route("/api/user/profile/photo", methods=["POST"])
def update_profile_photo_only():
    """Update signed-in user's profile picture (for re-verify after face mismatch)."""
    try:
        data = request.json or {}
        user_id = data.get("user_id") or data.get("id")
        photo = data.get("photo")
        session_id = data.get("session_id")
        if not user_id or not photo:
            return jsonify({"status": "error", "message": "user_id and photo are required"}), 400
        try:
            uid = int(user_id)
        except (TypeError, ValueError):
            return jsonify({"status": "error", "message": "Invalid user_id"}), 400
        if not isinstance(photo, str) or len(photo) < 50:
            return jsonify({"status": "error", "message": "Invalid photo payload"}), 400
        ok = database.update_user_photo(uid, photo.strip())
        if not ok:
            return jsonify({"status": "error", "message": "Could not update photo"}), 400
        log.info("[profile] user %s profile photo replaced via /api/user/profile/photo", uid)
        # New profile image invalidates prior face match — must re-authenticate before interview APIs.
        if session_id and isinstance(session_id, str):
            _reset_workflow_after_photo_change(uid, session_id.strip())
        updated = database.get_user_by_id(uid)
        if not updated:
            return jsonify({"status": "error", "message": "User not found"}), 404
        return jsonify({"status": "success", "user": updated})
    except Exception as e:
        log.exception("update_profile_photo_only")
        return jsonify({"status": "error", "message": str(e)}), 500


@app.route('/api/user/delete', methods=['POST'])
def delete_own_account():
    try:
        data = request.json
        user_id = data.get('id')
        if not user_id:
            return jsonify({"status": "error", "message": "User ID required"}), 400
        
        success = database.delete_user(user_id)
        if success:
            return jsonify({"status": "success", "message": "Account deleted"})
        else:
            return jsonify({"status": "error", "message": "Failed to delete account"}), 500
    except Exception as e:
        print(f"Self-delete Error: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500

@app.route('/api/user/dashboard/<int:user_id>', methods=['GET'])
def get_dashboard(user_id):
    print(f"[DASHBOARD] Request for User ID: {user_id}")
    interviews = database.get_user_interviews(user_id)
    # Always return fresh user data so the frontend reflects the latest plan_id / credits
    user_data = database.get_user_by_id(user_id)
    return jsonify({"status": "success", "interviews": interviews, "user": user_data})



@app.route('/api/interview/save', methods=['POST'])
def save_interview_result():
    data = request.json
    user_id = data.get('user_id')
    score = data.get('score')
    details = data.get('details')
    video_path = data.get('video_path')
    interview_id = data.get('interview_id')
    
    if user_id:
        database.save_interview(user_id, score, details, video_path, interview_id)
        if not getattr(manager, 'is_practice', False):
            if database.consume_interview_credit(int(user_id)):
                print(f" 💳 [BILLING] 1 Credit consumed for User {user_id} upon completion.")
        return jsonify({"status": "success"})
    return jsonify({"status": "ignored", "message": "No user logged in"})

@app.route('/api/interview/terminate', methods=['POST'])
def terminate_interview():
    data = request.json
    interview_id = data.get('interview_id')
    if not interview_id:
        return jsonify({"status": "error", "message": "Interview ID required"}), 400
    
    success = database.terminate_interview_session(interview_id)
    if success:
        return jsonify({"status": "success", "message": "Interview session terminated due to violations."})
    return jsonify({"status": "error", "message": "Failed to terminate session"}), 500


def check_admin():
    """Legacy helper — prefer @require_admin on routes."""
    auth = request.headers.get("Authorization", "")
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
    payload = decode_access_token(token)
    if not payload or payload.get("role") != "admin":
        return jsonify({"status": "error", "message": "Unauthorized: admin token required"}), 401
    g.user_id = int(payload["sub"])
    g.user_role = "admin"
    return None

@app.route('/api/admin/candidates', methods=['GET'])
@require_admin
def get_admin_candidates():
    candidates = database.get_all_candidates_summary()
    return jsonify({
        "status": "success",
        "candidates": candidates
    })

@app.route('/api/admin/interviews', methods=['GET'])
@require_admin
def get_admin_interviews():
    interviews = database.get_all_interviews_admin()
    return jsonify({
        "status": "success",
        "interviews": interviews
    })

@app.route('/api/admin/stats', methods=['GET'])
@require_admin
def get_admin_stats():
    stats = database.get_admin_stats()
    return jsonify({
        "status": "success",
        "stats": stats
    })

@app.route('/api/admin/candidate/<int:user_id>', methods=['DELETE'])
@require_admin
def delete_candidate(user_id):
    success = database.delete_user(user_id)
    if success:
        return jsonify({"status": "success"})
    else:
        return jsonify({"status": "error", "message": "Failed to delete"}), 500

@app.route('/api/admin/download-resume/<int:user_id>', methods=['GET'])
@app.route('/api/admin/resume/<int:user_id>', methods=['GET'])
@require_admin
def download_candidate_resume(user_id):
    print(f"📥 Downloading resume for user {user_id}")
    user = database.get_user_by_id(user_id)
    if not user or not user.get('resume_path'):
        return jsonify({"message": "Resume not found"}), 404
    
    stored = user['resume_path']
    return resolve_download_response(stored, download_name=os.path.basename(stored))

@app.route('/api/admin/candidate/<int:user_id>/best_report', methods=['GET'])
@require_admin
def download_best_report(user_id):
    interview_id = database.get_best_interview_id(user_id)
    if not interview_id:
        return jsonify({"message": "No interviews found for this candidate"}), 404
    
    # Delegate to the existing report generation route handler
    return download_past_report(interview_id, plan_id=4)

# --- EXISTING ENDPOINTS ---

def allowed_file(filename):
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS

@app.route('/api/upload_resume', methods=['POST'])
@optional_auth
def upload_resume():
    global resume_uploaded, current_candidate_info
    
    if 'resume' not in request.files:
        return jsonify({"status": "error", "message": "No resume file provided"}), 400
    
    file = request.files['resume']
    candidate_name = request.form.get('name', 'Unknown').strip()
    candidate_email = request.form.get('email', 'Unknown').strip()
    form_user_id = request.form.get('user_id')
    user_id, auth_err = _resolve_upload_user_id(form_user_id, candidate_email)
    if auth_err:
        return auth_err
    user_id = str(user_id)
    topic = request.form.get('topic') # New: Specialized Module Topic (e.g. System Design)
    mode = request.form.get('mode')
    is_practice = mode == 'practice'

    if topic:
        manager.set_module_topic(topic)
        log.info("[MODULE] Interview session starting for module: %s", topic)
    else:
        manager.set_module_topic(None)

    # --- INTERVIEW CREDIT GATING ---
    if user_id:
        if not is_practice and not database.has_interview_credits(user_id):
            return jsonify({
                "status": "error", 
                "message": "You have exhausted your interview credits. Please upgrade your plan to continue.",
                "code": "OUT_OF_CREDITS"
            }), 403
        
        # NOTE: Credit consumption moved to get_interview_question (Step 0) to prevent double-burn in case of errors.
        log.info("[Credits] User %s has active credits", user_id)
    log.info("[upload_resume] filename=%s", file.filename)
    
    if file.filename == '':
        return jsonify({"status": "error", "message": "No file selected"}), 400
    
    if not allowed_file(file.filename):
        return jsonify({"status": "error", "message": "Only PDF files are allowed"}), 400

    from name_match import resume_filename_matches_candidate

    fn_ok, fn_hint = resume_filename_matches_candidate(file.filename, candidate_name)
    if not fn_ok:
        resume_uploaded = False
        hint = fn_hint or "another person"
        return jsonify(
            {
                "status": "error",
                "code": "RESUME_NAME_MISMATCH",
                "message": (
                    f"The uploaded file looks like {hint}'s resume, not {candidate_name.strip()}. "
                    "Upload your own PDF or enter the name that appears on this resume."
                ),
                "detected_hint": fn_hint,
            }
        ), 403

    # --- Signed-in user: Full Name on form must match account profile (before saving file) ---
    if user_id and str(user_id).lower() not in ("undefined", "null", ""):
        try:
            uid = int(user_id)
            acc = database.get_user_by_id(uid)
            if acc and acc.get("name"):
                ok_align, align_msg = _upload_form_name_matches_account_profile(acc["name"], candidate_name)
                if not ok_align:
                    resume_uploaded = False
                    return jsonify(
                        {
                            "status": "error",
                            "code": "PROFILE_NAME_MISMATCH",
                            "message": align_msg,
                        }
                    ), 403
        except (ValueError, TypeError):
            pass

    # --- CLEANUP PREVIOUS RESUMES (DISK PROTECTION) ---
    # To save space, we search for and delete any old resumes uploaded by this same person.
    timestamp = time.strftime("%Y%m%d_%H%M%S")
    safe_candidate_name = candidate_name.replace(' ', '_')
    for old_file in os.listdir(app.config['UPLOAD_FOLDER']):
        if safe_candidate_name in old_file:
            try:
                os.remove(os.path.join(app.config['UPLOAD_FOLDER'], old_file))
                log.info("Deleted old resume file for candidate: %s", candidate_name)
            except OSError as ex:
                log.debug("Old resume delete skipped: %s", ex)

    # Save the new resume
    filename = secure_filename(file.filename)
    saved_filename = f"{safe_candidate_name}_{filename}"
    filepath = os.path.join(app.config['UPLOAD_FOLDER'], saved_filename)
    
    file.save(filepath)

    s3_key = f"resumes/{saved_filename}"
    stored_path = upload_file_path(filepath, s3_key, "application/pdf") if is_s3_enabled() else filepath
    
    
    if user_id and str(user_id).lower() not in ['undefined', 'null', '']:
        try:
            database.update_resume_path(int(user_id), stored_path)
            log.info("[DB] Updated resume path for user_id=%s", user_id)
        except Exception as db_err:
            log.warning("[DB] Failed to update resume path: %s", db_err)
    
    # Fetch User Plan and Update Manager Flow
    plan_id = 0
    if user_id and str(user_id).lower() not in ['undefined', 'null', '']:
        try:
            user_data = database.get_user_by_id(int(user_id))
            if user_data:
                plan_id = user_data.get('plan_id', 0)
                manager.update_flow_for_plan(plan_id)
                log.info("[FLOW] Interview manager set to plan %s", plan_id)
        except Exception as flow_err:
            log.warning("Flow sync error: %s", flow_err)

    # Process with Manager
    uid_for_cache = int(user_id) if user_id and str(user_id).isdigit() else None
    success, msg = load_resume_with_cache(manager, filepath, uid_for_cache)
    manager.resume_path = filepath # Link for auto-deletion after report
    # Reset proctoring and session state for fresh interview
    proctor_service.should_terminate = False
    proctor_service.termination_reason = None
    proctor_service.violations = []
    proctor_service.session_id = manager.session_id # Early Sync
    proctor_service.active_profile_encoding = None
    # ✅ Clear previous interview history so warmup & question logic starts fresh
    manager.history = []
    manager.evaluations = []
    manager.asked_topics = []
    manager.warmup_count = 0
    manager.submitted_solutions = []
    manager.violations = []
    manager.isTerminatingRef = False
    manager.start_time = datetime.now()
    
    if not success:
         return jsonify({"status": "error", "message": msg}), 400

    match, detected_name = manager.verify_candidate_match(candidate_name, manager.resume_text)

    if not match:
        resume_uploaded = False
        try:
            if os.path.isfile(filepath):
                os.remove(filepath)
        except OSError:
            pass
        return jsonify(
            {
                "status": "error",
                "code": "RESUME_NAME_MISMATCH",
                "message": (
                    "The name you entered does not match the name on this PDF resume. "
                    "Use your first name or main name parts as they appear in the document."
                ),
                "detected_hint": (
                    detected_name
                    if isinstance(detected_name, str)
                    and detected_name not in ("Mismatch", "Unknown", "Error", "Missing info")
                    else None
                ),
            }
        ), 403

    # Profile name must partially match resume header (same person)
    if user_id and str(user_id).isdigit():
        try:
            from name_match import profile_name_matches_resume

            acc = database.get_user_by_id(int(user_id))
            prof_name = (acc or {}).get("name")
            if prof_name and manager.resume_text and not profile_name_matches_resume(prof_name, manager.resume_text):
                resume_uploaded = False
                try:
                    if os.path.isfile(filepath):
                        os.remove(filepath)
                except OSError:
                    pass
                return jsonify(
                    {
                        "status": "error",
                        "code": "RESUME_NAME_MISMATCH",
                        "message": (
                            f"Your profile name ({prof_name.strip()}) does not match the name on this resume PDF. "
                            "Upload your own resume or update your profile name — partial match (first + last) is required."
                        ),
                    }
                ), 403
        except (ValueError, TypeError):
            pass

    manager.candidate_name = candidate_name
    # Run resume analysis in background to avoid blocking UI during upload/parsing
    import threading
    threading.Thread(
        target=lambda uid=uid_for_cache: manager.analyze_resume(user_id=uid),
        daemon=True,
    ).start()

    resume_uploaded = True
    current_candidate_info = {
        'name': candidate_name,
        'email': candidate_email,
        'resume_path': filepath,
        'upload_time': timestamp,
        'uploaded_at': datetime.now().isoformat()
    }
    
    # Only seed profile photo from resume when the user has none (signup photo is used for face verify).
    if user_id and manager.candidate_photo:
        try:
            uid = int(user_id)
            if not database.get_user_photo(uid):
                database.update_user_photo(uid, manager.candidate_photo)
                log.info("[MANAGER] Seeded profile photo for user %s from resume portrait", uid)
        except Exception as ex:
            log.debug("resume portrait seed skipped: %s", ex)

    log.info("Resume uploaded and verified for %s", candidate_name)

    # Create dashboard interview row immediately (was missing — finish had nothing to update)
    session_db_id = None
    if user_id and str(user_id).isdigit():
        session_db_id = database.start_interview_session(int(user_id), topic)
        manager.session_db_id = session_db_id
        log.info("[upload_resume] interview_db_id=%s for user %s", session_db_id, user_id)
    
    # Session workflow persistence
    wf_context = {
        **current_candidate_info,
        "candidate_name": candidate_name,
        "user_id": int(user_id) if user_id and str(user_id).isdigit() else None,
        "topic": topic,
        "mode": mode,
        "resume_uploaded_at": datetime.now().isoformat(),
        "interview_db_id": session_db_id,
        "resume_name_verified": True,
    }
    incoming_sid = _request_session_id()
    if incoming_sid:
        wf = database.get_workflow_session(incoming_sid)
        if wf and can_transition(wf.get("current_state"), STATE_RESUME_UPLOADED):
            ctx = wf.get("context") or {}
            ctx.update(wf_context)
            database.update_workflow_session(
                incoming_sid, state=STATE_RESUME_UPLOADED, context=ctx
            )
            wf_session_id = incoming_sid
        else:
            wf_session_id = database.create_workflow_session(
                user_id=int(user_id) if user_id and str(user_id).isdigit() else None,
                state=STATE_RESUME_UPLOADED,
                context=wf_context,
            )
    else:
        wf_session_id = database.create_workflow_session(
            user_id=int(user_id) if user_id and str(user_id).isdigit() else None,
            state=STATE_RESUME_UPLOADED,
            context=wf_context,
        )

    manager.session_id = wf_session_id
    proctor_service.session_id = wf_session_id
    try:
        from proctoring_engine.session_registry import get_proctor

        session_proctor = get_proctor(wf_session_id)
        session_proctor.session_id = wf_session_id
        session_proctor.violations = []
        session_proctor.should_terminate = False
        session_proctor.termination_reason = None
    except Exception as ex:
        log.debug("proctor session init: %s", ex)

    _persist_manager_session(session_id=wf_session_id)

    return jsonify(
        {
            "status": "success",
            "message": "Identity verified. Lets move to the next process.",
            "candidate": current_candidate_info,
            "session_id": wf_session_id,
            "interview_db_id": session_db_id,
            "current_state": STATE_RESUME_UPLOADED,
        }
    )

@app.route('/api/check_resume', methods=['GET'])
def check_resume():
    sid = _request_session_id()
    if sid:
        wf = database.get_workflow_session(sid)
        if not wf:
            return jsonify({"status": "error", "message": "Invalid session_id"}), 404
        return jsonify(
            {
                "uploaded": wf.get("current_state")
                in {STATE_RESUME_UPLOADED, STATE_FACE_VERIFIED, STATE_INTERVIEW_IN_PROGRESS, STATE_INTERVIEW_FINISHED},
                "candidate": (wf.get("context") or {}),
                "current_state": wf.get("current_state"),
                "session_id": sid,
            }
        )
    return jsonify({
        "uploaded": resume_uploaded,
        "candidate": current_candidate_info if resume_uploaded else None
    })


@app.route('/api/session/state', methods=['GET'])
def get_session_state():
    sid = _request_session_id()
    if not sid:
        return jsonify({"status": "error", "message": "session_id is required"}), 400
    wf = database.get_workflow_session(sid)
    if not wf:
        return jsonify({"status": "error", "message": "Invalid session_id"}), 404
    return jsonify(
        {
            "status": "success",
            "session_id": sid,
            "current_state": wf.get("current_state"),
            "context": wf.get("context") or {},
        }
    )

@app.route('/api/interview/question', methods=['GET'])
def get_interview_question():
    """Fetches the next question, ensuring plan-based flow is synced."""
    user_id = request.args.get('user_id')
    section = request.args.get('section')
    mode = request.args.get('mode')
    wf_session, wf_err = _load_workflow_session(
        required_states=[STATE_FACE_VERIFIED, STATE_INTERVIEW_IN_PROGRESS]
    )
    if wf_err:
        return wf_err

    if user_id:
        if not _ensure_manager_resume_loaded(user_id, wf_session):
            return jsonify(
                {
                    "status": "error",
                    "message": "Resume not loaded. Please upload your resume PDF again before starting the interview.",
                    "code": "NO_RESUME",
                }
            ), 400

    # CRITICAL: Re-sync plan and consume credit if this is the first question of the session
    if manager.current_step == 0 and user_id:
        try:
            user_data = database.get_user_by_id(int(user_id))
            if user_data:
                # 1. Plan & Practice Sync
                plan_id = user_data.get('plan_id', 0)
                is_practice = mode == 'practice'
                
                manager.update_flow_for_plan(plan_id, practice_section=section if is_practice else None)
                print(f" 🔄 [LATE SYNC] Interview started. Plan: {plan_id}, Mode: {mode}, Section: {section}")

                # 2. Billing Guard (Check but do not deduct here - deduction happens at the end)
                if not is_practice:
                    # GATING: Ensure user actually has credits
                    if not (user_data.get('interviews_remaining', 0) > 0):
                        return jsonify({"status": "error", "message": "Interview cannot start. 0 Credits remaining."}), 403
                elif is_practice:
                    print(f" 🛠️ [PRACTICE] Sessions billing bypassed for drill.")
        except Exception as e:
            print(f" ⚠️ [LATE SYNC/BILLING ERROR] {e}")

    # Honor frontend phase (e.g. greeting) so we never skip the opening after a race with /interview/reset
    requested_category = (request.args.get("category") or "").strip()
    if requested_category:
        category = requested_category
        with manager.lock:
            if category == "greeting":
                manager.current_step = 0
            try:
                idx = manager.interview_flow.index(category)
                manager.current_step = max(manager.current_step, idx + 1)
            except ValueError:
                pass
    else:
        category = manager.get_next_category()
    question = manager.generate_question(category)
    wf_ctx = wf_session.get("context") or {}
    wf_ctx["last_question"] = question
    wf_ctx["last_category"] = category
    wf_ctx["question_count"] = int(wf_ctx.get("question_count", 0)) + 1
    next_state = wf_session.get("current_state")
    if can_transition(next_state, STATE_INTERVIEW_IN_PROGRESS):
        next_state = STATE_INTERVIEW_IN_PROGRESS
    database.update_workflow_session(
        wf_session["session_id"],
        state=next_state,
        context=wf_ctx,
    )
    _persist_manager_session(wf_session)
    return jsonify(
        {
            "question": question,
            "category": category,
            "session_id": wf_session["session_id"],
            "current_state": next_state,
        }
    )


def _run_evaluate_and_persist(question, answer, session_id):
    with manager.lock:
        manager._eval_pending = getattr(manager, "_eval_pending", 0) + 1
    try:
        manager.evaluate_answer(question, answer)
        persist_manager(session_id, manager)
    finally:
        with manager.lock:
            manager._eval_pending = max(0, getattr(manager, "_eval_pending", 1) - 1)


@app.route('/api/interview/answer', methods=['POST'])
def submit_answer():
    data = request.json or {}
    question = data.get('question')
    answer = data.get('answer')
    user_id = data.get('user_id')
    wf_session, wf_err = _load_workflow_session(
        required_states=[STATE_INTERVIEW_IN_PROGRESS]
    )
    if wf_err:
        return wf_err

    if user_id:
        _ensure_manager_resume_loaded(user_id, wf_session)

    # NOTE: Do NOT call update_flow_for_plan here — it resets current_step to 0,
    # which would restart the interview flow from the beginning on every answer.
    # Plan syncing is done once at session init (upload_resume / init_session / get_interview_question step 0).
    # Only re-sync if the plan has genuinely changed mid-session.
    if user_id:
        try:
            user_data = database.get_user_by_id(int(user_id))
            if user_data:
                plan_id = int(user_data.get('plan_id', 0))
                if plan_id != manager.plan_id:
                    # Plan changed (e.g. user upgraded mid-session) — preserve current_step
                    old_step = manager.current_step
                    manager.update_flow_for_plan(plan_id)
                    manager.current_step = old_step  # Restore position in flow
                    print(f" 🔄 [MID-SESSION] Plan changed {manager.plan_id} → {plan_id}. Step preserved at {old_step}.")
        except Exception: pass

    # 1. Next question first (latency): evaluation runs in background; scores land before typical next answer.
    next_cat = manager.get_next_category()
    next_q = manager.generate_question(next_cat, previous_answer=answer)

    threading.Thread(
        target=lambda q=question, a=answer, sid=wf_session["session_id"]: (
            _run_evaluate_and_persist(q, a, sid),
        ),
        daemon=True,
    ).start()
    
    wf_ctx = wf_session.get("context") or {}
    answers = wf_ctx.get("answers") or []
    answers.append(
        {
            "question": question,
            "answer": answer,
            "next_category": next_cat,
            "submitted_at": datetime.now().isoformat(),
        }
    )
    wf_ctx["answers"] = answers[-50:]
    database.update_workflow_session(
        wf_session["session_id"],
        state=STATE_INTERVIEW_IN_PROGRESS,
        context=wf_ctx,
    )
    _persist_manager_session(wf_session)

    return jsonify(
        {
            "status": "success",
            "message": "Answer submitted",
            "next_category": next_cat,
            "next_question": next_q,
            "session_id": wf_session["session_id"],
            "current_state": STATE_INTERVIEW_IN_PROGRESS,
        }
    )

@app.route('/api/generate_video', methods=['POST'])
def generate_video():
    """Endpoint for generating synchronized audio from text (Streaming & Auto-Delete)."""
    data = request.json
    if not data or 'text' not in data:
        return jsonify({"status": "error", "message": "Text is required"}), 400
        
    text = data.get('text')
    try:
        print(f"🎬 Video generation request for text: {text[:50]}...")
        # 1. Generate synced video components
        from interview_video_pipeline import generate_synced_video
        _, output_audio_path = generate_synced_video(text)
        
        if output_audio_path and os.path.exists(output_audio_path):
             # 2. Read file to memory
             from flask import send_file
             from io import BytesIO
             with open(output_audio_path, 'rb') as f:
                 audio_bytes = f.read()
             
             # 3. Cleanup
             try: os.remove(output_audio_path)
             except OSError: pass
             
             print(f"✅ Video generation success for: {text[:50]}")
             return send_file(BytesIO(audio_bytes), mimetype="audio/mp3")
        else:
             print(f"❌ Video generation FAILED: Path {output_audio_path} missing.")
             return jsonify({"status": "error", "message": "Failed to generate audio."}), 500
    except Exception as e:
        import traceback
        print(f"⚠️ Audio Generation CRITICAL Error: {e}")
        traceback.print_exc()
        return jsonify({"status": "error", "message": str(e)}), 500

from flask import send_from_directory
@app.route('/static/<path:filename>')
def serve_static(filename):
    static_dir = os.path.abspath(os.path.join(current_dir, '..', 'static'))
    return send_from_directory(static_dir, filename)


def _encode_termination_snapshot_b64(data_url):
    """Decode optional client termination frame into evidence_b64 entry."""
    if not data_url or not isinstance(data_url, str):
        return None
    import base64 as _b64
    try:
        payload = data_url.split(",", 1)[1] if "," in data_url else data_url
        raw = _b64.b64decode(payload)
        if not raw:
            return None
        return {
            "label": "Termination snapshot (live capture)",
            "b64": _b64.b64encode(raw).decode("utf-8"),
        }
    except Exception as ex:
        log.warning("Could not decode termination_snapshot: %s", ex)
        return None


@app.route('/api/interview/finish', methods=['POST'])
def finish_interview():
    """Called when the user clicks End Interview / Generate Report."""
    try:
        data = request.json or {}
        user_id = data.get('user_id')
        is_terminated = bool(data.get('terminated'))
        finish_states = [STATE_INTERVIEW_IN_PROGRESS, STATE_INTERVIEW_FINISHED]
        if is_terminated:
            finish_states = [
                STATE_RESUME_UPLOADED,
                STATE_FACE_VERIFIED,
                STATE_INTERVIEW_IN_PROGRESS,
                STATE_INTERVIEW_FINISHED,
            ]
        wf_session = None
        wf_err = None
        sid = _request_session_id()
        if sid:
            wf_session = database.get_workflow_session(sid)
            if wf_session and wf_session.get("current_state") not in finish_states:
                if is_terminated:
                    log.warning(
                        "finish_interview: state %s — saving anyway (terminated)",
                        wf_session.get("current_state"),
                    )
                else:
                    log.warning(
                        "finish_interview: state %s — saving anyway",
                        wf_session.get("current_state"),
                    )
            elif not wf_session:
                wf_err = (
                    jsonify({"status": "error", "message": "Invalid session_id"}),
                    404,
                )
        elif not user_id:
            return jsonify({"status": "error", "message": "session_id or user_id required"}), 400

        # 1. Stop proctoring and sync violations (plan 2+: ATS Pro, Proctor Elite, Ultimate)
        user_data = database.get_user_by_id(user_id) if user_id else None
        plan_id = int(user_data.get('plan_id', 0)) if user_data else 0

        _sync_proctor_violations(sid if sid else None, stop=True)
        manager._normalize_violation_image_paths()
        if sid:
            manager.session_id = sid
        elif wf_session:
            manager.session_id = wf_session.get("session_id") or manager.session_id
        proctor_score = getattr(manager, "proctor_score", None)
        if proctor_score is None:
            proctor_score = proctor_service.get_score() if hasattr(proctor_service, "get_score") else 100
            manager.proctor_score = proctor_score

        # 2. Calculate final score (wait for in-flight answer evaluations first)
        manager.wait_for_pending_evaluations(timeout=35.0)
        score = manager.calculate_score()
        video_path = data.get('video_path')

        # 3. Save interview record to database
        interview_id_db = None
        interview_id = data.get('interview_id')
        if not interview_id and wf_session:
            interview_id = (wf_session.get("context") or {}).get("interview_db_id")
        if not interview_id:
            interview_id = getattr(manager, "session_db_id", None)
        if not interview_id and user_id:
            interview_id = database.get_latest_started_interview_id(int(user_id))

        session_status = "terminated" if is_terminated or getattr(
            proctor_service, "should_terminate", False
        ) else "completed"
        if session_status != "terminated":
            for v in manager.violations:
                if str(v.get("severity", "")).upper() == "CRITICAL":
                    session_status = "terminated"
                    break

        report_email_sent = False
        report_email_message = None
        evidence_b64 = []
        main_violation_b64 = None
        if user_id:
            # Sync Resume Score for report
            user_data = database.get_user_by_id(user_id)
            if user_data and user_data.get('resume_score') is not None:
                manager.resume_score = user_data.get('resume_score')

            # Collect evidence images as base64 so Plan 4 past reports can embed them
            import base64 as _b64ev
            evidence_b64 = []
            _seen_ev = set()

            def _append_evidence(path, label, *, primary=False):
                nonlocal main_violation_b64
                if not path or path in _seen_ev or not os.path.isfile(path):
                    return
                try:
                    with open(path, 'rb') as _f:
                        entry = {
                            'label': label,
                            'b64': _b64ev.b64encode(_f.read()).decode('utf-8'),
                        }
                    if primary:
                        main_violation_b64 = entry
                        evidence_b64.insert(0, entry)
                    else:
                        evidence_b64.append(entry)
                    _seen_ev.add(path)
                except Exception as _ev_err:
                    print(f"[Evidence] Could not encode image {path}: {_ev_err}")

            primary_ip, primary_v = manager._pick_primary_violation(manager.violations)
            if primary_ip:
                p_typ = str(primary_v.get('type') or 'Violation').replace('_', ' ')
                p_msg = str(primary_v.get('message') or '')
                _append_evidence(
                    primary_ip,
                    f"Primary violation — {p_typ}: {p_msg} ({primary_v.get('severity', 'MEDIUM')})",
                    primary=True,
                )

            snap_entry = _encode_termination_snapshot_b64(data.get("termination_snapshot"))
            if snap_entry and not main_violation_b64:
                snap_entry = {
                    **snap_entry,
                    'label': 'Primary violation — termination snapshot (live capture)',
                }
                main_violation_b64 = snap_entry
                evidence_b64.insert(0, snap_entry)
            elif snap_entry:
                evidence_b64.append(snap_entry)

            # Remaining violation images (devices, tabs, termination, etc.)
            for v in manager.violations:
                img_path = manager._resolve_evidence_path(v.get('image_path')) or v.get('image_path')
                if img_path and img_path not in _seen_ev:
                    _append_evidence(
                        img_path,
                        f"{v.get('type','Evidence')}: {v.get('message','')} ({v.get('severity','MEDIUM')})",
                    )
            # Priority 2: session proof files from evidence/ directory
            _ev_dir = (os.environ.get("EVIDENCE_DIR") or "").strip() or os.path.join(
                os.getcwd(), "evidence"
            )
            if os.path.exists(_ev_dir):
                _scan_sids = []
                if sid:
                    _scan_sids.append(sid)
                if wf_session and wf_session.get("session_id") and wf_session["session_id"] not in _scan_sids:
                    _scan_sids.append(wf_session["session_id"])
                if manager.session_id and manager.session_id not in _scan_sids:
                    _scan_sids.append(manager.session_id)
                for _fn in os.listdir(_ev_dir):
                    if not _fn.endswith('.jpg'):
                        continue
                    if not _fn.startswith("proof_"):
                        continue
                    if _scan_sids and not any(f"proof_{s}_" in _fn for s in _scan_sids):
                        continue
                    _fp = os.path.join(_ev_dir, _fn)
                    if _fp in _seen_ev or not os.path.isfile(_fp):
                        continue
                    _lbl = 'Session Log'
                    if 'Identity_Verified' in _fn:
                        _lbl = 'Identity Proof (Live)'
                    elif 'Gains' in _fn:
                        _lbl = 'Focus Gain'
                    elif 'loss' in _fn:
                        _lbl = 'Focus Loss'
                    try:
                        with open(_fp, 'rb') as _f:
                            evidence_b64.append({'label': _lbl, 'b64': _b64ev.b64encode(_f.read()).decode('utf-8')})
                        _seen_ev.add(_fp)
                    except Exception as _ev_err:
                        print(f"[Evidence] Could not encode session image {_fn}: {_ev_err}")
            for _id_key, _id_lbl in (
                ("combined", "Identity: profile vs live"),
                ("profile", "Identity: profile photo"),
                ("live", "Identity: live verify"),
            ):
                _idp = (getattr(manager, "identity_evidence_paths", None) or {}).get(_id_key)
                if _idp and os.path.isfile(_idp) and _idp not in _seen_ev:
                    try:
                        with open(_idp, "rb") as _f:
                            evidence_b64.append({"label": _id_lbl, "b64": _b64ev.b64encode(_f.read()).decode("utf-8")})
                        _seen_ev.add(_idp)
                    except Exception as _id_err:
                        print(f"[Evidence] Could not encode identity image {_id_key}: {_id_err}")
            log.info("[Evidence] Captured %s image(s) for interview record.", len(evidence_b64))

            rep_plan_id = int(user_data.get('plan_id', 0))
            rep_plan_name = _plan_display_name(rep_plan_id)
            term_reason = (
                data.get("termination_reason")
                or getattr(proctor_service, "termination_reason", None)
                or ("Security violation — session terminated" if session_status == "terminated" else None)
            )
            details = {
                'candidate_name': manager.candidate_name,
                'evaluations': manager.evaluations,
                'violations': manager.violations,
                'submitted_solutions': manager.submitted_solutions,
                'proctor_score': proctor_score,
                'evidence_path': manager.evidence_path,
                'identity_evidence_paths': getattr(manager, 'identity_evidence_paths', None) or {},
                'session_id': sid or wf_session.get("session_id") if wf_session else manager.session_id,
                'resume_analysis_results': manager.resume_analysis_results,
                'resume_score': manager.resume_score,  # Persist so all plan reports include it
                'evidence_b64': evidence_b64,           # Snapshots for PDF (all plans on re-download)
                'main_violation_b64': main_violation_b64,
                'is_trial_ended': data.get('is_trial_ended', False),
                'module_name': getattr(manager, 'module_topic', None),
                'report_plan_id': rep_plan_id,
                'report_plan_name': rep_plan_name,
                'terminated': session_status == 'terminated',
                'termination_reason': term_reason,
            }
            interview_id_db = database.save_interview(
                user_id, score, details, video_path, interview_id, status=session_status
            )

            # Email PDF using the same plan tier as the user's subscription (layout matches dashboard plan)
            to_addr = (user_data.get('email') or '').strip()
            if interview_id_db and to_addr:
                import base64 as _b64_pdf
                ts_pdf = datetime.now().strftime("%Y%m%d_%H%M%S")
                pdf_fn = f"Report_{interview_id_db}_{ts_pdf}.pdf"
                pdf_path = os.path.join(app.config['UPLOAD_FOLDER'], pdf_fn)
                try:
                    ok_pdf = manager.generate_pdf_report(pdf_path, rep_plan_id)
                    if ok_pdf and os.path.exists(pdf_path):
                        with open(pdf_path, 'rb') as pdf_f:
                            b64_pdf = _b64_pdf.b64encode(pdf_f.read()).decode('utf-8')
                        ok_mail, report_email_message = send_interview_report_email(
                            to_addr,
                            user_data.get('name') or manager.candidate_name or 'Candidate',
                            rep_plan_name,
                            round(float(score), 1) if score is not None else 0,
                            interview_id_db,
                            b64_pdf,
                            pdf_fn,
                        )
                        report_email_sent = bool(ok_mail)
                        try:
                            os.remove(pdf_path)
                        except Exception:
                            pass
                        try:
                            manager.cleanup_session()
                        except Exception as _disk_cl:
                            log.debug("cleanup_session after email PDF: %s", _disk_cl)
                    else:
                        report_email_message = "PDF generation failed for email"
                except Exception as _em_err:
                    print(f"[finish_interview] Report email pipeline: {_em_err}")
                    report_email_message = str(_em_err)

        print(f"\n{'='*60}")
        print(f"Success: Interview Finished: {manager.candidate_name} | Score: {score}% | ID: {interview_id}")
        print(f"{'='*60}\n")

        _resp = {
            "status": "success",
            "interview_id": interview_id_db,
            "session_status": session_status,
            "score": score,
            "proctor_score": proctor_score,
            "evaluations": manager.evaluations,
            "violations": manager.violations,
            "evidence_b64": evidence_b64,
            "main_violation_b64": main_violation_b64 if user_id else None,
            "total_questions": len(manager.evaluations),
            "message": "Interview session concluded successfully.",
        }
        if user_id and user_data:
            _resp["plan_id"] = int(user_data.get('plan_id', 0))
            _resp["plan_name"] = _plan_display_name(_resp["plan_id"])
        if user_id:
            _resp["report_email_sent"] = report_email_sent
            if report_email_message:
                _resp["report_email_message"] = report_email_message

        if wf_session:
            wf_ctx = wf_session.get("context") or {}
            wf_ctx.update(
                {
                    "finished_at": datetime.now().isoformat(),
                    "final_score": score,
                    "proctor_score": proctor_score,
                    "interview_id": interview_id_db,
                    "total_questions": len(manager.evaluations),
                    "session_status": session_status,
                }
            )
            if can_transition(wf_session.get("current_state"), STATE_INTERVIEW_FINISHED):
                database.update_workflow_session(
                    wf_session["session_id"],
                    state=STATE_INTERVIEW_FINISHED,
                    context=wf_ctx,
                )
                _resp["current_state"] = STATE_INTERVIEW_FINISHED
            else:
                _resp["current_state"] = wf_session.get("current_state")
            _resp["session_id"] = wf_session["session_id"]

        return jsonify(_resp)

    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({"status": "error", "message": str(e)}), 500

@app.route('/api/interview/reset', methods=['POST'])
def interview_reset_api():
    """
    Clear scored interview progress for a new run without destroying resume, flow, or session_id.
    Full manager.reset() was breaking workflow + proctor alignment and made monitoring look 'dead'.
    """
    try:
        with manager.lock:
            manager.history = []
            manager.evaluations = []
            manager.current_step = 0
            manager.submitted_solutions = []
            manager.violations = []
            manager.asked_topics = []
            manager.icebreaker_stage = "start"
            manager.icebreaker_count = 0
            manager.credit_consumed = False
        proctor_service.should_terminate = False
        proctor_service.termination_reason = None
        proctor_service.violations = []
        proctor_service.session_id = manager.session_id
        proctor_service.start()
        return jsonify({"status": "success", "message": "Interview state reset"})
    except Exception as ex:
        log.exception("interview_reset_api: %s", ex)
        return jsonify({"status": "error", "message": str(ex)}), 500

@app.route('/api/report', methods=['GET'])
def get_report():
    _sync_proctor_violations(stop=True)
    proctor_score = getattr(manager, "proctor_score", None) or proctor_service.get_score()
    manager.proctor_score = proctor_score
    
    score = 0
    if manager.evaluations:
        total_eval_points = sum(manager.sf(e.get('score', 0)) for e in manager.evaluations)
        score = total_eval_points / len(manager.evaluations)
    
    return jsonify({
        "candidate": manager.candidate_name,
        "evaluations": manager.evaluations,
        "violations": manager.violations, 
        "proctor_score": proctor_score,
        "overall_score": round(score, 1),
        "total_questions": len(manager.evaluations)
    })

@app.route('/api/download_report', methods=['GET'])
def download_report():
    try:
        interview_id = request.args.get('id')
        plan_id = request.args.get('plan_id', 0)

        # If ID is provided, use the past report logic
        if interview_id:
            return download_past_report(int(interview_id), int(plan_id))
    except Exception as e:
        log.exception("download_report failed")
        return jsonify({
            "status": "error",
            "message": "Failed to generate PDF report.",
            "details": public_error_message(e, str(e)),
        }), 500

    # Fallback to current manager as before
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    # Prepare filename - strict sanitization
    safe_name = re.sub(r'[^a-zA-Z0-9_]', '', manager.candidate_name or 'Candidate').strip()
    if not safe_name: safe_name = "Candidate"
    filename = f"Report_{safe_name}_{timestamp}.pdf"
    filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
    
    try:
        _sync_proctor_violations(stop=False)
        manager._normalize_violation_image_paths()
        success = manager.generate_pdf_report(filepath, int(plan_id))
    except Exception as e:
        print(f"[ERROR] PDF Generation Error: {e}")
        import traceback
        traceback.print_exc()
        success = False
    
    if success and os.path.exists(filepath):
        log.info("Real-time PDF generated successfully: %s", filepath)
        
        # Trigger cleanup of source files (Resume and Evidence Images)
        # Note: This does NOT delete the generated PDF report itself.
        try:
            manager.cleanup_session()
        except Exception as ex:
            log.debug("cleanup_session after PDF: %s", ex)

        return send_file(
            os.path.abspath(filepath), 
            as_attachment=True, 
            download_name=filename,
            mimetype='application/pdf',
            max_age=0
        )
    else:
        log.warning("Real-time PDF generation failed.")
        return jsonify({
            "status": "error",
            "message": "Failed to generate PDF. Check if you have completed the interview.",
            "details": "This can happen if the interview was not properly finished or if there were internal generation errors (e.g., division by zero)."
        }), 500

@app.route('/api/download_report/<int:interview_id>', methods=['GET'])
def download_past_report(interview_id, plan_id=None):
    if plan_id is None:
        plan_id = request.args.get('plan_id', 0)
        
    # Fetch interview data
    data = database.get_interview_by_id(interview_id)
    if not data:
        return jsonify({"message": "Interview not found"}), 404
        
    # Reconstruct Manager state
    temp_manager = InterviewManager()
    temp_manager.candidate_name = data['candidate_name']
    
    details = data.get('details')
    if not isinstance(details, dict):
        details = {}
        
    temp_manager.evaluations = details.get('evaluations', [])
    temp_manager.violations = details.get('violations', [])
    temp_manager.submitted_solutions = details.get('submitted_solutions', [])
    temp_manager.proctor_score = details.get('proctor_score', 100)
    temp_manager.evidence_path = details.get('evidence_path', None)
    temp_manager.identity_evidence_paths = details.get('identity_evidence_paths') or {}
    temp_manager.session_id = details.get('session_id', temp_manager.session_id)
    temp_manager._normalize_violation_image_paths()
    temp_manager.resume_analysis_results = details.get('resume_analysis_results')
    # Restore resume_score for all plans — check details first, then fall back to user's DB record
    temp_manager.resume_score = details.get('resume_score')
    if temp_manager.resume_score is None:
        try:
            uid = data.get('user_id')  # get_interview_by_id always returns user_id
            if uid:
                u = database.get_user_by_id(int(uid))
                if u and u.get('resume_score') is not None:
                    temp_manager.resume_score = u['resume_score']
                    log.info("[RESUME SCORE] Restored from DB for user %s: %s", uid, temp_manager.resume_score)
        except Exception as rs_err:
            log.warning("Could not restore resume_score: %s", rs_err)
    
    # Try to parse date for start_time (to find evidence)
    raw_date = data.get('date')
    if isinstance(raw_date, datetime):
        temp_manager.start_time = raw_date
    else:
        try:
            from dateutil import parser as date_parser
            temp_manager.start_time = date_parser.parse(raw_date)
        except Exception as e:
            log.warning("Date parsing info: %s. Trying manual fallbacks...", e)
            try:
                temp_manager.start_time = datetime.fromisoformat(str(raw_date))
            except (ValueError, TypeError, OSError):
                try:
                    temp_manager.start_time = datetime.strptime(
                        str(raw_date), "%Y-%m-%d %H:%M:%S"
                    )
                except (ValueError, TypeError) as e2:
                    log.warning("Could not parse date %r: %s; using now.", raw_date, e2)
                    temp_manager.start_time = datetime.now()
        
    # Decode base64 evidence images to temp files for Plan 4 reports
    import base64 as _b64ev, uuid as _uuid
    decoded_evidence_temps = []
    evidence_b64 = details.get('evidence_b64', [])
    _tier_cap = {0: 4, 1: 6, 2: 10, 3: 12, 4: 15}.get(int(plan_id or 0), 12)
    if evidence_b64:
        for _item in evidence_b64[:_tier_cap]:
            try:
                _img_bytes = _b64ev.b64decode(_item['b64'])
                _tmp_path  = os.path.join(app.config['UPLOAD_FOLDER'], f"ev_{_uuid.uuid4().hex}.jpg")
                with open(_tmp_path, 'wb') as _f:
                    _f.write(_img_bytes)
                decoded_evidence_temps.append((_tmp_path, _item.get('label', 'Evidence')))
            except Exception as _dec_err:
                print(f"[Evidence] Could not decode image: {_dec_err}")
        temp_manager.evidence_images = decoded_evidence_temps
        print(f"[Evidence] Restored {len(decoded_evidence_temps)} image(s) for past report.")

    # Prepare filename
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe_name = re.sub(r'[^a-zA-Z0-9_]', '', temp_manager.candidate_name or 'Candidate').strip()
    if not safe_name: safe_name = "Candidate"
    
    filename = f"Report_{safe_name}_{timestamp}.pdf"
    filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
    
    try:
        log.info("Generating PDF for %s (ID: %s)...", temp_manager.candidate_name, interview_id)
        success = temp_manager.generate_pdf_report(filepath, int(plan_id))
    except Exception as e:
        log.exception("Critical PDF Generation Exception for interview %s", interview_id)
        success = False
    finally:
        # Always clean up decoded evidence temp files
        for _tp, _ in decoded_evidence_temps:
            try:
                if os.path.exists(_tp): os.remove(_tp)
            except OSError: pass
    
    if success and os.path.exists(filepath):
        log.info("PDF generated successfully: %s", filepath)
        return send_file(
            os.path.abspath(filepath), 
            as_attachment=True, 
            download_name=filename,
            mimetype='application/pdf'
        )
    else:
        log.warning(
            "Failed to serve PDF: success=%s, exists=%s",
            success,
            os.path.exists(filepath),
        )
        return jsonify({"message": "Failed to generate PDF. Data might be corrupted or missing."}), 500


@app.route('/api/transcribe', methods=['POST'])
def transcribe_audio():
    """Transcribe interview audio (Groq Whisper). Used for submit + live low-volume capture."""
    tmp_path = None
    try:
        if 'audio' not in request.files:
            return jsonify({"status": "error", "message": "No audio file"}), 400
        upload = request.files['audio']
        if not upload or not upload.filename:
            return jsonify({"status": "error", "message": "Empty upload"}), 400

        import tempfile
        suffix = '.webm'
        if '.' in upload.filename:
            suffix = '.' + upload.filename.rsplit('.', 1)[-1].lower()
        fd, tmp_path = tempfile.mkstemp(suffix=suffix)
        os.close(fd)
        upload.save(tmp_path)

        api_key = os.getenv('GROQ_API_KEY')
        if not api_key:
            return jsonify({"status": "error", "message": "Speech transcription not configured"}), 503

        from groq import Groq
        client = Groq(api_key=api_key)
        with open(tmp_path, 'rb') as audio_file:
            transcription = client.audio.transcriptions.create(
                file=(upload.filename or f"audio{suffix}", audio_file.read()),
                model="whisper-large-v3-turbo",
                language="en",
                temperature=0.0,
                prompt="Interview answer. Transcribe every word the candidate speaks from start to end, including very quiet, soft, or low-volume speech. Do not skip faint words.",
            )
        text = (getattr(transcription, 'text', None) or '').strip()
        if not text:
            return jsonify({"status": "error", "message": "No speech detected"}), 422
        return jsonify({"status": "success", "transcript": text})
    except Exception as e:
        log.exception("transcribe failed")
        return jsonify({
            "status": "error",
            "message": public_error_message(e, "Transcription failed"),
        }), 500
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


@app.route('/api/tts', methods=['GET', 'POST'])
def text_to_speech():
    """Synthesize speech for ?text= (GET) or JSON {\"text\": \"...\"} (POST)."""
    try:
        text = (request.args.get("text") or "").strip()
        if not text and request.is_json:
            payload = request.get_json(silent=True) or {}
            text = (payload.get("text") or "").strip()
        if not text:
            return jsonify({"error": "No text provided"}), 400

        from text_to_speech import generate_speech

        audio_path = generate_speech(text)
        if not audio_path or not os.path.isfile(audio_path) or os.path.getsize(audio_path) < 100:
            return jsonify({
                "error": "TTS unavailable",
                "details": "All TTS engines failed for this text.",
            }), 503

        mimetype = "audio/mpeg" if audio_path.lower().endswith(".mp3") else "audio/wav"
        from io import BytesIO

        with open(audio_path, "rb") as audio_file:
            audio_bytes = audio_file.read()
        try:
            os.remove(audio_path)
        except OSError:
            pass

        response = send_file(BytesIO(audio_bytes), mimetype=mimetype, as_attachment=False)
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        return response

    except Exception as e:
        print(f"TTS Error: {e}")
        return jsonify({"error": str(e)}), 500



@app.route('/api/video/<path:filename>')
def serve_video(filename):
    # Serve from frontend/public (sibling to backend)
    project_root = os.path.dirname(current_dir)
    video_path = os.path.join(project_root, "frontend", "public", filename)
    if os.path.exists(video_path):
        return send_file(video_path, mimetype="video/mp4")
    return jsonify({"error": "Video not found"}), 404


@app.route('/api/audio/<path:filename>')
def serve_audio(filename):
    if os.path.exists(filename):
        return send_file(filename, mimetype="audio/wav")
    return jsonify({"error": "Audio not found"}), 404

@app.route('/api/run_code', methods=['POST'])
@limiter.limit("30/minute")
@require_auth
def run_code():
    """Run candidate code against test cases via Judge0 (configure JUDGE0_URL in .env)."""
    from code_engine.judge0_client import (
        judge0_configured,
        judge0_setup_hint,
        language_to_id,
        run_submission,
        run_test_suite,
        wrap_source,
    )

    if not judge0_configured():
        return jsonify({
            "status": "error",
            "message": judge0_setup_hint(),
            "code": "JUDGE0_NOT_CONFIGURED",
        }), 503

    data = request.json or {}
    source_code = (data.get("source_code") or data.get("code") or "").strip()
    if not source_code:
        return jsonify({"status": "error", "message": "No source code provided"}), 400

    language = data.get("language") or "python"
    language_id = data.get("language_id")
    if language_id is not None:
        try:
            language_id = int(language_id)
        except (TypeError, ValueError):
            language_id = language_to_id(language)
    else:
        language_id = language_to_id(language)

    problem = data.get("problem") or {}
    test_cases = data.get("test_cases")
    if (not test_cases or not isinstance(test_cases, list)) and problem:
        test_cases = problem.get("test_cases") or problem.get("testCases")
    if (not test_cases or not isinstance(test_cases, list)) and problem.get("id"):
        try:
            from code_engine.problem_loader import find_problem_by_id
            loaded = find_problem_by_id(problem.get("id"))
            if loaded:
                problem = loaded
                test_cases = loaded.get("test_cases") or []
        except Exception:
            pass

    problem_type = data.get("problem_type") or problem.get("type") or "stdin"
    function_name = data.get("function_name") or problem.get("function_name")

    if test_cases and isinstance(test_cases, list):
        outcome = run_test_suite(
            language,
            source_code,
            test_cases,
            problem_type=problem_type,
            function_name=function_name,
        )
        status_code = outcome.pop("status_code", 200)
        if outcome.get("status") == "error":
            return jsonify({
                "status": "error",
                "message": outcome.get("message", "Execution failed"),
                "passed": outcome.get("passed", 0),
                "total": outcome.get("total", 0),
                "results": outcome.get("results", []),
            }), status_code if isinstance(status_code, int) else 502
        return jsonify({
            "status": "success",
            "passed": outcome["passed"],
            "total": outcome["total"],
            "all_passed": outcome["all_passed"],
            "results": outcome["results"],
            "stdout": outcome["results"][-1]["actual"] if outcome["results"] else "",
        })

    stdin = data.get("stdin", "")
    if isinstance(stdin, (list, dict)):
        import json as _json
        stdin = _json.dumps(stdin)
    else:
        stdin = str(stdin) if stdin is not None else ""

    wrapped = wrap_source(
        language,
        source_code,
        problem_type=problem_type,
        function_name=function_name,
    )
    run = run_submission(language_id, wrapped, stdin)
    if not run.get("ok"):
        code = 401 if run.get("status_code") == 401 else 502
        return jsonify({
            "status": "error",
            "message": run.get("error"),
            "stderr": run.get("stderr", ""),
        }), code

    return jsonify({
        "status": "success",
        "stdout": run.get("stdout", ""),
        "stderr": run.get("stderr", ""),
        "accepted": run.get("accepted", False),
        "status_description": run.get("status_description", ""),
    })


@app.route('/api/get_problems', methods=['GET'])
def get_problems():
    """
    Return the two coding problems for this interview session.
    Problems are chosen once when the interview flow is synced (see InterviewManager._refresh_session_coding_problems)
    so every session gets a different random pair from the curated pool—not re-rolled on every HTTP call.
    """
    from code_engine.problem_loader import load_problems, problems_have_valid_tests

    try:
        pool = load_problems() or DEFAULT_PROBLEMS or []
    except Exception:
        pool = DEFAULT_PROBLEMS or []

    if current_problems:
        problems_to_return = current_problems[:2] if len(current_problems) >= 2 else list(current_problems)
    elif getattr(manager, "session_coding_problems", None):
        problems_to_return = list(manager.session_coding_problems)
    else:
        k = min(2, len(pool))
        problems_to_return = random.sample(pool, k) if k else []
        manager.session_coding_problems = list(problems_to_return)

    if problems_to_return and not problems_have_valid_tests(problems_to_return):
        k = min(2, len(pool))
        problems_to_return = random.sample(pool, k) if k else []
        manager.session_coding_problems = list(problems_to_return)

    return jsonify({
        "status": "success",
        "problems": problems_to_return,
        "interview_mode": True,
        "candidate": current_candidate_info
    })

@app.route('/api/submit_code', methods=['POST'])
@limiter.limit("20/minute")
@require_auth
def submit_code():
    if not resume_uploaded:
        return jsonify({"status": "error", "message": "Resume required"}), 403
    
    data = request.json
    data['candidate'] = current_candidate_info
    data['submitted_at'] = datetime.now().isoformat()
    # Use manager's list
    manager.submitted_solutions.append(data)

    if data.get("coding_round_complete") or len(manager.submitted_solutions) >= 2:
        manager.advance_past_coding_phases()

    print(f"✅ Solution received: {data.get('title')}")
    
    return jsonify({"status": "success", "message": "Code submitted successfully"})

@app.route('/api/report_violation', methods=['POST'])
def report_violation():
    data = request.json
    data['candidate'] = current_candidate_info
    data['timestamp'] = datetime.now().isoformat()
    violations.append(data)
    # Also track in manager for PDF reporting
    violation_event = {
        "type": data.get('type', 'Unknown Violation'),
        "message": data.get('message', 'User Action Violation'),
        "severity": data.get('severity', 'MEDIUM'),
        "timestamp": datetime.now().isoformat()
    }
    
    if hasattr(manager, 'violations'):
        manager.violations.append(violation_event)
    else:
        manager.violations = [violation_event]
        
    return jsonify({"status": "received"})


@app.route('/api/analyze-resume', methods=['POST'])
@app.route('/api/analyze_resume_ats', methods=['GET', 'POST'])
def analyze_resume_endpoint():
    if request.method == 'POST':
        data = request.json
        user_id = data.get('user_id')
    else:
        user_id = request.args.get('user_id')
    
    if not user_id:
        return jsonify({"status": "error", "message": "User ID required"}), 400
        
    user = database.get_user_by_id(user_id)
    if not user or not user.get('resume_path'):
        return jsonify({"status": "error", "message": "Resume file not found in profile. Please upload one in settings."}), 404
        
    try:
        import redis_cache

        # Extract text and analyze
        text = extract_text(user['resume_path'])
        analysis = redis_cache.analyze_resume_ats_cached(
            user_id,
            text,
            [],
            resume_analyzer.analyze_resume_ats,
        )
        
        # Save score to DB
        database.update_resume_score(user_id, analysis['score'])
        
        # Sync with manager for PDF report
        manager.resume_score = analysis['score']
        
        return jsonify({
            "status": "success",
            "analysis": analysis,
            "report": analysis # Alias for dashboard expectation
        })
    except Exception as e:
         return jsonify({"status": "error", "message": f"Analysis failed: {str(e)}"}), 500

@app.route('/api/prep_drills', methods=['GET'])
def get_prep_drills():
    """Serves curated Case Studies and Behavioral questions with model answers."""
    try:
        drills_path = os.path.join(current_dir, 'data', 'drills.json')
        if not os.path.exists(drills_path):
            return jsonify({"status": "error", "message": "Drills repository not found"}), 404
            
        with open(drills_path, 'r') as f:
            data = json.load(f)
            
        return jsonify({
            "status": "success",
            "case_studies": data.get('case_studies', []),
            "behavioral": data.get('behavioral', []),
            "projects": data.get('projects', []),
            "self_intro": data.get('self_intro', []),
            "total": len(data.get('case_studies', [])) + len(data.get('behavioral', [])) + len(data.get('projects', [])) + len(data.get('self_intro', []))
        })
    except Exception as e:
        print(f"Drills API Error: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500

@app.route('/', methods=['GET'])
@app.route('/health', methods=['GET'])
@app.route('/api/health', methods=['GET'])
def health():
    db = database.check_connection()
    if not db.get("ok"):
        return jsonify({
            "status": "degraded",
            "message": "Interview.AI API is running but database is unreachable",
            "database": db,
        }), 503
    return jsonify({
        "status": "ok",
        "message": "Interview.AI API is running",
        "database": db,
    })

def cleanup_static_audio():
    """Removes all files from static/audio directory to free up space on startup."""
    try:
        static_audio_dir = os.path.abspath(os.path.join(current_dir, 'static', 'audio'))
        if os.path.exists(static_audio_dir):
            count = 0
            for f in os.listdir(static_audio_dir):
                file_path = os.path.join(static_audio_dir, f)
                if os.path.isfile(file_path):
                    try:
                        os.remove(file_path)
                        count += 1
                    except Exception:
                        pass
            print(f"[CLEAN] Auto-cleaned up {count} temporary files from static/audio/")
    except Exception as e:
         print(f"Cleanup Error during startup: {e}")

def start_flask_server(problems=None):
    global current_problems, interview_active
    if problems:
        current_problems = problems
    interview_active = True
    
    # Auto-clean temporary storage
    cleanup_static_audio()
    
    print("\n[START] Flask Server Running on http://0.0.0.0:5000")
    app.run(host='0.0.0.0', port=5000, debug=False, use_reloader=False, threaded=True)


@app.route('/api/auth/logout', methods=['POST'])
def global_logout():
    """Explicitly clears all server-side global state for the current session."""
    global resume_uploaded, current_candidate_info, proctor_service, violations, proctor_active, proctor_start_time
    
    log.info(
        "[AUTH] Global logout triggered for %s",
        current_candidate_info.get('name', 'Unknown'),
    )
    
    # 1. Reset Proctoring
    if proctor_service:
        try: proctor_service.stop()
        except Exception as ex:
            log.debug("proctor stop on logout: %s", ex)
        proctor_service = ProctoringService()
    
    violations = {"tab_switches": 0, "fullscreen_exits": 0, "face_not_detected": 0}
    proctor_active = False
    proctor_start_time = None
    
    # 2. Reset Interview Manager
    manager.reset()
    
    # 3. Clear Candidate Info
    resume_uploaded = False
    current_candidate_info = {}
    
    return jsonify({
        "status": "success", 
        "message": "Global session cleared. Backend state reset."
    })


@app.route('/api/upload_video', methods=['POST'])
@require_auth
def upload_video():
    if 'video' not in request.files:
        return jsonify({"error": "No video file"}), 400
    
    video_file = request.files['video']
    interview_id = request.form.get('interview_id')
    
    if not interview_id:
        filename = f"interview_video_{int(time.time())}.webm"
    else:
        filename = f"interview_{interview_id}_video.webm"

    video_bytes = video_file.read()
    s3_key = f"evidence/videos/{filename}"
    upload_bytes(s3_key, video_bytes, "video/webm")
    
    return jsonify({
        "status": "success", 
        "video_path": s3_key
    })

@app.route('/api/video/stream/<int:interview_id>', methods=['GET'])
@require_auth
def stream_interview_video(interview_id):
    interview = database.get_interview_by_id(interview_id)
    if not interview or not interview.get('video_path'):
        return jsonify({"error": "Video not found"}), 404

    stored = interview['video_path']
    url = presigned_get_url(stored)
    if url:
        return redirect(url)
    local = _resolve_stored_file(stored)
    if local and os.path.exists(local):
        return send_file(local, mimetype="video/webm")
    return jsonify({"error": "File missing on server"}), 404

@app.route('/api/video/download/<int:interview_id>', methods=['GET'])
@require_auth
def download_interview_video(interview_id):
    interview = database.get_interview_by_id(interview_id)
    if not interview or not interview.get('video_path'):
        return jsonify({"error": "Video not found"}), 404

    stored = interview['video_path']
    url = presigned_get_url(stored)
    local = _resolve_stored_file(stored)

    should_delete = request.args.get('delete', 'false').lower() == 'true'
    if should_delete:
        if url:
            delete_object(stored)
            database.update_interview_video(interview_id, None)
            return jsonify({"status": "success", "url": url, "deleted": True})
        if local and os.path.exists(local):
            resp = send_file(
                local,
                as_attachment=True,
                download_name=f"Interview_Recording_{interview_id}.webm",
                mimetype="video/webm",
            )
            try:
                os.remove(local)
                database.update_interview_video(interview_id, None)
            except OSError:
                pass
            return resp
        return jsonify({"error": "File missing on server"}), 404

    if url:
        return jsonify({"status": "success", "url": url})
    if local and os.path.exists(local):
        return send_file(
            local,
            as_attachment=True,
            download_name=f"Interview_Recording_{interview_id}.webm",
            mimetype="video/webm",
        )
    return jsonify({"error": "File missing on server"}), 404

# ==============================================================================
# 📄 AI RESUME BUILDER ENGINE
# ==============================================================================

def generate_resume_pdf(data):
    """Generates a professionally formatted Resume PDF."""
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib import colors
    from io import BytesIO

    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, topMargin=0.75*inch, bottomMargin=0.75*inch, leftMargin=0.75*inch, rightMargin=0.75*inch)
    styles = getSampleStyleSheet()
    elements = []

    # Custom premium styles
    C_PRIMARY = colors.HexColor('#1E293B')
    C_ACCENT = colors.HexColor('#2563EB')
    
    s_name = ParagraphStyle('Name', parent=styles['Normal'], fontSize=24, leading=28, textColor=C_PRIMARY, fontName='Helvetica-Bold')
    s_contact = ParagraphStyle('Contact', parent=styles['Normal'], fontSize=10, textColor=colors.HexColor('#64748B'), alignment=2) # Right align
    s_section = ParagraphStyle('Section', parent=styles['Heading2'], fontSize=14, spaceBefore=12, spaceAfter=6, textColor=C_ACCENT, fontName='Helvetica-Bold', borderPadding=(0,0,2,0), borderSide='bottom', borderColor=C_ACCENT)
    s_title = ParagraphStyle('JobTitle', parent=styles['Normal'], fontSize=11, fontName='Helvetica-Bold', textColor=C_PRIMARY)
    s_date = ParagraphStyle('Date', parent=styles['Normal'], fontSize=10, textColor=colors.HexColor('#64748B'), alignment=2)
    s_body = ParagraphStyle('Body', parent=styles['Normal'], fontSize=10, leading=14, textColor=colors.HexColor('#334155'))
    s_bullet = ParagraphStyle('Bullet', parent=s_body, leftIndent=12, firstLineIndent=0, spaceBefore=2)

    p = data.get('personal_info', {})
    
    # Header
    header_data = [
        [Paragraph(p.get('name', 'CANDIDATE NAME').upper(), s_name), 
         Paragraph(f"{p.get('location', '')}<br/>{p.get('email', '')}<br/>{p.get('phone', '')}", s_contact)]
    ]
    header_tab = Table(header_data, colWidths=[4.5*inch, 2.5*inch])
    header_tab.setStyle(TableStyle([('VALIGN', (0,0), (-1,-1), 'BOTTOM'), ('BOTTOMPADDING', (0,0), (-1,-1), 0)]))
    elements.append(header_tab)
    elements.append(Spacer(1, 0.2*inch))

    # Summary
    if data.get('summary'):
        elements.append(Paragraph("PROFESSIONAL SUMMARY", s_section))
        elements.append(Paragraph(data['summary'], s_body))
    
    # Experience
    if data.get('experience'):
        elements.append(Paragraph("WORK EXPERIENCE", s_section))
        for exp in data['experience']:
            exp_header = [[Paragraph(f"<b>{exp.get('title', '')}</b> | {exp.get('company', '')}", s_title), 
                           Paragraph(exp.get('period', ''), s_date)]]
            exp_tab = Table(exp_header, colWidths=[5.5*inch, 1.5*inch])
            exp_tab.setStyle(TableStyle([('VALIGN', (0,0), (-1,-1), 'TOP')]))
            elements.append(exp_tab)
            for bullet in exp.get('responsibilities', []):
                elements.append(Paragraph(f"• {bullet}", s_bullet))
            elements.append(Spacer(1, 0.1*inch))

    # Education
    if data.get('education'):
        elements.append(Paragraph("EDUCATION", s_section))
        for edu in data['education']:
            edu_header = [[Paragraph(f"<b>{edu.get('degree', '')}</b>", s_title), 
                           Paragraph(edu.get('year', ''), s_date)]]
            edu_tab = Table(edu_header, colWidths=[5.5*inch, 1.5*inch])
            edu_tab.setStyle(TableStyle([('VALIGN', (0,0), (-1,-1), 'TOP')]))
            elements.append(edu_tab)
            elements.append(Paragraph(f"{edu.get('institution', '')} • CGPA: {edu.get('cgpa', edu.get('gpa', 'N/A'))}", s_body))
            elements.append(Spacer(1, 0.1*inch))

    # Skills
    if data.get('skills'):
        elements.append(Paragraph("SKILLS & COMPETENCIES", s_section))
        if isinstance(data['skills'], list):
            elements.append(Paragraph(", ".join(data['skills']), s_body))
        elif isinstance(data['skills'], dict):
            s = data['skills']
            if s.get('languages'): elements.append(Paragraph(f"<b>Languages:</b> {s.get('languages')}", s_body))
            if s.get('frameworks'): elements.append(Paragraph(f"<b>Frameworks:</b> {s.get('frameworks')}", s_body))
            if s.get('tools'): elements.append(Paragraph(f"<b>Tools & Tech:</b> {s.get('tools')}", s_body))

    # Projects
    if data.get('projects'):
        elements.append(Paragraph("KEY PROJECTS", s_section))
        for proj in data['projects']:
            elements.append(Paragraph(f"<b>{proj.get('title', 'Project')}</b> ({proj.get('tech', '')})", s_title))
            elements.append(Paragraph(proj.get('description', ''), s_body))
            elements.append(Spacer(1, 0.1*inch))

    doc.build(elements)
    buffer.seek(0)
    return buffer

def ai_polish_resume(data):
    """
    Leverages LLM to rewrite resume descriptions, summaries, and skills for professional impact.
    """
    if not manager.client: return data
    
    # We only want to polish text-heavy fields
    prompt = f"""
    You are an elite Executive Resume Writer. Rewrite the provided resume data to maximize professional impact and ATS optimization.
    
    STRICT CATEGORICAL RULES:
    1. SUMMARY: Transformation into a powerful 2-3 sentence executive profile.
    2. EXPERIENCE/PROJECTS: Rewrite descriptions using the STAR method (Situation, Task, Action, Result). Use active verbs (e.g., 'Spearheaded', 'Engineered', 'Optimized').
    3. SKILLS: Standardize naming (e.g., 'js' -> 'JavaScript') and suggest 2-3 highly relevant missing skills based on the background.
    4. Formatting: Ensure professional tone. Do not use first-person ('I' or 'My').
    
    Respond ONLY with a VALID JSON object matching the input structure. No prefix, no suffix.
    
    Input Data:
    {json.dumps(data, indent=2)}
    """
    
    try:
        response = manager.client.chat.completions.create(
            model=manager.model_name,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.4,
            response_format={"type": "json_object"},
            timeout=25.0
        )
        polished_data = json.loads(response.choices[0].message.content)
        # Deep merge/validation to ensure structure consistency
        return polished_data if isinstance(polished_data, dict) else data
    except Exception as e:
        print(f"⚠️ AI Polish Error: {e}")
        return data

@app.route('/api/resume/polish', methods=['POST'])
def polish_resume_endpoint():
    """Endpoint to trigger AI-powered resume content optimization."""
    try:
        data = request.json
        user_id = data.get('user_id')
        resume_data = data.get('resume_data')
        
        if not user_id or not resume_data:
            return jsonify({"status": "error", "message": "Missing necessary data"}), 400
            
        print(f"✨ AI Polishing triggered for User {user_id}")
        polished = ai_polish_resume(resume_data)
        
        return jsonify({
            "status": "success",
            "message": "Resume polished successfully!",
            "polished_data": polished
        })
    except Exception as e:
        return jsonify({"status": "error", "message": str(e)}), 500

@app.route('/api/resume/builder', methods=['POST'])
def build_resume():
    """Endpoint for generating a professional resume PDF from user data."""
    try:
        data = request.json
        user_id = data.get('user_id')
        resume_data = data.get('resume_data')
        
        if not user_id or not resume_data:
            return jsonify({"status": "error", "message": "Missing necessary data"}), 400
            
        # Optional: AI Polishing logic could go here
        # (Using manager.client to rewrite descriptions)
        
        pdf_buffer = generate_resume_pdf(resume_data)
        
        return send_file(
            pdf_buffer,
            as_attachment=True,
            download_name=f"Resume_{resume_data.get('personal_info', {}).get('name', 'Candidate').replace(' ', '_')}.pdf",
            mimetype='application/pdf'
        )
    except Exception as e:
        print(f"Resume building failed: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500

# ==============================================================================
# 📄 RESUME BUILDER ENDPOINTS
# ==============================================================================

@app.route('/api/resume', methods=['GET', 'POST', 'PUT', 'DELETE'])
def manage_resumes():
    try:
        if request.method == 'GET':
            user_id = request.args.get('user_id')
            if not user_id:
                return jsonify({"error": "User ID required"}), 400
            resumes = database.get_user_resumes(user_id)
            return jsonify(resumes)

        elif request.method == 'POST':
            data = request.json
            user_id = data.get('user_id')
            resume_data = data.get('resume_data')
            resume_id = data.get('id')
            
            if not user_id or not resume_data:
                return jsonify({"error": "User ID required"}), 400
            
            # Calculate ATS Score based on the built content
            full_text = f"{resume_data.get('summary', '')} "
            for exp in resume_data.get('experience', []):
                full_text += f"{exp.get('role', '')} {exp.get('company', '')} {exp.get('desc', '')} "
            for proj in resume_data.get('projects', []):
                full_text += f"{proj.get('name', '')} {proj.get('desc', '')} "
            for edu in resume_data.get('education', []):
                full_text += f"{edu.get('degree', '')} {edu.get('school', '')} "
            full_text += " ".join(resume_data.get('skills', []))
            
            import redis_cache

            analysis = redis_cache.analyze_resume_ats_cached(
                user_id,
                full_text,
                resume_data.get("skills", []),
                resume_analyzer.analyze_resume_ats,
            )
            resume_data['ats_score'] = analysis['score']

            # Save/Update builder data
            new_id = database.save_resume(user_id, resume_data, resume_id)
            
            return jsonify({
                "status": "success", 
                "id": new_id, 
                "message": "Resume saved successfully", 
                "score": analysis['score']
            })

        elif request.method == 'PUT':
            data = request.json
            user_id = data.get('user_id')
            resume_id = request.args.get('id') or data.get('id')
            
            if not user_id or not resume_id:
                return jsonify({"error": "User ID and Resume ID required"}), 400
                
            res_id = database.save_resume(user_id, data, resume_id)
            if res_id:
                return jsonify({"status": "success", "id": res_id})
            return jsonify({"status": "error", "message": "Failed to update resume"}), 500

        elif request.method == 'DELETE':
            user_id = request.args.get('user_id')
            resume_id = request.args.get('id')
            
            if not user_id or not resume_id:
                return jsonify({"error": "User ID and Resume ID required"}), 400
                
            success = database.delete_resume(resume_id, user_id)
            if success:
                return jsonify({"status": "success"})
            return jsonify({"status": "error", "message": "Failed to delete resume"}), 500

    except Exception as e:
        print(f"Resume API Error: {e}")
        return jsonify({"error": str(e)}), 500

if __name__ == '__main__':
    start_flask_server()



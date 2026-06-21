import cv2
import time
import os
import threading
import json
from datetime import datetime
import numpy as np
import base64
from groq import Groq

# Removed face_recognition / deepface to maintain lightweight footprint
has_face_rec = False
has_deepface = False

# ML libraries will be imported lazily to prevent startup hangs
has_yolo = False
has_mediapipe = False


def _box_iou(a, b) -> float:
    ax1, ay1, ax2, ay2 = a[0], a[1], a[2], a[3]
    bx1, by1, bx2, by2 = b[0], b[1], b[2], b[3]
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    inter = max(0, ix2 - ix1) * max(0, iy2 - iy1)
    if inter <= 0:
        return 0.0
    area_a = max(1, (ax2 - ax1) * (ay2 - ay1))
    area_b = max(1, (bx2 - bx1) * (by2 - by1))
    return inter / float(area_a + area_b - inter)


def _is_allowed_wired_audio_gadget(frame, x1: int, y1: int, x2: int, y2: int, cls_id: int) -> bool:
    """
    Wired earphones/headphones (with or without boom mic) are allowed.
    YOLO often mis-tags ear-worn audio or headset mics as 'cell phone' or 'remote'.
    """
    if cls_id not in (65, 67):
        return False

    ih, iw = frame.shape[:2]
    area_ratio = ((x2 - x1) * (y2 - y1)) / float(max(ih * iw, 1))
    cy = (y1 + y2) / 2.0
    cx = (x1 + x2) / 2.0
    cx_ratio = cx / max(iw, 1)
    cy_ratio = cy / max(ih, 1)

    # Head / upper-body zone: wired buds, over-ear cups, and inline mics on the cable
    if cy_ratio <= 0.68 and area_ratio < 0.075:
        return True

    # Boom mic near mouth/chin (cls 65 remote or cls 67 phone false positive)
    if 0.22 <= cx_ratio <= 0.78 and 0.38 <= cy_ratio <= 0.88 and area_ratio < 0.05:
        return True

    # Side-of-head earpieces (YOLO "phone" on temple/ear)
    if cy_ratio <= 0.58 and (cx_ratio <= 0.28 or cx_ratio >= 0.72) and area_ratio < 0.06:
        return True

    return False


def _is_obvious_handheld_gadget(frame, x1: int, y1: int, x2: int, y2: int, cls_id: int) -> bool:
    """Only treat phone/remote detections as cheating when clearly in lap, desk, or hand — not on the head."""
    if cls_id not in (65, 67):
        return True
    if _is_allowed_wired_audio_gadget(frame, x1, y1, x2, y2, cls_id):
        return False
    ih, iw = frame.shape[:2]
    area_ratio = ((x2 - x1) * (y2 - y1)) / float(max(ih * iw, 1))
    cy_ratio = ((y1 + y2) / 2.0) / max(ih, 1)
    if cls_id == 67 and cy_ratio > 0.55 and area_ratio >= 0.028:
        return True
    if area_ratio >= 0.06:
        return True
    return cy_ratio > 0.62


def _is_candidate_desk_setup_not_cheating(frame, x1: int, y1: int, x2: int, y2: int, cls_id: int) -> bool:
    """
    The candidate's own monitor, laptop base, or keyboard in frame is normal for online interviews.
    Only flag handheld / second-screen gadgets — not their primary desk setup.
    """
    if cls_id not in (62, 63, 66):  # TV/monitor, laptop, keyboard
        return False
    ih, iw = frame.shape[:2]
    area_ratio = ((x2 - x1) * (y2 - y1)) / float(max(ih * iw, 1))
    cy_ratio = ((y1 + y2) / 2.0) / max(ih, 1)
    cx_ratio = ((x1 + x2) / 2.0) / max(iw, 1)
    if area_ratio >= 0.07:
        return True
    if cy_ratio >= 0.50 and area_ratio >= 0.025:
        return True
    if (cx_ratio <= 0.18 or cx_ratio >= 0.82) and area_ratio >= 0.02:
        return True
    return False


def _face_centers_separated(centers, frame_shape, min_sep_ratio: float = 0.32) -> int:
    """Count face centers that are far enough apart to be different people (not duplicate detections)."""
    if not centers:
        return 0
    ih, iw = frame_shape[:2]
    min_sep = min_sep_ratio * min(ih, iw)
    distinct: list = []
    for cx, cy in centers:
        if all(
            ((cx - dx) ** 2 + (cy - dy) ** 2) ** 0.5 >= min_sep
            for dx, dy in distinct
        ):
            distinct.append((cx, cy))
    return len(distinct)


def _landmark_face_boxes(landmarks_list, frame_shape) -> list:
    """Bounding boxes from MediaPipe face meshes for evidence overlays."""
    ih, iw = frame_shape[:2]
    boxes = []
    for lm_set in landmarks_list:
        xs = [p.x * iw for p in lm_set.landmark]
        ys = [p.y * ih for p in lm_set.landmark]
        pad_x = max(12, int(0.06 * iw))
        pad_y = max(12, int(0.08 * ih))
        x1 = max(0, int(min(xs)) - pad_x)
        y1 = max(0, int(min(ys)) - pad_y)
        x2 = min(iw - 1, int(max(xs)) + pad_x)
        y2 = min(ih - 1, int(max(ys)) + pad_y)
        boxes.append(("FACE", x1, y1, x2, y2, (0, 255, 255)))
    return boxes


def _mediapipe_distinct_face_count(landmarks_list, min_sep: float = 0.20) -> int:
    """MediaPipe often returns 2 meshes for one person (reflection/partial) — require spatial separation."""
    if not landmarks_list:
        return 0
    if len(landmarks_list) == 1:
        return 1
    noses = [(lm.landmark[1].x, lm.landmark[1].y) for lm in landmarks_list]
    distinct = [noses[0]]
    for n in noses[1:]:
        if all(
            ((n[0] - d[0]) ** 2 + (n[1] - d[1]) ** 2) ** 0.5 > min_sep
            for d in distinct
        ):
            distinct.append(n)
    return len(distinct)


def _distinct_person_boxes(boxes, frame_shape, *, min_area_ratio: float = 0.035) -> list:
    """Merge duplicate YOLO person boxes; drop tiny background detections."""
    if not boxes:
        return []
    ih, iw = frame_shape[:2]
    min_area = min_area_ratio * ih * iw
    filtered = []
    for x1, y1, x2, y2, conf in boxes:
        if (x2 - x1) * (y2 - y1) < min_area:
            continue
        filtered.append((x1, y1, x2, y2, conf))
    filtered.sort(key=lambda b: b[4], reverse=True)
    merged: list = []
    for box in filtered:
        if any(_box_iou(box, kept) > 0.52 for kept in merged):
            continue
        merged.append(box)
    return merged


class ProctoringService:
    def __init__(self):
        self.api_key = os.environ.get("GROQ_API_KEY")
        self.client = None
        if self.api_key:
            try:
                from groq import Groq
                self.client = Groq(api_key=self.api_key)
            except Exception as e:
                print(f"Groq Init Error in Service: {e}")
                
        self.running = False
        self.violations = []
        evidence_root = (os.environ.get("EVIDENCE_DIR") or "").strip()
        self.evidence_path = evidence_root or os.path.join(os.getcwd(), "evidence")
        if not os.path.exists(self.evidence_path):
            os.makedirs(self.evidence_path, exist_ok=True)
            
        # Silhouette Detection State
        self.prev_gray = None
        self.silhouette_violation_count = 0
            
        self.should_terminate = False
        self.termination_reason = None
        self.current_stage = 'interview'
        self.session_id = "default" # Isolation for multi-user reports

        # Caching for Identity Verification
        self.active_profile_encoding = None
        self.active_profile_id = None
        
        # Initializing Engine Components (Lazy Loading)
        self.face_cascade = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
        self.face_cascade_alt2 = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_alt2.xml')
        
        self.model = None
        self.mp_face_mesh = None
        self.face_mesh = None
        
        print(f"* Proctoring Engine: INITIALIZED (Lazy Loading Enabled)")
        
        # EYE LANDMARKS INDICES (MediaPipe Face Mesh)
        self.LEFT_EYE = [33, 160, 158, 133, 153, 144] # 33: Inner corner, 133: Outer corner
        self.RIGHT_EYE = [362, 385, 387, 263, 373, 380] # 362: Inner corner, 263: Outer corner
        
        # Continuous face-absence: warn immediately, terminate after NO_FACE_TERMINATE_SEC
        self.consecutive_no_face = 0
        self.face_missing_since = None  # wall-clock start of current absence streak
        self.NO_FACE_TERMINATE_SEC = 30.0
        # Frame streaks at ~2 FPS from the browser proctor loop
        self.MULTI_PERSON_WARN_FRAMES = 6
        self.MULTI_PERSON_TERMINATE_FRAMES = 9999  # warn only; do not end interview for multi-person alone
        self.GADGET_TERMINATE_FRAMES = 3
        self._last_no_face_warn_event_ts = 0.0
        self.consecutive_multi_face = 0
        self.consecutive_phone = 0
        self.consecutive_identity_mismatch = 0
        self.consecutive_looking_away = 0
        self.consecutive_looking_down = 0
        
        # Violation Occurrence Counters (To meet "At least 3 times" requirement)
        self.multi_face_counts = 0
        self.gadget_counts = 0
        self.identity_mismatch_counts = 0
        self.high_conf_matches = 0
        
        self.processing_lock = threading.Lock()
        self.frame_count = 0
        self.snapshot_interval = 240 # ~2 minutes at 2fps
        
        print("Proctoring Service Context Created")

    def _lazy_load_models(self):
        """Internal helper to load heavy models only when first frame arrives or monitoring starts."""
        global has_yolo, has_mediapipe
        
        # 1. Load YOLO
        if self.model is None:
            try:
                from ultralytics import YOLO
                model_paths = ["yolov8n.pt", os.path.join("backend", "models", "yolov8n.pt"), "models/yolov8n.pt"]
                for p in model_paths:
                    if os.path.exists(p):
                        self.model = YOLO(p)
                        has_yolo = True
                        break
                if not self.model: 
                    self.model = YOLO("yolov8n.pt")
                    has_yolo = True
                print("✅ YOLO Model Loaded Successfully")
            except Exception as e:
                print(f"⚠️ YOLO Load Failed: {e}")
                has_yolo = False

        # 2. Load MediaPipe (once per session — avoid re-import every frame)
        if self.face_mesh is None and not getattr(self, "_mediapipe_load_done", False):
            self._mediapipe_load_done = True
            try:
                import mediapipe as mp
                self.mp_face_mesh = mp.solutions.face_mesh
                self.face_mesh = self.mp_face_mesh.FaceMesh(
                    max_num_faces=4,
                    min_detection_confidence=0.15,
                    min_tracking_confidence=0.15,
                    refine_landmarks=True,
                )
                has_mediapipe = True
                print("✅ MediaPipe FaceMesh Loaded Successfully")
            except Exception as e:
                print(f"⚠️ MediaPipe Load Failed: {e}")
                has_mediapipe = False
                self.face_mesh = False

    def start(self):
        self._lazy_load_models()
        self.running = True
        self.violations = []
        self.should_terminate = False
        self.termination_reason = None
        self.consecutive_no_face = 0
        self.face_missing_since = None
        self.consecutive_multi_face = 0
        self.consecutive_phone = 0
        self.consecutive_identity_mismatch = 0
        self.consecutive_looking_away = 0
        self.consecutive_looking_down = 0
        self.multi_face_counts = 0
        self.gadget_counts = 0
        self.identity_mismatch_counts = 0
        self.high_conf_matches = 0
        self.initial_nose = None
        self._last_no_face_warn_event_ts = 0.0
        if hasattr(self, "multi_face_strike_count"):
            self.multi_face_strike_count = 0
        self.consecutive_yolo_people = 0
        # Do not clear session_id, it is set per-interview
        print(f"Proctoring Monitoring Started for Session: {self.session_id}")

    def _termination_allowed(self) -> bool:
        """Only end the session during live interview rounds — not calibration/guidelines."""
        return getattr(self, "current_stage", "interview") in ("interview", "code")

    def stop(self):
        self.running = False
        print("Proctoring Monitoring Stopped")
        return self.violations

    def set_reference_profile(self, frame):
        """Set the baseline profile for continuous identity verification"""
        try:
            p_rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            p_boxes = []
            if has_face_rec:
                p_boxes = face_recognition.face_locations(p_rgb)
            
            if p_boxes:
                self.active_profile_encoding = face_recognition.face_encodings(p_rgb, p_boxes)[0]
                self.reference_frame = frame
                self._identity_compared_once = False
                self._last_identity_match = False
                print("✅ Identity Baseline set successfully")
            else:
                # Fallback: store frame for DeepFace/Vision checks
                self.reference_frame = frame
                self._identity_compared_once = False
                self._last_identity_match = False
                print("⚠️ No face in baseline frame. Storing for visual fallback.")
        except Exception as e:
            print(f"Error in set_reference_profile: {e}")

    def get_score(self):
        # Deduction logic
        score = 100
        for v in self.violations:
            if v['severity'] == 'CRITICAL': score -= 20
            elif v['severity'] == 'HIGH': score -= 10
            elif v['severity'] == 'MEDIUM': score -= 5
            else: score -= 2
        return max(0, score)

    def record_event(self, event_type, message, severity="MEDIUM", frame=None, boxes=None):
        event = {
            "type": event_type,
            "message": message,
            "severity": severity,
            "timestamp": datetime.now().isoformat()
        }
        
        if frame is not None:
             try:
                 saved = self.save_evidence(frame, event_type, boxes=boxes)
                 if saved:
                     full_path = saved if os.path.isabs(saved) else os.path.join(self.evidence_path, os.path.basename(saved))
                     if os.path.isfile(full_path):
                         event["image_path"] = os.path.normpath(full_path)
                         sev_up = str(severity or "MEDIUM").upper()
                         event["is_proof"] = sev_up in ("CRITICAL", "HIGH", "MEDIUM")
             except Exception as e:
                 print(f"Warning: Evidence save failed: {e}")

        self.violations.append(event)
        print(f"PROCTOR EVENT: {message} ({severity})")

        sev_up = str(severity or "MEDIUM").upper()
        proof = event.get("image_path")
        et = str(event_type or "").upper()
        terminate_types = {
            "CHEATING_DEVICE",
            "CHEATING_DEVICE_WARN",
            "MULTIPLE_PEOPLE_YOLO",
            "MULTIPLE_FACES_WARN",
            "MULTIPLE_PEOPLE_WARN",
            "NO_FACE_TIMEOUT",
            "FULLSCREEN_EXIT",
            "TAB_SWITCH",
            "FULLSCREEN_TERMINATION",
            "TAB_SWITCH_TERMINATION",
            "PROCTOR_TERMINATION",
            "EXTENSION_TERMINATION",
            "LOOKING_AWAY",
        }
        if self._termination_allowed() and proof and os.path.isfile(proof):
            if sev_up == "CRITICAL" or (sev_up in ("HIGH", "MEDIUM") and et in terminate_types):
                self.should_terminate = True
                self.termination_reason = message
                print(f"TERMINATION TRIGGERED via record_event: {event_type} - {message}")
        elif sev_up == "CRITICAL":
            event["severity"] = "HIGH"
            if not self._termination_allowed():
                print(
                    f"CRITICAL held (stage={getattr(self, 'current_stage', '?')}): {event_type} — "
                    "warning only until interview starts."
                )
            else:
                print(
                    f"CRITICAL downgraded to HIGH (no evidence file): {event_type} — "
                    "session continues until proof can be captured."
                )

    def _register_face_missing(self, result, frame):
        """
        Face not visible after MediaPipe + cascade + silhouette fallbacks (or cascade-only path).
        Emit escalating warnings; after NO_FACE_TERMINATE_SEC continuous absence, terminate session.
        """
        if self.face_missing_since is None:
            self.face_missing_since = time.time()
        self.consecutive_no_face += 1
        elapsed = time.time() - self.face_missing_since
        deadline = float(getattr(self, "NO_FACE_TERMINATE_SEC", 45.0))
        remain = max(0, int(np.ceil(deadline - elapsed)))

        result["face_detected"] = False

        if elapsed >= deadline:
            self.record_event(
                "NO_FACE_TIMEOUT",
                "Interview terminated: face was not visible for more than 30 seconds.",
                "CRITICAL",
                frame,
            )
            result["current_warning"] = (
                "Interview ended: your face was not visible for over 30 seconds."
            )
            self.face_missing_since = None
            self.consecutive_no_face = 0
            return

        if elapsed >= 20:
            result["current_warning"] = (
                f"⚠️ Face not visible ({int(elapsed)}s). Interview ends in {remain}s without returning to camera."
            )
        elif elapsed >= 10:
            result["current_warning"] = (
                f"⚠️ Face not visible for {int(elapsed)}s. Return to camera — session ends at {int(deadline)}s without a visible face."
            )
        elif elapsed >= 5:
            result["current_warning"] = (
                f"⚠️ Face not visible ({int(elapsed)}s). Stay in frame so we can see you."
            )
        else:
            result["current_warning"] = (
                "⚠️ Face not detected — move into the camera view and stay centered."
            )

        # Periodic evidence (throttled) for audit trail without logging every frame
        if elapsed >= 10:
            now = time.time()
            if now - getattr(self, "_last_no_face_warn_event_ts", 0.0) >= 10.0:
                self._last_no_face_warn_event_ts = now
                self.record_event(
                    "NO_PERSON_WARN",
                    f"Face not visible ({int(elapsed)}s / {int(deadline)}s max)",
                    "MEDIUM",
                    frame,
                )

    def save_evidence(self, frame, reason, boxes=None):
        """Saves a frame with optional bounding box overlays as proof."""
        proof_frame = frame.copy()
        if boxes:
            for (label, x1, y1, x2, y2, color) in boxes:
                cv2.rectangle(proof_frame, (x1, y1), (x2, y2), color, 2)
                cv2.putText(proof_frame, label, (x1, y1-10), cv2.FONT_HERSHEY_SIMPLEX, 0.5, color, 2)
        
        timestamp = int(time.time())
        filename = f"proof_{self.session_id}_{reason.replace(' ', '_')}_{timestamp}.jpg"
        filepath = os.path.join(self.evidence_path, filename)
        if not cv2.imwrite(filepath, proof_frame):
            print(f"Warning: cv2.imwrite failed for evidence {filepath}")
            return None
        try:
            from storage.s3 import is_s3_enabled, upload_file_path
            if is_s3_enabled():
                upload_file_path(filepath, f"evidence/{filename}", "image/jpeg")
        except Exception as ex:
            print(f"Warning: S3 evidence upload failed: {ex}")
        return filepath

    def save_identity_pair_evidence(self, profile_bgr, live_bgr) -> dict:
        """Side-by-side profile photo + live verify frame for PDF evidence appendix."""
        out = {"profile": None, "live": None, "combined": None}
        try:
            sid = str(getattr(self, "session_id", "default"))
            ts = int(time.time())
            prof_path = os.path.join(self.evidence_path, f"proof_{sid}_profile_photo_{ts}.jpg")
            live_path = os.path.join(self.evidence_path, f"proof_{sid}_live_verify_{ts}.jpg")
            combo_path = os.path.join(self.evidence_path, f"proof_{sid}_identity_pair_{ts}.jpg")

            p = cv2.resize(profile_bgr, (320, 320))
            l = cv2.resize(live_bgr, (320, 320))
            cv2.putText(p, "Profile (account)", (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 2)
            cv2.putText(l, "Live (verified)", (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 2)
            combined = np.hstack([p, l])

            if cv2.imwrite(prof_path, profile_bgr):
                out["profile"] = prof_path
            if cv2.imwrite(live_path, live_bgr):
                out["live"] = live_path
            if cv2.imwrite(combo_path, combined):
                out["combined"] = combo_path
        except Exception as e:
            print(f"Warning: save_identity_pair_evidence failed: {e}")
        return out

    def detect_head_silhouette(self, frame):
        """
        Fallback detection for dark rooms. 
        Detects if a human-sized blob is moving in the frame.
        """
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        gray = cv2.GaussianBlur(gray, (21, 21), 0)

        if self.prev_gray is None or self.prev_gray.shape != gray.shape:
            self.prev_gray = gray
            return False

        # Compute difference
        frame_delta = cv2.absdiff(self.prev_gray, gray)
        thresh = cv2.threshold(frame_delta, 25, 255, cv2.THRESH_BINARY)[1]
        thresh = cv2.dilate(thresh, None, iterations=2)
        
        # Find contours
        contours, _ = cv2.findContours(thresh.copy(), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        
        movement_detected = False
        for contour in contours:
            if cv2.contourArea(contour) < 500: # Minimum movement size
                continue
            movement_detected = True
            break

        self.prev_gray = gray
        return movement_detected

    def calculate_ear(self, eye_points, landmarks):
        """Calculate Eye Aspect Ratio"""
        # Vertical distances
        A = np.linalg.norm(np.array([landmarks[eye_points[1]].x, landmarks[eye_points[1]].y]) - 
                           np.array([landmarks[eye_points[5]].x, landmarks[eye_points[5]].y]))
        B = np.linalg.norm(np.array([landmarks[eye_points[2]].x, landmarks[eye_points[2]].y]) - 
                           np.array([landmarks[eye_points[4]].x, landmarks[eye_points[4]].y]))
        
        # Horizontal distance
        C = np.linalg.norm(np.array([landmarks[eye_points[0]].x, landmarks[eye_points[0]].y]) - 
                           np.array([landmarks[eye_points[3]].x, landmarks[eye_points[3]].y]))
        
        ear = (A + B) / (2.0 * C)
        return ear

    def verify_eyes(self, frame, *, strict: bool = False):
        """
        Check if eyes are detected and open.
        strict=True for identity verification; live interview uses permissive thresholds.
        """
        if not has_mediapipe or not self.face_mesh:
            return True, "Eye tracking skipped (module unavailable)"

        rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        try:
            results = self.face_mesh.process(rgb_frame)

            if not results.multi_face_landmarks:
                if strict:
                    return False, "Eyes not detected. Please ensure your face is well-lit and looking directly at the camera."
                return True, "Eyes OK (landmarks unavailable)"

            landmarks = results.multi_face_landmarks[0].landmark

            left_ear = self.calculate_ear(self.LEFT_EYE, landmarks)
            right_ear = self.calculate_ear(self.RIGHT_EYE, landmarks)
            avg_ear = (left_ear + right_ear) / 2.0

            ear_min = 0.14 if strict else 0.08
            if avg_ear < ear_min:
                if strict:
                    return False, f"Eyes closed or squinting (Detected EAR: {avg_ear:.2f}). Please keep your eyes open."
                return True, "Eyes OK (soft blink)"

            return True, "Eyes matched & verified"
        except Exception as e:
            print(f"Eye tracking exception: {e}")
            if strict:
                return False, "Biometric system error during eye verification."
            return True, "Eyes OK (tracking error ignored in interview)"

    def _is_head_pitch_down(self, landmarks) -> bool:
        """
        Heuristic: head tilted toward desk/phone — chin and nose vertically compressed vs face height.
        Wired headset mics near the chin are common; use a stricter threshold during live interview.
        """
        try:
            chin = landmarks[152]
            nose = landmarks[1]
            brow = landmarks[10]
            face_len = max(float(chin.y - brow.y), 0.04)
            chin_nose = float(chin.y - nose.y)
            if chin_nose / face_len < 0.11:
                return True
            eye_mid_y = (float(landmarks[33].y) + float(landmarks[263].y)) / 2.0
            if float(nose.y) > eye_mid_y + 0.075:
                return True
            return False
        except Exception:
            return False

    def analyze_face_quality(self, frame):
        """
        Analyze image quality: Brightness, Blur, and Centering.
        Returns: Success (bool), Message (str)
        """
        try:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            h, w = gray.shape

            # 1. Lighting (Brightness)
            brightness = np.mean(gray)
            
            # ROI Brightness (Face Area)
            h, w = gray.shape
            cy, cx = h // 2, w // 2
            roi = gray[max(0, cy-150):min(h, cy+150), max(0, cx-150):min(w, cx+150)]
            avg_roi = np.mean(roi) if roi.size > 0 else brightness

            # 1a. Pitch Black
            if brightness < 1.0: 
                return False, "Camera feed is too dark. Please check lighting.", True 
            
            # 1b. Backlighting (Strong light behind candidate)
            # Relaxed from 50 to 80 to allow more environmental variance
            if brightness > avg_roi + 80:
                 return False, "Strong background light detected. Please face the light source for better recognition.", False

            if brightness > 252: 
                return False, "Lighting is too bright (overexposed).", False

            # 2. Focus (Blur via Laplacian Variance)
            variance = cv2.Laplacian(gray, cv2.CV_64F).var()
            if variance < 20: 
                print(f"Warning: Low focus variance: {variance:.2f}, allowing anyway for robust auth.")
                # We do not fail verification just because of camera blur anymore
                pass

            return True, "Quality OK", False
        except Exception as e:
            # Consistent return of (bool, str, bool)
            return False, f"Quality Analysis Failure: {str(e)}", False

    def _extract_face_hist(self, frame):
        """Helper to extract normalized face histogram using Haarcascades."""
        try:
            if frame is None: return None
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            
            # Use initialized cascades
            faces = self.face_cascade.detectMultiScale(gray, 1.3, 5)
            if len(faces) == 0:
                faces = self.face_cascade_alt2.detectMultiScale(gray, 1.3, 5)
                
            if len(faces) == 0:
                return None
                
            faces = sorted(faces, key=lambda f: f[2]*f[3], reverse=True)
            (x, y, w, h) = faces[0]
            roi = gray[y:y+h, x:x+w]
            
            hist = cv2.calcHist([roi], [0], None, [256], [0, 256])
            cv2.normalize(hist, hist, 0, 1, cv2.NORM_MINMAX)
            return hist
        except:
            return None

    def compare_profiles(self, profile_frame, live_frame):
        """
        Profile vs live: shared face + periocular (eye-region) scoring (see identity_compare).
        Returns (matched, distance, feedback, is_low_light) where distance = 1 - combined_score
        for compatibility with callers that treat smaller distance as closer match.
        """
        try:
            q_results = self.analyze_face_quality(live_frame)
            is_low_light = q_results[2] if len(q_results) > 2 else False

            from identity_compare import compare_histogram_identity

            ok, msg, fc, ee, combined, _code = compare_histogram_identity(
                profile_frame, live_frame, mode="continuous"
            )
            comb = float(combined) if combined is not None else float(fc or 0.0)
            dist = max(0.0, 1.0 - comb)
            if ok:
                return True, dist, msg, is_low_light
            return False, dist, msg, is_low_light
        except Exception as e:
            return False, 0.0, f"Verification System Error: {str(e)}", False

    def _get_landmarks_ratios(self, frame):
        """Helper to get facial geometry ratios using MediaPipe"""
        if not has_mediapipe or not self.face_mesh:
            return None
            
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        res = self.face_mesh.process(rgb)
        if not res.multi_face_landmarks:
            return None
            
        lm = res.multi_face_landmarks[0].landmark
        
        # 1. Eye Distance (33 to 263)
        eye_dist = np.linalg.norm(np.array([lm[33].x, lm[33].y]) - np.array([lm[263].x, lm[263].y]))
        
        # 2. Nose to Chin (1 to 152)
        nose_chin = np.linalg.norm(np.array([lm[1].x, lm[1].y]) - np.array([lm[152].x, lm[152].y]))
        
        # 3. Mouth Width (61 to 291)
        mouth_width = np.linalg.norm(np.array([lm[61].x, lm[61].y]) - np.array([lm[291].x, lm[291].y]))
        
        # 4. Face Width (Side to side: 234 to 454)
        face_width = np.linalg.norm(np.array([lm[234].x, lm[234].y]) - np.array([lm[454].x, lm[454].y]))
        
        # Ratios (Normalized by eye distance to be scale invariant)
        if eye_dist < 0.001: return None
        return {
            "eye_dist": eye_dist,
            # EYE-CENTRIC STRUCTURAL ID: Ratios within the orbital region
            "eye_to_brow_ratio": np.linalg.norm(np.array([lm[33].x, lm[33].y]) - np.array([lm[70].x, lm[70].y])) / eye_dist,
            "inter_ocular_ratio": eye_dist # Absolute eye-distance is scale-normalized later
        }

    def _compare_landmarks(self, img1, img2):
        """Strict 'Face Marking' comparison via Geometric Ratios"""
        r1 = self._get_landmarks_ratios(img1)
        r2 = self._get_landmarks_ratios(img2)
        
        if not r1 or not r2:
            print("Warning: Could not extract landmarks from one of the frames.")
            return False, 0.0
            
        # Calculate deviation (EYE-CENTRIC ONLY as requested: "eyes enough")
        # Focusing on inter-ocular and orbital bone structure
        diffs = [
            abs(r1["eye_to_brow_ratio"] - r2["eye_to_brow_ratio"]) / r1["eye_to_brow_ratio"]
        ]
        
        # Primary check: Inter-ocular distance consistency
        # Normalized by facial bounding box size in a real world, 
        # but here we use the ratio of eye-to-brow segment as the primary biometric.
        avg_diff = sum(diffs) / len(diffs)
        print(f"DEBUG: Eye-Centric Marking Deviation: {avg_diff:.4f}")
        
        # Threshold: 0.40 (Inclusive: significantly relaxed from 0.25 to handle high-distortion lens)
        # Human face ratios between different people typically deviate by more than 50%
        return (avg_diff < 0.40), (1.0 - avg_diff)

    def _compare_cv2_basic(self, img1, img2):
        """Basic OpenCV comparison using Histogram correlation as a last resort."""
        # Convert to HSV for better color-based matching
        hsv1 = cv2.cvtColor(img1, cv2.COLOR_BGR2HSV)
        hsv2 = cv2.cvtColor(img2, cv2.COLOR_BGR2HSV)
        
        # Calculate histograms
        hist1 = cv2.calcHist([hsv1], [0, 1], None, [50, 60], [0, 180, 0, 256])
        hist2 = cv2.calcHist([hsv2], [0, 1], None, [50, 60], [0, 180, 0, 256])
        
        cv2.normalize(hist1, hist1, 0, 1, cv2.NORM_MINMAX)
        cv2.normalize(hist2, hist2, 0, 1, cv2.NORM_MINMAX)
        
        # Correlation: 1.0 is perfect match
        score = cv2.compareHist(hist1, hist2, cv2.HISTCMP_CORREL)
        print(f"DEBUG: CV2 Histogram Correlation: {score:.4f}")
        
        # Extremely forgiving threshold to allow users in poor conditions to pass if standard models fail
        # 0.10 correlation means roughly any two human faces with similar skin tone/lighting will match.
        return (score > 0.10), score

    def _compare_face_rec(self, profile_frame, live_frame):
        # Existing face-recognition logic moved here
        p_id = hash(profile_frame.tobytes()[:1000])
        if self.active_profile_id == p_id and self.active_profile_encoding is not None:
            p_enc = self.active_profile_encoding
        else:
            p_rgb = cv2.cvtColor(profile_frame, cv2.COLOR_BGR2RGB)
            p_boxes = face_recognition.face_locations(p_rgb)
            if not p_boxes and has_mediapipe:
                # Fallback to MediaPipe for profile detection if HOG fails
                results = self.face_mesh.process(p_rgb)
                if results.multi_face_landmarks:
                    h, w = profile_frame.shape[:2]
                    # Create a rough box from landmarks
                    lms = results.multi_face_landmarks[0].landmark
                    xs = [lm.x * w for lm in lms]
                    ys = [lm.y * h for lm in lms]
                    p_boxes = [(int(min(ys)), int(max(xs)), int(max(ys)), int(min(xs)))]
            
            if not p_boxes: 
                return False, 1.0, "Identity Error: Could not detect a clear face in your profile photo. Please re-upload a clear front-facing photo."
            
            p_encs = face_recognition.face_encodings(p_rgb, p_boxes)
            if not p_encs:
                return False, 1.0, "Identity Error: Found face box but failed to generate biometric encoding for profile photo."
            
            p_enc = p_encs[0]
            self.active_profile_encoding = p_enc
            self.active_profile_id = p_id

        l_rgb = cv2.cvtColor(live_frame, cv2.COLOR_BGR2RGB)
        l_boxes = face_recognition.face_locations(l_rgb, model="hog")
        if not l_boxes and has_mediapipe:
             # MediaPipe Fallback for Live Frame (Much more robust in low light than HOG)
             results = self.face_mesh.process(l_rgb)
             if results.multi_face_landmarks:
                 h, w = live_frame.shape[:2]
                 lms = results.multi_face_landmarks[0].landmark
                 xs = [lm.x * w for lm in lms]
                 ys = [lm.y * h for lm in lms]
                 # Convert landmarks to FaceRec box format (top, right, bottom, left)
                 l_boxes = [(int(min(ys)), int(max(xs)), int(max(ys)), int(min(xs)))]
        
        if not l_boxes: return False, 1.0, "STAGE_FAILED_LiveFaceNotFound"
        
        l_encs = face_recognition.face_encodings(l_rgb, l_boxes)
        if not l_encs:
             return False, 1.0, "STAGE_FAILED_LiveFaceEncodingError"
        l_enc = l_encs[0]
        
        distance = np.linalg.norm(p_enc - l_enc)
        match = distance < 0.65 # Highly permissive tolerance (up from 0.60)
        if match:
            return True, distance, "Verified"
        else:
            return False, distance, "STAGE_FAILED_Mismatch"

    def _compare_groq_vision(self, img1, img2):
        """Use Llama-3.2 Vision to compare two faces side-by-side"""
        # Create side-by-side comparison image
        h1, w1 = img1.shape[:2]
        h2, w2 = img2.shape[:2]
        combined = np.zeros((max(h1, h2), w1 + w2, 3), dtype=np.uint8)
        combined[:h1, :w1] = img1
        combined[:h2, w1:w1+w2] = img2
        
        _, buffer = cv2.imencode('.jpg', combined)
        b64_image = base64.b64encode(buffer).decode('utf-8')
        
        prompt = "Attached is a side-by-side comparison of two faces. The left is the profile photo, and the right is the live authentication photo. Are they the SAME person? Answer ONLY with a JSON object: {\"match\": true/false, \"confidence\": 0.0-1.0, \"reason\": \"short reason\"}"
        
        response = self.client.chat.completions.create(
            model="llama-3.2-11b-vision-preview",
            messages=[
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/jpeg;base64,{b64_image}"}
                        }
                    ]
                }
            ],
            temperature=0.0, # Highest consistency
            response_format={"type": "json_object"}
        )
        
        res = json.loads(response.choices[0].message.content)
        match = res.get("match", False)
        # Trust LLM if confidence > 0.80 for more robust fallback
        if match and res.get("confidence", 0) > 0.80:
            return True, 0.2, "Identity Verified (Vision AI)"
        return False, 1.0, res.get("reason", "Identity Profile Mismatch (Vision AI)")

    def process_frame(self, frame):
        """
        Process a single frame from the frontend.
        Returns analysis results.
        """
        # Ensure models are ready
        if self.model is None or self.face_mesh is None:
            self._lazy_load_models()

        # Ensure we only process one frame at a time to avoid CPU spikes
        if not self.processing_lock.acquire(blocking=False):
            return {"face_detected": True, "skipping": True} # Assume face is there if busy
            
        try:
            if not hasattr(self, 'running'): self.running = False
            self.frame_count += 1
            if self.frame_count % 10 == 0:
                print(f"🔍 Proctoring Heartbeat: Frame {self.frame_count} | Violations: {len(self.violations)}")
                
            if self.frame_count % self.snapshot_interval == 0:
                self.record_event("snapshot", "Routine session monitoring snapshot.", "LOW", frame)

            result = {
                "face_detected": False,
                "current_warning": None
            }
            if self.should_terminate:
                result["should_terminate"] = True
                result["termination_reason"] = self.termination_reason
                return result
            person_boxes: list = []
            gadget_detected = False
            detected_label = None
            
            # 1. Face & Movement Detection (Using MediaPipe as primary)
            if has_mediapipe and self.face_mesh:
                rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                mp_results = self.face_mesh.process(rgb_frame)
                
                if mp_results.multi_face_landmarks:
                    self.consecutive_no_face = 0
                    result["face_detected"] = True
                    
                    mp_face_count = _mediapipe_distinct_face_count(mp_results.multi_face_landmarks)
                    if mp_face_count > 1:
                        self.consecutive_multi_face += 1
                        warn_limit = int(getattr(self, "MULTI_PERSON_WARN_FRAMES", 18))
                        if self.consecutive_multi_face >= warn_limit:
                            msg = (
                                "Multiple people detected in frame — please ensure you are alone on camera."
                            )
                            face_boxes = _landmark_face_boxes(
                                mp_results.multi_face_landmarks, frame.shape
                            )
                            self.record_event(
                                "MULTIPLE_PEOPLE_WARN",
                                msg,
                                "HIGH",
                                frame,
                                boxes=face_boxes,
                            )
                            self.multi_face_counts += 1
                            result["current_warning"] = f"⚠️ {msg}"
                            self.consecutive_multi_face = 0
                        elif self.consecutive_multi_face >= 4:
                            result["current_warning"] = (
                                "⚠️ Checking for extra people in frame — stay alone on camera."
                            )
                    else:
                        if self.consecutive_multi_face > 0:
                            self.consecutive_multi_face -= 1
                        
                        # Head orientation — only warn after sustained turn away (not every frame)
                        landmarks = mp_results.multi_face_landmarks[0].landmark
                        nose = landmarks[1]
                        l_eye = landmarks[33]
                        r_eye = landmarks[263]

                        denom = (r_eye.x - l_eye.x)
                        if denom != 0:
                            h_ratio = (nose.x - l_eye.x) / denom
                            if h_ratio < 0.12 or h_ratio > 0.88:
                                self.consecutive_looking_away += 1
                                if self.consecutive_looking_away >= 12:
                                    self.record_event("LOOKING_AWAY", "Candidate looking away frequently", "MEDIUM", frame)
                                    result["current_warning"] = "⚠️ Please look directly at the screen."
                            else:
                                if self.consecutive_looking_away > 0:
                                    self.consecutive_looking_away -= 1

                        # Centering — only when clearly off-center
                        if nose.x < 0.12 or nose.x > 0.88:
                            if not hasattr(self, "consecutive_off_center"):
                                self.consecutive_off_center = 0
                            self.consecutive_off_center += 1
                            if self.consecutive_off_center >= 8:
                                result["current_warning"] = "⚠️ Please center yourself in front of the camera."
                        elif hasattr(self, "consecutive_off_center") and self.consecutive_off_center > 0:
                            self.consecutive_off_center -= 1

                        # Live interview: do not nag about blinking / EAR (headset & lighting vary)
                        live_stage = getattr(self, "current_stage", "interview") in ("interview", "code")
                        if not live_stage:
                            eyes_ok, eye_msg = self.verify_eyes(frame, strict=True)
                            if not eyes_ok:
                                result["current_warning"] = f"⚠️ {eye_msg}"
                        # Skip looking-down heuristics during live interview — wired headset mics
                        # sit near the chin and trigger false positives.
                        elif getattr(self, "consecutive_looking_down", 0) > 0:
                            self.consecutive_looking_down -= 1
                    
                    self.face_missing_since = None # RESET TIMER
                else:
                    # MediaPipe failed, try Cascade as primary fallback
                    gray_fallback = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                    f_check = self.face_cascade.detectMultiScale(gray_fallback, 1.1, 4)
                    if len(f_check) > 0:
                        self.consecutive_no_face = 0
                        result["face_detected"] = True
                        self.face_missing_since = None # RESET
                        # Added: Centering Check for Cascade
                        (xf, yf, wf, hf) = f_check[0]
                        ih, iw = frame.shape[:2]
                        face_center_x = xf + wf / 2
                        if face_center_x < iw * 0.2 or face_center_x > iw * 0.8:
                            result["current_warning"] = "⚠️ Please look directly at the camera (Centered)."
                    else:
                        # Cascade failed. Final attempt: silhouette detection
                        if self.detect_head_silhouette(frame):
                             self.consecutive_no_face = 0
                             result["face_detected"] = True
                             self.face_missing_since = None # RESET
                        else:
                            self._register_face_missing(result, frame)

            else:
                # Fallback to Cascade
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
                gray = clahe.apply(gray)
                
                # Try alt2 first (often more robust to different lighting)
                faces = self.face_cascade_alt2.detectMultiScale(gray, 1.05, 3, minSize=(20, 20))
                if len(faces) == 0:
                    faces = self.face_cascade.detectMultiScale(gray, 1.05, 3, minSize=(20, 20))
                
                if len(faces) == 0:
                     if self.detect_head_silhouette(frame):
                         self.consecutive_no_face = 0
                         result["face_detected"] = True
                         self.face_missing_since = None # RESET
                     else:
                        self._register_face_missing(result, frame)
                else:
                    self.consecutive_no_face = 0
                    result["face_detected"] = True
                    self.face_missing_since = None # RESET
                    cascade_centers = [(x + w / 2, y + h / 2) for x, y, w, h in faces]
                    cascade_count = _face_centers_separated(cascade_centers, frame.shape)
                    if cascade_count > 1:
                        self.consecutive_multi_face += 1
                        warn_limit = int(getattr(self, "MULTI_PERSON_WARN_FRAMES", 18))
                        if self.consecutive_multi_face >= warn_limit:
                            msg = "Multiple people detected (face scan) — remain alone on camera."
                            cascade_boxes = [
                                ("FACE", int(x), int(y), int(x + w), int(y + h), (0, 255, 255))
                                for x, y, w, h in faces
                            ]
                            self.record_event(
                                "MULTIPLE_FACES_WARN", msg, "HIGH", frame, boxes=cascade_boxes
                            )
                            self.multi_face_counts += 1
                            result["current_warning"] = f"⚠️ {msg}"
                            self.consecutive_multi_face = 0
                        elif self.consecutive_multi_face >= 4:
                            result["current_warning"] = (
                                "⚠️ Checking for extra faces in frame — only you should be visible."
                            )
                    else:
                        if self.consecutive_multi_face > 0:
                            self.consecutive_multi_face -= 1

            # 2. Object Detection (Phone/Gadgets) - RUN ALWAYS
            if self.model:
                # Run YOLO inference
                results = self.model(frame, verbose=False, conf=0.20)
                
                # Track boxes for proof capture
                detected_boxes = []
                for r in results:
                    for box in r.boxes:
                        try:
                            cls_id = int(box.cls[0].item())
                            conf = float(box.conf[0].item())
                            xyxy = box.xyxy[0].tolist()
                            x1, y1, x2, y2 = map(int, xyxy)
                            
                            color = (0, 255, 0) # Green for person
                            label = "Person"

                            if cls_id == 0 and conf > 0.40:
                                person_boxes.append((x1, y1, x2, y2, conf))
                                detected_boxes.append((label, x1, y1, x2, y2, color))
                                
                            # COCO 80: phone, laptop, keyboard, remote, TV. Wired earphones/headphones allowed (see helper).
                            PROHIBITED_GADGETS = {
                                67: "MOBILE PHONE",
                                63: "LAPTOP",
                                65: "REMOTE/HANDHELD DEVICE",
                                66: "KEYBOARD",
                                62: "TV/MONITOR",
                            }
                            
                            if cls_id in PROHIBITED_GADGETS:
                                if _is_candidate_desk_setup_not_cheating(
                                    frame, x1, y1, x2, y2, cls_id
                                ):
                                    continue
                                if _is_allowed_wired_audio_gadget(
                                    frame, x1, y1, x2, y2, cls_id
                                ):
                                    continue
                                if cls_id in (65, 67) and not _is_obvious_handheld_gadget(
                                    frame, x1, y1, x2, y2, cls_id
                                ):
                                    continue
                                if cls_id in (62, 63, 66):
                                    min_conf = 0.42
                                elif cls_id == 67:
                                    min_conf = 0.38
                                elif cls_id == 65:
                                    min_conf = 0.36
                                else:
                                    min_conf = 0.30
                                if conf > min_conf:
                                    gadget_detected = True
                                    detected_label = PROHIBITED_GADGETS[cls_id]
                                    top_conf = conf
                                    detected_boxes.append((detected_label, x1, y1, x2, y2, (0, 0, 255))) # Red for gadgets
                                
                            elif cls_id == 73 and conf > 0.30: # Research material
                                gadget_detected = True
                                detected_label = "RESEARCH MATERIAL"
                                top_conf = conf
                                detected_boxes.append((detected_label, x1, y1, x2, y2, (0, 165, 255))) # Orange

                        except Exception:
                            continue 

                distinct_people = _distinct_person_boxes(person_boxes, frame.shape)
                if len(distinct_people) > 1:
                    result["face_detected"] = True
                    if not hasattr(self, 'consecutive_yolo_people'): self.consecutive_yolo_people = 0
                    self.consecutive_yolo_people += 1
                    warn_limit = int(getattr(self, "MULTI_PERSON_WARN_FRAMES", 18))
                    if self.consecutive_yolo_people >= warn_limit:
                        msg = (
                            "Multiple people detected in frame — interview terminated."
                        )
                        self.record_event(
                            "MULTIPLE_PEOPLE_YOLO",
                            msg,
                            "CRITICAL",
                            frame,
                            boxes=detected_boxes,
                        )
                        self.multi_face_counts += 1
                        result["current_warning"] = f"⚠️ {msg}"
                        self.consecutive_yolo_people = 0
                    elif self.consecutive_yolo_people >= 5:
                        result["current_warning"] = (
                            "⚠️ Checking for extra people in frame — remain centered and alone."
                        )
                else:
                    if hasattr(self, 'consecutive_yolo_people') and self.consecutive_yolo_people > 0:
                        self.consecutive_yolo_people -= 1

                if gadget_detected:
                    self.consecutive_phone += 1
                    gadget_limit = int(getattr(self, "GADGET_TERMINATE_FRAMES", 3))
                    if self.consecutive_phone >= gadget_limit:
                        self.record_event(
                            "CHEATING_DEVICE",
                            f"Prohibited object ({detected_label}) detected — interview terminated. "
                            "Wired earphones/headphones (with or without boom mic) are allowed; phones, tablets, laptops, and other gadgets are not.",
                            "CRITICAL",
                            frame,
                            boxes=detected_boxes,
                        )
                        result["current_warning"] = (
                            f"Interview ended: prohibited item detected ({detected_label}). "
                            "Only wired earphones or wired headphones (including headset microphones) are permitted."
                        )
                        self.consecutive_phone = 0
                    else:
                        self.record_event(
                            "CHEATING_DEVICE_WARN",
                            f"Prohibited gadget detected: {detected_label}.",
                            "HIGH",
                            frame,
                            boxes=detected_boxes,
                        )
                        result["current_warning"] = (
                            f"⚠️ Remove prohibited item ({detected_label}) — session will end if it stays in frame."
                        )
                else:
                    if self.consecutive_phone > 0:
                        self.consecutive_phone -= 1
            
            # Continuous identity re-check disabled during live interview — too many false positives
            # (lighting, angle, glasses). Identity is enforced once at verify_face before the session starts.
            if getattr(self, "current_stage", "interview") not in ("interview", "code"):
                if result.get("face_detected") and hasattr(self, 'reference_frame') and self.reference_frame is not None:
                    if not hasattr(self, '_identity_check_count'): self._identity_check_count = 0
                    self._identity_check_count += 1
                    if self._identity_check_count >= 3:
                        self._identity_check_count = 0
                        matched, distance, feedback, is_low_light = self.compare_profiles(self.reference_frame, frame)
                        self._last_identity_match = bool(matched)
                        self._identity_compared_once = True
                        if is_low_light:
                            result["low_light"] = True
                        if matched:
                            self.consecutive_identity_mismatch = 0
                            if distance < 0.45:
                                self.high_conf_matches += 1
                                if self.high_conf_matches >= 5:
                                    self.reference_frame = frame.copy()
                                    self.high_conf_matches = 0
                                    self.active_profile_encoding = None

            result["should_terminate"] = self.should_terminate
            result["termination_reason"] = self.termination_reason
            if (
                getattr(self, "current_stage", "interview") not in ("interview", "code")
                and getattr(self, "reference_frame", None) is not None
                and getattr(self, "_identity_compared_once", False)
            ):
                result["identity_match"] = bool(
                    result.get("face_detected") and getattr(self, "_last_identity_match", False)
                )
            return result
        except Exception as e:
            print(f"Critical error in proctor_frame: {e}")
            return {"face_detected": True, "should_terminate": False}
        finally:
            self.processing_lock.release()

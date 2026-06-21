"""
Shared profile vs live face scoring for verify_face and proctoring.

Uses face-aligned grayscale (fixed size), mild illumination flattening, CLAHE,
then histogram correlation on (1) full face and (2) periocular (eyes + brows).

Profile photos and webcam frames often differ in lighting, mirror orientation, and
crop — we align both with the same detection pass, retry with a horizontal flip,
and use practical thresholds so the same person is not rejected.
"""
from __future__ import annotations

import os
from typing import Optional, Tuple

import cv2
import numpy as np

_FACE_ALIGN = 128
_HAS_FACE_REC: Optional[bool] = None


def _face_recognition_available() -> bool:
    global _HAS_FACE_REC
    if _HAS_FACE_REC is None:
        try:
            import face_recognition  # noqa: F401
            _HAS_FACE_REC = True
        except ImportError:
            _HAS_FACE_REC = False
    return _HAS_FACE_REC


def _face_encoding_distance(
    profile_bgr: np.ndarray,
    live_bgr: np.ndarray,
    *,
    profile_enc: Optional[np.ndarray] = None,
) -> Tuple[Optional[float], str]:
    """
    dlib/face_recognition L2 distance between profile and live encodings.
    Same person is typically < 0.55; different people are usually > 0.65.
    """
    if not _face_recognition_available():
        return None, "UNAVAILABLE"

    import face_recognition

    def _encode(bgr: np.ndarray) -> Tuple[Optional[np.ndarray], str]:
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        boxes = face_recognition.face_locations(rgb, model="hog")
        if not boxes:
            return None, "NO_FACE"
        encs = face_recognition.face_encodings(rgb, boxes)
        if not encs:
            return None, "ENCODE_FAIL"
        return encs[0], "OK"

    if profile_enc is not None:
        p_enc = profile_enc
    else:
        p_enc, p_code = _encode(profile_bgr)
        if p_enc is None:
            return None, f"PROFILE_{p_code}"
    l_enc, l_code = _encode(live_bgr)
    if l_enc is None:
        return None, f"LIVE_{l_code}"
    return float(np.linalg.norm(p_enc - l_enc)), "OK"


def encode_profile_face(profile_bgr: np.ndarray) -> Tuple[Optional[np.ndarray], str]:
    """Pre-compute profile encoding once per verify request (avoids repeated HOG passes)."""
    if not _face_recognition_available():
        return None, "UNAVAILABLE"
    import face_recognition

    rgb = cv2.cvtColor(profile_bgr, cv2.COLOR_BGR2RGB)
    boxes = face_recognition.face_locations(rgb, model="hog")
    if not boxes:
        return None, "NO_FACE"
    encs = face_recognition.face_encodings(rgb, boxes)
    if not encs:
        return None, "ENCODE_FAIL"
    return encs[0], "OK"


def _clahe_gray(gray: np.ndarray) -> np.ndarray:
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    return clahe.apply(gray)


def _largest_face_rect(gray: np.ndarray, *, is_profile: bool) -> Optional[Tuple[int, int, int, int]]:
    scale = 1.05 if is_profile else 1.08
    neighbors = 3 if is_profile else 4
    min_s = (40, 40) if is_profile else (48, 48)
    path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    path_alt = cv2.data.haarcascades + "haarcascade_frontalface_alt2.xml"
    cascade = cv2.CascadeClassifier(path)
    cascade_alt = cv2.CascadeClassifier(path_alt)
    faces = cascade.detectMultiScale(gray, scaleFactor=scale, minNeighbors=neighbors, minSize=min_s)
    if len(faces) == 0:
        faces = cascade_alt.detectMultiScale(gray, scaleFactor=scale, minNeighbors=neighbors, minSize=min_s)
    if len(faces) == 0:
        return None
    faces = sorted(faces, key=lambda f: f[2] * f[3], reverse=True)
    x, y, w, h = faces[0]
    return int(x), int(y), int(w), int(h)


def _align_face_gray(bgr: np.ndarray, *, is_profile: bool) -> Optional[np.ndarray]:
    """Largest frontal face → margin crop → resize → illumination normalize → CLAHE."""
    if bgr is None or bgr.size == 0:
        return None
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    rect = _largest_face_rect(gray, is_profile=is_profile)
    if rect is None:
        return None
    x, y, w, h = rect
    mh, mw = gray.shape[:2]
    pad_x = max(1, int(0.1 * w))
    pad_y = max(1, int(0.1 * h))
    x0 = max(0, x - pad_x)
    y0 = max(0, y - pad_y)
    x1 = min(mw, x + w + pad_x)
    y1 = min(mh, y + h + pad_y)
    crop = gray[y0:y1, x0:x1]
    if crop.size < 400 or crop.shape[0] < 20 or crop.shape[1] < 20:
        return None
    aligned = cv2.resize(crop, (_FACE_ALIGN, _FACE_ALIGN), interpolation=cv2.INTER_AREA)
    blur = cv2.GaussianBlur(aligned, (0, 0), sigmaX=9, sigmaY=9)
    blur = np.maximum(blur.astype(np.float32), 4.0)
    norm = aligned.astype(np.float32) / blur
    norm = np.clip(norm * 88.0, 0, 255).astype(np.uint8)
    return _clahe_gray(norm)


def _align_face_gray_robust(bgr: np.ndarray) -> Optional[np.ndarray]:
    """Try profile-tuned then live-tuned detection so stored photos and webcam both align."""
    for is_profile in (True, False):
        aligned = _align_face_gray(bgr, is_profile=is_profile)
        if aligned is not None:
            return aligned
    return None


def _normalized_hist(roi_gray: np.ndarray) -> Optional[np.ndarray]:
    if roi_gray is None or roi_gray.size < 80:
        return None
    hist = cv2.calcHist([roi_gray], [0], None, [256], [0, 256])
    cv2.normalize(hist, hist, alpha=0, beta=1, norm_type=cv2.NORM_MINMAX)
    return hist


def extract_face_and_periocular_histograms(
    bgr: np.ndarray, *, is_profile: bool
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray]]:
    """Returns (face_hist, periocular_hist) from aligned 128×128 face."""
    aligned = _align_face_gray(bgr, is_profile=is_profile)
    if aligned is None:
        aligned = _align_face_gray_robust(bgr)
    if aligned is None:
        return None, None
    face_hist = _normalized_hist(aligned)
    if face_hist is None:
        return None, None
    eye_h = max(int(aligned.shape[0] * 0.45), 28)
    if aligned.shape[0] < 56:
        return face_hist, None
    peri = aligned[0:eye_h, :]
    eye_hist = _normalized_hist(peri)
    return face_hist, eye_hist


def _histograms_for_pair(
    profile_bgr: np.ndarray, live_bgr: np.ndarray
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray]]:
    """Extract histograms using the same robust alignment for profile and live."""
    p_aligned = _align_face_gray_robust(profile_bgr)
    l_aligned = _align_face_gray_robust(live_bgr)
    if p_aligned is None or l_aligned is None:
        return None, None, None, None
    pf = _normalized_hist(p_aligned)
    lf = _normalized_hist(l_aligned)
    if pf is None or lf is None:
        return None, None, None, None
    eye_h = max(int(p_aligned.shape[0] * 0.45), 28)
    pe = _normalized_hist(p_aligned[0:eye_h, :]) if p_aligned.shape[0] >= 56 else None
    le = _normalized_hist(l_aligned[0:eye_h, :]) if l_aligned.shape[0] >= 56 else None
    return pf, pe, lf, le


def _aligned_face_mae(profile_bgr: np.ndarray, live_bgr: np.ndarray) -> Optional[float]:
    g1 = _align_face_gray_robust(profile_bgr)
    g2 = _align_face_gray_robust(live_bgr)
    if g1 is None or g2 is None:
        return None
    return float(np.mean(cv2.absdiff(g1, g2))) / 255.0


def _orb_support_score(profile_bgr: np.ndarray, live_bgr: np.ndarray) -> float:
    g1 = _align_face_gray_robust(profile_bgr)
    g2 = _align_face_gray_robust(live_bgr)
    if g1 is None or g2 is None:
        return 0.0
    orb = cv2.ORB_create(280, scaleFactor=1.2, nlevels=5, edgeThreshold=12)
    kp1, d1 = orb.detectAndCompute(g1, None)
    kp2, d2 = orb.detectAndCompute(g2, None)
    if d1 is None or d2 is None or len(kp1) < 6 or len(kp2) < 6:
        return 0.0
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
    raw = bf.knnMatch(d1, d2, k=2)
    good = 0
    for pair in raw:
        if len(pair) != 2:
            continue
        m, n = pair
        if m.distance < 0.78 * n.distance:
            good += 1
    denom = max(min(len(kp1), len(kp2)), 1)
    return float(good) / float(denom)


def _compare_histogram_identity_once(
    profile_bgr: np.ndarray,
    live_bgr: np.ndarray,
    *,
    mode: str = "continuous",
) -> Tuple[bool, str, float, Optional[float], Optional[float], str]:
    verify = (mode or "continuous").lower() == "verify"

    pf, pe, lf, le = _histograms_for_pair(profile_bgr, live_bgr)

    if pf is None:
        return False, "No clear face found in your profile photo.", 0.0, None, None, "NO_FACE_PROFILE"
    if lf is None:
        return False, "No clear face detected in the camera image.", 0.0, None, None, "NO_FACE_LIVE"

    fc = float(cv2.compareHist(pf, lf, cv2.HISTCMP_CORREL))

    if verify:
        face_min = float(os.environ.get("FACE_VERIFY_MIN_CORREL", "0.38"))
        combined_min = float(os.environ.get("FACE_VERIFY_COMBINED_MIN", "0.36"))
        eye_min = float(os.environ.get("FACE_VERIFY_EYE_MIN_CORREL", "0.32"))
        mae_max = float(os.environ.get("FACE_VERIFY_MAX_MAE", "0.42"))
        orb_min = float(os.environ.get("FACE_VERIFY_ORB_MIN", "0.06"))
        reject_face = float(os.environ.get("FACE_VERIFY_REJECT_FACE", "0.22"))
        reject_eye = float(os.environ.get("FACE_VERIFY_REJECT_EYE", "0.18"))
    else:
        face_min = float(os.environ.get("FACE_MATCH_MIN_CORREL", "0.34"))
        combined_min = float(os.environ.get("FACE_MATCH_COMBINED_MIN", "0.36"))
        eye_min = float(os.environ.get("FACE_MATCH_EYE_MIN_CORREL", "0.28"))
        orb_min = float(os.environ.get("FACE_MATCH_ORB_MIN", "0.08"))
        mae_max = 1.0
        reject_face = 0.0
        reject_eye = 0.0

    ee: Optional[float] = None
    combined: Optional[float] = None
    mae_v: Optional[float] = None
    orb_s_v = 0.0

    if pe is not None and le is not None:
        ee = float(cv2.compareHist(pe, le, cv2.HISTCMP_CORREL))
        combined = 0.38 * fc + 0.62 * ee

        if verify:
            if fc < reject_face and (ee is None or ee < reject_eye):
                return (
                    False,
                    f"Face does not match your profile photo (face={fc:.2f}, eyes={(ee if ee is not None else 0):.2f}). "
                    "The person on camera must be the same as in your account profile picture.",
                    fc,
                    ee,
                    combined,
                    "FACE_MISMATCH",
                )
            # Same person: eyes + face region both reasonably match (lighting tolerant)
            eye_person_ok = (
                ee is not None
                and fc >= (face_min - 0.12)
                and ee >= (eye_min - 0.12)
                and (combined is None or combined >= (combined_min - 0.10))
            )
            if eye_person_ok:
                return True, "Identity verified.", fc, ee, combined, "MATCH"
            mae_v = _aligned_face_mae(profile_bgr, live_bgr)
            orb_s_v = _orb_support_score(profile_bgr, live_bgr)
            if mae_v is not None and mae_v > mae_max and fc < (face_min - 0.06) and (ee is None or ee < (eye_min - 0.06)):
                return (
                    False,
                    f"Different person detected — face structure does not match your profile (distance={mae_v:.2f}).",
                    fc,
                    ee,
                    combined,
                    "FACE_MISMATCH",
                )
            strict = (
                fc >= face_min
                and ee is not None
                and ee >= eye_min
                and combined is not None
                and combined >= combined_min
            )
            if strict:
                return True, "Identity verified.", fc, ee, combined, "MATCH"
            relaxed = (
                ee is not None
                and fc >= (face_min - 0.08)
                and ee >= (eye_min - 0.08)
                and combined is not None
                and combined >= (combined_min - 0.06)
            )
            if relaxed:
                return True, "Identity verified.", fc, ee, combined, "MATCH"
            return (
                False,
                f"Face and eye-region do not match your profile (face={fc:.2f}, eyes={(ee if ee is not None else 0):.2f}). "
                "Face the camera straight-on with even lighting.",
                fc,
                ee,
                combined,
                "FACE_MISMATCH",
            )

        # Continuous proctoring — slightly relaxed for lighting changes
        mae_v = _aligned_face_mae(profile_bgr, live_bgr)
        orb_s_v = _orb_support_score(profile_bgr, live_bgr)
        strict = fc >= face_min and ee >= eye_min and combined >= combined_min
        if strict:
            return True, "Identity verified.", fc, ee, combined, "MATCH"

        relaxed = (
            combined is not None
            and combined >= (combined_min - 0.06)
            and fc >= (face_min - 0.08)
            and ee >= (eye_min - 0.08)
            and (mae_v is None or mae_v <= mae_max)
            and orb_s_v >= orb_min
        )
        if relaxed:
            return True, "Identity verified.", fc, ee, combined, "MATCH"

        if fc >= (face_min - 0.10) and orb_s_v >= orb_min:
            return True, "Identity verified.", fc, ee, combined, "MATCH"

        return (
            False,
            f"Face and eye-region do not match your profile (face={fc:.2f}, eyes={ee:.2f}). "
            "Use the same person as your account photo, face the camera straight-on, and avoid strong backlight.",
            fc,
            ee,
            combined,
            "FACE_MISMATCH",
        )

    combined = fc
    if verify:
        if fc < reject_face:
            return (
                False,
                f"Face does not match your profile photo (similarity {fc:.2f}). "
                "Face the camera with even lighting.",
                fc,
                None,
                fc,
                "FACE_MISMATCH",
            )
        if fc >= (face_min - 0.10):
            return True, "Identity verified (face only; eye region too small).", fc, None, fc, "MATCH"
        return (
            False,
            f"Face does not match your profile photo (similarity {fc:.2f}). "
            "Use the same person as on your account, face the camera with even lighting.",
            fc,
            None,
            fc,
            "FACE_MISMATCH",
        )

    if fc >= max(face_min, combined_min) - 0.04:
        return True, "Identity verified (face only; eye region too small).", fc, None, fc, "MATCH"

    if not verify:
        mae_v = _aligned_face_mae(profile_bgr, live_bgr)
        orb_s_v = _orb_support_score(profile_bgr, live_bgr)
    if fc >= (face_min - 0.10) and orb_s_v >= orb_min:
        return True, "Identity verified.", fc, None, fc, "MATCH"

    return (
        False,
        f"Face does not match your profile photo (similarity {fc:.2f}). "
        "Use the same person as on your account, face the camera with even lighting.",
        fc,
        None,
        fc,
        "FACE_MISMATCH",
    )


def compare_histogram_identity(
    profile_bgr: np.ndarray,
    live_bgr: np.ndarray,
    *,
    mode: str = "continuous",
    profile_enc: Optional[np.ndarray] = None,
) -> Tuple[bool, str, float, Optional[float], Optional[float], str]:
    """
    Match profile still vs live frame. Tries the live frame and a horizontal flip
    (webcam mirror) and accepts the better score.
    In verify mode, also requires face_recognition encoding distance when available.
    """
    verify = (mode or "continuous").lower() == "verify"
    encoding_hard_reject = float(os.environ.get("FACE_VERIFY_ENCODING_HARD_REJECT", "0.68"))
    best_fail: Optional[Tuple[bool, str, float, Optional[float], Optional[float], str]] = None

    for candidate in (live_bgr, cv2.flip(live_bgr, 1)):
        result = _compare_histogram_identity_once(profile_bgr, candidate, mode=mode)
        ok, msg, fc, ee, combined, code = result
        if not ok:
            if best_fail is None:
                best_fail = result
            else:
                best_combined = best_fail[4] if best_fail[4] is not None else best_fail[2]
                cand_combined = combined if combined is not None else fc
                if cand_combined > best_combined:
                    best_fail = result
            continue

        if verify and _face_recognition_available():
            enc_dist, enc_code = _face_encoding_distance(
                profile_bgr, candidate, profile_enc=profile_enc
            )
            if enc_dist is None:
                if enc_code.startswith("PROFILE_"):
                    return (
                        False,
                        "No clear face found in your profile photo.",
                        fc,
                        ee,
                        combined,
                        "NO_FACE_PROFILE",
                    )
                if enc_code.startswith("LIVE_"):
                    return (
                        False,
                        "No clear face detected in the camera image.",
                        fc,
                        ee,
                        combined,
                        "NO_FACE_LIVE",
                    )
            elif enc_dist > encoding_hard_reject:
                return (
                    False,
                    f"Biometric mismatch — a different person was detected (distance={enc_dist:.2f}).",
                    fc,
                    ee,
                    combined,
                    "FACE_MISMATCH",
                )

        return result

    return best_fail if best_fail is not None else (
        False,
        "No clear face detected in the camera image.",
        0.0,
        None,
        None,
        "NO_FACE_LIVE",
    )

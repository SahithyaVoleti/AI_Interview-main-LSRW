"""Verify-mode identity checks must stay strict (no relaxed bypass)."""
import identity_compare as ic


def test_verify_mode_rejects_low_histogram_scores(monkeypatch):
    """Histogram-only pass with very low scores must fail in verify mode."""
    monkeypatch.setattr(ic, "_face_recognition_available", lambda: False)

    # Solid gray vs solid white — no meaningful face match
    import numpy as np

    profile = np.full((128, 128, 3), 120, dtype=np.uint8)
    live = np.full((128, 128, 3), 240, dtype=np.uint8)
    ok, _msg, _fc, _ee, _comb, code = ic.compare_histogram_identity(profile, live, mode="verify")
    assert ok is False
    assert code in ("FACE_MISMATCH", "NO_FACE_PROFILE", "NO_FACE_LIVE")


def test_face_recognition_availability_is_boolean():
    assert isinstance(ic._face_recognition_available(), bool)

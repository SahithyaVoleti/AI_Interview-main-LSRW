import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHARED = ROOT / "shared"
if str(SHARED) not in sys.path:
    sys.path.insert(0, str(SHARED))

from interview_shared.proxy_app import create_proxy_app

app = create_proxy_app(
    "interview-service",
    upstream_env="MONOLITH_API_URL",
    allowed_prefixes=[
        "/api/init_session",
        "/api/upload_resume",
        "/api/check_resume",
        "/api/session/",
        "/api/interview/",
        "/api/auth/verify_face",
        "/api/auth/invalidate_face_verification",
        "/api/upload_video",
        "/api/video/stream/",
        "/api/video/download/",
        "/api/report",
        "/api/download_report",
    ],
)

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5005")))

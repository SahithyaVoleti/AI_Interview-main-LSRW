import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHARED = ROOT / "shared"
if str(SHARED) not in sys.path:
    sys.path.insert(0, str(SHARED))

from interview_shared.proxy_app import create_proxy_app

app = create_proxy_app(
    "code-service",
    upstream_env="MONOLITH_API_URL",
    allowed_prefixes=[
        "/api/get_problems",
        "/api/submit_code",
        "/api/run_code",
        "/api/prep_drills",
        "/api/report_violation",
    ],
)

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5006")))

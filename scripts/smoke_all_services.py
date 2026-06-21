import json
import os
import sys
from urllib.request import Request, urlopen


SERVICES = {
    "gateway": os.environ.get("GATEWAY_URL", "http://127.0.0.1:5000/api/health"),
    "auth": os.environ.get("AUTH_URL", "http://127.0.0.1:5002/api/health"),
    "admin": os.environ.get("ADMIN_URL", "http://127.0.0.1:5003/api/health"),
    "payment": os.environ.get("PAYMENT_URL", "http://127.0.0.1:5004/api/health"),
    "interview": os.environ.get("INTERVIEW_URL", "http://127.0.0.1:5005/api/health"),
    "code": os.environ.get("CODE_URL", "http://127.0.0.1:5006/api/health"),
    "resume": os.environ.get("RESUME_URL", "http://127.0.0.1:5007/api/health"),
    "media": os.environ.get("MEDIA_URL", "http://127.0.0.1:5009/api/health"),
    "proctor": os.environ.get("PROCTOR_URL", "http://127.0.0.1:5051/api/health"),
}


def fetch(url: str) -> tuple[int, str]:
    req = Request(url, method="GET")
    with urlopen(req, timeout=10) as resp:
        return resp.status, resp.read().decode("utf-8", errors="replace")


def main() -> int:
    failed = False
    for name, url in SERVICES.items():
        try:
            code, body = fetch(url)
            payload = json.loads(body) if body.startswith("{") else {"raw": body}
            print(f"[OK] {name} {code} {payload}")
            if code >= 400:
                failed = True
        except Exception as ex:
            print(f"[FAIL] {name}: {ex}")
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

"""
Judge0 CE client — run code against stdin and optional test-case suites.

Self-hosted CE:
  JUDGE0_URL=http://YOUR_IP:2358
  JUDGE0_AUTH_TOKEN=optional

RapidAPI pay-as-you-go (Judge0 CE):
  JUDGE0_PROVIDER=rapidapi
  JUDGE0_URL=https://judge0-ce.p.rapidapi.com
  JUDGE0_RAPIDAPI_KEY=your_rapidapi_key
  JUDGE0_RAPIDAPI_HOST=judge0-ce.p.rapidapi.com   # optional; auto-set from URL
"""
from __future__ import annotations

import base64
import json
import os
import re
from typing import Any
from urllib.parse import urlparse

import requests

JUDGE0_URL = (os.environ.get("JUDGE0_URL") or os.environ.get("JUDGE0_API_URL") or "").strip().rstrip("/")
JUDGE0_PROVIDER = (os.environ.get("JUDGE0_PROVIDER") or "").strip().lower()
JUDGE0_AUTH_TOKEN = (os.environ.get("JUDGE0_AUTH_TOKEN") or "").strip()
JUDGE0_RAPIDAPI_KEY = (
    os.environ.get("JUDGE0_RAPIDAPI_KEY")
    or os.environ.get("RAPIDAPI_KEY")
    or os.environ.get("JUDGE0_API_KEY")
    or ""
).strip()
JUDGE0_RAPIDAPI_HOST = (os.environ.get("JUDGE0_RAPIDAPI_HOST") or "").strip()


def _is_rapidapi() -> bool:
    if JUDGE0_PROVIDER == "rapidapi":
        return True
    if "rapidapi.com" in JUDGE0_URL.lower():
        return True
    return bool(JUDGE0_RAPIDAPI_KEY and not JUDGE0_AUTH_TOKEN and "://" in JUDGE0_URL)


def _rapidapi_host() -> str:
    if JUDGE0_RAPIDAPI_HOST:
        return JUDGE0_RAPIDAPI_HOST
    if JUDGE0_URL:
        host = urlparse(JUDGE0_URL).netloc
        if host:
            return host
    return "judge0-ce.p.rapidapi.com"

LANGUAGE_IDS = {
    "python": 71,
    "python3": 71,
    "javascript": 63,
    "nodejs": 63,
    "java": 62,
    "c": 50,
    "cpp": 54,
    "c++": 54,
}


def judge0_configured() -> bool:
    if not JUDGE0_URL:
        return False
    if _is_rapidapi():
        return bool(JUDGE0_RAPIDAPI_KEY)
    return True


def judge0_setup_hint() -> str:
    if _is_rapidapi():
        return (
            "RapidAPI Judge0: set JUDGE0_PROVIDER=rapidapi, "
            "JUDGE0_URL=https://judge0-ce.p.rapidapi.com, and JUDGE0_RAPIDAPI_KEY in backend/.env. "
            "Get your key at https://rapidapi.com/judge0-official/api/judge0-ce"
        )
    return "Self-hosted Judge0: set JUDGE0_URL=http://YOUR_IP:2358 in backend/.env"


def language_to_id(language: str | int | None) -> int:
    if language is None:
        return 71
    if isinstance(language, int):
        return language
    key = str(language).lower().strip()
    if key.isdigit():
        return int(key)
    return LANGUAGE_IDS.get(key, 71)


def _headers() -> dict[str, str]:
    h = {"Content-Type": "application/json"}
    if _is_rapidapi():
        if JUDGE0_RAPIDAPI_KEY:
            h["x-rapidapi-key"] = JUDGE0_RAPIDAPI_KEY
            h["x-rapidapi-host"] = _rapidapi_host()
        return h
    if JUDGE0_AUTH_TOKEN:
        h["X-Auth-Token"] = JUDGE0_AUTH_TOKEN
    return h


def normalize_test_case(
    tc: dict[str, Any],
    *,
    problem_type: str = "stdin",
) -> tuple[str, str]:
    """Return (stdin string, expected output string) for one test case."""
    inp = tc.get("input", tc.get("stdin", ""))
    ptype = (problem_type or "stdin").lower()

    if ptype == "function":
        if isinstance(inp, (list, dict)):
            stdin = json.dumps(inp)
        elif isinstance(inp, str) and inp.strip().startswith(("[", "{")):
            stdin = inp.strip()
        elif inp in (None, ""):
            stdin = "[]"
        else:
            stdin = json.dumps([inp])
    elif isinstance(inp, list):
        stdin = "\n".join(str(x) for x in inp)
    elif isinstance(inp, dict):
        stdin = json.dumps(inp)
    else:
        stdin = str(inp) if inp is not None else ""

    out = tc.get("output", tc.get("expected", ""))
    if isinstance(out, (list, dict)):
        expected = json.dumps(out, separators=(",", ":"))
    else:
        expected = str(out).strip() if out is not None else ""
    return stdin, expected


def outputs_match(actual: str, expected: str) -> bool:
    """Compare program output to expected with sensible normalization."""
    a = (actual or "").strip()
    e = (expected or "").strip()
    if a == e:
        return True

    a_lower, e_lower = a.lower(), e.lower()
    if a_lower in ("true", "false") and e_lower in ("true", "false"):
        return a_lower == e_lower

    try:
        if abs(float(a) - float(e)) < 1e-6:
            return True
    except ValueError:
        pass

    if " ".join(a.split()) == " ".join(e.split()):
        return True
    return False


def wrap_source(
    language: str,
    source_code: str,
    *,
    problem_type: str = "function",
    function_name: str | None = None,
) -> str:
    lang = language.lower().strip()
    fn = function_name or "solution"
    fn = re.sub(r"[^\w]", "_", fn)
    if not fn or fn[0].isdigit():
        fn = "solution"

    if problem_type != "function":
        return source_code

    if lang in ("python", "python3"):
        return f"""{source_code}

import sys
import json

if __name__ == "__main__":
    raw = sys.stdin.read().strip()
    try:
        args = json.loads(raw) if raw else []
    except json.JSONDecodeError:
        args = [raw] if raw else []
    if not isinstance(args, list):
        args = [args]
    result = {fn}(*args) if args else {fn}()
    if result is not None:
        print(result)
"""

    if lang in ("javascript", "nodejs"):
        return f"""{source_code}

const fs = require('fs');
const raw = fs.readFileSync(0, 'utf8').trim();
let args = [];
try {{
  const parsed = JSON.parse(raw || '[]');
  args = Array.isArray(parsed) ? parsed : [parsed];
}} catch (e) {{
  args = raw ? [raw] : [];
}}
const result = {fn}(...args);
if (result !== undefined && result !== null) {{
  console.log(result);
}}
"""

    return source_code


def run_submission(
    language_id: int,
    source_code: str,
    stdin: str = "",
    *,
    cpu_time_limit: float = 5,
    memory_limit_kb: int = 128000,
) -> dict[str, Any]:
    if not judge0_configured():
        return {
            "ok": False,
            "error": judge0_setup_hint(),
            "status_code": 503,
        }

    payload = {
        "language_id": language_id,
        "source_code": base64.b64encode(source_code.encode("utf-8")).decode("ascii"),
        "stdin": base64.b64encode((stdin or "").encode("utf-8")).decode("ascii"),
        "cpu_time_limit": cpu_time_limit,
        "memory_limit": memory_limit_kb,
    }

    url = f"{JUDGE0_URL}/submissions?base64_encoded=true&wait=true"
    try:
        resp = requests.post(url, json=payload, headers=_headers(), timeout=60)
    except requests.RequestException as exc:
        return {
            "ok": False,
            "error": f"Cannot reach Judge0 at {JUDGE0_URL}: {exc}",
            "status_code": 502,
        }

    if resp.status_code in (401, 403):
        hint = (
            "Check JUDGE0_RAPIDAPI_KEY on RapidAPI (Apps → your app → Security)."
            if _is_rapidapi()
            else "Check JUDGE0_AUTH_TOKEN in backend/.env."
        )
        return {
            "ok": False,
            "error": f"Judge0 rejected the request ({resp.status_code}). {hint}",
            "status_code": resp.status_code,
        }

    if not resp.ok:
        try:
            detail = resp.json()
        except Exception:
            detail = resp.text[:500]
        return {
            "ok": False,
            "error": f"Judge0 error {resp.status_code}: {detail}",
            "status_code": resp.status_code,
        }

    data = resp.json()
    status = data.get("status") or {}
    status_id = status.get("id")
    stdout_b64 = data.get("stdout") or ""
    stderr_b64 = data.get("stderr") or ""
    compile_b64 = data.get("compile_output") or ""

    def dec(val: str) -> str:
        if not val:
            return ""
        try:
            return base64.b64decode(val).decode("utf-8", errors="replace").strip()
        except Exception:
            return ""

    stdout = dec(stdout_b64)
    stderr = dec(stderr_b64)
    compile_out = dec(compile_b64)

    if compile_out and not stderr:
        stderr = compile_out

    accepted = status_id == 3
    return {
        "ok": True,
        "accepted": accepted,
        "status_id": status_id,
        "status_description": status.get("description", ""),
        "stdout": stdout,
        "stderr": stderr,
        "compile_output": compile_out,
        "time": data.get("time"),
        "memory": data.get("memory"),
    }


def run_test_suite(
    language: str,
    source_code: str,
    test_cases: list[dict[str, Any]],
    *,
    problem_type: str = "function",
    function_name: str | None = None,
) -> dict[str, Any]:
    if not test_cases:
        return {
            "status": "error",
            "message": "No test cases for this problem.",
            "passed": 0,
            "total": 0,
            "all_passed": False,
            "results": [],
        }

    lang_id = language_to_id(language)
    wrapped = wrap_source(
        language,
        source_code,
        problem_type=problem_type,
        function_name=function_name,
    )

    results = []
    passed = 0
    for i, tc in enumerate(test_cases):
        stdin, expected = normalize_test_case(tc, problem_type=problem_type)
        run = run_submission(lang_id, wrapped, stdin)
        if not run.get("ok"):
            results.append(
                {
                    "index": i + 1,
                    "passed": False,
                    "expected": expected,
                    "actual": "",
                    "error": run.get("error"),
                }
            )
            return {
                "status": "error",
                "message": run.get("error"),
                "passed": passed,
                "total": len(test_cases),
                "all_passed": False,
                "results": results,
                "status_code": run.get("status_code", 502),
            }

        actual = (run.get("stdout") or "").strip()
        exp_norm = expected.strip()
        ok = run.get("accepted") and outputs_match(actual, exp_norm)
        if ok:
            passed += 1
        results.append(
            {
                "index": i + 1,
                "passed": ok,
                "expected": exp_norm,
                "actual": actual,
                "stderr": run.get("stderr") or "",
                "status": run.get("status_description"),
            }
        )

    total = len(test_cases)
    return {
        "status": "success",
        "passed": passed,
        "total": total,
        "all_passed": passed == total,
        "results": results,
    }

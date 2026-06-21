import json
import os


def _normalize_problem(problem: dict) -> dict:
    """Ensure consistent fields for the code runner and UI."""
    p = dict(problem)
    p.setdefault("type", "stdin")
    raw_cases = p.get("test_cases") or p.get("testCases") or []
    normalized_cases = []
    for tc in raw_cases:
        if not isinstance(tc, dict):
            continue
        case = dict(tc)
        if "expected" not in case and "output" in case:
            case["expected"] = case["output"]
        if "output" not in case and "expected" in case:
            case["output"] = case["expected"]
        normalized_cases.append(case)
    p["test_cases"] = normalized_cases
    return p


def problems_have_valid_tests(problems: list) -> bool:
    """True when every problem has real (non-placeholder) test cases."""
    if not problems:
        return False
    for p in problems:
        cases = p.get("test_cases") or []
        if not cases:
            return False
        first = cases[0]
        if first.get("input") == [1, 2] and first.get("output") == 3:
            return False
    return True


def find_problem_by_id(problem_id) -> dict | None:
    """Look up a problem from the current pool by id."""
    try:
        pid = int(problem_id)
    except (TypeError, ValueError):
        return None
    for p in load_problems():
        if p.get("id") == pid:
            return p
    return None


def _is_placeholder_test_suite(problems: list) -> bool:
    """Detect auto-generated dummy tests (same [1,2]->3 on unrelated titles)."""
    if not problems:
        return True
    dummy = 0
    for p in problems[:20]:
        cases = p.get("test_cases") or []
        if not cases:
            dummy += 1
            continue
        first = cases[0]
        if first.get("input") == [1, 2] and first.get("output") == 3:
            dummy += 1
    return dummy >= min(10, len(problems))


def load_problems():
    """
    Load coding problems with validated test cases.
    Prefers interview_coding_problems.json (curated stdin I/O problems).
    """
    base = os.path.dirname(__file__)
    candidates = [
        os.path.join(base, "problems_200_with_testcases.json"),
        os.path.join(base, "interview_coding_problems.json"),
        os.path.join(base, "sample_problems.json"),
    ]

    for path in candidates:
        if not os.path.exists(path):
            continue
        with open(path, "r", encoding="utf-8") as f:
            problems = json.load(f)
        if not isinstance(problems, list) or not problems:
            continue
        if path.endswith("problems_200_with_testcases.json") and _is_placeholder_test_suite(problems):
            print("Skipping problems_200_with_testcases.json — placeholder test cases detected")
            continue
        normalized = [_normalize_problem(p) for p in problems]
        print(f"Loaded {len(normalized)} coding problems from {os.path.basename(path)}")
        return normalized

    raise FileNotFoundError("No coding problems JSON found in code_engine/")

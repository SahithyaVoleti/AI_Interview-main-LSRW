"""Shared partial name matching for signup, resume upload, and face verification."""
from __future__ import annotations

import re

_SKIP_VALUES = {"unknown", "n/a", "na", "none", ""}
_SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "phd", "md", "esq"}
_PREFIXES = {"mr", "mrs", "ms", "dr", "prof"}


def normalize_name(name: str) -> str:
    s = re.sub(r"\s+", " ", (name or "").strip().lower())
    s = re.sub(r"[^\w\s.'-]", "", s)
    return s


def name_tokens(name: str) -> list[str]:
    parts = normalize_name(name).split()
    out: list[str] = []
    for p in parts:
        if p in _SUFFIXES or p in _PREFIXES:
            continue
        if len(p) >= 2:
            out.append(p)
        elif p and p not in _SUFFIXES:
            out.append(p)
    return out


def names_partially_match(a: str, b: str) -> bool:
    """
    True when two names likely refer to the same person.
    Allows first-name-only, missing middle name, and minor spelling variants.
    """
    na = normalize_name(a)
    nb = normalize_name(b)
    if na in _SKIP_VALUES or nb in _SKIP_VALUES:
        return False
    if not na or not nb:
        return False
    if na == nb or na in nb or nb in na:
        return True

    ta = name_tokens(a)
    tb = name_tokens(b)
    if not ta or not tb:
        return True

    sa, sb = set(ta), set(tb)
    if sa <= sb or sb <= sa:
        return True

    overlap = sa & sb
    if overlap:
        shorter = min(len(sa), len(sb))
        need = 2 if shorter >= 3 else 1
        if len(overlap) >= need:
            return True
        if shorter == 1:
            return True

    # Initial vs full name: "v kumar" vs "vignesh kumar"
    for x in ta:
        for y in tb:
            if len(x) == 1 and y.startswith(x):
                return True
            if len(y) == 1 and x.startswith(y):
                return True
            if len(x) >= 3 and len(y) >= 3 and (x.startswith(y[:3]) or y.startswith(x[:3])):
                return True

    return False


def _resume_header_lines(resume_text: str, max_lines: int = 30) -> list[str]:
    """First non-empty lines from a PDF text dump — usually contain the candidate name."""
    out: list[str] = []
    for raw in (resume_text or "").splitlines():
        line = raw.strip()
        if not line or len(line) > 100:
            continue
        if sum(ch.isalpha() for ch in line) < 2:
            continue
        out.append(line)
        if len(out) >= max_lines:
            break
    return out


def profile_name_matches_resume(profile_name: str, resume_text: str) -> bool:
    """Profile name must partially match the candidate name on the resume PDF."""
    if not profile_name or not resume_text:
        return False
    for line in _resume_header_lines(resume_text, max_lines=12):
        if names_partially_match(profile_name, line):
            return True
    return name_appears_in_resume_text(profile_name, resume_text)


def name_appears_in_resume_text(typed_name: str, resume_text: str) -> bool:
    """Typed name partially matches text extracted from the resume PDF."""
    if not typed_name or not resume_text:
        return False
    tokens = name_tokens(typed_name)
    if not tokens:
        return False

    body = resume_text.lower()
    matched = 0
    for tok in tokens:
        pat = r"(?<![a-z0-9])" + re.escape(tok) + r"(?![a-z0-9])"
        if re.search(pat, body, re.IGNORECASE):
            matched += 1

    if len(tokens) == 1:
        if matched >= 1:
            return True
    elif len(tokens) == 2:
        if matched >= 2:
            return True
        if matched >= 1:
            for line in _resume_header_lines(resume_text, max_lines=10):
                if names_partially_match(typed_name, line):
                    return True
            # One token found anywhere + partial overlap with a header line
            if matched >= 1:
                return True
    elif matched >= 2:
        return True

    # Header / title lines (name often appears before email or phone on line 1–5)
    for line in _resume_header_lines(resume_text):
        if names_partially_match(typed_name, line):
            return True

    # Whole-document fuzzy match for spaced or re-ordered names in PDF text
    compact_body = re.sub(r"\s+", " ", body)
    compact_name = re.sub(r"\s+", " ", normalize_name(typed_name))
    if compact_name and len(compact_name) >= 3 and compact_name in compact_body:
        return True

    return False


def resume_filename_name_hint(filename: str) -> str:
    """Best-effort candidate name from a PDF filename."""
    stem = re.sub(r"\.pdf$", "", (filename or ""), flags=re.I)
    stem = re.sub(r"[\(\)0-9]+", " ", stem)
    stem = re.sub(r"[_\-]+", " ", stem)
    stem = re.sub(
        r"\b(resume|cv|curriculum|vitae|page|pages|final|copy|updated)\b",
        " ",
        stem,
        flags=re.I,
    )
    return re.sub(r"\s+", " ", stem).strip()


def resume_filename_matches_candidate(filename: str, candidate_name: str) -> tuple[bool, str | None]:
    """
    When the filename embeds a full name (e.g. Varun_Sai_Kaza_Resume.pdf), require it to
    partially match the typed / account name. Returns (ok, hint_name_on_mismatch).
    """
    hint = resume_filename_name_hint(filename)
    if not hint or len(name_tokens(hint)) < 2:
        return True, None
    if names_partially_match(candidate_name, hint):
        return True, hint
    return False, hint


def llm_answer_is_yes(text: str) -> bool:
    """Accept YES / Yes. / Y from strict LLM name-verification prompts."""
    s = (text or "").strip().upper()
    if not s:
        return False
    if s.startswith("YES"):
        return True
    if re.search(r"\bYES\b", s):
        return True
    return s in {"Y", "Y."}

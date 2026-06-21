"""Tests for shared name matching used across signup, resume upload, and face verify."""
from name_match import (
    llm_answer_is_yes,
    name_appears_in_resume_text,
    names_partially_match,
    profile_name_matches_resume,
)


def test_names_partially_match_same_person_variants():
    assert names_partially_match("Vignesh Kumar", "vignesh kumar")
    assert names_partially_match("Vignesh Kumar", "Vignesh")
    assert names_partially_match("V K Kumar", "Vignesh Kumar")
    assert names_partially_match("Dr. Jane Doe", "Jane Doe")


def test_names_partially_match_different_people():
    assert not names_partially_match("Alice Smith", "Bob Jones")


def test_name_appears_in_resume_header():
    resume = "VIGNESH KUMAR\nSoftware Engineer\nvignesh@example.com\nSkills: Python"
    assert name_appears_in_resume_text("Vignesh Kumar", resume)
    assert name_appears_in_resume_text("Vignesh", resume)


def test_names_partially_match_rejects_unknown():
    assert not names_partially_match("Unknown", "John Doe")
    assert not names_partially_match("", "John Doe")


def test_name_two_token_requires_both_or_header():
    resume = "JANE DOE\nEngineer\nSkills: Python"
    assert name_appears_in_resume_text("Jane Doe", resume)
    assert not name_appears_in_resume_text("Alice Smith", resume)


def test_profile_name_matches_resume():
    resume = "VIGNESH KUMAR\nSoftware Engineer\nvignesh@example.com"
    assert profile_name_matches_resume("Vignesh Kumar", resume)
    assert profile_name_matches_resume("Vignesh", resume)
    assert not profile_name_matches_resume("Alice Smith", resume)


def test_llm_answer_is_yes():
    assert llm_answer_is_yes("YES")
    assert llm_answer_is_yes("Yes.")
    assert llm_answer_is_yes("yes, it matches")
    assert not llm_answer_is_yes("NO")
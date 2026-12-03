import logging
import math
from decimal import Decimal

import pytest
from app.api.routes.tests.result_builder import _evaluate_submission
from app.api.routes.tests.schemas import AnswerSubmit
from app.models.models import Question, Test
from app.services.html_report_service import generate_result_html
from app.services.scoring import _parse_given_decimal, _score_msq, evaluate_answer

def make_question(q_type, correct, marks=2.0, negative_marks=0.66) -> Question:
    return Question(
        question_type=q_type,
        correct_answer=correct,
        marks=marks,
        negative_marks=negative_marks,
        question_text="Test",
    )

def test_evaluate_answer_skipped():
    q = make_question("mcq", "A")
    # Skipped answer should return None for is_correct, and 0.0 marks
    assert evaluate_answer(q, None) == (None, 0.0)
    assert evaluate_answer(q, "") == (None, 0.0)
    assert evaluate_answer(q, "   ") == (None, 0.0)

def test_evaluate_answer_mcq():
    q = make_question("mcq", "A", marks=2.0, negative_marks=0.66)
    
    # Correct
    assert evaluate_answer(q, "A") == (True, 2.0)
    # Case insensitivity
    assert evaluate_answer(q, "a") == (True, 2.0)
    
    # Incorrect
    assert evaluate_answer(q, "B") == (False, -0.66)
    assert evaluate_answer(q, "C") == (False, -0.66)

def test_evaluate_answer_msq():
    # MSQ gives marks only for fully correct, no negative marking.
    q = make_question("msq", "A,B", marks=2.0, negative_marks=0.0)
    
    # Exact match
    assert evaluate_answer(q, "A,B") == (True, 2.0)
    
    # Order independence & case insensitivity & spacing
    assert evaluate_answer(q, "b, a") == (True, 2.0)
    assert evaluate_answer(q, "B; A") == (True, 2.0)
    
    # Partial correct
    assert evaluate_answer(q, "A") == (False, 0.0)
    
    # Extra wrong option
    assert evaluate_answer(q, "A,B,C") == (False, 0.0)
    
    # Completely wrong
    assert evaluate_answer(q, "C,D") == (False, 0.0)

def test_evaluate_answer_nat_range():
    # NAT gives marks only for correct, no negative marking.
    q = make_question("nat", "10.5:11.5", marks=2.0, negative_marks=0.0)
    
    # Within range
    assert evaluate_answer(q, "11.0") == (True, 2.0)
    
    # Exact boundaries
    assert evaluate_answer(q, "10.5") == (True, 2.0)
    assert evaluate_answer(q, "11.5") == (True, 2.0)
    
    # Outside range
    assert evaluate_answer(q, "10.49") == (False, 0.0)
    assert evaluate_answer(q, "11.51") == (False, 0.0)
    
    # Invalid given format
    assert evaluate_answer(q, "abc") == (False, 0.0)

def test_evaluate_answer_nat_exact():
    q = make_question("nat", "42.5", marks=1.0, negative_marks=0.0)

    # Single non-integer NAT keys require exact Decimal equality.
    assert evaluate_answer(q, "42.5") == (True, 1.0)
    assert evaluate_answer(q, "42.50") == (True, 1.0)
    assert evaluate_answer(q, "43.5") == (False, 0.0)

    # Values outside the exact match are rejected.
    assert evaluate_answer(q, "43.51") == (False, 0.0)


def test_evaluate_answer_nat_integer_requires_exact_match():
    q = make_question("nat", "10", marks=1.0, negative_marks=0.0)

    assert evaluate_answer(q, "10") == (True, 1.0)
    assert evaluate_answer(q, "10.00") == (True, 1.0)
    assert evaluate_answer(q, "10.01") == (False, 0.0)


def test_evaluate_answer_nat_exact_decimal_without_two_place_limit():
    q = make_question("nat", "43.6", marks=1.0, negative_marks=0.0)

    assert evaluate_answer(q, "43.60") == (True, 1.0)
    assert evaluate_answer(q, "43.600") == (True, 1.0)
    assert evaluate_answer(q, "44.60") == (False, 0.0)
    assert evaluate_answer(q, "44.601") == (False, 0.0)


def test_evaluate_answer_nat_small_exact_value_does_not_use_fixed_tolerance():
    q = make_question("nat", "0.01", marks=1.0, negative_marks=0.0)

    assert evaluate_answer(q, "0") == (False, 0.0)
    assert evaluate_answer(q, "0.01") == (True, 1.0)
    assert evaluate_answer(q, "0.02") == (False, 0.0)
    assert evaluate_answer(q, "1.02") == (False, 0.0)


def test_evaluate_answer_nat_explicit_range_remains_inclusive():
    q = make_question("nat", "43.6:44.6", marks=1.0, negative_marks=0.0)

    assert evaluate_answer(q, "43.6") == (True, 1.0)
    assert evaluate_answer(q, "44.6") == (True, 1.0)
    assert evaluate_answer(q, "43.59") == (False, 0.0)


def test_evaluate_answer_nat_multiple_options():
    # NAT with multiple correct ranges/options separated by comma
    q = make_question("nat", "1.0:2.0, 4.0:5.0", marks=2.0, negative_marks=0.0)
    
    # In first range
    assert evaluate_answer(q, "1.5") == (True, 2.0)
    # In second range
    assert evaluate_answer(q, "4.5") == (True, 2.0)
    # Outside both
    assert evaluate_answer(q, "3.0") == (False, 0.0)

def test_evaluate_answer_invalid_question_type():
    q = make_question("unknown_type", "A")
    
    # Should safely return False, 0.0
    assert evaluate_answer(q, "A") == (False, 0.0)


def test_evaluate_answer_does_not_reward_negative_penalty():
    q = make_question("mcq", "A", marks=1.0, negative_marks=-1.0)

    assert evaluate_answer(q, "B") == (False, 0.0)


# ---------------------------------------------------------------------------
# Characterization tests (C1): pin existing contracts that must remain stable
# ---------------------------------------------------------------------------


def test_characterization_mcq_and_msq_happy_paths():
    mcq = make_question("mcq", "B", marks=1.0, negative_marks=0.33)
    assert evaluate_answer(mcq, "B") == (True, 1.0)
    assert evaluate_answer(mcq, " b ") == (True, 1.0)
    assert evaluate_answer(mcq, "A") == (False, -0.33)

    msq = make_question("msq", "A,C", marks=2.0, negative_marks=0.0)
    assert evaluate_answer(msq, "A,C") == (True, 2.0)
    assert evaluate_answer(msq, "c ; a") == (True, 2.0)
    assert evaluate_answer(msq, "C/A") == (True, 2.0)
    assert evaluate_answer(msq, "A") == (False, 0.0)
    assert evaluate_answer(msq, "A,C,D") == (False, 0.0)


@pytest.mark.parametrize("q_type, correct", [("mcq", "A"), ("msq", "A,B"), ("nat", "42")])
@pytest.mark.parametrize("selected", [None, "", "   ", "\t\n"])
def test_characterization_skipped_answers_across_types(q_type, correct, selected):
    q = make_question(q_type, correct, marks=2.0, negative_marks=0.67)
    assert evaluate_answer(q, selected) == (None, 0.0)


def test_characterization_nat_integer_exact():
    q = make_question("nat", "42", marks=2.0, negative_marks=0.0)
    assert evaluate_answer(q, "42") == (True, 2.0)
    assert evaluate_answer(q, "42.0") == (True, 2.0)
    assert evaluate_answer(q, "41") == (False, 0.0)
    assert evaluate_answer(q, "43") == (False, 0.0)


@pytest.mark.parametrize(
    "correct_range, inside_values, outside_values",
    [
        ("10:20", ["10", "15", "20"], ["9.99", "20.01"]),
        ("10.5-11.5", ["10.5", "11", "11.5"], ["10.49", "11.51"]),
        ("-5 to -2", ["-5", "-3.5", "-2"], ["-5.01", "-1.99"]),
    ],
)
def test_characterization_nat_range_inclusive_bounds(
    correct_range, inside_values, outside_values
):
    q = make_question("nat", correct_range, marks=2.0, negative_marks=0.0)
    for value in inside_values:
        assert evaluate_answer(q, value) == (True, 2.0)
    for value in outside_values:
        assert evaluate_answer(q, value) == (False, 0.0)


def test_characterization_nat_scientific_input_accepted_as_decimal():
    q = make_question("nat", "0.01", marks=1.0, negative_marks=0.0)
    assert evaluate_answer(q, "1e-2") == (True, 1.0)


@pytest.mark.parametrize(
    "marks, negative_marks, expected_total",
    [
        (1.0, 0.33, -0.99),
        (2.0, 0.67, -2.01),
    ],
)
def test_characterization_evaluate_submission_negative_convention(
    marks, negative_marks, expected_total
):
    questions = [
        Question(
            id=idx,
            question_type="mcq",
            question_text=f"Q{idx}",
            options=["A", "B", "C", "D"],
            correct_answer="A",
            marks=marks,
            negative_marks=negative_marks,
            order_index=idx - 1,
        )
        for idx in range(1, 4)
    ]
    test = Test(id=1, title="Negative Convention Test", questions=questions)
    answers = [
        AnswerSubmit(question_id=q.id, selected_answer="B", time_spent_seconds=5)
        for q in questions
    ]

    score, total_marks, details = _evaluate_submission(test, answers)
    assert score == expected_total
    assert total_marks == marks * 3
    assert [detail["marks_awarded"] for detail in details] == [-negative_marks] * 3


@pytest.mark.parametrize(
    "q_type, correct, wrong_input, expected_award",
    [
        ("mcq", "A", "B", -0.5),
        ("msq", "A,B", "A", 0.0),
        ("msq", "A,B", "C", 0.0),
        ("nat", "42", "41", 0.0),
        ("nat", "42", "invalid", 0.0),
    ],
)
def test_characterization_negative_marks_applies_to_mcq_only(
    q_type, correct, wrong_input, expected_award
):
    q = make_question(q_type, correct, marks=2.0, negative_marks=0.5)
    assert evaluate_answer(q, wrong_input) == (False, expected_award)


# ---------------------------------------------------------------------------
# Table-driven regression tests (C3): NAT Decimal guard, key checks, -0.0
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("1e3", Decimal("1e3")),
        ("1e-2", Decimal("1e-2")),
        (".5", Decimal("0.5")),
        ("5.", Decimal("5")),
        ("+5", Decimal("5")),
        ("0.125", Decimal("0.125")),
        ("5.000", Decimal("5.000")),
        ("-0", Decimal("-0")),
        ("  42  ", Decimal("42")),
        ("1" * 20, Decimal("1" * 20)),
        ("1e1000000", None),
        ("1e+4000", None),
        ("1_0", None),
        ("٤٢", None),
        ("NaN", None),
        ("sNaN", None),
        ("inf", None),
        ("-inf", None),
        ("Infinity", None),
        ("", None),
        (" ", None),
        ("1" * 21, None),
        ("0." + "1" * 19, None),
    ],
)
def test_parse_given_decimal_vectors(raw, expected):
    assert _parse_given_decimal(raw) == expected


@pytest.mark.parametrize(
    "correct, selected, expected",
    [
        ("1000", "1e3", (True, 2.0)),
        ("0.01", "1e-2", (True, 2.0)),
        ("0.5", ".5", (True, 2.0)),
        ("5", "5.", (True, 2.0)),
        ("5", "+5", (True, 2.0)),
        ("0.124-0.126", "0.125", (True, 2.0)),
        ("5", "5.000", (True, 2.0)),
        ("0", "-0", (True, 2.0)),
        ("5", "", (None, 0.0)),
        ("5", " ", (None, 0.0)),
        ("1000", "1e1000000", (False, 0.0)),
        ("1000", "1e+4000", (False, 0.0)),
        ("10", "1_0", (False, 0.0)),
        ("42", "٤٢", (False, 0.0)),
        ("0", "NaN", (False, 0.0)),
        ("0", "inf", (False, 0.0)),
        ("0", "-inf", (False, 0.0)),
        ("1" * 21, "1" * 21, (False, 0.0)),
    ],
)
def test_nat_given_side_vectors(correct, selected, expected):
    q = make_question("nat", correct, marks=2.0, negative_marks=0.5)
    assert evaluate_answer(q, selected) == expected


@pytest.mark.parametrize(
    "correct, selected, expected",
    [
        ("1e-5", "0.00001", (True, 2.0)),
        ("1e-5", "0.000010", (True, 2.0)),
        ("1e-5", "1e-5", (True, 2.0)),
        ("1e-5", "0.00002", (False, 0.0)),
        ("1e-5-2e-3", "1e-5", (True, 2.0)),
        ("1e-5-2e-3", "1e-4", (True, 2.0)),
        ("1e-5-2e-3", "2e-3", (True, 2.0)),
        ("1e-5-2e-3", "9e-6", (False, 0.0)),
        ("1e-5-2e-3", "0.0021", (False, 0.0)),
        ("abc", "1", (False, 0.0)),
        ("NaN", "0", (False, 0.0)),
        ("inf", "0", (False, 0.0)),
        ("1_0", "10", (False, 0.0)),
        ("٤٢", "42", (False, 0.0)),
        ("1e1000000", "10", (False, 0.0)),
        ("abc, 42", "42", (True, 2.0)),
        ("abc, 42", "41", (False, 0.0)),
        ("5-1", "3", (False, 0.0)),
        ("10:5", "7", (False, 0.0)),
        ("10 to 2", "5", (False, 0.0)),
        ("abc-def", "1", (False, 0.0)),
        ("1-abc", "1", (False, 0.0)),
        ("1-2-3", "2", (False, 0.0)),
        ("NaN:inf", "0", (False, 0.0)),
        ("1e1000-2e1000", "1", (False, 0.0)),
    ],
)
def test_nat_accepted_side_vectors(correct, selected, expected):
    q = make_question("nat", correct, marks=2.0, negative_marks=0.5)
    assert evaluate_answer(q, selected) == expected


@pytest.mark.parametrize("bad_msq_key", [",", ", ; /", ";;"])
def test_msq_empty_token_key_logs_warning_and_returns_false_without_penalty(
    bad_msq_key, caplog
):
    q = make_question("msq", bad_msq_key, marks=2.0, negative_marks=0.5)
    q.id = 404

    with caplog.at_level(logging.WARNING):
        is_correct, score = evaluate_answer(q, ",")

    assert (is_correct, score) == (False, 0.0)
    assert math.copysign(1.0, score) == 1.0
    assert any("404" in record.getMessage() for record in caplog.records)
    assert _score_msq(bad_msq_key, ",", 2.0) == (False, 0.0)
    assert _score_msq("", "", 2.0) == (False, 0.0)


@pytest.mark.parametrize(
    "selected, expected",
    [
        ("A,B", (True, 2.0)),
        ("b;a", (True, 2.0)),
        ("A", (False, 0.0)),
        (",", (False, 0.0)),
        ("A,B,C", (False, 0.0)),
    ],
)
def test_msq_normal_scoring_unchanged(selected, expected, caplog):
    q = make_question("msq", "A,B", marks=2.0, negative_marks=0.5)
    with caplog.at_level(logging.WARNING):
        assert evaluate_answer(q, selected) == expected
    assert caplog.records == []


@pytest.mark.parametrize("q_type, selected", [("mcq", "A"), ("msq", "A,B"), ("nat", "1")])
@pytest.mark.parametrize("bad_key", [None, "", "   "])
def test_malformed_empty_answer_key_logs_warning_without_penalty(
    q_type, selected, bad_key, caplog
):
    q = make_question(q_type, bad_key, marks=2.0, negative_marks=0.67)
    q.id = 777

    with caplog.at_level(logging.WARNING):
        is_correct, score = evaluate_answer(q, selected)

    assert (is_correct, score) == (False, 0.0)
    assert math.copysign(1.0, score) == 1.0
    assert any("777" in record.getMessage() for record in caplog.records)


@pytest.mark.parametrize("bad_key", [None, "", "   "])
@pytest.mark.parametrize("skipped", [None, "", "   "])
def test_skipped_answer_on_empty_key_does_not_log(bad_key, skipped, caplog):
    q = make_question("mcq", bad_key, marks=1.0, negative_marks=0.33)
    q.id = 888

    with caplog.at_level(logging.WARNING):
        assert evaluate_answer(q, skipped) == (None, 0.0)

    assert caplog.records == []


@pytest.mark.parametrize("neg_marks", [0, 0.0, -0.0, -0.5])
def test_wrong_mcq_zero_negative_marks_normalizes_negative_zero_and_report_html(
    neg_marks,
):
    q = Question(
        id=7,
        question_type="mcq",
        question_text="Zero negative marking?",
        options=["A", "B", "C", "D"],
        correct_answer="A",
        marks=1.0,
        negative_marks=neg_marks,
        order_index=0,
    )
    is_correct, score = evaluate_answer(q, "B")
    assert is_correct is False
    assert score == 0.0
    assert math.copysign(1.0, score) == 1.0

    test = Test(id=1, title="Zero Negative Report", questions=[q])
    total_score, total_marks, details = _evaluate_submission(
        test, [AnswerSubmit(question_id=7, selected_answer="B", time_spent_seconds=5)]
    )
    assert total_score == 0.0
    assert math.copysign(1.0, total_score) == 1.0
    assert math.copysign(1.0, details[0]["marks_awarded"]) == 1.0

    html = generate_result_html(
        {
            "test_title": test.title,
            "submitted_at": None,
            "score": total_score,
            "total_marks": total_marks,
            "percentage": 0.0,
            "correct": 0,
            "incorrect": 1,
            "skipped": 0,
            "rank": None,
            "total_participants": 0,
            "topper": None,
            "answers": details,
        }
    )
    assert "-0.00" not in html
    assert "0.00 / 1.0" in html
    assert "Awarded: 0.00" in html


@pytest.mark.parametrize(
    "marks, negative_marks, expected_total",
    [
        (1.0, 0.33, -0.99),
        (2.0, 0.67, -2.01),
    ],
)
def test_evaluate_submission_wrong_mcq_stored_negative_convention(
    marks, negative_marks, expected_total
):
    questions = [
        Question(
            id=idx,
            question_type="mcq",
            question_text=f"Q{idx}",
            options=["A", "B", "C", "D"],
            correct_answer="A",
            marks=marks,
            negative_marks=negative_marks,
            order_index=idx - 1,
        )
        for idx in range(1, 4)
    ]
    test = Test(id=2, title="Convention Check", questions=questions)
    wrong_choices = ["B", "C", "D"]
    answers = [
        AnswerSubmit(
            question_id=q.id, selected_answer=wrong_choice, time_spent_seconds=5
        )
        for q, wrong_choice in zip(questions, wrong_choices)
    ]

    score, total_marks, details = _evaluate_submission(test, answers)
    assert score == expected_total
    assert total_marks == marks * 3
    assert [detail["marks_awarded"] for detail in details] == [-negative_marks] * 3

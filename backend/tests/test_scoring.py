import pytest
from app.api.routes.tests.result_builder import _evaluate_submission
from app.api.routes.tests.schemas import AnswerSubmit
from app.models.models import Question, Test
from app.services.scoring import _has_at_most_two_decimal_places, evaluate_answer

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

    # Decimal answers accept the inclusive one-mark range.
    assert evaluate_answer(q, "42.5") == (True, 1.0)
    assert evaluate_answer(q, "42.50") == (True, 1.0)
    assert evaluate_answer(q, "43.5") == (True, 1.0)

    # Values outside the range are rejected.
    assert evaluate_answer(q, "43.51") == (False, 0.0)


def test_evaluate_answer_nat_integer_requires_exact_match():
    q = make_question("nat", "10", marks=1.0, negative_marks=0.0)

    assert evaluate_answer(q, "10") == (True, 1.0)
    assert evaluate_answer(q, "10.00") == (True, 1.0)
    assert evaluate_answer(q, "10.01") == (False, 0.0)


def test_evaluate_answer_nat_accepts_at_most_two_decimal_places():
    q = make_question("nat", "43.6", marks=1.0, negative_marks=0.0)

    assert evaluate_answer(q, "43.60") == (True, 1.0)
    assert evaluate_answer(q, "44.60") == (True, 1.0)
    assert evaluate_answer(q, "44.601") == (False, 0.0)


def test_evaluate_answer_nat_small_exact_value_does_not_use_fixed_tolerance():
    q = make_question("nat", "0.01", marks=1.0, negative_marks=0.0)

    assert evaluate_answer(q, "0") == (False, 0.0)
    assert evaluate_answer(q, "0.01") == (True, 1.0)
    assert evaluate_answer(q, "0.02") == (True, 1.0)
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


@pytest.mark.parametrize("value", ["NaN", "sNaN", "Infinity", "-Infinity"])
def test_has_at_most_two_decimal_places_rejects_non_finite_decimals(value):
    assert _has_at_most_two_decimal_places(value) is False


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

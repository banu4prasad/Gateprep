"""
Scoring Engine
==============
MCQ:  +marks if correct, -negative_marks if wrong, 0 if skipped
MSQ:  +marks only if ALL correct options selected exactly, 0 otherwise (no negative)
NAT:  +marks if answer in range (or exact match), 0 otherwise (no negative)
"""

import logging
import re
from decimal import Decimal, DecimalException
from typing import Optional

from app.models.models import Question
from app.services.answer_utils import (
    normalize_question_type,
    parse_float,
    parse_nat_range,
    split_answer_tokens,
)

logger = logging.getLogger(__name__)

_MAX_NAT_INPUT_LEN = 20
_GIVEN_DECIMAL_RE = re.compile(
    r"[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]{1,3})?",
    re.ASCII,
)
_ACCEPTED_DECIMAL_RE = re.compile(
    r"[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?",
    re.ASCII,
)


def _rounded_score(
    is_correct: bool, marks: float, negative_marks: float = 0.0
) -> tuple[bool, float]:
    score = marks if is_correct else -max(negative_marks, 0.0)
    return is_correct, round(score, 2) + 0.0


def _score_mcq(
    correct: str, given: str, marks: float, negative_marks: float
) -> tuple[bool, float]:
    return _rounded_score(given == correct, marks, negative_marks)


def _score_msq(correct: str, given: str, marks: float) -> tuple[bool, float]:
    correct_set = {token.upper() for token in split_answer_tokens(correct)}
    if not correct_set:
        return False, 0.0
    given_set = {token.upper() for token in split_answer_tokens(given)}
    return _rounded_score(correct_set == given_set, marks)


def _parse_finite_decimal(
    text: str, pattern: re.Pattern[str]
) -> Decimal | None:
    if not text or pattern.fullmatch(text) is None:
        return None
    try:
        parsed = Decimal(text)
    except (DecimalException, ValueError):
        return None
    return parsed if parsed.is_finite() else None


def _parse_given_decimal(s: str) -> Decimal | None:
    if not isinstance(s, str):
        return None
    text = s.strip()
    if len(text) > _MAX_NAT_INPUT_LEN:
        return None
    return _parse_finite_decimal(text, _GIVEN_DECIMAL_RE)


def _parse_accepted_decimal(value: str | float) -> Decimal | None:
    text = value.strip() if isinstance(value, str) else str(value)
    return _parse_finite_decimal(text, _ACCEPTED_DECIMAL_RE)


def _nat_token_matches(given_value: Decimal, accepted: str) -> bool:
    bounds = parse_nat_range(accepted)
    if bounds is not None:
        lo = _parse_accepted_decimal(bounds[0])
        hi = _parse_accepted_decimal(bounds[1])
        if lo is None or hi is None:
            return False
        return lo <= given_value <= hi

    expected = _parse_accepted_decimal(accepted)
    if expected is None:
        return False
    return given_value == expected


def _score_nat(correct: str, given: str, marks: float) -> tuple[bool, float]:
    given_value = _parse_given_decimal(given)
    if given_value is None:
        return False, 0.0

    is_correct = any(
        _nat_token_matches(given_value, accepted)
        for accepted in split_answer_tokens(correct)
    )
    return _rounded_score(is_correct, marks)


def evaluate_answer(
    question: Question, selected: Optional[str]
) -> tuple[bool | None, float]:
    """
    Returns (is_correct, marks_awarded).
    is_correct: True / False / None (skipped)
    """
    if selected is None or selected.strip() == "":
        return None, 0.0  # skipped

    raw_correct = question.correct_answer
    if raw_correct is None or raw_correct.strip() == "":
        logger.warning(
            "Malformed empty correct_answer for question id=%s", question.id
        )
        return False, 0.0

    q_type = normalize_question_type(question.question_type)
    correct = raw_correct.strip()
    given = selected.strip()
    question_marks = parse_float(question.marks) or 0.0
    negative_marks = parse_float(question.negative_marks) or 0.0

    if q_type == "mcq":
        return _score_mcq(
            correct.upper(), given.upper(), question_marks, negative_marks
        )

    if q_type == "msq":
        if not split_answer_tokens(correct):
            logger.warning(
                "Malformed empty MSQ correct_answer tokens for question id=%s",
                question.id,
            )
            return False, 0.0
        return _score_msq(correct, given, question_marks)

    if q_type == "nat":
        return _score_nat(correct, given, question_marks)

    return False, 0.0

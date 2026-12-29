from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import math
from typing import List, Optional
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationInfo,
    field_validator,
    model_validator,
)
from app.models.models import QuestionType, UserRole
from app.services.answer_utils import normalize_question_type, validate_answer_for_type

class RoleUpdate(BaseModel):
    role: str

class StatusUpdate(BaseModel):
    is_active: bool

class AdminUserOut(BaseModel):
    id: int
    email: str
    full_name: str
    role: UserRole
    is_active: bool
    google_id: bool
    created_at: datetime

class AdminUsersPage(BaseModel):
    items: List[AdminUserOut]
    total: int
    aspirants_count: int
    pending_count: int
    limit: int
    next_cursor: Optional[str]
    has_more: bool

class RoleUpdateOut(BaseModel):
    id: int
    role: UserRole
    email: str
    full_name: str

class StatusUpdateOut(BaseModel):
    message: str
    is_active: bool

class PasswordResetOut(BaseModel):
    user_id: int
    email: str
    full_name: str
    reset_url: str
    is_local_url: bool
    expires_at: datetime

class TestCreate(BaseModel):
    title: str = Field(...)
    description: Optional[str] = None
    duration_minutes: int = Field(180, gt=0)
    series_id: Optional[int] = None
    series_order: int = 0
    category: Optional[str] = None
    series_name: Optional[str] = None
    test_type: Optional[str] = None
    subject: Optional[str] = None

class TestPatch(BaseModel):
    series_id: Optional[int] = None
    series_order: Optional[int] = None
    title: Optional[str] = None
    description: Optional[str] = None
    duration_minutes: Optional[int] = Field(None, gt=0)
    is_published: Optional[bool] = None
    category: Optional[str] = None
    series_name: Optional[str] = None
    test_type: Optional[str] = None
    subject: Optional[str] = None

    @model_validator(mode="after")
    def reject_null_required_fields(self):
        # The handler applies only explicitly sent fields (exclude_unset), so an
        # explicit null clears an optional column. These columns are NOT NULL.
        for field in ("title", "duration_minutes", "is_published", "series_order"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class AdminTestOut(BaseModel):
    id: int
    title: str
    description: Optional[str] = None
    duration_minutes: int
    total_marks: float
    question_count: int
    series_id: Optional[int] = None
    series_order: int
    is_published: bool
    created_at: datetime
    category: Optional[str] = None
    series_name: Optional[str] = None
    test_type: Optional[str] = None
    subject: Optional[str] = None


class AdminTestCreateOut(BaseModel):
    id: int
    title: str
    question_count: int
    total_marks: float


class AdminTestUpdateOut(BaseModel):
    message: str
    is_published: bool


class AdminMessageOut(BaseModel):
    message: str

_PENALTY_SCALE = Decimal("0.01")
_PENALTY_ZERO = Decimal("0")


def _quantize_penalty(value: Decimal) -> Decimal:
    return value.quantize(_PENALTY_SCALE, rounding=ROUND_HALF_UP)


def _resolve_mcq_negative_marks(marks: float, negative_marks: Optional[float]) -> float:
    """Validate/derive MCQ negative_marks (0 or round(marks/3, 2)) via Decimal."""
    try:
        expected = _quantize_penalty(Decimal(str(marks)) / 3)
        if negative_marks is None:
            return float(expected)
        provided = _quantize_penalty(Decimal(str(negative_marks)))
    except InvalidOperation as exc:
        raise ValueError(
            "marks and negative_marks must be within valid decimal bounds"
        ) from exc

    if provided not in (_PENALTY_ZERO, expected):
        raise ValueError(
            f"negative_marks for a {marks:g}-mark MCQ must be 0 or {expected} (got {provided})"
        )
    return float(provided)


class QuestionValidationMixin(BaseModel):
    @model_validator(mode="after")
    def validate_answer_shape(self):
        q_type = self.question_type
        if isinstance(q_type, QuestionType):
            q_type = q_type.value
        else:
            q_type = normalize_question_type(q_type)
            if q_type not in {"mcq", "msq", "nat"}:
                raise ValueError("question_type must be one of mcq, msq, or nat")
            self.question_type = q_type

        self.correct_answer = self.correct_answer.strip().upper().replace(" ", "")
        if not self.correct_answer:
            raise ValueError("correct_answer is required")

        answer, neg_override, clear_opts = validate_answer_for_type(
            q_type, self.correct_answer
        )
        if q_type in {"mcq", "msq"}:
            if len(self.options) < 4 or any(not option.strip() for option in self.options):
                raise ValueError(
                    "mcq and msq questions must have at least 4 non-empty options"
                )
        self.correct_answer = answer
        if clear_opts:
            self.options = []

        if not math.isfinite(self.marks):
            raise ValueError("marks must be finite")
        if self.negative_marks is not None and not math.isfinite(self.negative_marks):
            raise ValueError("negative_marks must be finite")

        if neg_override is not None:
            self.negative_marks = neg_override
        else:
            self.negative_marks = _resolve_mcq_negative_marks(
                self.marks, self.negative_marks
            )

        return self

class QuestionIn(QuestionValidationMixin):
    question_type: str = "mcq"
    question_text: str
    options: List[str] = []
    correct_answer: str
    marks: float = Field(1.0, gt=0)
    negative_marks: Optional[float] = Field(None, ge=0)
    subject: Optional[str] = None
    topic: Optional[str] = None

MAX_BULK_QUESTIONS = 500


class QuestionsBulk(BaseModel):
    questions: List[QuestionIn] = Field(..., max_length=MAX_BULK_QUESTIONS)

class QuestionFileImport(QuestionValidationMixin):
    model_config = ConfigDict(extra="forbid")

    question_type: QuestionType
    question_text: str = Field(..., min_length=1)
    options: List[str] = Field(default_factory=list)
    correct_answer: str = Field(..., min_length=1)
    marks: float = Field(1.0, gt=0)
    negative_marks: Optional[float] = Field(None, ge=0)
    order_index: Optional[int] = None
    subject: Optional[str] = None
    topic: Optional[str] = None

    @field_validator("question_text", "correct_answer")
    @classmethod
    def validate_required_text(cls, value: str):
        stripped = value.strip()
        if not stripped:
            raise ValueError("field cannot be blank")
        return stripped

    @field_validator("subject", "topic")
    @classmethod
    def normalize_optional_text(cls, value: Optional[str]):
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("options", mode="before")
    @classmethod
    def validate_options_list(cls, value):
        if value is None:
            return []
        if not isinstance(value, list):
            raise ValueError("options must be a JSON list")
        if any(not isinstance(option, str) for option in value):
            raise ValueError("options must contain only strings")
        return value

    @field_validator("marks", "negative_marks", mode="before")
    @classmethod
    def validate_numeric_fields(cls, value, info: ValidationInfo):
        if value is None and info.field_name == "negative_marks":
            return None
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("field must be a number")
        return float(value)

    @field_validator("order_index", mode="before")
    @classmethod
    def validate_order_index(cls, value):
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError("order_index must be an integer")
        return value

import hashlib
import hmac
import logging
from pathlib import Path
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt
from jwt import PyJWTError
from passlib.context import CryptContext

from app.core.config import settings

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
logger = logging.getLogger(__name__)
MAX_BCRYPT_PASSWORD_BYTES = 72
ABSOLUTE_SESSION_LIFETIME = timedelta(days=14)
SESSION_ROTATION_GRACE_PERIOD = timedelta(seconds=60)

def _load_blocked_entries() -> frozenset[str]:
    denylist_path = Path(__file__).with_name("common_passwords.txt")
    return frozenset(
        line.strip().lower()
        for line in denylist_path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    )


# Loaded from a data file so static analyzers do not treat denylist entries as credentials.
_BLOCKED_ENTRIES = _load_blocked_entries()


def validate_bcrypt_password(password: str) -> str:
    """Reject passwords bcrypt would truncate or fail to hash."""
    try:
        password_bytes = password.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise ValueError("Password must be valid UTF-8") from exc
    if len(password_bytes) > MAX_BCRYPT_PASSWORD_BYTES:
        raise ValueError(
            f"Password must be at most {MAX_BCRYPT_PASSWORD_BYTES} UTF-8 bytes"
        )
    return password


def validate_password_strength(password: str, *, email: Optional[str] = None) -> str:
    """Screen new passwords for minimum length, bcrypt limit, and weak patterns."""
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters")
    validate_bcrypt_password(password)

    lowered = password.strip().lower()
    if lowered in _BLOCKED_ENTRIES:
        raise ValueError("Password is too common. Please choose a stronger password.")
    if len(set(lowered)) <= 2:
        raise ValueError("Password is too predictable. Please choose a stronger password.")
    if lowered in "01234567890" or lowered in "abcdefghijklmnopqrstuvwxyz":
        raise ValueError("Password is too predictable. Please choose a stronger password.")
    if email:
        local_part = email.strip().lower().split("@", 1)[0]
        if len(local_part) >= 4 and local_part in lowered:
            raise ValueError("Password must not contain your email address.")
    return password


def hash_password(password: str) -> str:
    validate_bcrypt_password(password)
    return pwd_context.hash(password)


def verify_password(plain: str, hashed: str) -> bool:
    try:
        validate_bcrypt_password(plain)
    except ValueError:
        return False
    return pwd_context.verify(plain, hashed)


def generate_session_id() -> str:
    """Unique session ID stored in DB — invalidates old sessions."""
    return secrets.token_hex(32)


def generate_reset_token() -> str:
    return secrets.token_urlsafe(48)


def hash_reset_token(token: str) -> str:
    return hmac.new(
        settings.SECRET_KEY.encode("utf-8"),
        token.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + (
        expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    to_encode["exp"] = expire
    if "sub" in to_encode:
        to_encode["sub"] = str(to_encode["sub"])
    return jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def decode_token(token: str) -> Optional[dict]:
    try:
        payload = jwt.decode(
            token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM]
        )
        return payload
    except PyJWTError as e:
        logger.warning("JWT decode error: %s", e)
        return None

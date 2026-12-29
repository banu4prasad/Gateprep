from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi_cache.decorator import cache
from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session

from app.api.deps import clear_user_session, require_admin
from app.core.config import settings
from app.core.database import get_db
from app.core.limiter import limiter
from app.core.security import generate_reset_token, hash_reset_token, verify_password
from app.models.models import PasswordResetToken, User, UserRole
from app.core.cache_utils import (
    ADMIN_USERS_CACHE_NAMESPACE,
    ADMIN_USERS_CACHE_SECONDS,
    admin_users_cache_key_builder,
    clear_admin_users_cache,
)
from .helpers import (
    _encode_user_cursor,
    _parse_user_cursor,
    _password_reset_url,
    _utcnow,
    record_admin_audit,
)
from .schemas import (
    AdminUsersPage,
    PasswordResetCreateRequest,
    PasswordResetOut,
    RoleUpdate,
    RoleUpdateOut,
    StatusUpdate,
    StatusUpdateOut,
)

router = APIRouter()

MAX_USERS_PAGE_SIZE = 100

def _escape_like(value: str) -> str:
    """Escape LIKE wildcards so user input is matched literally."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

def _build_users_filter_query(
    db: Session, search: str, role: Optional[UserRole], is_active: Optional[bool]
):
    """Build the base query for filtering users by search term and role."""
    query = db.query(User)
    if search:
        pattern = f"%{_escape_like(search)}%"
        query = query.filter(
            or_(
                User.full_name.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
            )
        )
    if role is not None:
        query = query.filter(User.role == role)
    if is_active is not None:
        query = query.filter(User.is_active == is_active)
    return query

def _get_user_counts(
    db: Session,
    query,
    search: str,
    role: Optional[UserRole],
    is_active: Optional[bool],
) -> tuple[int, int, int]:
    """Calculate total matching users, along with global role counts."""
    overall_total, aspirants_count, pending_count = db.query(
        func.count(User.id),
        func.count(case((User.role == UserRole.aspirant, 1))),
        func.count(
            case((and_(User.role == UserRole.user, User.is_active.is_(True)), 1))
        ),
    ).one()

    if search or role is not None or is_active is not None:
        total = query.count()
    else:
        total = overall_total

    return total, aspirants_count, pending_count

def _get_paginated_users(
    query, cursor: str | None, limit: int
) -> tuple[list[User], str | None, bool]:
    """Apply cursor-based pagination to the user query."""
    if cursor:
        cursor_created_at, cursor_id = _parse_user_cursor(cursor)
        query = query.filter(
            or_(
                User.created_at < cursor_created_at,
                and_(User.created_at == cursor_created_at, User.id < cursor_id),
            )
        )

    page = query.order_by(User.created_at.desc(), User.id.desc()).limit(limit + 1).all()

    has_more = len(page) > limit
    users = page[:limit]
    next_cursor = _encode_user_cursor(users[-1]) if has_more and users else None

    return users, next_cursor, has_more

def _format_user_items(users: list[User]) -> list[dict]:
    """Format user objects into dictionary representations."""
    return [
        {
            "id": u.id,
            "email": u.email,
            "full_name": u.full_name,
            "role": u.role,
            "is_active": u.is_active,
            "google_id": u.google_id is not None,
            "created_at": u.created_at,
        }
        for u in users
    ]

@router.get("/users", response_model=AdminUsersPage)
@cache(
    expire=ADMIN_USERS_CACHE_SECONDS,
    namespace=ADMIN_USERS_CACHE_NAMESPACE,
    key_builder=admin_users_cache_key_builder,
)
def list_users(
    limit: int = Query(50, ge=1, le=MAX_USERS_PAGE_SIZE),
    cursor: str | None = Query(None, max_length=128),
    q: str = Query("", max_length=255),
    role: Optional[UserRole] = Query(None),
    is_active: Optional[bool] = Query(None),
    db: Session = Depends(get_db),
    _=Depends(require_admin),
):
    search = q.strip()
    users_query = _build_users_filter_query(db, search, role, is_active)

    total, aspirants_count, pending_count = _get_user_counts(
        db, users_query, search, role, is_active
    )
    users, next_cursor, has_more = _get_paginated_users(users_query, cursor, limit)

    return {
        "items": _format_user_items(users),
        "total": total,
        "aspirants_count": aspirants_count,
        "pending_count": pending_count,
        "limit": limit,
        "next_cursor": next_cursor,
        "has_more": has_more,
    }

@router.patch("/users/{user_id}/role", response_model=RoleUpdateOut)
def update_role(
    user_id: int,
    payload: RoleUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.id == current.id:
        raise HTTPException(status_code=400, detail="Cannot change your own role")
    old_role = user.role
    user.role = payload.role
    if old_role != user.role:
        # Invalidate existing sessions on any role change so new privileges/
        # demotions require a fresh authentication.
        clear_user_session(user)
    record_admin_audit(
        db,
        actor_user_id=current.id,
        action="user.role_updated",
        target_type="user",
        target_id=user.id,
        details={
            "old_role": old_role.value,
            "new_role": user.role.value,
            "approved": old_role == UserRole.user and user.role == UserRole.aspirant,
        },
        request=request,
    )
    db.commit()
    db.refresh(user)
    clear_admin_users_cache()
    return {
        "id": user.id,
        "role": user.role,
        "email": user.email,
        "full_name": user.full_name,
    }

@router.patch("/users/{user_id}/status", response_model=StatusUpdateOut)
def update_status(
    user_id: int,
    payload: StatusUpdate,
    request: Request,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.id == current.id:
        raise HTTPException(status_code=400, detail="Cannot change your own status")
    previous_active = user.is_active
    user.is_active = payload.is_active
    if not user.is_active:
        # Without this, reactivating the user would revive their old cookies.
        clear_user_session(user)
    record_admin_audit(
        db,
        actor_user_id=current.id,
        action="user.status_updated",
        target_type="user",
        target_id=user.id,
        details={
            "previous_is_active": previous_active,
            "new_is_active": user.is_active,
        },
        request=request,
    )
    db.commit()
    clear_admin_users_cache()
    return {
        "message": f"User {'activated' if user.is_active else 'deactivated'}",
        "is_active": user.is_active,
    }

def _revoke_existing_reset_tokens(db: Session, user_id: int) -> None:
    """Mark all unused password-reset tokens for a user as consumed."""
    now = _utcnow()
    (
        db.query(PasswordResetToken)
        .filter(
            PasswordResetToken.user_id == user_id,
            PasswordResetToken.used_at.is_(None),
        )
        .update({PasswordResetToken.used_at: now}, synchronize_session=False)
    )

def _create_reset_token(
    db: Session, user_id: int, created_by: int
) -> tuple[str, datetime]:
    """Generate a new password-reset token, persist it, and return (raw_token, expires_at)."""
    token = generate_reset_token()
    now = _utcnow()
    expires_at = now + timedelta(minutes=settings.PASSWORD_RESET_EXPIRE_MINUTES)
    db.add(
        PasswordResetToken(
            user_id=user_id,
            created_by=created_by,
            token_hash=hash_reset_token(token),
            expires_at=expires_at,
        )
    )
    return token, expires_at

@router.post("/users/{user_id}/password-reset", response_model=PasswordResetOut)
@limiter.limit("5/minute")
def create_password_reset_link(
    user_id: int,
    request: Request,
    payload: PasswordResetCreateRequest,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    if not current.hashed_password or not verify_password(
        payload.admin_password, current.hashed_password
    ):
        raise HTTPException(status_code=403, detail="Invalid admin password")

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    _revoke_existing_reset_tokens(db, user.id)
    token, expires_at = _create_reset_token(db, user.id, current.id)
    record_admin_audit(
        db,
        actor_user_id=current.id,
        action="user.password_reset_created",
        target_type="user",
        target_id=user.id,
        details={"target_email": user.email, "expires_at": expires_at.isoformat()},
        request=request,
    )
    db.commit()

    reset_url, is_local = _password_reset_url(token)

    return {
        "user_id": user.id,
        "email": user.email,
        "full_name": user.full_name,
        "reset_url": reset_url,
        "is_local_url": is_local,
        "expires_at": expires_at,
    }

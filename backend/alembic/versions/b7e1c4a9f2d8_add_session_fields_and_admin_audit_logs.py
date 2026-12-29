"""add_session_fields_and_admin_audit_logs

Revision ID: b7e1c4a9f2d8
Revises: a4c9e2f1b8d3
Create Date: 2026-12-29 23:35:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB


# revision identifiers, used by Alembic.
revision: str = "b7e1c4a9f2d8"
down_revision: Union[str, Sequence[str], None] = "a4c9e2f1b8d3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add session lifetime/rotation fields on users and append-only admin_audit_logs."""
    op.add_column(
        "users",
        sa.Column("session_started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column("previous_session_id", sa.String(length=64), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column(
            "previous_session_expires_at",
            sa.DateTime(timezone=True),
            nullable=True,
        ),
    )
    # Give currently active sessions a fresh 14-day window on deploy instead of
    # abruptly forcing all logged-in users out.
    op.execute(
        sa.text(
            "UPDATE users SET session_started_at = CURRENT_TIMESTAMP "
            "WHERE current_session_id IS NOT NULL AND session_started_at IS NULL"
        )
    )

    op.create_table(
        "admin_audit_logs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "actor_user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("action", sa.String(length=80), nullable=False),
        sa.Column("target_type", sa.String(length=40), nullable=False),
        sa.Column("target_id", sa.Integer(), nullable=True),
        sa.Column(
            "details",
            sa.JSON().with_variant(JSONB(), "postgresql"),
            nullable=True,
        ),
        sa.Column("client_ip", sa.String(length=45), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_admin_audit_logs_actor_user_id",
        "admin_audit_logs",
        ["actor_user_id"],
    )
    op.create_index(
        "ix_admin_audit_logs_action",
        "admin_audit_logs",
        ["action"],
    )
    op.create_index(
        "ix_admin_audit_logs_created_at",
        "admin_audit_logs",
        ["created_at"],
    )
    op.create_index(
        "ix_admin_audit_logs_created_at_id",
        "admin_audit_logs",
        ["created_at", "id"],
    )


def downgrade() -> None:
    """Drop admin_audit_logs and session rotation/lifetime columns."""
    op.drop_index("ix_admin_audit_logs_created_at_id", table_name="admin_audit_logs")
    op.drop_index("ix_admin_audit_logs_created_at", table_name="admin_audit_logs")
    op.drop_index("ix_admin_audit_logs_action", table_name="admin_audit_logs")
    op.drop_index("ix_admin_audit_logs_actor_user_id", table_name="admin_audit_logs")
    op.drop_table("admin_audit_logs")

    op.drop_column("users", "previous_session_expires_at")
    op.drop_column("users", "previous_session_id")
    op.drop_column("users", "session_started_at")

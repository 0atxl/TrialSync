"""Eligibility-criteria RAG run persistence.

Revision ID: 20260830_0017
Revises: 20260828_0016
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20260830_0017"
down_revision: str | None = "20260828_0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "eligibility_rag_runs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("patient_snapshot_id", sa.Uuid(), nullable=False),
        sa.Column("index_version", sa.String(80), nullable=False),
        sa.Column("corpus_checksum", sa.String(64), nullable=False),
        sa.Column("retriever_version", sa.String(80), nullable=False),
        sa.Column("candidates_json", sa.JSON(), nullable=False),
        sa.Column("summary_json", sa.JSON(), nullable=True),
        sa.Column("citation_status", sa.String(16), nullable=False),
        sa.Column("provider", sa.String(40), nullable=False),
        sa.Column("model_id", sa.String(120), nullable=True),
        sa.Column("prompt_version", sa.String(40), nullable=False),
        sa.Column("provider_message", sa.String(240), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "citation_status IN ('validated', 'invalid', 'unavailable')",
            name="ck_eligibility_rag_citation_status",
        ),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["patient_snapshot_id"], ["patient_snapshots.id"], ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_eligibility_rag_runs_owner_id", "eligibility_rag_runs", ["owner_id"])
    op.create_index(
        "ix_eligibility_rag_runs_patient_snapshot_id",
        "eligibility_rag_runs",
        ["patient_snapshot_id"],
    )
    op.create_index(
        "ix_eligibility_rag_runs_owner_created",
        "eligibility_rag_runs",
        ["owner_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_table("eligibility_rag_runs")

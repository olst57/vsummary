"""Persist the writing style template used to generate each video AI summary."""

from alembic import op
import sqlalchemy as sa

revision = "0025_ai_summary_template"
down_revision = "0024_series_digests"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ai_summaries",
        sa.Column("template", sa.String(32), nullable=False, server_default="general"),
    )


def downgrade() -> None:
    op.drop_column("ai_summaries", "template")

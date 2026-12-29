"""Persist Draft RKAS source identity for strict sync matching.

Revision ID: f15a2c9e6d30
Revises: e7c4a9d2b613
Create Date: 2026-12-21 17:33:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f15a2c9e6d30"
down_revision: Union[str, Sequence[str], None] = "e7c4a9d2b613"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "source_snapshot" not in columns:
        op.add_column(
            "draft_rkas_item",
            sa.Column("source_snapshot", sa.JSON(), nullable=True),
        )


def downgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "source_snapshot" in columns:
        op.drop_column("draft_rkas_item", "source_snapshot")

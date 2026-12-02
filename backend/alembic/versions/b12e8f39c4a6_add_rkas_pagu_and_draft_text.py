"""Persist RKAS ceiling and editable Draft RKAS text fields.

Revision ID: b12e8f39c4a6
Revises: a6c9e2f1b407
Create Date: 2026-12-02 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b12e8f39c4a6"
down_revision: Union[str, Sequence[str], None] = "a6c9e2f1b407"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    tables = inspector.get_table_names()
    if "rkas_anggaran" in tables and "pagu" not in {
        column["name"] for column in inspector.get_columns("rkas_anggaran")
    }:
        op.add_column(
            "rkas_anggaran",
            sa.Column("pagu", sa.Float(), nullable=False, server_default="0"),
        )

    if "draft_rkas_item" in tables:
        columns = {
            column["name"]
            for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
        }
        if "activity_name" not in columns:
            op.add_column(
                "draft_rkas_item",
                sa.Column(
                    "activity_name", sa.String(), nullable=False, server_default=""
                ),
            )
        if "explanation" not in columns:
            op.add_column(
                "draft_rkas_item",
                sa.Column("explanation", sa.Text(), nullable=False, server_default=""),
            )


def downgrade():
    tables = sa.inspect(op.get_bind()).get_table_names()
    if "draft_rkas_item" in tables:
        columns = {
            column["name"]
            for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
        }
        if "explanation" in columns:
            op.drop_column("draft_rkas_item", "explanation")
        if "activity_name" in columns:
            op.drop_column("draft_rkas_item", "activity_name")
    if "rkas_anggaran" in tables and "pagu" in {
        column["name"] for column in sa.inspect(op.get_bind()).get_columns("rkas_anggaran")
    }:
        op.drop_column("rkas_anggaran", "pagu")

"""Persist editable BOSP recap rules by school type.

Revision ID: e4c2b9f1a6d8
Revises: f2a6b8c0d4e1
Create Date: 2026-12-09 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e4c2b9f1a6d8"
down_revision: Union[str, Sequence[str], None] = "f2a6b8c0d4e1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_bosp_rules" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "draft_rkas_bosp_rules",
        sa.Column("school_type", sa.String(), primary_key=True),
        sa.Column("components", sa.JSON(), nullable=False),
    )


def downgrade():
    if "draft_rkas_bosp_rules" in sa.inspect(op.get_bind()).get_table_names():
        op.drop_table("draft_rkas_bosp_rules")

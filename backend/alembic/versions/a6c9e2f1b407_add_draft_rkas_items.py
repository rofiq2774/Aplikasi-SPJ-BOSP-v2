"""Add persistent Draft RKAS items.

Revision ID: a6c9e2f1b407
Revises: f4b7c92d1a63
Create Date: 2026-12-02 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a6c9e2f1b407"
down_revision: Union[str, Sequence[str], None] = "f4b7c92d1a63"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_item" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "draft_rkas_item",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("rkas_anggaran_id", sa.Integer(), nullable=False),
        sa.Column("master_barang_arkas_id", sa.Integer(), nullable=False),
        sa.Column("monthly_volumes", sa.JSON(), nullable=False),
        sa.Column("unit_price", sa.Float(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["rkas_anggaran_id"], ["rkas_anggaran.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["master_barang_arkas_id"],
            ["master_barang_arkas.id"],
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "rkas_anggaran_id",
            "master_barang_arkas_id",
            name="uq_draft_rkas_item_scope_reference",
        ),
    )
    op.create_index(
        op.f("ix_draft_rkas_item_id"), "draft_rkas_item", ["id"], unique=False
    )
    op.create_index(
        op.f("ix_draft_rkas_item_rkas_anggaran_id"),
        "draft_rkas_item",
        ["rkas_anggaran_id"],
        unique=False,
    )


def downgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    op.drop_index(
        op.f("ix_draft_rkas_item_rkas_anggaran_id"), table_name="draft_rkas_item"
    )
    op.drop_index(op.f("ix_draft_rkas_item_id"), table_name="draft_rkas_item")
    op.drop_table("draft_rkas_item")

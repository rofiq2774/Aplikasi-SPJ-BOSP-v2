"""Persist removed Draft RKAS rows."""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a9b5c3d7e2f1"
down_revision: Union[str, Sequence[str], None] = "f6a31c9d2b84"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "is_removed" not in columns:
        op.add_column(
            "draft_rkas_item",
            sa.Column(
                "is_removed",
                sa.Boolean(),
                nullable=False,
                server_default=sa.false(),
            ),
        )


def downgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "is_removed" in columns:
        op.drop_column("draft_rkas_item", "is_removed")

import logging
import math
import re
import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path


logger = logging.getLogger(__name__)

_SCOPED_TABLES = (
    "transaksi",
    "kwitansi",
    "rekap_pajak",
    "master_kegiatan_arkas",
)


def _normalized_name(value):
    return re.sub(r"\s+", " ", str(value or "").strip()).casefold()


def find_duplicate_budget_scope_migrations(contexts):
    grouped = {}
    for context in contexts:
        key = (context["fiscal_year"], context["source_fund_id"])
        grouped.setdefault(key, []).append(context)

    migrations = []
    for (fiscal_year, source_fund_id), group in grouped.items():
        if len(group) < 2:
            continue
        if len(group) != 2:
            logger.warning(
                "Migrasi ID anggaran dilewati: tahun=%s sumber=%s memiliki %s konteks.",
                fiscal_year,
                source_fund_id,
                len(group),
            )
            continue

        old_context, new_context = sorted(
            group,
            key=lambda context: (
                int(context["revision"] or 0),
                str(context["synced_at"] or ""),
                int(context["id"] or 0),
            ),
        )
        same_fund_name = (
            _normalized_name(old_context["source_fund_name"])
            and _normalized_name(old_context["source_fund_name"])
            == _normalized_name(new_context["source_fund_name"])
        )
        same_pagu = math.isclose(
            float(old_context["pagu"] or 0),
            float(new_context["pagu"] or 0),
            rel_tol=0,
            abs_tol=0.01,
        )
        revisions_increase = int(new_context["revision"] or 0) > int(
            old_context["revision"] or 0
        )
        ids_are_distinct = (
            old_context["budget_id"]
            and new_context["budget_id"]
            and old_context["budget_id"] != new_context["budget_id"]
        )
        if not (same_fund_name and same_pagu and revisions_increase and ids_are_distinct):
            logger.warning(
                "Migrasi ID anggaran dilewati karena konteks tidak cukup cocok: "
                "tahun=%s sumber=%s budget_id=%s/%s revisi=%s/%s pagu=%s/%s.",
                fiscal_year,
                source_fund_id,
                old_context["budget_id"],
                new_context["budget_id"],
                old_context["revision"],
                new_context["revision"],
                old_context["pagu"],
                new_context["pagu"],
            )
            continue

        migrations.append(
            {
                "fiscal_year": fiscal_year,
                "source_fund_id": source_fund_id,
                "source_fund_name": old_context["source_fund_name"],
                "old_budget_id": old_context["budget_id"],
                "new_budget_id": new_context["budget_id"],
                "old_context_id": old_context["id"],
                "new_context_id": new_context["id"],
                "old_revision": old_context["revision"],
                "new_revision": new_context["revision"],
            }
        )
    return migrations


def _find_migrations(connection):
    contexts = connection.execute(
        """
        SELECT id, fiscal_year, source_fund_id, source_fund_name,
               budget_id, revision, pagu, synced_at
        FROM rkas_anggaran
        """
    ).fetchall()
    return find_duplicate_budget_scope_migrations(contexts)


def _connect(db_path, database_key):
    if database_key:
        from database import connect_database

        return connect_database(db_path, key=database_key, timeout=30)
    connection = sqlite3.connect(str(db_path), timeout=30)
    connection.row_factory = sqlite3.Row
    return connection


def _create_backup(db_path, database_key=None):
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    suffix = 0
    while True:
        extra = f"_{suffix}" if suffix else ""
        backup_path = db_path.with_name(
            f"{db_path.stem}.before_budget_id_migration_{stamp}{extra}{db_path.suffix}"
        )
        if not backup_path.exists():
            break
        suffix += 1

    with closing(_connect(db_path, database_key)) as source:
        with closing(_connect(backup_path, database_key)) as destination:
            source.backup(destination)
            result = destination.execute("PRAGMA integrity_check").fetchone()[0]
            if result != "ok":
                raise RuntimeError(
                    f"Backup database tidak lolos integrity_check: {result}"
                )
    logger.info("Backup sebelum migrasi ID anggaran tersimpan: %s", backup_path)
    return backup_path


def _count_scope(connection, table, migration, budget_id):
    return connection.execute(
        f"""
        SELECT COUNT(*) FROM "{table}"
        WHERE fiscal_year = ? AND source_fund_id = ? AND budget_id = ?
        """,
        (
            migration["fiscal_year"],
            migration["source_fund_id"],
            budget_id,
        ),
    ).fetchone()[0]


def _migrate_scope(connection, migration):
    year = migration["fiscal_year"]
    source_id = migration["source_fund_id"]
    old_id = migration["old_budget_id"]
    new_id = migration["new_budget_id"]
    old_context_id = migration["old_context_id"]
    new_context_id = migration["new_context_id"]

    old_counts = {
        table: _count_scope(connection, table, migration, old_id)
        for table in _SCOPED_TABLES
    }
    new_counts = {
        table: _count_scope(connection, table, migration, new_id)
        for table in _SCOPED_TABLES
    }
    old_item_count = connection.execute(
        "SELECT COUNT(*) FROM rkas_item WHERE rkas_anggaran_id = ?",
        (old_context_id,),
    ).fetchone()[0]
    new_item_count = connection.execute(
        "SELECT COUNT(*) FROM rkas_item WHERE rkas_anggaran_id = ?",
        (new_context_id,),
    ).fetchone()[0]
    old_draft_count = connection.execute(
        "SELECT COUNT(*) FROM draft_rkas_item WHERE rkas_anggaran_id = ?",
        (old_context_id,),
    ).fetchone()[0]
    new_draft_count = connection.execute(
        "SELECT COUNT(*) FROM draft_rkas_item WHERE rkas_anggaran_id = ?",
        (new_context_id,),
    ).fetchone()[0]

    deleted = dict(new_counts)
    deleted["draft_rkas_item"] = connection.execute(
        "DELETE FROM draft_rkas_item WHERE rkas_anggaran_id = ?",
        (new_context_id,),
    ).rowcount
    deleted["rkas_item"] = connection.execute(
        "DELETE FROM rkas_item WHERE rkas_anggaran_id = ?",
        (new_context_id,),
    ).rowcount
    for table in _SCOPED_TABLES:
        connection.execute(
            f"""
            DELETE FROM "{table}"
            WHERE fiscal_year = ? AND source_fund_id = ? AND budget_id = ?
            """,
            (year, source_id, new_id),
        )
    deleted["rkas_anggaran"] = connection.execute(
        "DELETE FROM rkas_anggaran WHERE id = ?",
        (new_context_id,),
    ).rowcount
    if deleted["rkas_anggaran"] != 1:
        raise RuntimeError(
            f"Konteks RKAS baru tidak berhasil dihapus: {year}/{source_id}/{new_id}"
        )

    updated = {}
    for table in _SCOPED_TABLES:
        updated[table] = connection.execute(
            f"""
            UPDATE "{table}" SET budget_id = ?
            WHERE fiscal_year = ? AND source_fund_id = ? AND budget_id = ?
            """,
            (new_id, year, source_id, old_id),
        ).rowcount
    updated["rkas_anggaran"] = connection.execute(
        "UPDATE rkas_anggaran SET budget_id = ? WHERE id = ?",
        (new_id, old_context_id),
    ).rowcount

    if updated["rkas_anggaran"] != 1:
        raise RuntimeError(
            f"Konteks RKAS lama tidak berhasil dipertahankan: {year}/{source_id}/{old_id}"
        )
    if any(_count_scope(connection, table, migration, old_id) for table in _SCOPED_TABLES):
        raise RuntimeError(
            f"Masih ada baris dengan ID anggaran lama: {year}/{source_id}/{old_id}"
        )
    if any(
        _count_scope(connection, table, migration, new_id) != old_counts[table]
        for table in _SCOPED_TABLES
    ):
        raise RuntimeError(
            f"Jumlah data lama berubah setelah migrasi: {year}/{source_id}/{new_id}"
        )
    if connection.execute(
        "SELECT COUNT(*) FROM rkas_anggaran WHERE fiscal_year = ? "
        "AND source_fund_id = ? AND budget_id = ?",
        (year, source_id, new_id),
    ).fetchone()[0] != 1:
        raise RuntimeError(
            f"Konteks RKAS hasil migrasi tidak valid: {year}/{source_id}/{new_id}"
        )
    if connection.execute(
        "SELECT COUNT(*) FROM rkas_item WHERE rkas_anggaran_id = ?",
        (old_context_id,),
    ).fetchone()[0] != old_item_count:
        raise RuntimeError("Rincian RKAS lama berubah saat migrasi.")
    if connection.execute(
        "SELECT COUNT(*) FROM draft_rkas_item WHERE rkas_anggaran_id = ?",
        (old_context_id,),
    ).fetchone()[0] != old_draft_count:
        raise RuntimeError("Draft RKAS lama berubah saat migrasi.")

    return {
        "fiscal_year": year,
        "source_fund_id": source_id,
        "source_fund_name": migration["source_fund_name"],
        "old_budget_id": old_id,
        "new_budget_id": new_id,
        "old_revision": migration["old_revision"],
        "new_revision": migration["new_revision"],
        "deleted_new_scope": deleted,
        "retained_old_scope": old_counts,
        "retained_old_rkas_items": old_item_count,
        "retained_old_draft_items": old_draft_count,
        "deleted_new_rkas_items": new_item_count,
        "deleted_new_draft_items": new_draft_count,
        "updated_rows": updated,
    }


def migrate_duplicate_budget_scopes(db_path, database_key=None):
    db_path = Path(db_path)
    if not db_path.exists():
        logger.info("Migrasi ID anggaran dilewati; database belum ada: %s", db_path)
        return []

    with closing(_connect(db_path, database_key)) as connection:
        tables = {
            row["name"]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        required_tables = {
            "rkas_anggaran",
            "rkas_item",
            "draft_rkas_item",
            *_SCOPED_TABLES,
        }
        if not required_tables.issubset(tables):
            logger.info("Migrasi ID anggaran dilewati; skema belum lengkap.")
            return []
        migrations = _find_migrations(connection)

    if not migrations:
        logger.info("Tidak ada konteks ID anggaran yang memenuhi syarat migrasi.")
        return []

    backup_path = _create_backup(db_path, database_key)
    results = []
    with closing(_connect(db_path, database_key)) as connection:
        connection.execute("PRAGMA foreign_keys = ON")
        if connection.execute("PRAGMA foreign_keys").fetchone()[0] != 1:
            raise RuntimeError("Foreign key SQLite tidak dapat diaktifkan.")
        connection.execute("BEGIN IMMEDIATE")
        try:
            current_migrations = _find_migrations(connection)
            expected_pairs = {
                (
                    item["fiscal_year"],
                    item["source_fund_id"],
                    item["old_budget_id"],
                    item["new_budget_id"],
                )
                for item in migrations
            }
            current_pairs = {
                (
                    item["fiscal_year"],
                    item["source_fund_id"],
                    item["old_budget_id"],
                    item["new_budget_id"],
                )
                for item in current_migrations
            }
            if current_pairs != expected_pairs:
                raise RuntimeError(
                    "Konteks anggaran berubah setelah backup dibuat; migrasi dibatalkan."
                )

            for migration in current_migrations:
                results.append(_migrate_scope(connection, migration))

            foreign_key_errors = connection.execute(
                "PRAGMA foreign_key_check"
            ).fetchall()
            if foreign_key_errors:
                raise RuntimeError(
                    f"Ditemukan {len(foreign_key_errors)} pelanggaran foreign key."
                )
            integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
            if integrity != "ok":
                raise RuntimeError(f"Database gagal integrity_check: {integrity}")
            connection.commit()
        except Exception:
            connection.rollback()
            logger.exception(
                "Migrasi ID anggaran gagal; perubahan dibatalkan. Backup: %s",
                backup_path,
            )
            raise

    for result in results:
        logger.info(
            "Migrasi ID anggaran selesai: tahun=%s sumber=%s "
            "%s -> %s; data lama dipertahankan, data baru tersimpan di backup %s.",
            result["fiscal_year"],
            result["source_fund_id"],
            result["old_budget_id"],
            result["new_budget_id"],
            backup_path,
        )
    return results

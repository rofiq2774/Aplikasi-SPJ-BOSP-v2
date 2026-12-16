import sqlite3
from contextlib import closing

from sqlalchemy import text

import database
from database import (
    connect_database,
    create_sync_database_engine,
    encrypt_database_file,
)


def test_plaintext_database_is_encrypted_and_verified_with_backup(tmp_path):
    database_path = tmp_path / "application.db"
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("CREATE TABLE secrets (value TEXT NOT NULL)")
        connection.execute("INSERT INTO secrets VALUES (?)", ("preserved",))
        connection.commit()

    key = "a" * 64
    assert encrypt_database_file(
        database_path,
        key,
        keep_encrypted_backup=True,
    )
    assert database_path.read_bytes()[:16] != b"SQLite format 3\x00"

    with closing(connect_database(database_path, key=key)) as connection:
        assert connection.execute("SELECT value FROM secrets").fetchone()[0] == "preserved"

    backups = list(tmp_path.glob("application.before_encryption_*.db"))
    assert len(backups) == 1
    assert backups[0].read_bytes()[:16] != b"SQLite format 3\x00"
    with closing(connect_database(backups[0], key=key)) as connection:
        assert connection.execute("SELECT value FROM secrets").fetchone()[0] == "preserved"


def test_sync_sqlalchemy_engine_opens_encrypted_database(tmp_path, monkeypatch):
    database_path = tmp_path / "sync-engine.db"
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("CREATE TABLE secrets (value TEXT NOT NULL)")
        connection.execute("INSERT INTO secrets VALUES (?)", ("preserved",))
        connection.commit()

    key = "b" * 64
    assert encrypt_database_file(database_path, key)
    monkeypatch.setattr(database, "DATABASE_KEY", key)
    monkeypatch.setattr(database, "DATABASE_DBAPI", database._cipher_dbapi())
    engine = create_sync_database_engine(f"sqlite:///{database_path.as_posix()}")
    try:
        with engine.connect() as connection:
            assert connection.execute(text("SELECT value FROM secrets")).scalar_one() == "preserved"
    finally:
        engine.dispose()

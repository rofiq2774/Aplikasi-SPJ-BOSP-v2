import os
import re
import shutil
import sqlite3
import sys
import uuid
from datetime import datetime
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import declarative_base, sessionmaker


if getattr(sys, "frozen", False):
    BASE_DIR = Path(os.getenv("LOCALAPPDATA")) / "AplikasiSPJ"
else:
    BASE_DIR = Path(__file__).resolve().parent

BASE_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = BASE_DIR / "aplikasi_spj.db"
DATABASE_URL = f"sqlite+aiosqlite:///{DB_PATH.as_posix()}"
DATABASE_KEY = os.getenv("SPJ_DATABASE_KEY", "")
ALLOW_PLAINTEXT_DB = os.getenv("SPJ_ALLOW_PLAINTEXT_DB") == "1"

if DATABASE_KEY and not re.fullmatch(r"[0-9a-fA-F]{64}", DATABASE_KEY):
    raise RuntimeError("SPJ_DATABASE_KEY must be a 32-byte hexadecimal key.")
if not DATABASE_KEY and (
    getattr(sys, "frozen", False) or not ALLOW_PLAINTEXT_DB
):
    raise RuntimeError(
        "SPJ_DATABASE_KEY is required. Plaintext databases are only allowed "
        "when SPJ_ALLOW_PLAINTEXT_DB=1 for isolated tests."
    )

if getattr(sys, "frozen", False):
    bundled_db = Path(__file__).resolve().parent / "aplikasi_spj.db"
    if bundled_db.exists() and not DB_PATH.exists():
        shutil.copy2(bundled_db, DB_PATH)


def _cipher_dbapi():
    try:
        from sqlcipher3 import dbapi2
    except ImportError as exc:
        raise RuntimeError(
            "The SQLCipher database driver is unavailable; refusing to open "
            "the application database."
        ) from exc
    return dbapi2


if DATABASE_KEY:
    DATABASE_DBAPI = _cipher_dbapi()
    import aiosqlite.core

    aiosqlite.core.sqlite3 = DATABASE_DBAPI
else:
    DATABASE_DBAPI = sqlite3


def _set_connection_key(connection, key):
    cursor = connection.cursor()
    cursor.execute(f'PRAGMA key = "x\'{key}\'"')
    cursor.close()


def connect_database(path, key=None, timeout=30):
    """Open an SQLite database, using SQLCipher whenever a key is supplied."""
    active_key = DATABASE_KEY if key is None else key
    driver = _cipher_dbapi() if active_key else sqlite3
    connection = driver.connect(str(path), timeout=timeout)
    if active_key:
        if not re.fullmatch(r"[0-9a-fA-F]{64}", active_key):
            connection.close()
            raise ValueError("Database key must be a 32-byte hexadecimal key.")
        _set_connection_key(connection, active_key)
    connection.row_factory = driver.Row
    return connection


def create_sync_database_engine(url, **kwargs):
    from sqlalchemy import create_engine

    if DATABASE_KEY:
        kwargs["module"] = DATABASE_DBAPI
    sync_engine = create_engine(url, **kwargs)
    if DATABASE_KEY:
        event.listen(
            sync_engine,
            "connect",
            lambda connection, _: _set_connection_key(connection, DATABASE_KEY),
            insert=True,
        )
    return sync_engine


def _verify_encrypted_database(path, key, *, check_integrity=True):
    connection = connect_database(path, key=key)
    try:
        connection.execute("SELECT count(*) FROM sqlite_master").fetchone()
        if check_integrity:
            result = connection.execute("PRAGMA integrity_check").fetchone()[0]
            if result != "ok":
                raise RuntimeError(
                    f"Encrypted database integrity check failed for {path}: {result}"
                )
    finally:
        connection.close()


def encrypt_database_file(path, key, *, keep_encrypted_backup=False):
    """Encrypt a plaintext SQLite database in place without replacing it early."""
    path = Path(path)
    if not re.fullmatch(r"[0-9a-fA-F]{64}", key or ""):
        raise ValueError("Database key must be a 32-byte hexadecimal key.")
    if not path.exists():
        return False

    with path.open("rb") as database_file:
        header = database_file.read(16)
    if header not in (b"SQLite format 3\x00", b""):
        _verify_encrypted_database(path, key, check_integrity=False)
        return False

    source = sqlite3.connect(str(path), timeout=30)
    try:
        checkpoint = source.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        if checkpoint and checkpoint[0] != 0:
            raise RuntimeError(f"Could not checkpoint database before encryption: {path}")
        integrity = source.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(
                f"Plaintext database integrity check failed for {path}: {integrity}"
            )
    finally:
        source.close()

    wal_path = Path(str(path) + "-wal")
    if wal_path.exists() and wal_path.stat().st_size:
        raise RuntimeError(f"Non-empty SQLite WAL remains after checkpoint: {wal_path}")
    if wal_path.exists():
        wal_path.unlink()
    journal_path = Path(str(path) + "-journal")
    if journal_path.exists() and journal_path.stat().st_size:
        raise RuntimeError(
            f"Non-empty SQLite journal remains after checkpoint: {journal_path}"
        )
    if journal_path.exists():
        journal_path.unlink()
    shm_path = Path(str(path) + "-shm")
    if shm_path.exists():
        shm_path.unlink()

    encrypted_path = path.with_name(f".{path.name}.{uuid.uuid4().hex}.encrypted")
    try:
        connection = _cipher_dbapi().connect(str(path), timeout=30)
        try:
            connection.execute("SELECT name FROM sqlite_master LIMIT 1").fetchone()
            connection.execute(
                f'ATTACH DATABASE ? AS encrypted KEY "x\'{key}\'"',
                (str(encrypted_path),),
            )
            connection.execute("SELECT sqlcipher_export('encrypted')")
            connection.execute("DETACH DATABASE encrypted")
        finally:
            connection.close()

        _verify_encrypted_database(encrypted_path, key)
        if keep_encrypted_backup:
            stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            backup = path.with_name(
                f"{path.stem}.before_encryption_{stamp}{path.suffix}"
            )
            suffix = 0
            while backup.exists():
                suffix += 1
                backup = path.with_name(
                    f"{path.stem}.before_encryption_{stamp}_{suffix}{path.suffix}"
                )
            shutil.copy2(encrypted_path, backup)
            _verify_encrypted_database(backup, key)
        os.replace(encrypted_path, path)
    finally:
        if encrypted_path.exists():
            encrypted_path.unlink()

    _verify_encrypted_database(path, key)
    return True


def _encrypt_existing_application_databases():
    if not DATABASE_KEY:
        return ()

    paths = [DB_PATH]
    paths.extend(BASE_DIR.glob("aplikasi_spj.before_budget_id_migration_*.db"))
    paths.extend(BASE_DIR.glob("aplikasi_spj.before_encryption_*.db"))
    encrypted = []
    for path in paths:
        if encrypt_database_file(
            path,
            DATABASE_KEY,
            keep_encrypted_backup=path == DB_PATH,
        ):
            encrypted.append(path)
    return tuple(encrypted)


ENCRYPTED_DATABASE_FILES = _encrypt_existing_application_databases()

engine = create_async_engine(
    DATABASE_URL,
    echo=os.getenv("PYTHON_ENV") == "development",
    future=True,
    connect_args={"timeout": 30},
)
if DATABASE_KEY:
    event.listen(
        engine.sync_engine,
        "connect",
        lambda connection, _: _set_connection_key(connection, DATABASE_KEY),
        insert=True,
    )

AsyncSessionLocal = sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)

Base = declarative_base()


async def get_db():
    """Buka sesi database untuk satu request lalu tutup setelah request selesai."""
    async with AsyncSessionLocal() as session:
        yield session

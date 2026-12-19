"""Single-host, multi-worker turn journal. No prompt, credential or PC result in this DB.

The event spool contains temporary output and must live on a private, local
volume. A worker may publish only with the original lease. An expired lease is
never reassigned: a lost outbound response does not imply permission to retry.
"""
from __future__ import annotations

from contextlib import closing, contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import threading
import time
from uuid import uuid4


def encode(value) -> str:
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def digest(value) -> str:
    return hashlib.sha256(encode(value).encode("utf-8")).hexdigest()


class Refused(Exception):
    def __init__(self, code=404):
        self.code = code


class Fenced(Exception):
    """Stale/cancelled producer. Its output and any pending action are void."""


@dataclass(frozen=True)
class Key:
    scope: str
    turn: str
    role: str

    @property
    def pk(self):
        return self.scope, self.turn


@dataclass(frozen=True)
class Work:
    key: Key
    conversation: str
    lease: str | None


@dataclass(frozen=True)
class Snapshot:
    conversation: str
    status: str
    last: int
    events: tuple[str, ...]
    claimable: bool


TERMINAL = frozenset({"completed", "cancelled", "failed", "uncertain"})
MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 8192

_SCHEMA = """
CREATE TABLE IF NOT EXISTS turns(
 scope TEXT NOT NULL, turn TEXT NOT NULL, role TEXT NOT NULL, request_hash TEXT NOT NULL,
 conversation TEXT NOT NULL, status TEXT NOT NULL, lease TEXT, deadline REAL NOT NULL,
 seq INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0, purge REAL,
 call_id TEXT, call_hash TEXT, policy TEXT, valid_until REAL, offered REAL, claimed REAL,
 PRIMARY KEY(scope,turn)
);
CREATE INDEX IF NOT EXISTS prune ON turns(purge) WHERE purge IS NOT NULL;
CREATE INDEX IF NOT EXISTS expire ON turns(deadline) WHERE lease IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS active ON turns(scope,conversation) WHERE lease IS NOT NULL;
CREATE TABLE IF NOT EXISTS frames(
 scope TEXT NOT NULL, turn TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(scope,turn,seq)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS checkpoints(
 scope TEXT NOT NULL, turn TEXT NOT NULL, step INTEGER NOT NULL, attempt INTEGER NOT NULL,
 stage TEXT NOT NULL, elapsed INTEGER NOT NULL, seq INTEGER NOT NULL,
 PRIMARY KEY(scope,turn,step,attempt)
) WITHOUT ROWID;
"""


class Journal:
    def __init__(self, path, *, clock=time.time, ttl=900, lease=150, saving=20):
        path = Path(path)
        if not path.is_absolute() or path.is_symlink() or not path.parent.is_dir():
            raise ValueError("private absolute journal path required")
        self.path = path
        self._writer_lock = threading.Lock()
        self._writer = None
        self._process = os.getpid()
        self.clock, self.ttl, self.lease, self.saving = clock, ttl, lease, saving
        if os.name == "posix" and path.parent.stat().st_mode & 0o077:
            raise ValueError("private journal directory required")
        flags = os.O_WRONLY | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
        os.close(os.open(path, flags, 0o600))
        if os.name == "posix" and path.stat().st_mode & 0o077:
            raise ValueError("private journal file required")
        # journal_mode may return SQLITE_BUSY immediately while a second
        # worker is creating the WAL. Retry only DB bootstrap, never a turn.
        for attempt in range(8):
            try:
                with closing(self.connect()) as db:
                    if db.execute("PRAGMA journal_mode=WAL").fetchone()[0].lower() != "wal":
                        raise sqlite3.OperationalError("WAL unavailable")
                    db.executescript(_SCHEMA)
                break
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc).lower() or attempt == 7:
                    raise
                time.sleep(0.015 * (attempt+1))
        self.collect()

    def connect(self, *, serialized=False):
        db = sqlite3.connect(str(self.path), timeout=3, isolation_level=None,
                             check_same_thread=not serialized)
        try:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA synchronous=FULL")
            db.execute("PRAGMA secure_delete=ON")
            return db
        except BaseException:
            db.close()
            raise

    def open_writer(self):
        # Called by ASGI startup after worker creation. Only the connection
        # exclusively checked out under _writer_lock may move between threads.
        if self._process != os.getpid():
            raise RuntimeError("reopen journal after fork")
        with self._writer_lock:
            if self._writer is None and sqlite3.threadsafety:
                self._writer = self.connect(serialized=True)

    def close_writer(self):
        with self._writer_lock:
            db, self._writer = self._writer, None
            if db is not None:
                db.close()

    @contextmanager
    def _connection(self, write):
        if self._process != os.getpid():
            raise RuntimeError("reopen journal after fork")
        if write and self._writer is not None:
            if not self._writer_lock.acquire(timeout=3):
                raise sqlite3.OperationalError("journal busy")
            try:
                db = self._writer
                if db is not None:
                    try:
                        yield db
                    except sqlite3.Error:
                        # A failed connection must not poison future turns.
                        # Fall back to short-lived handles, without replaying SQL.
                        self._writer = None
                        db.close()
                        raise
                    return
            finally:
                self._writer_lock.release()
        # Independent readers, standalone journals and late shutdown work.
        with closing(self.connect()) as db:
            yield db

    @contextmanager
    def transaction(self, write=True):
        with self._connection(write) as db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            try:
                yield db, self.clock()
                db.commit()
            except BaseException:
                db.rollback()
                raise

    def collect(self):
        with self.transaction() as (db, now):
            db.execute("""UPDATE turns SET status=CASE WHEN status='saving' THEN 'uncertain' ELSE 'failed' END,
                        lease=NULL,purge=deadline+? WHERE lease IS NOT NULL AND deadline<=?""", (self.ttl, now))
            keys = db.execute("SELECT scope,turn FROM turns WHERE purge<=? LIMIT 256", (now,)).fetchall()
            for key in keys:
                for table in ("frames", "checkpoints"):
                    db.execute(f"DELETE FROM {table} WHERE scope=? AND turn=?", tuple(key))
                # Keep a minimal duplicate fence after temporary output expires.
                db.execute("""UPDATE turns SET status='expired',request_hash='',conversation='',role='',seq=0,
                            size=0,purge=NULL,deadline=0,call_id=NULL,call_hash=NULL,policy=NULL,
                            valid_until=NULL,offered=NULL,claimed=NULL WHERE scope=? AND turn=?""", tuple(key))
        if keys:
            with closing(self.connect()) as db:
                db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        return len(keys)

    @staticmethod
    def _row(db, key, now):
        row = db.execute("SELECT * FROM turns WHERE scope=? AND turn=?", key.pk).fetchone()
        if row is None:
            return None
        if row["status"] == "expired" or row["purge"] is not None and row["purge"] <= now:
            raise Refused(410)
        if row["role"] != key.role:
            raise Refused()
        return row

    def admit(self, key, fingerprint, conversation=None, *, allow_new=True, capacity=16):
        self.collect()
        with self.transaction() as (db, now):
            row = self._row(db, key, now)
            if row is not None:
                if not secrets.compare_digest(row["request_hash"], fingerprint):
                    raise Refused(409)
                return Work(key, row["conversation"], None)
            if not allow_new:
                raise Refused(503)
            conversation = conversation or str(uuid4())
            lease = secrets.token_hex(24)
            if db.execute("SELECT count(*) FROM turns WHERE lease IS NOT NULL").fetchone()[0] >= capacity:
                raise Refused(429)
            try:
                db.execute("""INSERT INTO turns(scope,turn,role,request_hash,conversation,status,lease,deadline)
                            VALUES (?,?,?,?,?,'running',?,?)""",
                           (*key.pk, key.role, fingerprint, conversation, lease, now+self.lease))
            except sqlite3.IntegrityError:
                raise Refused(409) from None
            return Work(key, conversation, lease)

    def guard(self, db, work, now, status="running"):
        row = self._row(db, work.key, now)
        if (not work.lease or row is None or work.lease != row["lease"]
                or row["status"] != status or row["deadline"] <= now):
            raise Fenced()
        return row

    def live(self, work):
        with self.transaction(False) as (db, now):
            self.guard(db, work, now)

    def checkpoint(self, work, step, attempt, stage, elapsed):
        with self.transaction() as (db, now):
            row = self.guard(db, work, now)
            db.execute("INSERT INTO checkpoints VALUES (?,?,?,?,?,?,?)",
                       (*work.key.pk, step, attempt, stage, elapsed, row["seq"]))

    @staticmethod
    def _write(db, work, row, lines):
        seq, size = row["seq"], row["size"]
        for number, raw in lines:
            seq += 1
            size += len(raw.encode("utf-8"))
            if seq != number or seq > MAX_ROWS or size > MAX_BYTES:
                raise Fenced()
            db.execute("INSERT INTO frames VALUES (?,?,?,?)", (*work.key.pk, seq, raw))
        db.execute("UPDATE turns SET seq=?,size=? WHERE scope=? AND turn=?", (seq, size, *work.key.pk))

    def publish(self, work, lines):
        with self.transaction() as (db, now):
            self._write(db, work, self.guard(db, work, now), lines)

    def prepare(self, work, pending):
        # Linearization point: cancellation wins before this transaction or
        # observes 'saving'. No action can cross a failed or expired fence.
        with self.transaction() as (db, now):
            row = self.guard(db, work, now)
            if (row["seq"] + len(pending) > MAX_ROWS or
                    row["size"] + sum(len(raw.encode("utf-8")) for _, raw in pending) > MAX_BYTES):
                raise Fenced()
            db.execute("UPDATE turns SET status='saving',deadline=? WHERE scope=? AND turn=?",
                       (now+self.saving, *work.key.pk))
            return now+self.saving

    def commit(self, work, pending, claim=None):
        with self.transaction() as (db, now):
            row = self.guard(db, work, now, "saving")
            self._write(db, work, row, pending)
            info = (claim["call_id"], claim["call_hash"], claim["policy"], now+240) if claim else (None,)*4
            db.execute("""UPDATE turns SET status='completed',lease=NULL,purge=?,call_id=?,
                        call_hash=?,policy=?,valid_until=? WHERE scope=? AND turn=?""",
                       (now+self.ttl, *info, *work.key.pk))

    def reject(self, work):
        with self.transaction() as (db, now):
            db.execute("""UPDATE turns SET status=CASE WHEN status='saving' THEN 'uncertain' ELSE 'failed' END,
                        lease=NULL,purge=? WHERE scope=? AND turn=? AND lease=?""",
                       (now+self.ttl, *work.key.pk, work.lease))

    def cancel(self, key):
        with self.transaction() as (db, now):
            row = self._row(db, key, now)
            if not row:
                raise Refused()
            if row["status"] != "running":
                return row["status"]
            db.execute("UPDATE turns SET status='cancelled',lease=NULL,purge=? WHERE scope=? AND turn=?",
                       (now+self.ttl, *key.pk))
            return "cancelled"

    def snapshot(self, key, after=0, *, include=True):
        with self.transaction(False) as (db, now):
            row = self._row(db, key, now)
            if not row:
                raise Refused()
            if after < 0 or after > row["seq"]:
                raise Refused(409)
            status = row["status"]
            if row["lease"] and now >= row["deadline"]:
                status = "uncertain" if status == "saving" else "failed"
            claimable = bool(row["call_id"] and row["offered"] is None and row["valid_until"] > now)
            events = ()
            if include and status not in ("failed", "cancelled", "uncertain") and after < row["seq"]:
                events = tuple(x[0] for x in db.execute(
                    "SELECT data FROM frames WHERE scope=? AND turn=? AND seq>? ORDER BY seq", (*key.pk, after)))
            return Snapshot(row["conversation"], status, row["seq"], events, claimable)

    def claim(self, key, call_id, call_hash, current_policy, *, offer=False):
        # Consumed before dispatch. If the reply is lost it must stay consumed.
        with self.transaction() as (db, now):
            row = self._row(db, key, now)
            if not row:
                raise Refused()
            if (row["status"] != "completed" or not row["call_id"] or row["claimed"] is not None
                    or (row["offered"] is None) != offer
                    or row["valid_until"] <= now or row["policy"] != current_policy
                    or row["call_id"] != call_id or not secrets.compare_digest(row["call_hash"], call_hash)):
                raise Refused(409)
            column = "offered" if offer else "claimed"
            db.execute(f"UPDATE turns SET {column}=? WHERE scope=? AND turn=?", (now, *key.pk))

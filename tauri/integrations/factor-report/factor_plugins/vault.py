"""Server-only OAuth flow storage. Raw session IDs, authorization codes and state never go to disk."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class Problem(Exception):
    """Only fixed public error codes may cross the report boundary."""


LOGIN_FAILURES = frozenset(("denied", "unsupported_app", "client_config", "upstream", "limited"))


def opaque() -> str:
    return secrets.token_urlsafe(32)


def valid(value: object) -> bool:
    return isinstance(value, str) and bool(re.fullmatch(r"[A-Za-z0-9_-]{43}", value))


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


class Vault:
    ttl = 300

    def __init__(self, path: Path, key: str, clock=time.time):
        if not path.is_absolute() or path.is_symlink():
            raise ValueError("FACTOR_PLUGIN_DB must be an absolute file path")
        secret = base64.b64decode(key, altchars=b"-_", validate=True)
        if len(secret) != 32:
            raise ValueError("Expected a 32-byte vault key")
        self.clock = clock
        self.path = path
        self._aes = AESGCM(hmac.digest(secret, b"plugin-v1-encryption", "sha256"))
        self._id = hmac.digest(secret, b"plugin-v1-index", "sha256")
        path.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
        if not path.exists():
            path.touch(mode=0o600, exist_ok=False)
        if os.name == "posix":
            path.chmod(0o600)
        with self._tx() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS grants (
                owner TEXT, service TEXT, version TEXT, sealed BLOB,
                PRIMARY KEY(owner,service))""")
            db.execute("""CREATE TABLE IF NOT EXISTS pending (
                flow TEXT PRIMARY KEY, owner TEXT, session TEXT, service TEXT, expires INTEGER,
                launch TEXT UNIQUE, state TEXT UNIQUE, browser TEXT, phase TEXT, sealed BLOB,
                UNIQUE(owner,service))""")
            db.execute("CREATE TABLE IF NOT EXISTS vault_info (key_tag TEXT PRIMARY KEY)")
            tag = self.tag("vault-key-check")
            db.execute("INSERT OR IGNORE INTO vault_info(rowid,key_tag) VALUES (1,?)", (tag,))
            if db.execute("SELECT key_tag FROM vault_info WHERE rowid=1").fetchone()[0] != tag:
                raise ValueError("Vault key does not match the existing database")

    @contextmanager
    def _tx(self):
        db = sqlite3.connect(self.path, timeout=3)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("PRAGMA secure_delete = ON")
                db.execute("BEGIN IMMEDIATE")
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending'").fetchone():
                    db.execute("DELETE FROM pending WHERE expires<=?", (int(self.clock()),))
                yield db
        finally:
            db.close()

    def tag(self, *parts: str) -> str:
        return hmac.new(self._id, json.dumps(parts).encode(), "sha256").hexdigest()

    def _seal(self, value, *context):
        nonce = secrets.token_bytes(12)
        return nonce + self._aes.encrypt(nonce, json.dumps(value).encode(), json.dumps(context).encode())

    def _read(self, sealed, *context):
        raw = self._aes.decrypt(sealed[:12], sealed[12:], json.dumps(context).encode())
        return json.loads(raw)

    def start(self, owner, session, service):
        flow, launch = opaque(), opaque()
        with self._tx() as db:
            db.execute("DELETE FROM pending WHERE owner=? AND service=?", (owner, service))
            db.execute("""INSERT INTO pending (flow,owner,session,service,expires,launch,phase)
                VALUES (?,?,?,?,?,?,'new')""",
                       (digest(flow), owner, session, service, int(self.clock()) + self.ttl, digest(launch)))
        return {"flow": flow, "launch": launch}

    def launch(self, ticket):
        if not valid(ticket):
            raise Problem("expired")
        state, verifier, browser = opaque(), opaque(), opaque()
        with self._tx() as db:
            row = db.execute("SELECT * FROM pending WHERE launch=? AND phase='new'", (digest(ticket),)).fetchone()
            if not row:
                raise Problem("expired")
            db.execute("""UPDATE pending SET launch=NULL,state=?,browser=?,phase='open',sealed=? WHERE flow=?""",
                       (digest(state), digest(browser), self._seal(verifier, "pkce", row["flow"]), row["flow"]))
        return row["service"], state, verifier, browser

    def claim(self, state, browser, allowed):
        if not valid(state) or not valid(browser):
            raise Problem("expired")
        with self._tx() as db:
            row = db.execute("SELECT * FROM pending WHERE state=? AND phase='open'", (digest(state),)).fetchone()
            if not row or row["service"] not in allowed or not hmac.compare_digest(row["browser"], digest(browser)):
                raise Problem("expired")
            verifier = self._read(row["sealed"], "pkce", row["flow"])
            db.execute("""UPDATE pending SET state=NULL,browser=NULL,sealed=NULL,phase='exchange'
                WHERE flow=?""", (row["flow"],))
        return row["flow"], row["service"], verifier

    def review(self, flow_key, grant=None, *, failure="denied"):
        # The user must have both the browser callback and the original FACTOR session.
        # Never return the proof through the polling API. One attempt per transaction.
        proof = f"{secrets.randbelow(1000000):06d}" if grant else None
        with self._tx() as db:
            sealed = self._seal([grant, proof], "review", flow_key) if grant else None
            phase = "review" if grant else (failure if failure in LOGIN_FAILURES else "denied")
            if not db.execute("""UPDATE pending SET sealed=?,phase=? WHERE flow=? AND phase='exchange'""",
                              (sealed, phase, flow_key)).rowcount:
                raise Problem("expired")

        return proof

    def resolve(self, owner, session, service, flow, action, proof=None):
        if not valid(flow):
            raise Problem("expired")
        with self._tx() as db:
            key = digest(flow)
            row = db.execute("SELECT * FROM pending WHERE flow=? AND owner=? AND session=? AND service=?",
                             (key, owner, session, service)).fetchone()
            if not row:
                raise Problem("expired")
            if action == "cancel":
                db.execute("DELETE FROM pending WHERE flow=?", (key,))
                return {"state": "cancelled"}
            if row["phase"] in LOGIN_FAILURES:
                raise Problem(row["phase"])
            if row["phase"] != "review":
                if action == "finish":
                    raise Problem("pending")
                return {"state": "pending"}
            grant, expected = self._read(row["sealed"], "review", key)
            if action == "poll":
                return {"state": "review", "account": grant["account"]}
            if action != "finish":
                raise Problem("invalid")
            if (not isinstance(proof, str) or not re.fullmatch(r"[0-9]{6}", proof)
                    or not hmac.compare_digest(expected, proof)):
                db.execute("DELETE FROM pending WHERE flow=?", (key,))
                return {"error": "proof"}
            version = opaque()
            db.execute("INSERT OR REPLACE INTO grants VALUES (?,?,?,?)",
                       (owner, service, version, self._seal(grant, "grant", owner, service, version)))
            db.execute("DELETE FROM pending WHERE flow=?", (key,))
            return {"state": "connected", "account": grant["account"]}

    def current(self, owner, service):
        with self._tx() as db:
            row = db.execute("SELECT * FROM grants WHERE owner=? AND service=?", (owner, service)).fetchone()
            if row:
                version = row["version"]
                return version, self._read(row["sealed"], "grant", owner, service, version)
        return None

    def replace(self, owner, service, version, updated):
        with self._tx() as db:
            new = opaque()
            if not db.execute("UPDATE grants SET version=?,sealed=? WHERE owner=? AND service=? AND version=?",
                              (new, self._seal(updated, "grant", owner, service, new), owner, service, version)).rowcount:
                raise Problem("changed")
        return new

    def disconnect(self, owner, service):
        with self._tx() as db:
            db.execute("DELETE FROM pending WHERE owner=? AND service=?", (owner, service))
            db.execute("DELETE FROM grants WHERE owner=? AND service=?", (owner, service))
        return {"state": "ready"}

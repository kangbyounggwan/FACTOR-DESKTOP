"""Optional FACTOR task sync. Only two authenticated clients may join one list.

The standalone chat endpoint remains independent. Register this router on the
same HTTPS service, or mount it on a separate FACTOR service at the same host.
The report service signs in with a *site-specific* service key, never with the
employee's JWT. No phone, name, employee number or question enters this store.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
from contextlib import closing
from datetime import date
from pathlib import Path
from uuid import uuid4

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

PATH = "/api/chat/desktop/v1/tasks"
MAX_BODY = 160 * 1024
MAX_ITEMS = 100
TTL = 300
RETENTION = 30 * 86400
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
FIELDS = frozenset(
    (
        "id",
        "title",
        "time",
        "daily",
        "dated",
        "firstOn",
        "completedOn",
        "dismissedOn",
        "snoozeUntil",
    )
)
REQUIRED = FIELDS - {"dated"}
KEY = re.compile(r"[a-zA-Z0-9_-]{43,128}")
HEX = re.compile(r"[a-f0-9]{32}")
SITE = re.compile(r"[a-zA-Z0-9_-]{1,64}")


def error(kind="invalid"):
    return {"state": "error", "kind": kind}


def encode(value) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def valid_day(value):
    return (
        isinstance(value, str)
        and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value)
        and date.fromisoformat(value).isoformat() == value
    )


def validate_items(rows):
    if not isinstance(rows, list) or len(rows) > MAX_ITEMS:
        raise ValueError("limit")
    seen = set()
    checked = []
    for row in rows:
        if not isinstance(row, dict) or not REQUIRED <= row.keys() <= FIELDS:
            raise ValueError("fields")
        title, t, rid = row["title"], row["time"], row["id"]
        if (
            not isinstance(rid, str)
            or not re.fullmatch(r"[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}", rid)
            or rid in seen
            or not isinstance(title, str)
            or not title.strip()
            or len(title.encode("utf-16-le")) > 320
            or re.search(
                r"[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]", title
            )
            or not isinstance(t, str)
            or t
            and not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", t)
            or not isinstance(row["daily"], bool)
            or (not t and (row["daily"] or row["snoozeUntil"] or row["dismissedOn"]))
            or not isinstance(row.get("dated", False), bool)
            or not valid_day(row["firstOn"])
            or any(row[k] != "" and not valid_day(row[k]) for k in ("completedOn", "dismissedOn"))
            or type(row["snoozeUntil"]) is not int
            or not 0 <= row["snoozeUntil"] <= 253402300799999
        ):
            raise ValueError("item")
        seen.add(rid)
        checked.append({"dated": False, **row})
    return checked


def merge_start(left, right):
    """A duplicate schedule has the same normalized title, day, time and repeat.
    Different dates or recurrence are different commitments. Existing IDs are
    not globally meaningful; re-key the rare collision across local stores.
    """
    seen, ids = {}, set()
    for row in left + right:
        key = (
            unicodedata.normalize("NFC", " ".join(row["title"].split())),
            row["firstOn"],
            row["time"],
            row["daily"],
        )
        if key in seen:
            existing = seen[key]
            for name in ("completedOn", "dismissedOn", "snoozeUntil", "dated"):
                existing[name] = max(existing[name], row[name])
            if existing["completedOn"]:
                existing["snoozeUntil"] = 0
            continue
        if row["id"] in ids:
            row = {**row, "id": str(uuid4())}
        ids.add(row["id"])
        seen[key] = row
    return list(seen.values())


def valid_request(side, data):
    if side not in ("desktop", "web") or not isinstance(data, dict):
        return False
    op = data.get("op")
    fields = {
        "status": {"op", "ticket", "link", "revision"},
        "start": {"op"},
        "claim": {"op", "code", "items"},
        "confirm": {"op", "ticket", "pin", "items"},
        "cancel": {"op", "ticket"},
        "sync": {"op", "link", "revision", "items"},
        "unlink": {"op", "link", "revision"},
    }
    if not isinstance(op, str) or op not in fields or data.keys() - fields[op]:
        return False
    if op != "status" and data.keys() != fields[op]:
        return False
    if (op in {"start", "confirm"} and side != "desktop") or (op == "claim" and side != "web"):
        return False
    ticket = data.get("ticket", "")
    if "ticket" in data and (not isinstance(ticket, str) or not HEX.fullmatch(ticket)):
        return False
    if "link" in data or "revision" in data:
        if (
            not isinstance(data.get("link"), str)
            or not HEX.fullmatch(data["link"])
            or type(data.get("revision")) is not int
            or not 0 <= data["revision"] <= 9007199254740991
        ):
            return False
    return True


class TaskCodec:
    """Account labels and authenticated snapshots shared by both backends."""

    def __init__(self, master, reports):
        if (
            not KEY.fullmatch(master)
            or not isinstance(reports, dict)
            or not reports
            or len(reports) > 256
            or any(
                not SITE.fullmatch(k) or not isinstance(v, str) or not KEY.fullmatch(v)
                for k, v in reports.items()
            )
            or len({*reports.values(), master}) != len(reports) + 1
        ):
            raise ValueError("Invalid task sync configuration")
        self.reports = dict(reports)
        self.mac = hmac.digest(master.encode(), b"factor.schedule.ids.v1", "sha256")
        self.aead = AESGCM(hmac.digest(master.encode(), b"factor.schedule.data.v1", "sha256"))

    def tag(self, *values):
        return hmac.new(self.mac, encode(values), hashlib.sha256).hexdigest()

    def seal(self, owner, items):
        iv = secrets.token_bytes(12)
        return iv + self.aead.encrypt(iv, encode(items), owner.encode())

    def unseal(self, owner, data):
        return validate_items(json.loads(self.aead.decrypt(data[:12], data[12:], owner.encode())))


class Schedules(TaskCodec):
    """Small durable installation on one host, multiple ASGI workers supported.

    HMAC labels separate Auth subjects, reports and sites. Authenticated
    encryption binds the stored JSON to its exact owner or pending ticket.
    """

    def __init__(self, path, master, reports, *, clock=time.time):
        file = Path(path)
        super().__init__(master, reports)
        if not file.is_absolute() or not file.parent.is_dir():
            raise ValueError("Invalid task sync configuration")
        self.path, self.clock = file, clock
        self.gate = threading.Lock()
        self.last_prune = 0
        with closing(self.connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS config (name TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS invites(
                    ticket TEXT PRIMARY KEY, desktop TEXT NOT NULL UNIQUE, code TEXT NOT NULL UNIQUE,
                    web TEXT UNIQUE, pin TEXT, attempts INTEGER NOT NULL DEFAULT 0,
                    expires INTEGER NOT NULL, pending BLOB);
                CREATE TABLE IF NOT EXISTS links(
                    link TEXT NOT NULL UNIQUE, desktop TEXT PRIMARY KEY, web TEXT NOT NULL UNIQUE,
                    room TEXT NOT NULL UNIQUE);
                CREATE TABLE IF NOT EXISTS lists(
                    room TEXT PRIMARY KEY, revision INTEGER NOT NULL, data BLOB NOT NULL,
                    erase INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS limits(
                    actor TEXT PRIMARY KEY, until_ts INTEGER NOT NULL, calls INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS expired_lists ON lists(erase);
                CREATE INDEX IF NOT EXISTS expired_codes ON invites(expires);
                CREATE INDEX IF NOT EXISTS expired_limits ON limits(until_ts);
            """
            )
            # A mistyped key must never silently fork the namespace.
            marker = self.tag("key-check")
            db.execute("INSERT OR IGNORE INTO config VALUES ('v1',?)", (marker,))
            if not hmac.compare_digest(
                db.execute("SELECT value FROM config WHERE name='v1'").fetchone()[0], marker
            ):
                raise ValueError("Task sync key does not match this database")
            self.prune(db, int(clock()))

    def connect(self):
        db = sqlite3.connect(self.path, timeout=4, isolation_level=None)
        db.row_factory = sqlite3.Row
        return db

    def prune(self, db, now):
        db.execute("DELETE FROM invites WHERE expires<=?", (now,))
        db.execute("DELETE FROM lists WHERE erase>0 AND erase<=?", (now,))
        db.execute("DELETE FROM limits WHERE until_ts<=?", (now,))
        self.last_prune = now

    def sweep(self):
        # Expiry is enforced on reads too. Retry maintenance if the file is busy.
        try:
            with self.gate, closing(self.connect()) as db:
                self.prune(db, int(self.clock()))
        except sqlite3.Error:
            return

    def act(self, side, actor, data):
        if side not in ("desktop", "web") or not actor or not isinstance(data, dict):
            return error()
        who = self.tag(side, actor)
        now = int(self.clock())
        try:
            with closing(self.connect()) as db:
                if now - self.last_prune >= 60:
                    with self.gate:
                        if now - self.last_prune >= 60:
                            self.prune(db, now)
                # Status reads do not lock other readers or writers.
                db.execute("BEGIN" if data.get("op") == "status" else "BEGIN IMMEDIATE")
                result = self.dispatch(db, now, side, who, data)
                db.commit()
                return result
        except (ValueError, TypeError, OverflowError, UnicodeError):
            return error()

    @staticmethod
    def active(db, side, who):
        if side == "desktop":
            return db.execute("SELECT link,room FROM links WHERE desktop=?", (who,)).fetchone()
        return db.execute("SELECT link,room FROM links WHERE web=?", (who,)).fetchone()

    def view(self, db, active, known=None, stale=False):
        link, room = active
        row = db.execute(
            "SELECT revision,data FROM lists WHERE room=? AND erase=0", (room,)
        ).fetchone()
        if not row:
            raise RuntimeError("Missing task list")
        answer = {"state": "linked", "link": link, "revision": row["revision"]}
        if stale:
            answer["stale"] = True
        if stale or known != (link, row["revision"]):
            answer["items"] = self.unseal(room, row["data"])
        return answer

    def dispatch(self, db, now, side, who, data):
        op = data.get("op")
        if not valid_request(side, data):
            return error()
        ticket = data.get("ticket", "")
        active = self.active(db, side, who)
        if op == "status":
            if active:
                return self.view(db, active, (data.get("link"), data.get("revision")))
            if ticket:
                invite = db.execute(
                    "SELECT * FROM invites WHERE ticket=? AND expires>?", (ticket, now)
                ).fetchone()
                if invite and invite[side] == who:
                    return {"state": "pending", "ticket": ticket, "ttl": invite["expires"] - now}
            return {"state": "off"}
        if op == "cancel":
            db.execute(
                "DELETE FROM invites WHERE ticket=? AND (desktop=? OR web=?)", (ticket, who, who)
            )
            return self.view(db, active) if active else {"state": "off"}
        if op in {"sync", "unlink"}:
            # No write can resurrect a removed link, or land in a new link
            # that happens to have reached the same numeric revision.
            if not active or not hmac.compare_digest(active["link"], data["link"]):
                return error("detached")
            room = active["room"]
            rev = data["revision"]
            if op == "unlink":
                update = db.execute(
                    "UPDATE lists SET erase=? WHERE room=? AND revision=? AND erase=0",
                    (now + RETENTION, room, rev),
                )
                if update.rowcount != 1:
                    return self.view(db, active, stale=True)
                db.execute("DELETE FROM links WHERE link=?", (active["link"],))
                return {"state": "off"}
            items = validate_items(data["items"])
            update = db.execute(
                "UPDATE lists SET data=?,revision=revision+1 WHERE room=? AND revision=? AND erase=0",
                (self.seal(room, items), room, rev),
            )
            if update.rowcount != 1:
                return self.view(db, active, stale=True)
            return {"state": "linked", "link": active["link"], "revision": rev + 1}

        if active:
            return error("linked")
        if op in {"start", "claim"}:
            rate = db.execute("SELECT * FROM limits WHERE actor=?", (who,)).fetchone()
            if not rate or rate["until_ts"] <= now:
                db.execute("INSERT OR REPLACE INTO limits VALUES (?,?,1)", (who, now + 60))
            elif rate["calls"] >= 8:
                return error("rate")
            else:
                db.execute("UPDATE limits SET calls=calls+1 WHERE actor=?", (who,))
            db.execute("DELETE FROM invites WHERE expires<=?", (now,))
        if op == "start":
            # Only one code per owner. Discard an older unconfirmed invitation.
            db.execute("DELETE FROM invites WHERE desktop=?", (who,))
            code = "".join(secrets.choice(ALPHABET) for _ in range(12))
            ticket = secrets.token_hex(16)
            db.execute(
                "INSERT INTO invites(desktop,ticket,code,expires) VALUES (?,?,?,?)",
                (who, ticket, self.tag("code", code), now + TTL),
            )
            return {"state": "invite", "ticket": ticket, "code": code, "ttl": TTL}
        if op == "claim":
            code = data["code"]
            if not re.fullmatch(r"[A-Z0-9]{12}", code):
                return error()
            record = db.execute(
                "SELECT ticket,expires FROM invites WHERE code=? AND web IS NULL AND expires>?",
                (self.tag("code", code), now),
            ).fetchone()
            if not record:
                return error("code")
            pending = validate_items(data["items"])
            ticket = record["ticket"]
            pin = f"{secrets.randbelow(1000000):06d}"
            db.execute("DELETE FROM invites WHERE web=?", (who,))
            db.execute(
                "UPDATE invites SET web=?,pin=?,pending=? WHERE ticket=?",
                (who, self.tag("pin", ticket, pin), self.seal(ticket, pending), ticket),
            )
            return {"state": "claim", "ticket": ticket, "pin": pin, "ttl": record["expires"] - now}

        invitation = db.execute(
            "SELECT * FROM invites WHERE desktop=? AND ticket=? AND expires>?", (who, ticket, now)
        ).fetchone()
        if not invitation:
            return error("expired")
        if not invitation["web"]:
            return error("waiting")
        pin = data["pin"]
        if not re.fullmatch(r"[0-9]{6}", pin):
            return error()
        if not hmac.compare_digest(invitation["pin"], self.tag("pin", ticket, pin)):
            if invitation["attempts"] >= 4:
                db.execute("DELETE FROM invites WHERE ticket=?", (ticket,))
                return error("expired")
            db.execute("UPDATE invites SET attempts=attempts+1 WHERE ticket=?", (ticket,))
            return error("pin")
        web = invitation["web"]
        if self.active(db, "web", web):
            return error("linked")
        desktop = validate_items(data["items"])
        room = self.tag("room", who, web)
        # Re-pairing the very same pair restores only their existing list,
        # never stale pre-sync copies of deliberately deleted items.
        restored = db.execute(
            "UPDATE lists SET erase=0 WHERE room=? AND erase>?", (room, now)
        ).rowcount
        if not restored:
            combined = merge_start(desktop, self.unseal(ticket, invitation["pending"]))
            if len(combined) > MAX_ITEMS:
                return error("limit")
            db.execute(
                "INSERT OR REPLACE INTO lists VALUES (?,1,?,0)", (room, self.seal(room, combined))
            )
        link = secrets.token_hex(16)
        db.execute("INSERT INTO links VALUES (?,?,?,?)", (link, who, web, room))
        db.execute("DELETE FROM invites WHERE ticket=?", (ticket,))
        return self.view(db, (link, room))


def configured(auth_url=None, *, settings=None):
    env = os.environ if settings is None else settings
    path = env.get("FACTOR_TASK_SYNC_DB", "")
    backend = env.get("FACTOR_TASK_SYNC_BACKEND", "sqlite" if path else "off")
    if backend == "off":
        return None
    try:
        master = env.get("FACTOR_TASK_SYNC_KEY", "")
        sites = json.loads(env.get("FACTOR_TASK_SYNC_REPORTS", "{}"))
        if backend == "sqlite" and path:
            return Schedules(path, master, sites)
        if backend == "supabase" and not path:
            from task_supabase import SupabaseSchedules

            # The server connects only to its own Auth project. Do not inherit
            # a fallback service key or DB from an unrelated app on the host.
            return SupabaseSchedules(
                auth_url or env.get("FACTOR_AUTH_URL", ""),
                env.get("FACTOR_TASK_SUPABASE_KEY", ""),
                master,
                sites,
                space=env.get("FACTOR_TASK_SYNC_SPACE", "main"),
            )
        raise ValueError("Choose exactly one task store")
    except (ValueError, OSError, sqlite3.Error, TypeError, RecursionError, ImportError):
        # Disable this optional route only. Do not log DSNs, paths, keys,
        # decrypted content, or provider exceptions and do not replace the DB.
        logging.getLogger(__name__).error(
            "Task sync disabled. Check its configuration and storage."
        )
        return None


def reply(data, status=200):
    return JSONResponse(data, status_code=status, headers=HEADERS)


async def body_json(request):
    if (
        request.headers.get("content-type", "").partition(";")[0].strip().lower()
        != "application/json"
        or request.headers.get("content-encoding")
        or request.scope["query_string"]
    ):
        raise ValueError("content")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BODY:
            raise ValueError("size")
        body.extend(chunk)
    parsed = json.loads(body.decode("utf-8"))
    if not isinstance(parsed, dict):
        raise ValueError("object")
    return parsed


def mount(app, issuer, schedules):
    """Internal HTTPS clients only. Never accept an account id from a desktop."""

    async def handle(request, web):
        if schedules is None:
            return reply({"state": "unavailable"})
        auth = request.headers.getlist("authorization")
        if (
            len(auth) != 1
            or "origin" in request.headers
            or "cookie" in request.headers
            or not re.fullmatch(r"Bearer [a-zA-Z0-9_.~-]{8,16384}", auth[0])
        ):
            return reply(error("auth"), 401)
        try:
            payload = await body_json(request)
        except (ValueError, RecursionError):
            return reply(error(), 400)
        try:
            if web:
                sites = request.headers.getlist("x-factor-report")
                site = sites[0] if len(sites) == 1 else ""
                secret = schedules.reports.get(site)
                if not secret or not secrets.compare_digest(auth[0][7:], secret):
                    return reply(error("auth"), 401)
                actor = payload.get("actor")
                if (
                    payload.keys() != {"actor", "payload"}
                    or not isinstance(actor, str)
                    or not re.fullmatch(r"[0-9a-f]{64}", actor)
                ):
                    return reply(error(), 400)
                subject = [site, actor]
                payload = payload["payload"]
            else:
                if request.headers.getlist("x-factor-report"):
                    return reply(error("auth"), 401)
                subject = await issuer.subject(auth[0])
                if not subject:
                    return reply(error("auth"), 401)
            result = await run_in_threadpool(
                schedules.act, "web" if web else "desktop", subject, payload
            )
            return reply(result)
        except Exception:
            # No exception, request body, login or identifier in client errors.
            return reply(error("unavailable"), 503)

    @app.post(PATH)
    async def desktop(request: Request):
        return await handle(request, False)

    @app.post(PATH + "/report")
    async def report(request: Request):
        return await handle(request, True)

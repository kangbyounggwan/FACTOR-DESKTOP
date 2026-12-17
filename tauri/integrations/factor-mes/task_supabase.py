"""Server-only, encrypted Supabase Data API adapter for personal schedules.

Use the Auth project's own URL. A single scoped RPC performs each mutation.
The /tasks endpoints never expose the RPC, server key or raw database output.
"""

from __future__ import annotations

import base64
import json
import re
import secrets

import httpx
from cryptography.exceptions import InvalidTag

from task_sync import (
    ALPHABET,
    HEX,
    MAX_BODY,
    MAX_ITEMS,
    TTL,
    TaskCodec,
    error,
    merge_start,
    valid_request,
    validate_items,
)

RPC = "/rest/v1/rpc/factor_task_sync_v1"
SPACE = re.compile(r"[a-z0-9][a-z0-9_-]{0,62}")
DIGEST = re.compile(r"[a-f0-9]{64}")
ERRORS = {
    "invalid",
    "code",
    "pin",
    "expired",
    "waiting",
    "linked",
    "limit",
    "rate",
    "detached",
    "unavailable",
}


class Unavailable(OSError):
    """Expose no upstream content to a client, trace or log."""


def _headers(url: str, secret: str) -> dict:
    ref = re.fullmatch(r"https://([a-z0-9]{20})\.supabase\.co", url)
    if not ref or not secret or len(secret) > 2048:
        raise ValueError("Task server credentials required")
    headers = {"apikey": secret, "Accept": "application/json"}
    # Supabase secret keys go only in apikey. Legacy signed server JWTs also
    # require a Bearer header. Supabase performs actual signature verification.
    if re.fullmatch(r"sb_secret_[A-Za-z0-9_-]{16,256}", secret):
        return headers
    if re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", secret, re.ASCII):
        try:
            claims = json.loads(base64.urlsafe_b64decode(secret.split(".")[1] + "==="))
            if (
                isinstance(claims, dict)
                and claims.get("ref") == ref[1]
                and claims.get("iss") == "supabase"
                and claims.get("role") == "service_role"
            ):
                headers["authorization"] = "Bearer " + secret
                return headers
        except (ValueError, RecursionError):
            pass
    raise ValueError("Use a server key for the same Supabase project")


class SupabaseSchedules(TaskCodec):
    def __init__(self, url, secret, master, reports, *, space="main", transport=None):
        super().__init__(master, reports)
        if not isinstance(space, str) or not SPACE.fullmatch(space):
            raise ValueError("Invalid task store")
        url = url.rstrip("/")
        headers = _headers(url, secret)
        self.space = space
        self.guard = self.tag("key-check", space)
        self.endpoint = url + RPC
        self.client = httpx.Client(
            headers=headers,
            timeout=httpx.Timeout(3.5, connect=2.5, pool=1),
            trust_env=False,
            follow_redirects=False,
            transport=transport,
            limits=httpx.Limits(
                max_connections=24, max_keepalive_connections=8, keepalive_expiry=30
            ),
        )

    def close(self):
        self.client.close()

    def rpc(self, cmd):
        payload = {**cmd, "space": self.space, "guard": self.guard}
        try:
            with self.client.stream("POST", self.endpoint, json={"payload": payload}) as response:
                if (
                    response.status_code != 200
                    or response.headers.get("content-type", "").partition(";")[0].lower().strip()
                    != "application/json"
                ):
                    raise Unavailable()
                raw = bytearray()
                for part in response.iter_bytes():
                    if len(raw) + len(part) > MAX_BODY:
                        raise Unavailable()
                    raw.extend(part)
            result = json.loads(raw)
        except (httpx.HTTPError, ValueError, RecursionError):
            raise Unavailable() from None
        if not isinstance(result, dict) or not isinstance(result.get("state"), str):
            raise Unavailable()
        return result

    def health(self):
        return self.rpc({"op": "health"}) == {"state": "ready", "version": 1}

    def sweep(self):
        if self.rpc({"op": "sweep"}).get("state") != "ready":
            raise Unavailable()

    def _seal(self, ref, items):
        sealed = self.seal("supabase:" + self.space + ":" + ref, items)
        return base64.b64encode(sealed).decode("ascii")

    def _unseal(self, ref, body):
        if not isinstance(body, str) or not 40 <= len(body) <= 150000:
            raise Unavailable()
        try:
            return self.unseal(
                "supabase:" + self.space + ":" + ref,
                base64.b64decode(body, validate=True),
            )
        except (ValueError, TypeError, RecursionError, InvalidTag):
            raise Unavailable() from None

    def _response(self, raw):
        state = raw["state"]
        if state == "error" and isinstance(raw.get("kind"), str) and raw["kind"] in ERRORS:
            return error(raw["kind"])
        if state == "off":
            return {"state": "off"}
        if state in ("invite", "claim", "pending"):
            ttl, ticket = raw.get("ttl"), raw.get("ticket")
            if (
                type(ttl) is not int
                or not 0 < ttl <= TTL
                or not isinstance(ticket, str)
                or not HEX.fullmatch(ticket)
            ):
                raise Unavailable()
            return {"state": state, "ticket": ticket, "ttl": ttl}
        if state != "linked":
            raise Unavailable()
        link, revision = raw.get("link"), raw.get("revision")
        if (
            not isinstance(link, str)
            or not HEX.fullmatch(link)
            or type(revision) is not int
            or not 1 <= revision <= 9007199254740991
            or type(raw.get("stale", False)) is not bool
        ):
            raise Unavailable()
        result = {"state": "linked", "link": link, "revision": revision}
        if raw.get("stale"):
            if "body" not in raw:
                raise Unavailable()
            result["stale"] = True
        if "body" in raw:
            result["items"] = self._unseal(link, raw["body"])
        return result

    def _confirm(self, cmd, pin, items):
        # Only an authenticated desktop holding both proofs may receive the
        # encrypted web seed. A cancelled/expired claim cannot be committed.
        cmd = {**cmd, "pin_mac": self.tag("pin", pin)}
        ready = self.rpc({**cmd, "op": "prepare"})
        if ready["state"] == "error":
            return self._response(ready)
        previous = ""
        if ready["state"] == "restore":
            previous = ready.get("previous")
            if not isinstance(previous, str) or not HEX.fullmatch(previous):
                raise Unavailable()
            combined = self._unseal(previous, ready.get("body"))
        elif ready["state"] == "merge":
            key = ready.get("code_mac")
            if not isinstance(key, str) or not DIGEST.fullmatch(key):
                raise Unavailable()
            combined = merge_start(items, self._unseal(key, ready.get("body")))
            if len(combined) > MAX_ITEMS:
                return error("limit")
        else:
            raise Unavailable()
        link = secrets.token_hex(16)
        result = self._response(
            self.rpc(
                {**cmd, "link": link, "previous": previous, "body": self._seal(link, combined)}
            )
        )
        if result["state"] == "linked":
            if result["link"] != link:
                raise Unavailable()
            result["items"] = combined
        return result

    def act(self, side, actor, data):
        if not actor or not valid_request(side, data):
            return error()
        op = data["op"]
        cmd = {"op": op, "side": side, "actor": self.tag(side, actor)}
        for k in ("ticket", "link", "revision"):
            if k in data:
                cmd[k] = data[k]
        if "items" in data:
            try:
                items = validate_items(data["items"])
            except (ValueError, TypeError, OverflowError):
                return error()
        if op == "start":
            code = "".join(secrets.choice(ALPHABET) for _ in range(12))
            cmd.update(ticket=secrets.token_hex(16), code_mac=self.tag("code", code))
        elif op == "claim":
            code = data["code"]
            if not isinstance(code, str) or not re.fullmatch(r"[A-Z0-9]{12}", code):
                return error()
            tag = self.tag("code", code)
            pin = f"{secrets.randbelow(1000000):06d}"
            cmd.update(code_mac=tag, pin_mac=self.tag("pin", pin), body=self._seal(tag, items))
        elif op == "confirm":
            pin = data["pin"]
            if not isinstance(pin, str) or not re.fullmatch(r"[0-9]{6}", pin):
                return error()
            return self._confirm(cmd, pin, items)
        elif op == "sync":
            cmd["body"] = self._seal(cmd["link"], items)
        result = self._response(self.rpc(cmd))
        if result["state"] == "invite" and op == "start":
            result["code"] = code
        elif result["state"] == "claim" and op == "claim":
            result["pin"] = pin
        return result

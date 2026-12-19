"""Mount in the existing, single-worker report service. Disabled by default."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import re
from html import escape
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from fastapi import Depends, FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from .browser_view import render
from .providers import Providers, ROOT, SERVICES, login_failure, provider
from .vault import Problem, Vault, digest, valid

START = """const key=location.hash.slice(1);history.replaceState(null,'',location.pathname);
if(/^[a-zA-Z0-9_-]{43}$/.test(key)){
 const form=document.querySelector('form');form.elements.ticket.value=key;form.submit();
}else document.querySelector('p').textContent='연결 시간이 지났습니다. FACTOR에서 다시 시도하세요.';"""
HASH = base64.b64encode(hashlib.sha256(START.encode()).digest()).decode()
HEADERS = {
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; "
                               "img-src data:; style-src 'unsafe-inline'; script-src 'sha256-" + HASH + "'; "
                               "form-action 'self' https://accounts.google.com https://www.figma.com",
}


_MARK = Path(__file__).with_name("favicon.png")
_LOGO = "data:image/png;base64," + base64.b64encode(_MARK.read_bytes()).decode() if _MARK.is_file() else ""


class _CallbackLogFilter(logging.Filter):
    """Drop the entire query before uvicorn.access formats an OAuth callback."""
    def filter(self, record):
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            path, _, _query = args[2].partition("?")
            if ROOT + "/callback/" in path:
                record.args = args[:2] + (path,) + args[3:]
        return True


_access_filter = _CallbackLogFilter()


def _browser(title, message, *, start=False, proof=None, status=200):
    content = ('<form method="post"><input type="hidden" name="ticket"></form>'
               '<script>' + START + '</script>') if start else ""
    if proof:
        content = '<output>' + escape(proof) + '</output><p>번호를 다른 사람에게 공유하지 마세요.</p>'
    return HTMLResponse(render(title, message, content, _LOGO), headers=HEADERS, status_code=status)


def _rejected():
    return _browser("계정을 연결하지 못했습니다", "이 창을 닫고 FACTOR의 설정에서 다시 시도하세요.", status=400)


def _cookie(state):
    return "__Host-factor-" + digest(state)[:24]


async def _small(request, content_type, limit):
    if request.headers.get("content-type", "").lower().split(";")[0].strip() != content_type:
        raise Problem("invalid")
    data = bytearray()
    async for block in request.stream():
        if len(data) + len(block) > limit:
            raise Problem("invalid")
        data.extend(block)
    return data.decode("utf8")


def _validated(body):
    if not isinstance(body, dict):
        raise Problem("invalid")
    action, service = body.get("action"), body.get("service")
    keys = {"action"}
    if action != "list":
        if not isinstance(service, str) or service not in SERVICES:
            raise Problem("disabled")
        keys.add("service")
    if action in ("poll", "cancel", "finish"):
        keys.add("flow")
        if not valid(body.get("flow")):
            raise Problem("invalid")
        if action == "finish":
            keys.add("proof")
    elif action == "call":
        keys.update(("tool", "arguments"))
        if (not isinstance(body.get("tool"), str) or not re.fullmatch("[a-z_]{1,64}", body["tool"])
                or not isinstance(body.get("arguments"), dict)
                or len(json.dumps(body["arguments"], ensure_ascii=False, allow_nan=False).encode()) > 8192):
            raise Problem("invalid")
    elif action not in ("list", "start", "disconnect", "tools"):
        raise Problem("invalid")
    if set(body) != keys:
        raise Problem("invalid")
    return action, service


class Connections:
    def __init__(self, company, enabled, vault, remote):
        if not company or not enabled or not enabled.issubset(SERVICES):
            raise ValueError("Invalid plugin services or tenant")
        self.company, self.enabled = str(company), enabled
        self.vault, self.remote = vault, remote
        # Bounded lock striping keeps concurrent refreshes from invalidating one another.
        self.locks = [asyncio.Lock() for _ in range(64)]

    def _list(self, owner):
        links = []
        for service in sorted(self.enabled):
            pair = self.vault.current(owner, service)
            row = {"service": service, "state": "ready"}
            if pair:
                value = pair[1]
                expired = value["expires"] <= self.vault.clock() + 60 and not value["refresh"]
                row.update(state="reauth" if expired or value.get("reauth") else "connected",
                           account=value["account"])
            links.append(row)
        return {"links": links}

    async def run(self, principal, authorization, body):
        if (principal.auth_method != "gw" or principal.anonymous or principal.sso_role not in ("USER", "ADMIN")
                or str(principal.company_id) != self.company or not principal.sabun
                or not re.fullmatch(r"(?i:Bearer) [^\s]+", authorization)):
            raise Problem("permission")
        db = self.vault
        owner = db.tag("user", self.company, str(principal.sabun))
        session = db.tag("session", owner, authorization.split(" ", 1)[1])
        action, service = _validated(body)
        if action == "list":
            return await asyncio.to_thread(self._list, owner)
        if service not in self.enabled:
            raise Problem("disabled")
        if action == "start":
            return await asyncio.to_thread(db.start, owner, session, service)
        if action == "disconnect":
            return await asyncio.to_thread(db.disconnect, owner, service)
        if action in ("poll", "cancel", "finish"):
            return await asyncio.to_thread(db.resolve, owner, session, service, body["flow"], action, body.get("proof"))
        async with self.locks[hash((owner, service)) % len(self.locks)]:
            current = await asyncio.to_thread(db.current, owner, service)
            if not current or current[1].get("reauth"):
                raise Problem("reauth")
            version, grant = current
            try:
                if grant["expires"] <= db.clock() + 60:
                    grant = await self.remote.refresh(service, grant)
                    version = await asyncio.to_thread(db.replace, owner, service, version, grant)
                result = await self.remote.read(service, grant, body.get("tool"), body.get("arguments"))
            except Problem as exc:
                if str(exc) == "reauth":
                    await asyncio.to_thread(db.replace, owner, service, version, {**grant, "reauth": True})
                raise
            after = await asyncio.to_thread(db.current, owner, service)
            if not after or after[0] != version:
                raise Problem("changed")
            return result


def install(app: FastAPI, principal_dependency, links: Connections):
    logging.getLogger("uvicorn.access").addFilter(_access_filter)
    db, remote = links.vault, links.remote

    @app.post(ROOT, include_in_schema=False)
    async def plugins(request: Request, principal=Depends(principal_dependency)):
        try:
            body = json.loads(await _small(request, "application/json", 16384))
            answer = await asyncio.wait_for(links.run(principal, request.headers.get("authorization", ""), body), 18)
            return JSONResponse(answer, headers=HEADERS)
        except Problem as exc:
            reason = str(exc)
        except (ValueError, RecursionError):
            reason = "invalid"
        except Exception:
            # Never serialize provider exceptions, API bodies or the customer's headers.
            reason = "unavailable"
        return JSONResponse({"error": reason}, status_code=403 if reason == "permission" else 400, headers=HEADERS)

    @app.get(ROOT + "/authorize", include_in_schema=False)
    async def browser_entry():
        return _browser("계정에 로그인합니다", "서비스 로그인 화면으로 이동하고 있습니다.", start=True)

    @app.post(ROOT + "/authorize", include_in_schema=False)
    async def launch(request: Request):
        try:
            if request.headers.get("origin") != remote.origin:
                raise Problem("invalid")
            form = parse_qs(await _small(request, "application/x-www-form-urlencoded", 256),
                            strict_parsing=True, max_num_fields=1)
            service, state, verifier, browser = await asyncio.to_thread(db.launch, form["ticket"][0])
            if service not in links.enabled:
                raise Problem("disabled")
            response = RedirectResponse(remote.authorize(service, state, verifier), status_code=303, headers=HEADERS)
            response.set_cookie(_cookie(state), browser, secure=True, httponly=True, samesite="lax",
                                path="/", max_age=db.ttl)
            return response
        except Exception:
            return _rejected()

    @app.get(ROOT + "/callback/{name}", include_in_schema=False)
    async def callback(name: str, request: Request):
        params = request.query_params
        state = params.get("state")
        if not valid(state) or len(params.getlist("state")) != 1 or name not in remote.clients:
            return _rejected()
        cookie = _cookie(state)
        try:
            allowed = {s for s in links.enabled if provider(s) == name}
            key, service, verifier = await asyncio.to_thread(db.claim, state, request.cookies.get(cookie), allowed)
        except Exception:
            return _rejected()
        try:
            if len(params.getlist("error")) == 1 and "code" not in params:
                raise Problem(login_failure(params["error"]))
            if "error" in params or len(params.getlist("code")) != 1:
                raise Problem("denied")
            grant = await asyncio.wait_for(remote.exchange(service, params["code"], verifier), 20)
            proof = await asyncio.to_thread(db.review, key, grant)
            response = _browser("연결 확인번호", "FACTOR Desktop의 플러그인 화면에서 계정을 확인하고 아래 6자리를 입력하세요. "
                                "직접 시작한 연결이 아니라면 창을 닫으세요.", proof=proof)
        except Exception as exc:
            # Errors only reach a claimed flow. Do not pass browser parameters or
            # exception messages to the application or persist them in the vault.
            failure = str(exc) if isinstance(exc, Problem) else "upstream"
            try:
                await asyncio.to_thread(db.review, key, failure=failure)
            except Exception:
                pass
            response = _rejected()
        response.delete_cookie(cookie, path="/", httponly=True, secure=True, samesite="lax")
        return response


def mount_plugins(app, settings, env=None):
    env = os.environ if env is None else env
    enabled = {s.strip() for s in env.get("FACTOR_PLUGIN_SERVICES", "").split(",") if s.strip()}
    if not enabled:
        return
    if not settings.report_sso_enabled or not enabled.issubset(SERVICES):
        raise ValueError("Plugins require company SSO and supported service names")
    origin = env["FACTOR_PLUGIN_ORIGIN"].rstrip("/")
    parsed = urlsplit(origin)
    if (not re.fullmatch(r"https://[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::[0-9]{1,5})?", origin)
            or not parsed.hostname or parsed.port == 0 or parsed.hostname.endswith(".localhost")):
        raise ValueError("FACTOR_PLUGIN_ORIGIN must be the HTTPS report API origin")
    clients = {}
    for name in {provider(s) for s in enabled}:
        client = tuple(env["FACTOR_" + name.upper() + "_CLIENT_" + key].strip() for key in ("ID", "SECRET"))
        if not all(client):
            raise ValueError("Missing OAuth client configuration")
        clients[name] = client
    db = Vault(Path(env["FACTOR_PLUGIN_DB"]), env["FACTOR_PLUGIN_VAULT_KEY"])
    from report_service.auth import get_current_principal
    install(app, get_current_principal, Connections(settings.report_sso_company_id, enabled, db,
                                                    Providers(origin, clients)))

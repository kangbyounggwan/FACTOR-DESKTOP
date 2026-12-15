"""No network, no provider credentials, no production services or profiles."""
import asyncio
import base64
import hashlib
import json
import logging
import re
import secrets
import sys
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from factor_plugins import Connections, install, mount_plugins
from factor_plugins import _access_filter, _browser
from factor_plugins.providers import ROOT, SERVICES, Providers, read_scopes, provider
from factor_plugins.vault import Problem, Vault, valid

API = "https://report.internal.example"


def test_redirect_query_is_removed_before_access_log_formatting():
    for path, expected in ((ROOT + "/callback/figma?code=TEST&state=DEMO", ROOT + "/callback/figma"),
                           (ROOT + "/callback/google?state=DEMO", ROOT + "/callback/google"),
                           ("/api/status?view=short", "/api/status?view=short")):
        record = logging.LogRecord("uvicorn.access", logging.INFO, "server", 0, '%s - "%s %s HTTP/%s" %d',
                                   ("local", "GET", path, "1.1", 200), None)
        assert _access_filter.filter(record)
        assert record.args[2] == expected
        assert "TEST" not in record.getMessage() and "DEMO" not in record.getMessage()


def test_confirm_view_has_offline_brand_and_escaped_text():
    page = _browser("TEST", "<script>unauthorized()</script>", proof="123456")
    assert b"data:image/png;base64," in page.body and b"<script>" not in page.body
    assert b"<output>123456</output>" in page.body
    assert "img-src data:" in page.headers["content-security-policy"]
    assert page.headers["cache-control"] == "no-store"


@pytest.mark.asyncio
async def test_google_stream_returns_before_connection_close():
    class KeepOpen(httpx.AsyncByteStream):
        async def __aiter__(self):
            body = (': ping\r\n\r\ndata: {"id":2}\r\n\r\ndata: {"jsonrpc":"2.0",\r\n'
                    'data: "id":1,"result":{"structuredContent":{"answer":"생산"}}}\r\n\r\n').encode()
            for byte in body:
                yield bytes([byte])
            await asyncio.Event().wait()

    transport = httpx.MockTransport(lambda _: httpx.Response(200, headers={"content-type": "text/event-stream; charset=utf-8"},
                                                            stream=KeepOpen()))
    remote = Providers(API, {}, transport=transport)
    result = await asyncio.wait_for(remote._google("drive", "offline", "get_file_metadata", {}), 2)
    assert result == {"result": {"answer": "생산"}}

SECRET = "Fake-Client-Key-for-offline-tests"
ACCESS = "Offline-ACCESS-credential"
REFRESH = "Offline-REFRESH-credential"
EMAIL = "tester@example.invalid"
HEADER = {"authorization": "Bearer userA"}
CLIENTS = {k: (k + "-demo", SECRET) for k in ("google", "figma")}


def principal(value="userA"):
    return SimpleNamespace(auth_method="supabase" if value == "jwt" else "gw",
                           anonymous=value == "anonymous", user_id="shared", company_id="B" if value == "other" else "A",
                           sabun="2" if value == "userB" else "1", sso_role="VIEW" if value == "viewer" else "USER")


def auth(request: Request):
    return principal(request.headers.get("authorization", " ").split(" ")[-1])


class Fixture:
    def __init__(self, path):
        self.time, self.count = 200000, 0
        self.path = path / "db" / "plugins.sqlite"
        self.key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
        self.db = Vault(self.path, self.key, lambda: self.time)
        self.remote = Providers(API, CLIENTS, lambda: self.time, httpx.MockTransport(self.answer))
        self.links = Connections("A", set(SERVICES), self.db, self.remote)
        self.app = FastAPI()
        install(self.app, auth, self.links)
        self.client = TestClient(self.app, base_url=API, headers=HEADER, follow_redirects=False)
        self.probe = None

    def answer(self, r):
        self.count += 1
        url = str(r.url)
        if self.probe:
            return self.probe(r)
        if url in ("https://oauth2.googleapis.com/token", "https://api.figma.com/v1/oauth/token",
                   "https://api.figma.com/v1/oauth/refresh"):
            assert r.method == "POST"
            form = parse_qs(r.content.decode())
            if "figma" in url:
                assert r.headers["Authorization"] == "Basic " + base64.b64encode(f"figma-demo:{SECRET}".encode()).decode()
                assert "client_secret" not in form
            else:
                assert form["client_secret"] == [SECRET]
            if "refresh_token" in form:
                assert form["refresh_token"] == [REFRESH]
                return httpx.Response(200, json={"access_token": ACCESS + "2", "expires_in": 600})
            assert form["code"] == ["demo-code"]
            assert form["redirect_uri"] == self.query["redirect_uri"]
            pkce = hashlib.sha256(form["code_verifier"][0].encode()).digest()
            assert base64.urlsafe_b64encode(pkce).decode().rstrip("=") == self.query["code_challenge"][0]
            return httpx.Response(200, json={"access_token": ACCESS, "refresh_token": REFRESH, "expires_in": 600})
        assert r.headers["Authorization"] in ("Bearer " + ACCESS, "Bearer " + ACCESS + "2")
        if url == "https://openidconnect.googleapis.com/v1/userinfo":
            return httpx.Response(200, json={"sub": "g123", "email": EMAIL, "email_verified": True})
        if url == "https://api.figma.com/v1/me":
            return httpx.Response(200, json={"id": "f123", "email": EMAIL})
        if url == "https://api.figma.com/v1/files/AbC123?depth=1":
            assert r.method == "GET"
            return httpx.Response(200, json={"name": "서한", "document": {"children": [{"name": "보고서"}]}})
        assert url == "https://drivemcp.googleapis.com/mcp/v1" and r.method == "POST"
        body = json.loads(r.content)
        if body["method"] == "tools/list":
            payload = {"tools": [{"name": name, "inputSchema": {"type": "object"}}
                                 for name in ("list_recent_files", "delete_file")]}
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": payload})
        assert body["params"] == {"name": "list_recent_files", "arguments": {}}
        evt = {"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "서한 보고서"}]}}
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              text=":ping\n\ndata: " + json.dumps(evt) + "\n\n")

    def call(self, action, service="drive", who="userA", **fields):
        p = {"action": action, **fields}
        if action != "list":
            p["service"] = service
        r = self.client.post(ROOT, json=p, headers={"authorization": "Bearer " + who})
        assert "no-store" in r.headers["cache-control"]
        assert not any(v in r.text for v in [ACCESS, SECRET, REFRESH, "demo-code"])
        return r.json()

    def start(self, service="drive"):
        launch = self.call("start", service)
        assert valid(launch["flow"]) and valid(launch["launch"])
        endpoint = ROOT + "/authorize"
        page = self.client.get(endpoint)
        assert page.status_code == 200 and "history.replaceState" in page.text
        assert launch["launch"] not in page.text and "no-referrer" in page.headers["referrer-policy"]
        form = {"ticket": launch["launch"]}
        assert self.client.post(endpoint, data=form).status_code == 400
        r = self.client.post(endpoint, data=form, headers={"origin": API})
        assert r.status_code == 303
        assert self.client.post(endpoint, data=form, headers={"origin": API}).status_code == 400
        assert all(v in r.headers["set-cookie"].lower() for v in ["__host-", "httponly", "samesite=lax", "secure"])
        assert SECRET not in r.headers["location"]
        target = urlsplit(r.headers["location"])
        assert target.hostname == ("www.figma.com" if service == "figma" else "accounts.google.com")
        self.query = parse_qs(target.query)
        self.callback = ROOT + "/callback/" + provider(service)
        assert self.query["redirect_uri"] == [API + self.callback]
        assert self.query["code_challenge_method"] == ["S256"]
        self.state = self.query["state"][0]
        return launch["flow"]

    def review(self):
        r = self.client.get(self.callback, params={"state": self.state, "code": "demo-code"})
        assert r.status_code == 200
        assert not any(s in r.text for s in [SECRET, ACCESS, REFRESH, "demo-code", EMAIL])
        return re.search(r"<output>(\d{6})</output>", r.text)[1]

    def link(self, service):
        flow = self.start(service)
        assert self.call("poll", service, flow=flow) == {"state": "pending"}
        proof = self.review()
        assert self.call("poll", service, flow=flow) == {"state": "review", "account": EMAIL}
        assert self.call("finish", service, proof=proof, flow=flow) == {"state": "connected", "account": EMAIL}
        assert self.call("finish", service, proof=proof, flow=flow) == {"error": "expired"}


@pytest.fixture
def f(tmp_path):
    obj = Fixture(tmp_path)
    yield obj
    obj.client.close()


@pytest.mark.parametrize("service", sorted(SERVICES))
def test_each_service_consent_and_disconnect(f, service):
    f.link(service)
    assert set(f.query["scope"][0].split()) == set(read_scopes(service) + ([] if service == "figma" else ["openid", "email"]))
    assert all(x.endswith("readonly") or x.endswith(":read") for x in read_scopes(service))
    assert {"service": service, "account": EMAIL, "state": "connected"} in f.call("list")["links"]
    assert all(s["state"] == "ready" for s in f.call("list", who="userB")["links"])
    assert f.call("tools", service, who="userB") == {"error": "reauth"}
    assert f.call("disconnect", service) == {"state": "ready"}
    assert f.call("tools", service) == {"error": "reauth"}


def test_no_exchange_without_browser_session_and_matching_provider(f):
    flow = f.start()
    params = {"state": f.state, "code": "demo-code"}
    assert f.client.get(ROOT + "/callback/figma", params=params).status_code == 400
    with TestClient(f.app, base_url=API) as stranger:
        assert stranger.get(f.callback, params=params).status_code == 400
    assert f.count == 0
    proof = f.review()
    assert f.client.get(f.callback, params=params).status_code == 400
    assert f.call("poll", "docs", flow=flow) == {"error": "expired"}
    for user in ("userA-later", "userB"):
        assert f.call("poll", who=user, flow=flow) == {"error": "expired"}
        assert f.call("finish", who=user, flow=flow, proof=proof) == {"error": "expired"}
    wrong = "000000" if proof != "000000" else "000001"
    assert f.call("finish", flow=flow, proof=wrong) == {"error": "proof"}
    assert f.call("finish", flow=flow, proof=proof) == {"error": "expired"}
    assert f.call("tools") == {"error": "reauth"}


def test_denial_timeout_and_cancel(f):
    flow = f.start()
    assert f.client.get(f.callback, params={"state": f.state, "error": "access_denied"}).status_code == 400
    assert f.call("poll", flow=flow) == {"error": "denied"}
    old = f.start()
    flow = f.start()
    assert f.call("cancel", flow=old) == {"error": "expired"}
    assert f.call("cancel", flow=flow) == {"state": "cancelled"}
    assert f.client.get(f.callback, params={"state": f.state, "code": "demo-code"}).status_code == 400
    flow = f.start()
    f.time += 300
    assert f.call("poll", flow=flow) == {"error": "expired"}
    assert f.count == 0


@pytest.mark.parametrize("provider_error, ui_code", [
    ("unauthorized_client", "unsupported_app"),
    ("unsupported_client", "unsupported_app"),
    ("invalid_client", "client_config"),
    ("temporarily_unavailable", "upstream"),
    ("access_denied", "denied"),
    (SECRET, "denied"),
])
def test_login_error_is_specific_but_never_echoed(f, provider_error, ui_code):
    flow = f.start("figma")
    result = f.client.get(f.callback, params={
        "state": f.state, "error": provider_error, "error_description": SECRET,
    })
    assert result.status_code == 400 and SECRET not in result.text
    assert f.count == 0
    assert f.call("poll", "figma", "userB", flow=flow) == {"error": "expired"}
    assert f.call("poll", "figma", flow=flow) == {"error": ui_code}
    assert f.call("finish", "figma", flow=flow, proof="123456") == {"error": ui_code}
    assert f.call("cancel", "figma", flow=flow) == {"state": "cancelled"}
    assert f.call("poll", "figma", flow=flow) == {"error": "expired"}
    assert SECRET.encode() not in f.path.read_bytes()


@pytest.mark.parametrize("service", ["figma", "drive"])
def test_login_exchange_error_and_ambiguous_callback(f, service):
    flow = f.start(service)
    f.probe = lambda _: httpx.Response(400, json={"error": "unauthorized_client", "error_description": SECRET})
    reply = f.client.get(f.callback, params={"state": f.state, "code": "demo-code"})
    assert reply.status_code == 400 and SECRET not in reply.text
    assert f.call("poll", service, flow=flow) == {"error": "unsupported_app"}
    assert f.count == 1
    flow = f.start(service)
    reply = f.client.get(f.callback, params={"state": f.state, "error": "unauthorized_client", "code": "demo-code"})
    assert reply.status_code == 400
    assert f.call("poll", service, flow=flow) == {"error": "denied"}
    assert f.count == 1


def test_identity_rules(f):
    for user in ("anonymous", "other", "jwt", "viewer"):
        assert f.call("list", who=user) == {"error": "permission"}
    for values in ({"url": "https://invalid"}, {"sabun": "2"}, {"token": "injected"}):
        assert f.call("start", **values) == {"error": "invalid"}
    assert f.call("start", "notion") == {"error": "disabled"}
    assert f.call("call", tool="search_files", arguments={"text": "가" * 3000}) == {"error": "invalid"}
    assert f.count == 0


def test_google_rpc_encrypted_persistence_refresh(f):
    f.link("drive")
    assert f.call("tools") == {"tools": [{"name": "list_recent_files", "inputSchema": {"type": "object"}}]}
    assert f.call("call", tool="delete_file", arguments={}) == {"error": "invalid"}
    f.time += 550
    assert f.call("call", tool="list_recent_files", arguments={}) == {"result": "서한 보고서"}
    contents = f.path.read_bytes()
    assert all(s.encode() not in contents for s in (SECRET, ACCESS, REFRESH, EMAIL, f.state, "demo-code", "userA"))
    db = Vault(f.path, f.key)
    owner = db.tag("user", "A", "1")
    version, grant = db.current(owner, "drive")
    assert grant["access"] == ACCESS + "2" and grant["refresh"] == REFRESH
    with pytest.raises(ValueError):
        Vault(f.path, base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())
    f.call("disconnect")
    with pytest.raises(Problem, match="changed"):
        db.replace(owner, "drive", version, grant)


def test_figma_file(f):
    f.link("figma")
    f.time += 590
    assert f.call("tools", "figma")["tools"][0]["name"] == "figma_file"
    for file in ("AbC123", "https://www.figma.com/design/AbC123/foo?node-id=1-2"):
        assert f.call("call", "figma", tool="figma_file", arguments={"file": file})["result"]["페이지"] == ["보고서"]
    for file in ("https://example.invalid/foo", "../AbC123", "https://figma.com.example.invalid/design/AbC123/name"):
        assert f.call("call", "figma", tool="figma_file", arguments={"file": file}) == {"error": "invalid"}


@pytest.mark.parametrize("status,error", [(301, "upstream"), (401, "reauth"), (403, "permission"), (429, "limited")])
def test_fixed_provider_errors(f, status, error):
    f.link("drive")
    f.probe = lambda _: httpx.Response(status, headers={"location": "https://example.invalid"}, text=SECRET)
    assert f.call("tools") == {"error": error}
    if status == 401:
        assert any(row["state"] == "reauth" for row in f.call("list")["links"])


def test_limits_and_no_secret_echo(f):
    f.link("drive")
    f.probe = lambda _: httpx.Response(200, text="x" * (2 * 1024 * 1024 + 1))
    assert f.call("tools") == {"error": "too_large"}
    f.probe = lambda _: httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": {"structuredContent": ACCESS}})
    assert f.call("call", tool="get_file_metadata", arguments={}) == {"error": "upstream"}


def test_mount_is_opt_in(f, monkeypatch):
    settings = SimpleNamespace(report_sso_enabled=True, report_sso_company_id="A")
    app = FastAPI()
    mount_plugins(app, settings, {})
    assert not any(r.path.startswith(ROOT) for r in app.routes)
    env = {"FACTOR_PLUGIN_SERVICES": "drive", "FACTOR_PLUGIN_ORIGIN": API, "FACTOR_PLUGIN_DB": str(f.path),
           "FACTOR_PLUGIN_VAULT_KEY": f.key, "FACTOR_GOOGLE_CLIENT_ID": "demo", "FACTOR_GOOGLE_CLIENT_SECRET": SECRET}
    with pytest.raises(ValueError):
        mount_plugins(app, settings, {**env, "FACTOR_PLUGIN_SERVICES": "any"})
    for origin in ("http://report.internal", "https://report.internal/path", "https://user@report.internal"):
        with pytest.raises(ValueError):
            mount_plugins(app, settings, {**env, "FACTOR_PLUGIN_ORIGIN": origin})
    monkeypatch.setitem(sys.modules, "report_service.auth", SimpleNamespace(get_current_principal=auth))
    mount_plugins(app, settings, env)
    with TestClient(app, base_url=API, headers=HEADER) as client:
        assert client.post(ROOT, json={"action": "list"}).json() == {"links": [{"service": "drive", "state": "ready"}]}
        assert client.post(ROOT, json={"action": "start", "service": "gmail"}).json() == {"error": "disabled"}


@pytest.mark.asyncio
async def test_disconnect_suppresses_late_reads(f):
    f.link("drive")
    started, complete = asyncio.Event(), asyncio.Event()

    async def read(*args):
        started.set()
        await complete.wait()
        return {"result": "private"}

    f.remote.read = read
    task = asyncio.create_task(f.links.run(principal(), "Bearer userA", {"action": "tools", "service": "drive"}))
    await asyncio.wait_for(started.wait(), 1)
    await f.links.run(principal(), "Bearer userA", {"action": "disconnect", "service": "drive"})
    complete.set()
    with pytest.raises(Problem, match="changed"):
        await task

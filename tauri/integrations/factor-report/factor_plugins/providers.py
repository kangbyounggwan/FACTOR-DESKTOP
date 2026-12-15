"""Fixed endpoints and a deliberately small set of read operations for FACTOR."""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
from urllib.parse import urlencode

import httpx

from .vault import Problem


def login_failure(error):
    """Only expose fixed categories. Provider text can contain secrets or HTML."""
    if error in ("unauthorized_client", "unsupported_app", "unsupported_client", "unsupported_provider"):
        return "unsupported_app"
    if error in ("invalid_client", "unsupported_response_type", "unsupported_grant_type", "invalid_scope"):
        return "client_config"
    if error in ("temporarily_unavailable", "server_error"):
        return "upstream"
    return "denied"


ROOT = "/api/reports/v1/plugins"
GOOGLE = {
    "drive": ("drive.readonly", "list_recent_files search_files get_file_metadata get_file_permissions read_file_content"),
    "sheets": ("spreadsheets.readonly", "get_spreadsheet get_values"),
    "docs": ("documents.readonly", "read_doc"),
    "slides": ("presentations.readonly", "read_presentation read_slide_page"),
    "gmail": ("gmail.readonly", "search_threads list_labels get_message get_thread"),
    "calendar": ("calendar.calendarlist.readonly calendar.events.readonly",
                 "list_calendars list_events search_events get_event"),
    "chat": ("chat.spaces.readonly chat.messages.readonly", "list_messages search_messages"),
    "tasks": ("tasks.readonly", "list_task_lists list_tasks get_task"),
    "people": ("contacts.readonly", "search_contacts"),
}
SERVICES = frozenset(GOOGLE) | {"figma"}
MAX_RESPONSE = 2 * 1024 * 1024
MAX_RESULT = 180 * 1024


def provider(service):
    if service not in SERVICES:
        raise Problem("disabled")
    return "figma" if service == "figma" else "google"


def read_scopes(service):
    if provider(service) == "figma":
        return ["current_user:read", "file_content:read"]
    return ["https://www.googleapis.com/auth/" + suffix for suffix in GOOGLE[service][0].split()]


def _safe(value, limit=2048):
    return (isinstance(value, str) and 0 < len(value) <= limit and value.strip()
            and not re.search(r"[\x00-\x1f\x7f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]", value))


def _decode(data):
    try:
        value = json.loads(data.decode("utf8"))
        if isinstance(value, dict):
            return value
    except (ValueError, RecursionError):
        pass
    raise Problem("upstream")


async def _reply(response, sse):
    """Bound decoded bytes and finish on the first matching JSON-RPC reply, even on a live SSE socket."""
    buf = bytearray()
    size = 0
    event = bytearray()
    scan = 0
    trailing_cr = False

    def dispatch():
        if event:
            msg = _decode(event)
            event.clear()
            if type(msg.get("id")) is int and msg["id"] == 1:
                return msg
        return None

    async for chunk in response.aiter_bytes():
        size += len(chunk)
        if size > MAX_RESPONSE:
            raise Problem("too_large")
        if not sse:
            buf.extend(chunk)
            continue
        if trailing_cr and chunk.startswith(b"\n"):
            chunk = chunk[1:]
        trailing_cr = chunk.endswith(b"\r")
        buf.extend(chunk.replace(b"\r\n", b"\n").replace(b"\r", b"\n"))
        start = 0
        while (end := buf.find(b"\n", scan)) >= 0:
            line = buf[start:end]
            start = scan = end + 1
            if not line:
                if (reply := dispatch()) is not None:
                    return reply
            elif line.startswith(b"data:"):
                if event:
                    event.extend(b"\n")
                event.extend(line[5:].lstrip(b" "))
        del buf[:start]
        scan = len(buf)
    if not sse:
        return _decode(buf)
    if buf.startswith(b"data:"):
        event.extend(b"\n" + buf[5:].lstrip(b" "))
    if (reply := dispatch()) is not None:
        return reply
    raise Problem("upstream")


class Providers:
    def __init__(self, origin, clients, clock=time.time, transport=None):
        self.origin, self.clients, self.clock = origin, clients, clock
        self.transport = transport

    def callback(self, name):
        return self.origin + ROOT + "/callback/" + name

    def authorize(self, service, state, verifier):
        name = provider(service)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=")
        query = {
            "client_id": self.clients[name][0], "redirect_uri": self.callback(name), "state": state,
            "response_type": "code", "code_challenge": challenge, "code_challenge_method": "S256",
            "scope": " ".join(read_scopes(service)),
        }
        if name == "google":
            query.update(scope="openid email " + query["scope"], access_type="offline",
                         prompt="consent select_account", include_granted_scopes="false")
            return "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode(query)
        return "https://www.figma.com/oauth?" + urlencode(query)

    async def _request(self, method, url, *, token=None, rpc=None, exchange=False, **options):
        headers = {"Accept": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        if rpc:
            headers["Accept"] += ", text/event-stream"
            options["json"] = {"jsonrpc": "2.0", "id": 1, **rpc}
        try:
            async with httpx.AsyncClient(transport=self.transport, trust_env=False, follow_redirects=False,
                                         timeout=httpx.Timeout(12, connect=4)) as client:
                async with client.stream(method, url, headers=headers, **options) as response:
                    if exchange and response.status_code in (400, 401, 403):
                        # Only classify the first authorization-code exchange. Refresh
                        # and tool requests keep their existing reauth behavior.
                        mime = response.headers.get("content-type", "").partition(";")[0].strip().lower()
                        if mime == "application/json":
                            error = (await _reply(response, False)).get("error")
                            raise Problem(login_failure(error))
                        raise Problem("denied")
                    if response.status_code in (401, 403):
                        raise Problem("reauth" if response.status_code == 401 and token else "permission")
                    if response.status_code == 429:
                        raise Problem("limited")
                    if response.status_code == 400 and not token:
                        raise Problem("reauth")
                    if response.status_code != 200:
                        raise Problem("upstream")
                    mime = response.headers.get("content-type", "").partition(";")[0].strip().lower()
                    return await _reply(response, bool(rpc) and mime == "text/event-stream")
        except (httpx.HTTPError, UnicodeError):
            raise Problem("upstream") from None

    async def _token(self, service, form):
        name = provider(service)
        client, secret = self.clients[name]
        exchange = form["grant_type"] == "authorization_code"
        if name == "google":
            answer = await self._request("POST", "https://oauth2.googleapis.com/token",
                                         exchange=exchange,
                                         data={**form, "client_id": client, "client_secret": secret})
        else:
            refresh = form["grant_type"] == "refresh_token"
            answer = await self._request("POST", "https://api.figma.com/v1/oauth/" + ("refresh" if refresh else "token"),
                                         exchange=exchange,
                                         data={"refresh_token": form["refresh_token"]} if refresh else form,
                                         auth=httpx.BasicAuth(client, secret))
        access, refresh = answer.get("access_token"), answer.get("refresh_token") or form.get("refresh_token")
        ttl = answer.get("expires_in")
        if (not _safe(access, 8192) or not access.isascii() or " " in access
                or (refresh is not None and not _safe(refresh, 8192))
                or type(ttl) is not int or ttl < 1 or str(answer.get("token_type", "bearer")).lower() != "bearer"):
            raise Problem("upstream")
        scope = answer.get("scope")
        if scope is not None and (not isinstance(scope, str) or
                                  not set(read_scopes(service)).issubset(scope.replace(",", " ").split())):
            raise Problem("permission")
        return {"access": access, "refresh": refresh, "expires": int(self.clock()) + ttl}

    async def exchange(self, service, code, verifier):
        name = provider(service)
        if not _safe(code, 4096):
            raise Problem("denied")
        grant = await self._token(service, {"grant_type": "authorization_code", "code": code,
                                            "redirect_uri": self.callback(name), "code_verifier": verifier})
        if name == "google":
            profile = await self._request("GET", "https://openidconnect.googleapis.com/v1/userinfo",
                                          token=grant["access"])
            if profile.get("email_verified") is not True:
                raise Problem("permission")
            key, account = profile.get("sub"), profile.get("email")
        else:
            profile = await self._request("GET", "https://api.figma.com/v1/me", token=grant["access"])
            key, account = profile.get("id"), profile.get("email") or profile.get("handle")
        if not _safe(key, 300) or not _safe(account, 254) or account in (grant["access"], grant["refresh"]):
            raise Problem("permission")
        return {**grant, "subject": key, "account": account}

    async def refresh(self, service, old):
        if not old.get("refresh"):
            raise Problem("reauth")
        tokens = await self._token(service, {"grant_type": "refresh_token", "refresh_token": old["refresh"]})
        return {**old, **tokens}

    async def read(self, service, grant, tool=None, arguments=None):
        if provider(service) == "figma":
            result = await self._figma(grant["access"], tool, arguments)
        else:
            result = await self._google(service, grant["access"], tool, arguments)
        try:
            encoded = json.dumps(result, ensure_ascii=False, allow_nan=False)
            if len(encoded.encode()) > MAX_RESULT:
                raise Problem("too_large")
            for secret in (grant["access"], grant["refresh"], self.clients[provider(service)][1]):
                if secret and secret in encoded:
                    raise Problem("upstream")
        except (ValueError, RecursionError, UnicodeError):
            raise Problem("upstream") from None
        return result

    async def _google(self, service, token, tool, arguments):
        host = service + ("" if service == "people" else "mcp") + ".googleapis.com"
        allowed = GOOGLE[service][1].split()
        if tool is not None and tool not in allowed:
            raise Problem("invalid")
        rpc = ({"method": "tools/call", "params": {"name": tool, "arguments": arguments}}
               if tool else {"method": "tools/list"})
        response = await self._request("POST", "https://" + host + "/mcp/v1", token=token, rpc=rpc)
        data = response.get("result")
        if (response.get("jsonrpc") != "2.0" or type(response.get("id")) is not int
                or response.get("id") != 1 or "error" in response
                or not isinstance(data, dict) or data.get("isError")):
            raise Problem("tool")
        if tool:
            if data.get("structuredContent") is not None:
                return {"result": data["structuredContent"]}
            content = data.get("content")
            if not isinstance(content, list):
                raise Problem("tool")
            texts = [item["text"] for item in content if isinstance(item, dict) and item.get("type") == "text"
                     and isinstance(item.get("text"), str)]
            if not texts:
                raise Problem("tool")
            return {"result": "\n".join(texts)}
        tools = data.get("tools")
        if not isinstance(tools, list):
            raise Problem("tool")
        read = []
        seen = set()
        for item in tools:
            if not isinstance(item, dict) or item.get("name") not in allowed:
                continue
            name, schema = item["name"], item.get("inputSchema")
            if name in seen or not isinstance(schema, dict) or schema.get("type") != "object":
                raise Problem("tool")
            seen.add(name)
            read.append({"name": name, "inputSchema": schema})
        return {"tools": read}

    async def _figma(self, token, tool, arguments):
        if tool is None:
            return {"tools": [{"name": "figma_file", "inputSchema": {
                "type": "object", "required": ["file"],
                "properties": {"file": {"type": "string", "title": "Figma 파일 링크 또는 키"}},
                "additionalProperties": False}}]}
        if tool != "figma_file" or set(arguments) != {"file"} or not _safe(arguments["file"]):
            raise Problem("invalid")
        match = re.fullmatch(r"(?:https://(?:www\.)?figma\.com/(?:design|file|board|slides)/)?"
                             r"([A-Za-z0-9_-]{6,128})(?:[/?#].*)?", arguments["file"].strip())
        if not match:
            raise Problem("invalid")
        document = await self._request("GET", "https://api.figma.com/v1/files/" + match[1] + "?depth=1",
                                       token=token)
        root = document.get("document")
        if not isinstance(root, dict) or not isinstance(root.get("children"), list):
            raise Problem("tool")
        return {"result": {"파일": document.get("name"), "수정일": document.get("lastModified"),
                           "페이지": [v.get("name") for v in root["children"] if isinstance(v, dict)]}}

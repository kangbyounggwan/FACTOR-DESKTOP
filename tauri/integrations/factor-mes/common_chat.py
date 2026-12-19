"""Dedicated FACTOR Desktop chat API. Chat is stateless. Task sync is optional.

Only its operator supplies the model key. There is no fallback to a tenant,
report, guest token, user supplied ID, organization lookup or preset data.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
from collections import deque
from contextlib import asynccontextmanager, aclosing
from time import monotonic
from typing import Annotated
from uuid import UUID

import anthropic
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from common_chat_graph import compile_graph, events, ModelFailure
import task_sync
import desktop_questions
import desktop_metis

PATH = "/api/chat/desktop/v1/stream"
DEFAULT_MODEL = "claude-opus-5-5"
MAX_BODY = 96 * 1024
HEADERS = {
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
    "X-Content-Type-Options": "nosniff",
}
SECRETS = re.compile(
    r"(?i)(?:password|비밀번호|access[_ -]?token|api[_ -]?key|인증\s*토큰|개인키)\s*[:=]\s*\S+|\bBearer\s+\S+|\beyJ[\w-]{5,}\.[\w-]+\.[\w-]+|(?:sk-ant-|sb_secret_)[\w-]{8,}"
)


class Text(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    question: Annotated[str, Field(min_length=1, max_length=4000)]

    @field_validator("*", mode="after")
    @classmethod
    def clean(cls, value):
        if isinstance(value, str) and (
            not value.strip() or "\x00" in value or SECRETS.search(value)
        ):
            raise ValueError("invalid text")
        return value


class Pair(Text):
    answer: Annotated[str, Field(min_length=1, max_length=8192)]


class Reference(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    source: str
    text: Annotated[str, Field(min_length=1, max_length=380)]

    @field_validator("source")
    @classmethod
    def validate_source(cls, value):
        if value not in ("prior", "profile", "rule", "skill"):
            raise ValueError("invalid reference type")
        return value

    @field_validator("text")
    @classmethod
    def validate_text(cls, value):
        if not desktop_questions.safe_context(value) or SECRETS.search(value):
            raise ValueError("invalid reference")
        return value


class Turn(Text):
    id: Annotated[str, Field(min_length=36, max_length=36)]
    history: Annotated[list[Pair], Field(max_length=6)]
    offset: Annotated[int, Field(ge=-720, le=840)]
    references: Annotated[list[Reference], Field(max_length=8)] = Field(default_factory=list)

    @field_validator("references")
    @classmethod
    def bounded_references(cls, items):
        remaining = {"profile": 1, "rule": 4, "prior": 2, "skill": 2}
        for item in items:
            remaining[item.source] -= 1
            if remaining[item.source] < 0 or (item.source == "prior" and len(item.text) > 200):
                raise ValueError("invalid context size")
        return items

    @field_validator("id")
    @classmethod
    def request_id(cls, value: str) -> str:
        ident = UUID(value)
        if str(ident) != value or ident.version != 4:
            raise ValueError("invalid request")
        return value


class AuthUnavailable(Exception):
    pass


class Auth:
    def __init__(self, url: str, key: str, http: httpx.AsyncClient):
        host = re.fullmatch(r"https://([0-9a-z]{20})\.supabase\.co", url)
        if not host:
            raise ValueError("FACTOR Auth URL required")
        # Match scripts/auth-build.mjs and native Auth. A server/service key
        # must never be used as a client key, even for a local smoke test.
        valid = bool(re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]{16,128}", key))
        if not valid and len(key) < 2048 and re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", key, re.ASCII):
            try:
                claims = json.loads(base64.urlsafe_b64decode(key.split(".")[1] + "==="))
                valid = (
                    isinstance(claims, dict)
                    and claims.get("role") == "anon"
                    and claims.get("ref") == host[1]
                    and claims.get("iss") == "supabase"
                )
            except (ValueError, RecursionError):
                pass
        if not valid:
            raise ValueError("FACTOR public client key required")
        self.endpoint = url + "/auth/v1/user"
        self.key = key
        self.http = http

    async def subject(self, bearer: str) -> str | None:
        # Verify at the original issuer. This also covers accounts with no company.
        try:
            response = await self.http.get(
                self.endpoint,
                timeout=8,
                headers={"Authorization": bearer, "apikey": self.key, "Accept": "application/json"},
            )
            if response.status_code in {400, 401, 403}:
                return None
            if response.status_code != 200 or len(response.content) > 131072:
                raise AuthUnavailable()
            user = response.json()
            if (
                not isinstance(user, dict)
                or user.get("role") != "authenticated"
                or user.get("is_anonymous") is not False
            ):
                return None
            email = user.get("email")
            if (
                not isinstance(email, str)
                or len(email) > 320
                or not re.fullmatch(r"[^\s@]+@[^\s@]+", email)
                or not isinstance(user.get("id"), str)
            ):
                return None
            factors = user.get("factors")
            if factors is not None and (
                not isinstance(factors, list)
                or any(not isinstance(f, dict) or f.get("status") != "unverified" for f in factors)
            ):
                return None
            try:
                subject = str(UUID(user["id"]))
            except ValueError:
                return None
            return subject if subject == user["id"].lower() else None
        except (ValueError, TypeError, httpx.HTTPError):
            raise AuthUnavailable() from None


class Limits:
    """One event loop. A shared gateway limit is also needed with multiple workers."""

    def __init__(self):
        self.recent: dict[str, deque[tuple[float, str]]] = {}
        self.active: set[str] = set()

    def acquire(self, user: str, request_id: str) -> int:
        now = monotonic()
        if user in self.active:
            return 409
        if len(self.active) >= 32:
            return 429
        if len(self.recent) >= 4096:
            self.recent = {key: q for key, q in self.recent.items() if q and now - q[-1][0] < 180}
            if len(self.recent) >= 4096 and user not in self.recent:
                return 429
        bucket = self.recent.setdefault(user, deque())
        while bucket and now - bucket[0][0] >= 180:
            bucket.popleft()
        if any(key == request_id for _, key in bucket):
            return 409
        if sum(now - t < 60 for t, _ in bucket) >= 12:
            return 429
        bucket.append((now, request_id))
        self.active.add(user)
        return 0


def failure(status: int):
    return JSONResponse({"error": "request_rejected"}, status_code=status, headers=HEADERS)


def line(payload: dict) -> bytes:
    return (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf8")


class AnswerStream(StreamingResponse):
    """Release the slot even if ASGI fails before the generator is entered."""

    def __init__(self, stream, limits, user):
        super().__init__(stream, media_type="application/x-ndjson", headers=HEADERS)
        self.limits, self.user = limits, user

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            try:
                await self.body_iterator.aclose()
            finally:
                self.limits.active.discard(self.user)


def create_app(issuer, graph, lifespan=None, *, tasks=None, context_enabled=True, metis=None):
    api = FastAPI(
        docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False, lifespan=lifespan
    )
    limits = Limits()
    task_sync.mount(api, issuer, tasks)
    # Screen reviews must never claim the user's interactive chat slot.
    desktop_metis.mount(api, issuer, metis, Limits(), HEADERS, failure, AuthUnavailable, SECRETS)

    @api.head(PATH)
    async def capabilities():
        # Capability discovery contains no bearer, user information or questions.
        return Response(status_code=204, headers={
            **HEADERS, "X-Factor-Context": "1" if context_enabled else "0"
        })

    @api.post(PATH)
    async def stream(request: Request):
        # No cookie auth, browser requests or user-controlled endpoints.
        if (
            request.scope["query_string"]
            or "origin" in request.headers
            or len(request.headers.getlist("authorization")) != 1
        ):
            return failure(400)
        bearer = request.headers["authorization"]
        if not re.fullmatch(r"Bearer [a-zA-Z0-9_.~-]{8,16384}", bearer):
            return failure(401)
        if (
            request.headers.get("content-type", "").split(";")[0].strip().lower()
            != "application/json"
        ):
            return failure(415)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_BODY:
                return failure(413)
            raw.extend(chunk)
        try:
            turn = Turn.model_validate_json(raw)
        except (ValidationError, ValueError):
            return failure(400)
        if sum(len(p.question) + len(p.answer) for p in turn.history) > 16000:
            return failure(413)
        mode = request.headers.get("x-factor-clarify")
        # Only updated clients may opt into private, per-turn reference data.
        # References are untrusted prompt data, never an identity or permission.
        use_context = (
            context_enabled
            and mode in ("1", "reply")
            and request.headers.getlist("x-factor-context") == ["1"]
        )
        if turn.references and not use_context:
            return failure(400)
        try:
            user = await issuer.subject(bearer)
        except AuthUnavailable:
            return failure(503)
        if not user:
            return failure(401)
        status = limits.acquire(user, turn.id)
        if status:
            return failure(status)

        def personal_events():
            return events(
                graph, turn.question, [p.model_dump() for p in turn.history], turn.offset,
                # Older desktop decoders reject extra fields even when null.
                clarify=mode == "1", resuming=mode == "reply",
                use_context=use_context,
                references=[p.model_dump() for p in turn.references],
            )

        async def body():
            try:
                engine = getattr(request.app.state, "conversation_engine", None)
                stream = (engine.personal(user, turn.id, personal_events)
                          if engine is not None else personal_events())
                async with aclosing(stream) as source:
                    async for frame in source:
                        yield line(frame)
            except asyncio.CancelledError:
                raise
            except ModelFailure as exc:
                yield line({"type": "error", "code": exc.code})
            except anthropic.RateLimitError:
                yield line({"type": "error", "code": "busy"})
            except Exception:
                # No exception details, authorization values, or provider response bodies.
                yield line({"type": "error", "code": "provider"})

        response = AnswerStream(body(), limits, user)
        response.headers["X-Factor-Context"] = "1" if context_enabled else "0"
        return response

    return api


def build(
    url: str,
    public_key: str,
    model_key: str,
    model: str = DEFAULT_MODEL,
    *,
    task_settings=None,
    require_tasks=False,
):
    if not model_key or not re.fullmatch(r"claude-[a-z0-9-]{3,60}", model):
        raise ValueError("Claude server credentials and model required")
    # No tracing of private prompts, no implicit proxies, retries or redirects.
    if any(
        os.getenv(k, "").strip().lower() in {"1", "true", "yes", "on"}
        for k in ("LANGCHAIN_TRACING_V2", "LANGSMITH_TRACING", "LANGCHAIN_TRACING")
    ):
        raise ValueError("Disable external tracing for the FACTOR chat process")
    if any(
        os.getenv(k) for k in ("ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_LOG")
    ):
        raise ValueError("Remove additional provider credentials, custom headers and SDK logging")
    tasks = task_sync.configured(url, settings=task_settings)
    if require_tasks and tasks is None:
        raise ValueError("Configured task service unavailable")
    http = httpx.AsyncClient(trust_env=False, follow_redirects=False)
    provider = anthropic.AsyncAnthropic(
        api_key=model_key,
        base_url="https://api.anthropic.com",
        max_retries=0,
        timeout=100.0,
        http_client=httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=100.0),
    )
    graph = compile_graph(provider, model)

    async def cleanup():
        while True:
            await asyncio.sleep(60)
            try:
                await asyncio.to_thread(tasks.sweep)
            except OSError:
                continue

    @asynccontextmanager
    async def lifespan(_api):
        sweeper = asyncio.create_task(cleanup()) if tasks else None
        try:
            yield
        finally:
            if sweeper is not None:
                sweeper.cancel()
                await asyncio.gather(sweeper, return_exceptions=True)
            if tasks is not None and hasattr(tasks, "close"):
                await asyncio.to_thread(tasks.close)
            await provider.close()
            await http.aclose()

    return create_app(
        Auth(url, public_key, http), graph, lifespan, tasks=tasks,
        metis=desktop_metis.compile_review(provider, model),
    )


def from_environment():
    return build(
        os.environ["FACTOR_AUTH_URL"],
        os.environ["FACTOR_AUTH_PUBLISHABLE_KEY"],
        os.environ["ANTHROPIC_API_KEY"],
        os.environ.get("FACTOR_CLAUDE_MODEL", DEFAULT_MODEL),
    )

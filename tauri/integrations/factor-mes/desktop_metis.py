"""Explicitly selected text only. No history, screenshots, tools or checkpointer."""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import Literal, TypedDict

import anthropic
from fastapi import Request
from fastapi.responses import JSONResponse, Response
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from common_chat_graph import DesktopRun, ModelFailure

PATH = "/api/chat/desktop/v1/metis"
CAPABILITY = "X-Factor-Metis"
SYSTEM = Path(__file__).with_name("metis.txt").read_text(encoding="utf8")
MAX_BODY = 16 * 1024
# The native client removes numeric identifiers, links and mail addresses
# before dispatch. A client that skipped it may not submit the raw values.
PRIVATE = re.compile(
    r"(?i)\d|@|://|www\.|■|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|"
    r"(?:(?:pass(?:word)?|비밀\s*번호|otp|인증\s*번호|token|secret|key)\s*[:=]\s*\S+)|"
    r"\b(?:bearer\s+\S+|sk-|sb_secret_|eyJ[\w-]{5,}\.|-----begin)|[a-zA-Z_-]{32,}"
)


class Selection(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    id: str = Field(pattern="^[0-9a-f]{32}$")
    text: str = Field(min_length=1, max_length=2000)


Signal = Literal["account_change", "credential_request", "urgent_payment"]


class Decision(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    intent: Literal["notice", "request", "other", "uncertain"]
    signals: list[Signal]
    reason: str
    check: str
    next: str

    @model_validator(mode="after")
    def coherent(self):
        if (self.intent == "request") != bool(self.signals) or len(set(self.signals)) != len(self.signals):
            raise ValueError("Invalid decision")
        for field in (self.reason, self.check, self.next):
            if (not 1 <= len(field.strip()) <= 90 or PRIVATE.search(field)
                    or any(c in field for c in "\r\n\t<>")):
                raise ValueError("Invalid explanation")
        return self


# Fixed for the lifetime of the process, independent of the selected text.
OUTPUT = {"format": {"type": "json_schema", "schema": Decision.model_json_schema()}}


class State(TypedDict, total=False):
    selection: str
    result: str
    decision: dict


def compile_review(client, model):
    # No checkpointer. Per invocation there is one bounded synthesis step
    # followed by validation. No tools, follow-ups, or model retries.
    async def assess(state: State):
        run = DesktopRun()
        try:
            bounded = await run.model(client)
            reply = await bounded.messages.create(
                model=model,
                max_tokens=768,
                system=SYSTEM,
                messages=[{"role": "user", "content": json.dumps(
                    {"selection": state["selection"]}, ensure_ascii=False
                )}],
                output_config=OUTPUT,
            )
            # Adaptive thinking may precede the one structured answer. Skip
            # those blocks by type without reading or retaining their contents.
            blocks = [b for b in reply.content if b.type not in ("thinking", "redacted_thinking")]
            if (reply.stop_reason != "end_turn" or len(blocks) != 1
                    or blocks[0].type != "text" or len(blocks[0].text) > 1536):
                raise ModelFailure()
            return {"result": blocks[0].text}
        finally:
            run.closed = True

    def validate(state: State):
        return {"decision": Decision.model_validate_json(state["result"]).model_dump()}

    graph = StateGraph(State)
    graph.add_node("classify", assess)
    graph.add_node("validate", validate)
    graph.add_edge(START, "classify")
    graph.add_edge("classify", "validate")
    graph.add_edge("validate", END)
    return graph.compile()


def mount(api, issuer, graph, limits, headers, failure, auth_unavailable, secrets):
    if graph is None:
        return

    @api.head(PATH)
    async def capability():
        return Response(status_code=204, headers={**headers, CAPABILITY: "1"})

    @api.post(PATH)
    async def metis(request: Request):
        if (request.scope["query_string"] or "origin" in request.headers or "cookie" in request.headers
                or len(request.headers.getlist("authorization")) != 1):
            return failure(400)
        bearer = request.headers["authorization"]
        if not re.fullmatch(r"Bearer [a-zA-Z0-9_.~-]{8,16384}", bearer):
            return failure(401)
        if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
            return failure(415)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_BODY:
                return failure(413)
            raw.extend(chunk)
        try:
            data = Selection.model_validate_json(raw)
        except ValidationError:
            return failure(400)
        if not data.text.strip() or PRIVATE.search(data.text) or secrets.search(data.text):
            return failure(400)
        try:
            user = await issuer.subject(bearer)
        except auth_unavailable:
            return failure(503)
        if not user:
            return failure(401)
        status = limits.acquire(user, data.id)
        if status:
            return failure(status)
        try:
            result = await asyncio.wait_for(
                graph.ainvoke({"selection": data.text}, {"recursion_limit": 4}), 25
            )
            checked = Decision.model_validate(result["decision"])
            return JSONResponse(checked.model_dump(), headers=headers)
        except anthropic.RateLimitError:
            return failure(429)
        except asyncio.TimeoutError:
            return failure(504)
        except Exception:
            # Never return provider messages, the selection or upstream JSON.
            return failure(502)
        finally:
            limits.active.discard(user)

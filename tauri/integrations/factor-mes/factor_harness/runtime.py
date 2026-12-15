"""FACTOR port of the DeepSeek Harness turn/step/attempt & settlement boundaries.

Only verified report principals enter this runtime. Model execution stays in
PipelineV3. No tool selection from prose, PC result submission or shell access.
"""
from __future__ import annotations

import asyncio
from contextvars import ContextVar
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
import hashlib
import logging
import math
import random
import time

from .journal import Fenced, digest, encode

log = logging.getLogger(__name__)
current = ContextVar("factor_turn", default=None)
# Explicitly projected progress: never ship a raw trace, prompt or model thought.
STAGES = frozenset("""nlu_start nlu entity_autopick temporal capabilities router metric_route tool_call
tool_step_call executor ontology_retriever metric_read resolvers analytics rag cache_hit
semantic_cache_hit tool_step synth facts synth_guard insight answer_start heartbeat""".split())
VALID_DONE = (None, "", "ok", "success", "screen_analysis", "clarification", "completed")


@dataclass(frozen=True)
class Receipt:
    key: str
    proof: str
    expires_at: float


def retry_delay(error, *, remaining, jitter=random.random, now=time.time):
    """One transient pre-output retry. Honor Retry-After; never shorten it."""
    status = getattr(error, "status_code", None)
    if status not in (429, 502, 503, 504, 529):
        return None
    headers = getattr(getattr(error, "response", None), "headers", {})
    value = headers.get("retry-after") or headers.get("Retry-After")
    if value is None:
        if status == 429:
            return None
        # localDelay, deepseek-ai/deepseek-harness llm-retry. First retry only.
        seconds = 0.5 * (1 - 0.2 + 2 * 0.2 * jitter())
    else:
        try:
            seconds = float(value)
        except (TypeError, ValueError):
            try:
                seconds = max(0.0, parsedate_to_datetime(value).timestamp() - now())
            except (TypeError, ValueError, OverflowError):
                return None
    if not math.isfinite(seconds) or seconds < 0 or seconds > 4 or seconds + 1 >= remaining:
        return None
    return seconds


async def model_request(client, stage, **options):
    # Return the original SDK path outside v3. Do not change shared clients.
    run = current.get()
    if run is None:
        return await client.messages.create(**options)
    await run.step(stage)
    opt = getattr(client, "with_options", None)
    bounded = opt(max_retries=0) if opt else client
    run.models += 1
    try:
        return await bounded.messages.create(**options)
    except Exception as error:
        if stage != "interpret" or run.output or run.tools or run.retries or not opt or run.closed:
            raise
        budget = getattr(run.context, "budget", None)
        left = min(run.remaining(), budget.remaining() if budget is not None else math.inf)
        delay = retry_delay(error, remaining=left)
        if delay is None or (budget is not None and not budget.take_model()):
            raise
        run.retries += 1
    await asyncio.sleep(delay)
    if run.output or run.tools or run.closed or run.remaining() <= 0 or (budget and budget.expired()):
        raise Fenced()
    await run.step(stage, retry=True)
    await run.push("trace", {"stage": "nlu_start", "retry": True})
    run.models += 1
    return await bounded.messages.create(**options)


async def stream_client(client):
    run = current.get()
    if run is None:
        return client
    await run.step("synthesis")
    run.models += 1
    return client.with_options(max_retries=0) if hasattr(client, "with_options") else client


async def before_tools(count):
    run = current.get()
    if run is not None:
        await run.step("tools")
        run.tools += count


_OBSERVED_TOOLS = frozenset({"query_metric", "query_anomaly"})


async def observe_tool(ex, execute):
    """Describe actual, non-cached reads with turn-local IDs only.

    This runs inside each child of _execute's gather. Neither an arbitrary
    model trace nor a repeated tool_use can generate a second execution.
    Cancellation and exceptions propagate without claiming a final status.
    """
    run = current.get()
    if run is None or ex.tool not in _OBSERVED_TOOLS:
        return await execute(ex)
    run.activity_seq += 1
    item = {"stage": "tool_activity", "kind": "tool", "name": ex.tool,
            "call_id": f"t{run.activity_seq}"}
    await run.push("trace", {**item, "status": "running"})
    result = await execute(ex)
    # Completion denotes the end of the read, not the presence of rows.
    ok = ex.status in ("ok", "no_data_in_range", "source_stale", "not_collected")
    await run.push("trace", {**item, "status": "completed" if ok else "failed"})
    return result


def compact(ctx, previous):
    """Keep recent pairs. Summarize old lookup coordinates, never old measurements."""
    if current.get() is None:
        return previous
    from app.chat_core.conversation import compress_history, split_turns
    older = []
    for turn in split_turns(ctx.prev_traces or ())[-8:-2]:
        focus = next((t for t in reversed(turn) if t.get("stage") == "chat_focus"), {})
        point = coordinates(focus)
        if point:
            # Never cut a date, a Korean word or the JSON itself mid-field.
            for field in ("metrics", "lines", "units"):
                while len(encode(point)) > 650 and len(point.get(field, [])) > 1:
                    point[field].pop()
            older.append(encode(point))
    if older:
        older.insert(0, "이전 조회 조건입니다. 수치는 해당 원천을 다시 조회하세요.")
    return compress_history(ctx.history, older, keep_turns=2)


def metric_coordinates(results, main):
    """Remember verified source units/timestamp, never substitute a wall-clock data time."""
    if current.get() is None or getattr(main, "status", None) != "ok":
        return {}
    units = [r.unit[:48] for r in results if getattr(r, "status", None) == "ok"
             and isinstance(getattr(r, "unit", None), str) and r.unit]
    point = {"units": list(dict.fromkeys(units))[:6]} if units else {}
    at = getattr(main, "data_asof", None)
    if at is not None and hasattr(at, "isoformat"):
        point["as_of"] = at.isoformat()
    return point


def coordinates(focus):
    point = {}
    for field in ("lines", "metrics", "units"):
        values = focus.get(field)
        if isinstance(values, (list, tuple)):
            kept = [v[:48] for v in values[:6] if isinstance(v, str)]
            if kept:
                point[field] = kept
    if isinstance(focus.get("period"), dict):
        point["period"] = {k: v[:32] for k, v in focus["period"].items()
                           if k in ("preset", "start", "end") and isinstance(v, str)}
    for k in ("unit", "as_of", "observed_at", "ts"):
        if isinstance(focus.get(k), str):
            point[k] = focus[k][:40]
    return point


class Run:
    def __init__(self, journal, work, notify=None):
        self.notify = notify
        self.db, self.work = journal, work
        self.started = time.monotonic()
        self.correlation = digest(work.key.pk)[:16]
        self.step_id = self.attempt_id = self.seq = 0
        self.checksum = hashlib.sha256()
        self.context = self.persist = None
        self.output = self.closed = False
        self.models = self.tools = self.retries = 0
        self.activity_seq = 0
        self.first_ms = None
        self.lock = asyncio.Lock()
        self.history = []
        self.clarification = ""
        self.card_hashes = []
        # A first text frame commits immediately. A short second-and-later
        # burst shares one durable write, preserving each original sequence.
        self._has_text = False
        self._pending = []
        self._size = 0
        self._timer = self._flushing = None
        self.writes = 0

    def elapsed(self):
        return round((time.monotonic() - self.started) * 1000)

    def remaining(self):
        return self.db.lease - self.elapsed()/1000

    async def _flush_locked(self):
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        if not self._pending:
            return
        pending, self._pending, self._size = self._pending, [], 0
        try:
            await asyncio.to_thread(self.db.publish, self.work, pending)
            self.writes += 1
            if self.notify:
                self.notify()
        except BaseException:
            self.closed = True
            raise

    def _schedule_flush(self):
        self._timer = None
        self._flushing = asyncio.create_task(self._flush_later())

    async def _flush_later(self):
        async with self.lock:
            try:
                if not self.closed:
                    await self._flush_locked()
            except Exception:
                # Fail closed. The remaining producer cannot pass another
                # checkpoint or commit after an asynchronous write failed.
                self.closed = True

    async def close(self):
        self.closed = True
        if self._timer:
            self._timer.cancel()
        if self._flushing:
            await asyncio.gather(self._flushing, return_exceptions=True)
        self._pending.clear()

    async def step(self, stage, retry=False):
        async with self.lock:
            if self.closed or self.step_id >= 96:
                raise Fenced()
            await self._flush_locked()
            if retry:
                self.attempt_id += 1
            else:
                self.step_id += 1
                self.attempt_id = 1
            elapsed = self.elapsed()
            await asyncio.to_thread(self.db.checkpoint, self.work, self.step_id, self.attempt_id, stage, elapsed)
            log.info("harness step ref=%s step=%s attempt=%s stage=%s ms=%d",
                     self.correlation, self.step_id, self.attempt_id, stage, elapsed)

    def _frame(self, kind, payload):
        self.seq += 1
        event = dict(harness=3, seq=self.seq, step_id=self.step_id, attempt_id=self.attempt_id,
                     turn_id=self.work.key.turn, conversation_id=self.work.conversation,
                     type=kind, payload=payload)
        if kind == "desktop_tool_call":
            event["call_id"] = payload["callId"]
            event["call_hash"] = digest(payload)
        raw = encode(event)
        if kind != "done":
            self.checksum.update((raw + "\n").encode("utf-8"))
        return self.seq, raw

    async def push(self, kind, payload):
        async with self.lock:
            if self.closed:
                raise Fenced()
            if kind in ("text", "legacy", "card", "clarification", "report_sheet"):
                self.output = True
                if self.first_ms is None:
                    self.first_ms = self.elapsed()
            frame = self._frame(kind, payload)
            self._pending.append(frame)
            self._size += len(frame[1])
            is_text = kind in ("text", "legacy")
            batch = is_text and self._has_text
            self._has_text |= is_text
            if not batch or len(self._pending) >= 64 or self._size >= 16384:
                await self._flush_locked()
            elif self._timer is None:
                self._timer = asyncio.get_running_loop().call_later(0.025, self._schedule_flush)

    async def receive(self, event):
        kind, p = event.type, event.payload
        if (not isinstance(p, dict) or getattr(event, "conversation_id", None) not in
                (None, "", self.work.conversation)):
            raise Fenced()
        if kind == "trace":
            if p.get("stage") in STAGES:
                # The original per-call label precedes _execute. Project it
                # as progress only, so it won't double count the real calls.
                tracked = (
                    p["stage"] == "tool_call"
                    and isinstance(p.get("tool"), str)
                    and p["tool"] in _OBSERVED_TOOLS
                )
                await self.push("trace", {"stage": "executor" if tracked else p["stage"]})
        elif kind in ("text", "legacy"):
            if not isinstance(p.get("text"), str):
                raise Fenced()
            self.history.append(p["text"])
            await self.push(kind, {"text": p["text"]})
        elif kind == "clarification":
            if not isinstance(p.get("message"), str):
                raise Fenced()
            self.clarification = p["message"]
            await self.push(kind, p)
        elif kind == "card":
            from app.chat_core.table_state import public_card
            card = public_card(p)
            self.card_hashes.append(digest(card))
            await self.push(kind, card)
        elif kind != "meta":
            # Includes error, [DONE], and untrusted model tool proposals.
            raise Fenced()

    async def settle(self, proposal=None):
        if not self.output or self.persist is None or self.context is None or self.context.tenant_blocked:
            raise Fenced()
        await self.step("settle")
        self.closed = True
        ctx = self.context
        # Some legacy branches never collected the visible text. The accepted
        # attempt owns the transcript; keep the server's private card state.
        from app.chat_core.table_state import public_card
        if self.card_hashes != [digest(public_card(c)) for c in ctx.cards_collected]:
            raise Fenced()
        answer = "".join(self.history)
        if not answer.strip():
            answer = self.clarification
        if not answer.strip() and not ctx.cards_collected:
            raise Fenced()
        ctx.assistant_text_parts[:] = [answer]
        pending, claim = [], None
        if proposal is not None:
            payload, policy_hash = proposal
            pending.append(self._frame("desktop_tool_call", payload))
            claim = {"call_id": payload["callId"], "call_hash": digest(payload), "policy": policy_hash}
        proof = self.checksum.hexdigest()
        pending.append(self._frame("done", {"status": "completed", "sha256": proof}))
        expiry = await asyncio.to_thread(self.db.prepare, self.work, pending)
        receipt = Receipt(digest(self.work.key.pk), proof, expiry)
        # No DB lock held across I/O. The owner-guarded RPC verifies expiry
        # and the idempotency key in the transaction that appends history.
        if await asyncio.wait_for(self.persist(receipt), self.db.saving) is not True:
            raise Fenced()
        await asyncio.to_thread(self.db.commit, self.work, pending, claim)
        if self.notify:
            self.notify()

    def telemetry(self, outcome):
        log.info("harness turn ref=%s total_ms=%d first_ms=%s models=%d tools=%d retries=%d writes=%d outcome=%s",
                 self.correlation, self.elapsed(), self.first_ms, self.models, self.tools, self.retries, self.writes, outcome)

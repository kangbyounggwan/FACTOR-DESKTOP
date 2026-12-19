"""FACTOR report-only turn acceptance, replay, cancellation and read claim endpoints."""
from __future__ import annotations

import asyncio
from contextlib import aclosing
from functools import lru_cache
import logging
import os
import sqlite3
import threading
import time
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.auth import Principal, get_stream_principal
from app.chat_core.budget import user_rate_ok
from app.chat_core.surfaces import accept_view_context, resolve_surface
from app.config import get_settings
from app.schemas.chat import ChatRequest
from app.services import get_pipeline
from .journal import Fenced, Journal, Key, Refused, TERMINAL, digest, encode
from .registry import policy, suggest
from .runtime import Run, VALID_DONE, current

log = logging.getLogger(__name__)
router = APIRouter(prefix="/v3/turns")
_workers = {}
_notifications = {}


def _signal(key):
    # Wake all attached readers *after* a durable write. A fresh Event per
    # change avoids a consumer clearing another reader's wake-up signal.
    before = _notifications.get(key)
    if before is not None:
        _notifications[key] = asyncio.Event()
        before.set()


def _release(key, task):
    if _workers.get(key) is task:
        _workers.pop(key)
        last = _notifications.pop(key, None)
        if last:
            last.set()

_cleaners = {}
HEADERS = {"Cache-Control": "no-store", "X-Accel-Buffering": "no", "X-Factor-Harness": "3"}


def mode():
    value = os.getenv("FACTOR_CHAT_HARNESS", "off")
    if value not in ("on", "off", "drain"):
        raise HTTPException(503, "unknown harness mode")
    return value


_opening = threading.Lock()


@lru_cache(maxsize=4)
def _journal(path):
    return Journal(path)


def _open(path):
    # functools.lru_cache intentionally permits concurrent cache misses.
    # Serialize schema creation on cold start, never the inference path.
    with _opening:
        return _journal(path)


async def _io(fn, *args, **kwargs):
    try:
        return await asyncio.to_thread(fn, *args, **kwargs)
    except Refused as e:
        raise HTTPException(e.code, "turn unavailable", headers={"Cache-Control": "no-store"}) from None
    except (OSError, ValueError, sqlite3.Error) as error:
        log.error("harness journal unavailable kind=%s", type(error).__name__)
        raise HTTPException(503, "turn journal unavailable") from None


async def _clean(db):
    try:
        while True:
            await asyncio.sleep(min(60, db.ttl))
            try:
                await asyncio.to_thread(db.collect)
            except (OSError, sqlite3.Error):
                log.error("harness cleanup unavailable")
    finally:
        _cleaners.pop((asyncio.get_running_loop(), db), None)


async def _maintain(path):
    db = await _io(_open, path)
    loop = asyncio.get_running_loop()
    if (loop, db) not in _cleaners:
        _cleaners[loop, db] = loop.create_task(_clean(db))
    return db


async def startup():
    # Age out stale output even before anyone reconnects, including disabled
    # instances with a previously configured journal.
    path = os.getenv("FACTOR_CHAT_JOURNAL")
    active = mode() != "off"
    if active and (not path or not os.getenv("FACTOR_CHAT_DEPLOYMENT", "").strip()):
        raise RuntimeError("FACTOR_CHAT_DEPLOYMENT and FACTOR_CHAT_JOURNAL are required")
    if path and (active or os.path.isfile(path)):
        db = await _maintain(path)
        try:
            while await _io(db.collect) == 256:
                await asyncio.sleep(0)
            if active:
                await _io(db.open_writer)
        except BaseException:
            await shutdown()
            raise


async def shutdown():
    loop = asyncio.get_running_loop()
    journals = {db for running, db in _cleaners if running is loop}
    tasks = [t for t in list(_workers.values()) + list(_cleaners.values())
             if t.get_loop() is asyncio.get_running_loop()]
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
    for db in journals:
        # Cancellation can precede the cleaner's first iteration.
        _cleaners.pop((loop, db), None)
        if not any(other is db for _, other in _cleaners):
            await asyncio.to_thread(db.close_writer)
    if not _cleaners:
        _journal.cache_clear()


async def _identity(principal, turn):
    if principal is None or principal.auth_path != "report_chat_token" or principal.anonymous:
        raise HTTPException(403, "report identity required")
    if mode() == "off":
        raise HTTPException(404, "turn unavailable")
    deployment = os.getenv("FACTOR_CHAT_DEPLOYMENT", "")
    if not deployment.strip() or not os.getenv("FACTOR_CHAT_JOURNAL"):
        raise HTTPException(503, "turn journal unavailable")
    try:
        if str(UUID(str(turn))) != str(turn) or UUID(str(turn)).version != 4:
            raise ValueError()
        owner = [deployment, str(UUID(principal.company_id)), str(UUID(principal.user_id)), "report"]
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(400, "invalid turn") from None
    key = Key(digest(owner), str(turn), principal.role)
    return key, await _maintain(os.environ["FACTOR_CHAT_JOURNAL"])


async def _produce(run, request, pipeline, principal, profile, view_context):
    key = run.work.key
    token = current.set(run)
    try:
        await run.step("admitted")
        await run.push("start", {"version": 3})
        if request.conversation_id:
            if not await pipeline.store.owns_conversation(request.conversation_id, principal.user_id,
                                                         principal.company_id):
                raise Fenced()
        events = pipeline.run(request.message, run.work.conversation, display_message=request.display_message,
                              user_id=principal.user_id, company_id=principal.company_id,
                              page_snapshot=None, view_context=view_context, surface=profile,
                              fresh_report=not request.conversation_id, harness=run,
                              **({"semantic_choice": request.semantic_choice.model_dump(mode="json")}
                                 if request.semantic_choice else {}))
        done = False
        async with aclosing(events):
            async for event in events:
                if done:
                    raise Fenced()
                if event.type == "done":
                    if (not isinstance(event.payload, dict) or event.payload.get("status") not in VALID_DONE
                            or event.conversation_id not in (None, "", run.work.conversation)):
                        raise Fenced()
                    done = True
                else:
                    await run.receive(event)
        if not done:
            raise Fenced()
    finally:
        current.reset(token)
    proposal = None
    if (request.desktop_reads and request.conversation_id is None and not view_context and not request.semantic_choice
            and not request.display_message and not getattr(run.context, "ended_in_clarification", True)
            and not getattr(run.context, "ended_without_data", True)):
        proposal = await asyncio.to_thread(suggest, principal.company_id, key.role, request.message)
    await run.settle(proposal)


async def _watch(run, task):
    # Explicit cancellation on any worker is authoritative. A transport loss
    # only detaches its reader. It never transfers the execution lease.
    while not task.done():
        await asyncio.sleep(0.35)
        state = await asyncio.to_thread(run.db.snapshot, run.work.key, include=False)
        if state.status in TERMINAL and state.status != "completed":
            task.cancel()
            break


async def _worker(db, work, *args):
    run = Run(db, work, lambda: _signal(work.key))
    task = asyncio.create_task(_produce(run, *args))
    watch = asyncio.create_task(_watch(run, task))
    outcome = "incomplete"
    try:
        await asyncio.wait_for(task, db.lease + db.saving)
        outcome = "completed"
    except asyncio.CancelledError:
        outcome = "stopped"
    except Exception as error:
        outcome = type(error).__name__
    finally:
        watch.cancel()
        await asyncio.gather(watch, return_exceptions=True)
        await run.close()
        if outcome != "completed":
            try:
                await asyncio.to_thread(db.reject, work)
            except (OSError, sqlite3.Error):
                log.error("harness settlement unavailable ref=%s", run.correlation)
        run.telemetry(outcome)


async def _events(db, key, first, after, changed):
    yield ": accepted\n\n"
    state, last_beat = first, time.monotonic()
    while True:
        for line in state.events:
            after += 1
            yield "data: " + line + "\n\n"
        if state.status in TERMINAL:
            if state.status != "completed":
                yield "data: " + encode(dict(harness=3, type="error", seq=after+1, step_id=999, attempt_id=1,
                    turn_id=key.turn, conversation_id=state.conversation, payload={"status": state.status})) + "\n\n"
            yield "data: [DONE]\n\n"
            return
        if time.monotonic() - last_beat >= 4:
            yield ": keep-alive\n\n"
            last_beat = time.monotonic()
        if changed is None:
            # A reader attached to a different worker shares SQLite only.
            await asyncio.sleep(0.035 if after < 5 else 0.065)
        elif not changed.is_set():
            try:
                await asyncio.wait_for(changed.wait(), 0.45)
            except asyncio.TimeoutError:
                pass
        changed = _notifications.get(key)
        state = await asyncio.to_thread(db.snapshot, key, after)


async def _stream(db, key, after, replay):
    changed = _notifications.get(key)
    first = await _io(db.snapshot, key, after)
    return StreamingResponse(_events(db, key, first, after, changed), media_type="text/event-stream",
                             headers={**HEADERS, "X-Conversation-Id": first.conversation,
                                      "X-Factor-Replay": "1" if replay else "0"})


@router.post("")
async def accept_http(request: ChatRequest, http_request: Request, pipeline=Depends(get_pipeline),
                      principal: Principal | None = Depends(get_stream_principal)):
    # The negotiated V2 handler already binds its pipeline. Direct internal
    # submissions must enter the same engine exactly once as well.
    engine = getattr(http_request.app.state, "conversation_engine", None)
    if engine is not None:
        pipeline = engine.report(pipeline, principal)
    return await accept(request, pipeline, principal)


async def accept(request: ChatRequest, pipeline, principal: Principal | None):
    key, db = await _identity(principal, request.client_turn_id)
    if (request.harness_version != 3 or request.page_snapshot is not None
            or request.user_id is not None or request.company_id is not None or not request.message.strip()
            or len(request.message) > 4000 or len(request.display_message or "") > 4000):
        raise HTTPException(400, "invalid request")
    try:
        if request.conversation_id is not None and str(UUID(request.conversation_id)) != request.conversation_id:
            raise ValueError()
        fingerprint = digest(request.model_dump(mode="json"))
    except (ValueError, TypeError):
        raise HTTPException(400, "invalid request") from None
    profile = resolve_surface(principal.auth_path, has_page_snapshot=False,
                              client_surface=request.client.surface if request.client else None).profile
    if profile.id != "report":
        raise HTTPException(403, "report identity required")
    view, _ = accept_view_context(profile, request.view_context)
    work = await _io(db.admit, key, fingerprint, request.conversation_id, allow_new=mode() == "on")
    if work.lease:
        if get_settings().fastpath_on(profile.id) and not user_rate_ok(profile.id, principal.user_id):
            await _io(db.reject, work)
            raise HTTPException(429, "rate limited")
        _notifications[key] = asyncio.Event()
        task = asyncio.create_task(_worker(db, work, request, pipeline, principal, profile, view))
        _workers[key] = task
        task.add_done_callback(lambda finished: _release(key, finished))
    return await _stream(db, key, 0, not work.lease)


@router.get("/{turn}/events")
async def resume(turn: str, after: int = Query(0, ge=0), principal: Principal | None = Depends(get_stream_principal)):
    key, db = await _identity(principal, turn)
    return await _stream(db, key, after, True)


@router.get("/{turn}")
async def inspect_turn(turn: str, principal: Principal | None = Depends(get_stream_principal)):
    key, db = await _identity(principal, turn)
    state = await _io(db.snapshot, key)
    return JSONResponse({"turn_id": key.turn, "conversation_id": state.conversation, "status": state.status,
                         "last_seq": state.last, "events": list(state.events) if state.status == "completed" else []},
                        headers=HEADERS)


@router.post("/{turn}/cancel")
async def cancel(turn: str, principal: Principal | None = Depends(get_stream_principal)):
    key, db = await _identity(principal, turn)
    status = await _io(db.cancel, key)
    task = _workers.get(key)
    if status == "cancelled" and task and not task.done():
        task.cancel()
    return JSONResponse({"turn_id": key.turn, "status": status}, headers=HEADERS)


class ReadClaim(BaseModel):
    model_config = ConfigDict(extra="forbid")
    call_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,96}$")
    call_hash: str = Field(pattern=r"^[a-f0-9]{64}$")


async def _claim(turn, request, principal, *, offer):
    key, db = await _identity(principal, turn)
    _, revision = await _io(policy, principal.company_id, key.role)
    if not revision:
        raise HTTPException(403, "tool unavailable")
    await _io(db.claim, key, request.call_id, request.call_hash, revision, offer=offer)
    return JSONResponse({"turn_id": key.turn, "call_id": request.call_id,
                         "offered" if offer else "claimed": True}, headers=HEADERS)


@router.post("/{turn}/offer")
async def offer(turn: str, request: ReadClaim, principal: Principal | None = Depends(get_stream_principal)):
    # Reserve exactly one display of the user approval action. Replaying a
    # sealed answer on another connection must not revive that action.
    return await _claim(turn, request, principal, offer=True)


@router.post("/{turn}/claim")
async def claim(turn: str, request: ReadClaim, principal: Principal | None = Depends(get_stream_principal)):
    return await _claim(turn, request, principal, offer=False)

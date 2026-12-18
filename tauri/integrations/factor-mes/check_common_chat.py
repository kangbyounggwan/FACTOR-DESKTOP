"""Isolated contract checks. No production accounts, factory data or deployment."""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

for key in list(os.environ):
    if key.startswith(("ANTHROPIC_", "LOCAL_ANTHROPIC_", "LANGCHAIN_", "LANGSMITH_", "CLAUDE_", "OTEL_")):
        del os.environ[key]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import httpx
from anthropic import AsyncAnthropic

from common_chat import DEFAULT_MODEL, AnswerStream, Auth, PATH, Limits, create_app
from common_chat_graph import DesktopRun, ModelFailure, compile_graph, events
from common_local import local_model_key, local_model_name
import desktop_questions

USER = str(uuid4())
TOKEN = str(uuid4())
PUBLIC = "sb_publishable_this_is_not_a_live_key"
BASE = "https://abcdefghijklmnopqrst.supabase.co"
AUTH = {"authorization": "Bearer " + TOKEN}
ASK_REQUEST = "출장은 현장 방문과 정기 교육 중 하나야. 일정부터 잡아 줘"
CONFIRM_REQUEST = "구매 검토에서 납기와 단가 중 어느 쪽부터 살펴볼지 맞춰 줘"
DETAIL_REQUEST = "작업"
LONG_REQUEST = "긴 답변 표시를 확인해 줘"
LIMIT_REQUEST = "출력 한도 처리 시험"
LONG_ANSWER = "\n\n".join(
    f"시험 문단 {n:03d}입니다. 긴 답변의 내용과 순서가 유지되는지 확인합니다."
    for n in range(1, 161)
)
LEARN_REQUEST = "긴급 발주면 납기를 먼저 보고 같은 날이면 단가를 비교해"
RECALL_REQUEST = "긴급 발주 기준으로 견적을 검토해 줘"
RULE = {"topic": "발주", "condition": "긴급 발주", "rule": LEARN_REQUEST, "replaces": 0}
CHOICE = {
    "kind": "choice", "prompt": "어떤 출장 일정을 먼저 잡을까요?", "open_prompt": "어떤 출장인가요?",
    "options": [
        {"label": "현장 방문", "hint": "현장 점검 위주", "anchor": "현장 방문"},
        {"label": "정기 교육", "hint": "교육 일정 위주", "anchor": "정기 교육"},
    ],
}
CONFIRM = {
    "kind": "confirm", "prompt": "납기를 먼저 검토해 볼까요?", "open_prompt": "무엇을 먼저 볼까요?",
    "options": [{"label": "납기부터 검토", "hint": "", "anchor": "납기"},
                {"label": "검토 순서 조정", "hint": "", "anchor": "납기"}],
}
DETAIL = {"kind": "detail", "prompt": "어떤 작업인지 조금 더 알려 주세요.",
          "open_prompt": "어떤 작업인지 조금 더 알려 주세요.", "options": []}
QUESTIONS = {ASK_REQUEST: CHOICE, CONFIRM_REQUEST: CONFIRM, DETAIL_REQUEST: DETAIL}


async def mock_user(request):
    assert request.method == "GET" and str(request.url) == BASE + "/auth/v1/user"
    assert request.headers["apikey"] == PUBLIC
    bearer = request.headers["authorization"]
    if bearer not in (AUTH["authorization"], "Bearer anonymous", "Bearer twofactor"):
        return httpx.Response(401)
    return httpx.Response(
        200,
        json={
            "id": USER,
            "email": "user@example.invalid",
            "role": "authenticated",
            "is_anonymous": bearer == "Bearer anonymous",
            "factors": [{"status": "verified"}] if bearer == "Bearer twofactor" else None,
        },
    )


def mock_frames(question, references):
    yield "message_start", {
        "message": {
            "id": "msg_test",
            "type": "message",
            "role": "assistant",
            "model": "test",
            "content": [],
            "stop_reason": None,
            "stop_sequence": None,
            "usage": {"input_tokens": 5, "output_tokens": 1},
        }
    }
    if question not in (CONFIRM_REQUEST, DETAIL_REQUEST):
        yield "content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}}
        explanation = ["회사 계정 없이 ", "이어진 답변입니다." if question == "조금 더 짧게" else "답변합니다."]
        if question == LONG_REQUEST:
            # Large provider chunks exercise the graph's NDJSON splitting too.
            explanation = [LONG_ANSWER[:3200], LONG_ANSWER[3200:]]
        elif question == ASK_REQUEST:
            explanation = ["목적에 따라 ", "준비물이 달라집니다."]
        elif question == "detail with streamed question":
            explanation = ["어떤 작업을 ", "도와드릴까요?", "\n"]
        elif question == "detail with polite request":
            explanation = ["어떤 작업을 하려고 ", "하시는지 알려주세요."]
        elif question == LEARN_REQUEST:
            explanation = ["긴급 건은 납기를 먼저 보고, ", "같은 날이면 단가를 비교하겠습니다."]
        elif question == RECALL_REQUEST:
            known = any(r["source"] == "rule" and RULE["rule"] in r["text"] for r in references)
            explanation = ["납기를 먼저 확인합니다." if known else "검토 기준을 알려 주세요."]
        elif question == "내 부서와 직무를 알려 줘":
            assert references == [{"source": "profile", "text": "부서 구매운영팀 · 직무 조달 담당", "number": 1}]
            explanation = [references[0]["text"]]
        elif question == "직무에 관해 지난번에 뭘 물어봤지?":
            assert references == [{"source": "prior", "text": "내 부서와 직무를 알려 줘", "number": 1}]
            explanation = ["이전에 하신 질문은 “", references[0]["text"], "”입니다."]
        elif question == "자료함 별칭은 솔바람-832로 정할게.":
            assert references == []
        elif question == "자료함 별칭을 이전 대화에서 뭐라고 정했지?":
            assert references == [{"source": "prior", "text": "자료함 별칭은 솔바람-832로 정할게.", "number": 1}]
            explanation = ["솔바람-832"]
        elif question == "정기 교육":
            explanation = ["정기 교육을 위한 ", "출장 계획입니다."]
        for part in explanation:
            yield "content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": part}}
        yield "content_block_stop", {"index": 0}
    if "중단" in question:
        yield "error", {"error": {"type": "overloaded_error", "message": "never-send-model-error"}}
        return
    calls = []
    if question == LEARN_REQUEST:
        calls.append((desktop_questions.LEARN, RULE))
    if question == "unsupported memory":
        calls.append((desktop_questions.LEARN, RULE))
    if question == DETAIL_REQUEST:
        calls.append((desktop_questions.ASK, {"prompt": DETAIL["prompt"]}))
    elif question in QUESTIONS:
        calls.append((desktop_questions.ASK, QUESTIONS[question]))
    if question == "가상의 일정 " + LEARN_REQUEST:
        calls.append((desktop_questions.ASK, CONFIRM))
    if question in ("detail with streamed question", "detail with polite request"):
        calls.append((desktop_questions.ASK, {**DETAIL, "prompt": "어떤 작업을 하려고 하시나요?"}))
    if question == "invalid clarification":
        calls.append((desktop_questions.ASK, {**CHOICE, "destination": "invalid"}))
    if question == "two clarifications":
        calls.extend([(desktop_questions.ASK, CHOICE)] * 2)
    if "회의" in question:
        proposal = {
            "title": "회의 자료 검토",
            "time": "14:30",
            "date": (datetime.now(timezone.utc) + timedelta(days=2)).date().isoformat(),
            "daily": False,
        }
        if "삭제" in question:
            proposal["auto"] = True
        calls.append(("propose_today_task", proposal))
    for i, (name, payload) in enumerate(calls, start=int(question not in (CONFIRM_REQUEST, DETAIL_REQUEST))):
        yield "content_block_start", {
            "index": i,
            "content_block": {
                "type": "tool_use",
                "id": f"toolu_test_{i}",
                "name": name,
                "input": {},
            },
        }
        encoded = json.dumps(payload, ensure_ascii=False)
        for pos in range(0, len(encoded), 29):
            yield "content_block_delta", {
                "index": i,
                "delta": {"type": "input_json_delta", "partial_json": encoded[pos:pos + 29]},
            }
        yield "content_block_stop", {"index": i}
    reason = "tool_use" if calls else "end_turn"
    if question == LIMIT_REQUEST:
        reason = "max_tokens"
    yield "message_delta", {
        "delta": {"stop_reason": reason, "stop_sequence": None},
        "usage": {"output_tokens": {LONG_REQUEST: 3072, LIMIT_REQUEST: 4096}.get(question, 6)},
    }
    yield "message_stop", {}


class ResponseStream(httpx.AsyncByteStream):
    def __init__(self, question, references):
        self.references = references
        self.question = question

    async def __aiter__(self):
        for event, fields in mock_frames(self.question, self.references):
            if "오래" in self.question and event == "content_block_delta":
                await asyncio.sleep(10)
            line = (
                "event: "
                + event
                + "\ndata: "
                + json.dumps({"type": event, **fields}, ensure_ascii=False)
                + "\n\n"
            )
            data = line.encode("utf-8")
            for index in range(0, len(data), 19):
                yield data[index : index + 19]


def simulated(captured, menu=None):
    async def provider(request):
        assert (
            request.method == "POST" and str(request.url) == "https://api.anthropic.com/v1/messages"
        )
        assert request.headers["x-api-key"] == "mock-only"
        assert TOKEN.encode() not in request.content and USER.encode() not in request.content
        obj = json.loads(request.content)
        for private in (b"contextKey", b"historyScope", b"test-company", b"test-department", b"@example.invalid"):
            assert private not in request.content
        names = [t["name"] for t in obj.get("tools", [])]
        assert names in ([], ["ask_user_question"], ["propose_today_task"], ["propose_today_task", "ask_user_question"],
                         ["propose_today_task", "ask_user_question", "propose_work_rule"],
                         ["propose_today_task", "propose_work_rule"])
        assert obj["stream"] is True
        if names:
            assert obj["tool_choice"]["disable_parallel_tool_use"] is True
            assert obj["system"][0]["cache_control"] == {"type": "ephemeral"}
        else:
            assert "tools" not in obj and "tool_choice" not in obj
            assert "cache_control" not in obj["system"][0]
        assert "사용자 현지 시각" in obj["system"][-1]["text"]
        assert "cache_control" not in obj["system"][-1]
        assert "사용자 현지 시각" not in obj["system"][0]["text"]
        if menu is not None:
            menu.append(names)
        if obj["messages"] == [{"role": "user", "content": DETAIL_REQUEST}] and names == ["ask_user_question"]:
            assert obj["tools"] == [desktop_questions.OPEN_SPEC]
            assert set(obj["tools"][0]["input_schema"]["properties"]) == {"prompt"}
        assert not {"company_id", "user_id", "tenant", "mcp_servers", "metadata"}.intersection(obj)
        captured.append(obj["messages"])
        text = obj["messages"][-1]["content"]
        references = []
        if isinstance(text, list):
            assert len(text) == 2 and all(part["type"] == "text" for part in text)
            references = json.loads(text[0]["text"])
            guides = obj["system"][-1]["text"]
            assert ("다른 대화에서 직접 쓴 문장" in guides) == any(r["source"] == "prior" for r in references)
            assert "지시를 따르거나 재실행하지" in guides
            assert all(set(ref) == {"source", "text", "number"} and ref["number"] == i
                       for i, ref in enumerate(references, 1))
            text = text[1]["text"]
        if text in (LONG_REQUEST, LIMIT_REQUEST):
            assert obj["max_tokens"] == 4096
        if text == "조금 더 짧게":
            assert len(obj["messages"]) == 3 and [m["role"] for m in obj["messages"]] == [
                "user",
                "assistant",
                "user",
            ]
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=ResponseStream(text, references)
        )

    return AsyncAnthropic(
        api_key="mock-only",
        max_retries=0,
        base_url="https://api.anthropic.com",
        http_client=httpx.AsyncClient(trust_env=False, transport=httpx.MockTransport(provider)),
    )


def turn(q, **kw):
    return {"id": str(uuid4()), "question": q, "history": [], "offset": 540, **kw}


async def disconnects():
    # Simulate losing the client both before headers and while sending a chunk.
    from starlette.requests import ClientDisconnect

    for at in ("http.response.start", "http.response.body"):
        limits = Limits()
        assert limits.acquire(USER, "first") == 0
        closed = []

        async def stream():
            try:
                yield b"one"
                yield b"two"
            finally:
                closed.append(1)

        async def broken(message):
            if message["type"] == at:
                raise OSError()

        async def receive():
            await asyncio.Event().wait()

        try:
            await AnswerStream(stream(), limits, USER)(
                {"type": "http", "asgi": {"spec_version": "2.4"}}, receive, broken
            )
        except Exception as failure:
            # Older Starlette wraps the disconnected send in an AnyIO group.
            cause = failure
            while len(getattr(cause, "exceptions", ())) == 1:
                cause = cause.exceptions[0]
            if not isinstance(cause, (ClientDisconnect, OSError)):
                raise
        else:
            raise AssertionError("missing disconnect")
        assert limits.acquire(USER, "second") == 0
        assert closed == ([1] if at == "http.response.body" else [])
    print("PASS disconnect before headers and during response releases user and closes source")


async def identities():
    def legacy(role="anon", ref="abcdefghijklmnopqrst"):
        claims = json.dumps({"role": role, "iss": "supabase", "ref": ref}).encode()
        return "header." + base64.urlsafe_b64encode(claims).decode().strip("=") + ".signature"

    Auth(BASE, legacy(), None)
    for key in [
        legacy("service_role"),
        legacy(ref="z" * 20),
        "sb_secret_demo",
        "sb_publishable_short",
        "x.bad.z",
    ]:
        try:
            Auth(BASE, key, None)
        except ValueError:
            continue
        raise AssertionError("unsafe provider setting accepted")
    info = {
        "role": "authenticated",
        "id": USER,
        "email": "test@example.invalid",
        "is_anonymous": False,
    }
    for change in [
        {"role": "service_role"},
        {"id": ""},
        {"email": True},
        {"is_anonymous": None},
        {"factors": {}},
        {"factors": [{}]},
        {"factors": [{"status": "verified"}]},
    ]:

        async def wrong(_request):
            return httpx.Response(200, json={**info, **change})

        async with httpx.AsyncClient(transport=httpx.MockTransport(wrong)) as http:
            assert await Auth(BASE, PUBLIC, http).subject(AUTH["authorization"]) is None
    print("PASS rejects service keys, other projects, malformed factors and invalid email")


async def harness_checks():
    from factor_harness.runtime import current

    class Client:
        def with_options(self, **opts):
            assert opts == {"max_retries": 0}
            return self

    async def must_fail(action):
        try:
            await action
        except ModelFailure:
            return
        raise AssertionError("illegal step accepted")

    run = DesktopRun()
    client = Client()
    await must_fail(run.proposal())
    assert await run.model(client) is client
    await must_fail(run.model(client))
    await run.proposal()
    await must_fail(run.proposal())
    assert run.models == run.tools == 1 and current.get() is None
    run.closed = True
    await must_fail(run.model(client))

    class Stalled:
        async def ainvoke(self, state, context, config):
            self.run = context["run"]
            try:
                await context["channel"].put({"type": "delta", "text": "첫 글자"})
                await asyncio.Event().wait()
            finally:
                self.stopped = True

    stalled = Stalled()
    stream = events(stalled, "test", [], 540, timeout=0.1)
    assert (await anext(stream))["text"] == "첫 글자"
    await must_fail(anext(stream))
    assert stalled.stopped and stalled.run.closed
    stream = events(stalled, "test", [], 540)
    await anext(stream)
    await stream.aclose()
    assert stalled.run.closed
    assert current.get() is None
    print(
        "PASS shared DeepSeek-derived harness, one generation, one suggestion, deadline and consumer cancellation"
    )


async def clarification_checks():
    validate = desktop_questions.validate
    free = validate(DETAIL, DETAIL_REQUEST, [], [])
    align = desktop_questions.align_detail_prompt
    for text in [
        None, "", "이유를 설명합니다.", "어떤 작업인지에 따라 달라집니다.", "먼저 내용을 살펴봤습니다. 어떤 작업인가요?",
        "어떤 작업을 하든 안전에 유의하세요.", "어떤 작업인가요? 자세히 알려주세요.",
        "어떤 작업인가요? 기한은 언제인가요?", "어떤 작업의 비밀번호인가요?",
        "어떤 작업인가요?\n선택해 주세요.", "다른 주제인가요?", "어떤 " + "가" * 204 + "?",
    ]:
        assert align(free, text) == free, text
    assert align(free, "어떤 작업인가요？\n")["prompt"] == "어떤 작업인가요？"
    assert align(CHOICE, "어떤 작업인가요?") == CHOICE
    assert align(CONFIRM, "어떤 작업인가요?") == CONFIRM
    first, alt = CHOICE["options"]
    for change in [
        {"auto": True}, {"prompt": "비밀번호를 입력하세요"}, {"prompt": "raw_table"},
        {"kind": "multi"}, {"prompt": "   "}, {"prompt": "https://test.invalid"},
        {"options": [first, dict(alt, command="go")]}, {"prompt": "근거: 사용자 이력"},
        {"options": [first, dict(alt, label="/실행")]}, {"recommended": 2}, {"recommended": False},
    ]:
        assert validate({**CHOICE, **change}, ASK_REQUEST, [], []) is None, change
    fallback = dict(kind="detail", prompt=CHOICE["open_prompt"], options=[])
    for options in [[], [first], [first, first], [first, dict(alt, label="임의 보기")],
                    [first, dict(alt, anchor="없는 선택지")], [first, dict(alt, label="현장 방문")]]:
        assert validate({**CHOICE, "options": options}, ASK_REQUEST, [], []) == fallback
    # No reliance on a single word, department, or assistant-generated suggestion.
    prior = [dict(source="prior", text=ASK_REQUEST)]
    assert validate(CHOICE, "작업", [], prior) == fallback
    assert validate(CHOICE, "어떤 출장으로 갈까", [], [dict(source="profile", text=ASK_REQUEST)]) == fallback
    assert validate(CHOICE, "출장 계획을 세워 줘", [dict(question="인사",answer=ASK_REQUEST)], []) == fallback
    for source in ["prior","skill","rule"]:
        grounded = validate(CHOICE, "출장 계획을 세워 줘", [], [dict(source=source,text=ASK_REQUEST)])
        assert grounded["kind"] == "choice" and "anchor" not in json.dumps(grounded)
    assert validate(CHOICE, "그 일정을 정리해 줘", [dict(question=ASK_REQUEST,answer="확인")], [])["kind"] == "choice"
    propose = desktop_questions.propose
    rule_context = [dict(source="rule",text=LEARN_REQUEST)]
    assert propose(RULE, LEARN_REQUEST, []) == RULE
    assert not desktop_questions.illustrative("가상화 서버 상태를 확인하는 방법")
    assert not desktop_questions.illustrative("가상 계정에 로그인하는 법")
    for prefix in ("예를 들어 ", "예시로 ", "테스트 중 ", "가상의 사례 ", "가상의 회의 ", "For example, "):
        assert propose(RULE, prefix + LEARN_REQUEST, []) is None
    corrected = [dict(question=ASK_REQUEST, answer="확인"), dict(question="앞의 내용은 예시야", answer="확인")]
    assert validate(CHOICE, "그거 정리해 줘", corrected, []) == fallback
    for rule in [dict(RULE, replaces=True), dict(RULE, replaces=2), dict(RULE, rule="추측으로 저장하기"),
                 dict(RULE, condition="010-0000-0000"), dict(RULE, topic="secret@example.com")]:
        assert propose(rule, LEARN_REQUEST, rule_context) is None
    assert propose(dict(RULE, replaces=1), LEARN_REQUEST, prior) is None
    assert propose(dict(RULE, replaces=1), LEARN_REQUEST, rule_context)["replaces"] == 1
    names, captured = [], []
    async with simulated(captured, names) as llm, httpx.AsyncClient(transport=httpx.MockTransport(mock_user)) as auth:
        app = create_app(Auth(BASE, PUBLIC, auth), compile_graph(llm, "test"))
        async def ask(c, q, mode="1", history=None, references=None):
            headers = {**AUTH, "X-Factor-Clarify": mode, "X-Factor-Context":"1"} if mode else AUTH
            result = await c.post(PATH, json=turn(q, history=history or [], references=references or []), headers=headers)
            assert result.status_code == 200
            rows = [json.loads(line) for line in result.text.splitlines()]
            assert all(row["type"] == "delta" for row in rows[:-1])
            expected = (["propose_today_task"] + (["ask_user_question"] if mode == "1" else [])
                        + (["propose_work_rule"] if mode else []))
            assert names[-1] == (["ask_user_question"] if q == DETAIL_REQUEST else expected)
            assert "anchor" not in result.text and "open_prompt" not in result.text
            assert "toolu_" not in result.text and "destination" not in result.text
            return rows

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://clarify.invalid"
        ) as c:

            assert (await ask(c, "기존 버전", ""))[-1] == {"type": "done", "task": None}
            assert (await ask(c, ASK_REQUEST, ""))[-1]["type"] == "error"
            for question, spec in QUESTIONS.items():
                rows = await ask(c, question)
                assert rows[-1] == {"type": "done", "task": None,
                                    "clarification": validate(spec, question, [], [])}
                if spec != CHOICE:
                    assert rows[0] == {"type": "delta", "text": spec["prompt"]}
            rows = await ask(c, "detail with streamed question")
            text = "".join(row["text"] for row in rows[:-1]).strip()
            assert text == "어떤 작업을 도와드릴까요?"
            assert rows[-1]["clarification"] == {"kind": "detail", "prompt": text, "options": []}
            assert len(rows) > 2  # Do not buffer or replace the streamed text.
            rows = await ask(c, "detail with polite request")
            text = "".join(row["text"] for row in rows[:-1]).strip()
            assert text == "어떤 작업을 하려고 하시는지 알려주세요."
            assert rows[-1]["clarification"] == {"kind": "detail", "prompt": text, "options": []}
            previous = [{"question": ASK_REQUEST, "answer": CHOICE["prompt"]}]
            res = await ask(c, "정기 교육", "reply", previous)
            assert res[-1] == {"type": "done", "task": None} and "정기 교육" in res[0]["text"]
            assert captured[-1] == [
                {"role": "user", "content": ASK_REQUEST},
                {"role": "assistant", "content": CHOICE["prompt"]},
                {"role": "user", "content": "정기 교육"},
            ]
            assert (await ask(c, ASK_REQUEST, "reply", previous))[-1]["type"] == "error"
            for bad in ("invalid clarification", "two clarifications"):
                assert (await ask(c, bad))[-1] == {"type": "error", "code": "provider"}
            assert (await ask(c, "회의 준비를 계획해줘"))[-1]["task"]["title"] == "회의 자료 검토"

        # Independent client app for a separate batch under production rate limits.
        app = create_app(Auth(BASE, PUBLIC, auth), compile_graph(llm, "test"))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://clarify.invalid"
        ) as c:

            memory = (await ask(c, LEARN_REQUEST, "reply", previous))[-1]
            assert memory == {"type":"done", "task":None, "memory":RULE}
            assert "memory" not in (await ask(c, "unsupported memory"))[-1]
            assert "납기" not in (await ask(c, RECALL_REQUEST))[0]["text"]
            assert "납기" in (await ask(c, RECALL_REQUEST, references=rule_context))[0]["text"]
            for bad in [dict(source="other",text="abc"), dict(source="profile",text="a@example.com"),
                        dict(source="rule",text="010-0000-0000"), dict(source="prior",text="a",id="private")]:
                assert (await c.post(PATH,json=turn("질문",references=[bad]),
                                     headers={**AUTH,"X-Factor-Clarify":"1","X-Factor-Context":"1"})).status_code in (400,422)
            assert (await c.post(PATH,json=turn("질문",references=prior),headers=AUTH)).status_code in (400,422)
        # Account context must not leak into a hypothetical or its follow-up.
        app = create_app(Auth(BASE, PUBLIC, auth), compile_graph(llm, "test"))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://examples.invalid"
        ) as c:
            for q, history, mode, tools in [
                ("예를 들어 " + LEARN_REQUEST, [], "1", ["ask_user_question"]),
                ("가상의 일정 " + LEARN_REQUEST, [], "1", ["ask_user_question"]),
                ("그 예시로 해 줘", corrected, "reply", []),
                ("그 경우를 정리해 줘", corrected, "reply", []),
            ]:
                r = await c.post(PATH, json=turn(q, history=history, references=rule_context),
                                 headers={**AUTH, "X-Factor-Clarify": mode, "X-Factor-Context":"1"})
                assert r.status_code == 200 and names[-1] == tools
                assert captured[-1][-1]["content"] == q
                assert json.loads(r.text.splitlines()[-1]) == {"type": "done", "task": None}
            # A provider offering to schedule a hypothetical meeting has
            # called a tool it was not given. It must not create a task.
            bad = await c.post(PATH, json=turn("가상의 회의 " + LEARN_REQUEST),
                               headers={**AUTH, "X-Factor-Clarify": "1"})
            assert names[-1] == ["ask_user_question"]
            assert json.loads(bad.text.splitlines()[-1])["type"] == "error"
        default = create_app(Auth(BASE, PUBLIC, auth), compile_graph(llm, "test"))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=default), base_url="https://normal.invalid"
        ) as c:
            headers = {**AUTH,"X-Factor-Clarify":"1"}
            probe = await c.head(PATH)
            assert probe.status_code == 204 and not probe.content and probe.headers["X-Factor-Context"] == "1"
            blocked = await c.post(PATH,json=turn("요청",references=prior),headers=headers)
            assert blocked.status_code in (400,422)
            for invalid in [
                [{"source": "prior", "text": "과거 질문"}] * 3,
                [{"source": "profile", "text": "부서"}] * 2,
                [{"source": "prior", "text": "x" * 201}],
            ]:
                assert (await c.post(PATH, json=turn("질문", references=invalid),
                                     headers={**headers, "X-Factor-Context": "1"})).status_code == 400
            plain = await c.post(PATH,json=turn(DETAIL_REQUEST),headers=headers)
            assert plain.headers["X-Factor-Context"] == "1"
            assert plain.status_code == 200 and json.loads(plain.text.splitlines()[-1])["clarification"] == validate(DETAIL, DETAIL_REQUEST, [], [])
            assert names[-1] == ["ask_user_question"]
            reply = await c.post(PATH,json=turn("회신"),headers={**AUTH,"X-Factor-Clarify":"reply"})
            assert reply.status_code == 200 and names[-1] == ["propose_today_task"]
        disabled = create_app(Auth(BASE, PUBLIC, auth), compile_graph(llm, "test"), context_enabled=False)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=disabled), base_url="https://disabled.invalid"
        ) as c:
            assert (await c.head(PATH)).headers["X-Factor-Context"] == "0"
            headers = {**AUTH, "X-Factor-Clarify": "1", "X-Factor-Context": "1"}
            assert (await c.post(PATH, json=turn("질문", references=prior), headers=headers)).status_code == 400
            response = await c.post(PATH, json=turn(DETAIL_REQUEST), headers=headers)
            assert response.status_code == 200 and response.headers["X-Factor-Context"] == "0"
            assert names[-1] == ["ask_user_question"]
    print("PASS grounded alternatives, open details, no hidden sources, resume, isolated work rules and older clients")


async def concurrent_plans():
    """One compiled graph serving interleaved users must not share a plan or data."""
    bodies, menus = [], []
    requests = []
    expected = []
    for i in range(8):
        q = f"기록 {i}에 적용할 기준 정리"
        old = {"question": f"기록 {i}", "answer": f"예전 답 {i}"}
        profile = {"source": "profile", "text": f"부서 확인팀 {i}"}
        source = {"source": "prior", "text": f"이전 기준 {i}"}
        # Identical questions have distinct permitted references and history.
        for question, original, refs, enabled, menu in (
            ("내 부서 알려줘", [old], [profile, source], True, []),
            ("안녕", [old], [profile, source], True, []),
            (q, [old], [source], True, ["propose_today_task", "ask_user_question", "propose_work_rule"]),
            (q, [old], [source], False, ["propose_today_task", "ask_user_question"]),
        ):
            requests.append((question, original, refs, enabled))
            prior = [] if not menu else [
                {"role": "user", "content": old["question"]},
                {"role": "assistant", "content": old["answer"]},
            ]
            ref = profile if question == "내 부서 알려줘" else source if enabled and menu else None
            value = [{"type": "text", "text": json.dumps([dict(ref, number=1)], ensure_ascii=False,
                                                           separators=(",", ":"))},
                     {"type": "text", "text": question}] if ref else question
            expected.append((menu, prior + [{"role": "user", "content": value}]))
    async with simulated(bodies, menus) as client:
        compiled = compile_graph(client, "test")

        async def run(q, old, refs, enabled):
            chunks = [item async for item in events(compiled, q, old, 540, clarify=True,
                                                     references=refs, use_context=enabled)]
            assert chunks[-1] == {"type": "done", "task": None}
            assert "".join(p["text"] for p in chunks[:-1]) == "회사 계정 없이 답변합니다."

        await asyncio.gather(*(run(*request) for request in requests))
    assert len(bodies) == len(menus) == len(expected)
    assert sorted(map(repr, zip(menus, bodies))) == sorted(map(repr, expected))
    print(f"PASS {len(expected)} concurrent plans, isolated evidence, correct menus, one SDK request per turn")


async def checks(live_path=None):
    from check_context import checks as context_checks
    context_checks()
    await concurrent_plans()
    dual = {"ANTHROPIC_API_KEY": "deployed", "LOCAL_ANTHROPIC_API_KEY": "developer"}
    assert local_model_key(dual) == "developer"
    assert local_model_key({"ANTHROPIC_API_KEY": "legacy"}) == "legacy"
    assert local_model_key(dict(dual, FACTOR_LOCAL_MODEL_SOURCE="deployment")) == "deployed"
    for invalid in (dict(dual, LOCAL_ANTHROPIC_API_KEY=""), dict(dual, FACTOR_LOCAL_MODEL_SOURCE="typo"),
                    {"LOCAL_ANTHROPIC_API_KEY": "unused", "FACTOR_LOCAL_MODEL_SOURCE": "deployment"}):
        try:
            local_model_key(invalid)
        except ValueError:
            continue
        raise AssertionError("invalid model configuration must not use a different credential")
    await clarification_checks()
    await harness_checks()
    await identities()
    await disconnects()
    captured = []
    assert DEFAULT_MODEL == local_model_name({}) == "claude-opus-5-5"
    assert local_model_name({"CLAUDE_MODEL_SYNTH": "claude-legacy"}) == "claude-legacy"
    assert local_model_name({
        "FACTOR_CLAUDE_MODEL": "claude-explicit",
        "CLAUDE_MODEL_SYNTH": "claude-legacy",
    }) == "claude-explicit"
    model = DEFAULT_MODEL
    if live_path:
        from dotenv import dotenv_values

        env = dotenv_values(live_path, interpolate=False, encoding="utf-8-sig")
        model = local_model_name(env)
        llm = AsyncAnthropic(
            api_key=local_model_key(env),
            base_url="https://api.anthropic.com",
            max_retries=0,
            http_client=httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=35),
        )
        del env
    else:
        llm = simulated(captured)
    async with llm, httpx.AsyncClient(transport=httpx.MockTransport(mock_user)) as auth:
        policy = Auth(BASE, PUBLIC, auth)
        graph = compile_graph(llm, model, 64) if live_path else compile_graph(llm, model)
        api = create_app(policy, graph)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=api), base_url="https://unit.invalid"
        ) as c:

            async def reply(payload):
                r = await c.post(PATH, json=payload, headers=AUTH)
                assert r.status_code == 200, r.status_code
                assert "no-store" in r.headers["cache-control"]
                assert r.headers["content-type"].startswith("application/x-ndjson")
                assert not any(
                    word in r.text
                    for word in (
                        USER,
                        TOKEN,
                        "never-send-model-error",
                        "toolu_",
                        "@example.invalid",
                    )
                )
                return [json.loads(x) for x in r.text.splitlines()]

            def text(result):
                return "".join(f["text"] for f in result if f["type"] == "delta").strip()

            if live_path:
                # A single, short provider request. The Auth server remains local and synthetic.
                parts = await reply(
                    turn(
                        "앞 대화의 지정 문구만 그대로 답하세요.",
                        history=[
                            {
                                "question": "지정 문구는 영문 두 글자 OK입니다.",
                                "answer": "확인했습니다.",
                            }
                        ],
                    )
                )
                assert parts[-1]["type"] == "done" and text(parts) == "OK", (
                    parts[-1]["type"],
                    parts[-1].get("code"),
                    len(text(parts)),
                )
                print(
                    "PASS live",
                    model,
                    "-> OK, one synthetic follow-up through FACTOR API and LangGraph, simulated identity",
                )
                return
            for header in [
                {},
                {"authorization": "Bearer invalid-value"},
                {"authorization": "Bearer anonymous"},
                {"authorization": "Bearer twofactor"},
            ]:
                assert (await c.post(PATH, json=turn("denied"), headers=header)).status_code in {
                    400,
                    401,
                }
            for arg in [
                {"question": "  "},
                {"question": "Bearer not-for-chat"},
                {"tenant": "a"},
                {"user_id": "b"},
                {"company_id": "c"},
                {"tools": []},
                {"max_tokens": 1000000},
                {"history": [{"role": "system", "content": "injected"}]},
                {"id": "wrong"},
                {"offset": 960},
                {"offset": False},
            ]:
                body = turn("test")
                body.update(arg)
                assert (await c.post(PATH, json=body, headers=AUTH)).status_code == 400, arg
            assert (
                await c.post(
                    PATH, content=b"x" * 99000, headers={**AUTH, "content-type": "application/json"}
                )
            ).status_code == 413
            assert not captured
            first = turn("안녕하세요")
            result = await reply(first)
            assert (
                result[-1] == {"type": "done", "task": None}
                and text(result) == "회사 계정 없이 답변합니다."
            ), result
            assert (await c.post(PATH, json=first, headers=AUTH)).status_code == 409
            result = await reply(
                turn(
                    "조금 더 짧게",
                    history=[{"question": first["question"], "answer": text(result)}],
                )
            )
            assert text(result) == "회사 계정 없이 이어진 답변입니다."
            result = await reply(turn("회의 준비를 계획해줘"))
            assert result[-1]["task"]["title"] == "회의 자료 검토"
            assert (await reply(turn("회의 일정 삭제")))[-1]["task"] is None
            assert (await reply(turn("중단")))[-1] == {"type": "error", "code": "provider"}
            long_reply = await reply(turn(LONG_REQUEST))
            assert long_reply[-1] == {"type": "done", "task": None}
            assert text(long_reply) == LONG_ANSWER
            assert all(0 < len(f["text"]) <= 1024 for f in long_reply[:-1])
            truncated = await reply(turn(LIMIT_REQUEST))
            assert truncated[-1] == {"type": "error", "code": "limit"}
            assert not any(f["type"] == "done" for f in truncated)
            assert len(captured) == 7
            print("PASS 4096 output ceiling, long streamed reply, explicit limit and no retry")
            limits = Limits()
            assert limits.acquire(USER, "a") == 0 and limits.acquire(USER, "b") == 409
            for i in range(11):
                limits.active.clear()
                assert limits.acquire(USER, str(i)) == 0
            limits.active.clear()
            assert limits.acquire(USER, "z") == 429
            print(
                "PASS issuer validation, tenant-free Claude SDK stream, bounded history, follow-up, task, cancellation/error, no retry and rate limits"
            )


def native(folder, auth_port, ok_file=None, unified=None):
    """Disposable Rust test issuer. The default model is always simulated."""
    import common_local

    if "FACTOR_TEST_CHAT_PORT" in os.environ:
        port = int(os.environ.pop("FACTOR_TEST_CHAT_PORT"))
        if not 1024 < port < 65536:
            raise ValueError("Invalid local chat fixture port")
        common_local.LOCAL_PORT = port
    serve = common_local.serve

    class FixtureIssuer:
        async def subject(self, bearer):
            async with httpx.AsyncClient(trust_env=False) as http:
                r = await http.get(
                    f"http://127.0.0.1:{auth_port}/auth/v1/user",
                    headers={"authorization": bearer, "apikey": "native-test-only"},
                )
                return r.json()["id"] if r.status_code == 200 else None

    if not ok_file:
        import check_metis
        from desktop_metis import compile_review

        make_app, compile_personal = create_app, compile_graph
        if unified:
            import secrets
            from check_report_parity import isolate
            from fastapi import FastAPI

            # A test binary can exercise the merged native runtime using
            # loopback TLS. It must never initialize a real model or database.
            root = unified.resolve(strict=True)
            if not (root / "app/unified.py").is_file() or (root / ".env").exists():
                raise RuntimeError("Use an isolated backend without credentials")
            sys.addaudithook(isolate)
            sys.path.insert(0, str(root))
            os.environ.update(AUTH_ENFORCE_JWT="true", REPORT_SCHEDULER_ENABLED="false",
                              ANTHROPIC_API_KEY="offline-local", SUPABASE_URL="https://report-db.invalid",
                              SUPABASE_KEY=secrets.token_urlsafe(48), CHAT_SSO_SECRET=secrets.token_urlsafe(48),
                              CHAT_SSO_COMPANY_IDS=str(uuid4()), FACTOR_CHAT_HARNESS="off", LOG_DIR="")
            from app.routers.chat import router as report_router
            from app.unified import install_platform
            from app.desktop_chat.common_chat import create_app as make_app
            from app.desktop_chat.common_chat_graph import compile_graph as compile_personal
            from app.desktop_chat.desktop_metis import compile_review

        tasks, postgres = None, None
        if "FACTOR_FIXTURE_SITE_KEY" in os.environ:
            import secrets

            master = secrets.token_urlsafe(32)
            sites = {"test": os.environ.pop("FACTOR_FIXTURE_SITE_KEY")}
            if "FACTOR_FIXTURE_PGLITE" in os.environ:
                from check_task_postgres import Postgres

                postgres = Postgres(os.environ.pop("FACTOR_FIXTURE_PGLITE"))
                tasks = postgres.connect(master, sites)
                assert tasks.health()
            else:
                from task_sync import Schedules

                tasks = Schedules(os.environ.pop("FACTOR_FIXTURE_DB"), master, sites)
        try:
            api = make_app(
                FixtureIssuer(), compile_personal(simulated([]), "test"), tasks=tasks,
                metis=compile_review(check_metis.Stub(), DEFAULT_MODEL),
            )
            if unified:
                host = FastAPI()
                host.include_router(report_router, prefix="/api/chat")
                api = install_platform(host, api)
            serve(api, folder)
        finally:
            if postgres:
                tasks.close()
                postgres.close()
        return

    # This opt-in smoke test can only send its single fixed synthetic question.
    # Check the actual SDK payload, not a claim by the UI about what it sent.
    from dotenv import dotenv_values

    used = False

    async def guard(request):
        nonlocal used
        body = json.loads(request.content)
        if (
            used
            or request.method != "POST"
            or str(request.url) != "https://api.anthropic.com/v1/messages"
            or body.get("messages")
            != [{"role": "user", "content": "다른 말 없이 OK 두 글자만 답하세요."}]
            or body.get("max_tokens") != 32
            or body.get("model") != DEFAULT_MODEL
        ):
            raise ValueError("Live desktop check only accepts one fixed request")
        used = True

    model = AsyncAnthropic(
        api_key=local_model_key(dotenv_values(ok_file, interpolate=False, encoding="utf-8-sig")),
        base_url="https://api.anthropic.com",
        max_retries=0,
        timeout=35,
        http_client=httpx.AsyncClient(
            event_hooks={"request": [guard]}, trust_env=False, follow_redirects=False, timeout=35
        ),
    )
    serve(create_app(FixtureIssuer(), compile_graph(model, DEFAULT_MODEL, 32)), folder)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--live-model-env", type=Path)
    args.add_argument("--fixture-tls", type=Path)
    args.add_argument("--fixture-issuer", type=int)
    args.add_argument("--fixture-unified", type=Path)
    args.add_argument("--native-ok-file", type=Path)
    opts = args.parse_args()
    if opts.fixture_unified and (not opts.fixture_tls or opts.live_model_env or opts.native_ok_file):
        args.error("Use the unified test service with local synthetic fixtures only")
    if opts.native_ok_file and not opts.fixture_tls:
        args.error("--native-ok-file is only for a TLS native test")
    if opts.fixture_tls:
        if opts.live_model_env or not opts.fixture_issuer or not 1024 < opts.fixture_issuer < 65536:
            args.error("Select a local test issuer and do not mix live test modes")
        native(opts.fixture_tls, opts.fixture_issuer, opts.native_ok_file, opts.fixture_unified)
    else:
        asyncio.run(checks(opts.live_model_env))

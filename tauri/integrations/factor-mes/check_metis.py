"""Offline contract checks for the separate, authenticated Metis Live graph."""

import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent))
import httpx

import common_chat
import desktop_metis as metis

BEARER = "Bearer " + uuid4().hex
SELECTION = "변경된 계좌를 요구하는 메일에 주의하세요."
VALID = {
    "intent": "notice",
    "signals": [],
    "reason": "예방 목적의 안내입니다.",
    "check": "직접 요청이 포함됐는지 확인하세요.",
    "next": "독립적으로 확인한 연락처를 이용하세요.",
}


class Issuer:
    async def subject(self, token):
        if token == "Bearer unavailable":
            raise common_chat.AuthUnavailable()
        return "synthetic-user" if token == BEARER else None


class Stub:
    def __init__(self):
        self.calls = []
        self.messages = self
        self.answer = VALID
        self.enter = None
        self.leave = asyncio.Event()

    def with_options(self, **options):
        assert options == {"max_retries": 0}
        return self

    async def create(self, **params):
        self.calls.append(params)
        assert "tools" not in params and len(params["messages"]) == 1
        assert params["model"] == common_chat.DEFAULT_MODEL
        assert params["system"] == metis.SYSTEM
        assert params["output_config"]["format"]["type"] == "json_schema"
        assert json.loads(params["messages"][0]["content"]) == {"selection": SELECTION}
        assert BEARER not in str(params)
        if self.enter:
            self.enter.set()
            await self.leave.wait()
        if self.answer is None:
            raise RuntimeError("private-upstream-details")
        return SimpleNamespace(
            stop_reason="end_turn",
            content=[SimpleNamespace(type="thinking"), SimpleNamespace(type="redacted_thinking"),
                     SimpleNamespace(type="text", text=json.dumps(self.answer, ensure_ascii=False))],
        )


async def check():
    stub = Stub()
    api = common_chat.create_app(
        Issuer(), None, metis=metis.compile_review(stub, common_chat.DEFAULT_MODEL)
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="https://test.invalid") as http:
        async def submit(data=None, *, token=BEARER, path=metis.PATH, **headers):
            return await http.post(
                path,
                headers={"Authorization": token, **headers},
                json=data if data is not None else {"text": SELECTION, "id": uuid4().hex},
            )

        head = await http.head(metis.PATH)
        assert head.status_code == 204 and head.headers[metis.CAPABILITY] == "1"
        assert (await http.post(metis.PATH)).status_code == 400
        assert (await submit(token="Bearer invalidsession")).status_code == 401
        assert (await submit(token="Bearer unavailable")).status_code == 503
        for kwargs in ({"origin": "file://"}, {"cookie": "test"}, {"path": metis.PATH + "?k=1"}):
            assert (await submit(**kwargs)).status_code == 400
        for text in ("  ", "a" * 2001, "아이디가 1234", "test@example.net", "https://example.org",
                     "비밀번호: confidential", "Authorization: Bearer secret"):
            assert (await submit({"id": uuid4().hex, "text": text})).status_code == 400
        # This route is text only, even if a client tries adding media.
        assert (await submit(path=metis.PATH + "/frame")).status_code == 404
        for name in ("model", "tools", "history", "title", "app", "link", "domains", "question", "url",
                     "png", "image", "audio", "video", "screenshot"):
            assert (await submit({"id": uuid4().hex, "text": SELECTION, name: ""})).status_code == 400
        assert (await submit({"id": uuid4().hex, "text": "a" * 18000})).status_code == 413
        assert not stub.calls
        payload = {"id": uuid4().hex, "text": SELECTION}
        answer = await submit(payload)
        assert answer.status_code == 200 and answer.json() == VALID
        assert answer.headers["cache-control"] == "no-store"
        assert (await submit(payload)).status_code == 409 and len(stub.calls) == 1
        for answer in (
            None,
            {**VALID, "signals": ["account_change"]},
            {**VALID, "intent": "request", "signals": ["account_change", "account_change"]},
            {**VALID, "intent": "request", "signals": ["execute"]},
            {**VALID, "intent": "request"},
            {**VALID, "url": "https://test.invalid"},
            {**VALID, "reason": "https://test.invalid"},
            {**VALID, "check": " "},
        ):
            stub.answer = answer
            rejected = await submit()
            assert rejected.status_code == 502 and rejected.json() == {"error": "request_rejected"}
        stub.answer = {**VALID, "intent": "request", "signals": ["account_change"]}
        stub.enter = asyncio.Event()
        task = asyncio.create_task(submit())
        await asyncio.wait_for(stub.enter.wait(), 3)
        assert (await submit()).status_code == 409
        stub.leave.set()
        assert (await task).json() == stub.answer
        assert (await submit()).status_code == 200
        assert (await submit()).status_code == 200
        assert (await submit()).status_code == 429
        assert len(stub.calls) == 12
    print("PASS Metis selection, authentication, isolation, no tool calls, validation, deduplication and limits")


if __name__ == "__main__":
    asyncio.run(check())

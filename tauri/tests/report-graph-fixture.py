"""Offline compatibility run against the Seohan checkout, never ERP or model services.

python -I -B -X utf8 tests/report-graph-fixture.py <llm-backend> <test-output.json>
"""
import asyncio
import json
import os
import sys
import tempfile
import uuid
from pathlib import Path
from types import SimpleNamespace

backend = Path(sys.argv[1]).resolve(strict=True)
output = Path(sys.argv[2]).resolve()
sys.path.insert(0, str(backend))
for name in list(os.environ):
    if name.upper() not in {"SYSTEMROOT", "WINDIR", "TEMP", "TMP", "PATH", "LANG"}:
        os.environ.pop(name, None)
os.environ["CHAT_GRAPH_STREAM_TEXT"] = "0"
os.environ["LANGCHAIN_TRACING_V2"] = "false"
blocked = []


def local_only(name, args):
    if name in ("socket.connect", "socket.getaddrinfo"):
        blocked.append(name)
        raise PermissionError("Offline graph test")
    if name == "open" and isinstance(args[0], (str, bytes)):
        filename = Path(os.fsdecode(args[0])).name
        if filename == ".env" or filename.startswith(".env."):
            blocked.append("dotenv")
            raise PermissionError("No deployment configuration in fixture")


# Windows' event loop initializes a local socket pair for its self-pipe.
loop = asyncio.new_event_loop()
sys.addaudithook(local_only)
from app.chat_graph import service, demo
from app.chat_graph.sources import Sources, SqliteSource


class Model:
    """Script only the model boundary. The actual graph must construct the table."""
    def __init__(self):
        self.messages = self
        self.history = []

    async def create(self, **kwargs):
        self.history.append(json.dumps(kwargs["messages"], ensure_ascii=False, default=str))
        if len(self.history) == 1:
            params = {
                "source": "spc",
                "sql": "SELECT line, checked, defects FROM inspection ORDER BY defects DESC",
                "title": "라인별 검사 결과",
                "row": "line",
                "values": ["checked", "defects"],
                "labels": {"line": "라인", "checked": "검사", "defects": "NG"},
                "rate": {"label": "불량률", "num": "defects", "den": "checked"},
                "total": "sum",
            }
            return SimpleNamespace(content=[{"type": "tool_use", "id": "table_1", "name": "make_table",
                                            "input": params}], stop_reason="tool_use")
        assert len(self.history) <= 3, "Unexpected graph retry"
        text = ("[[카드 1]]\n\n시험 라인별 검사 결과입니다.\n\n**AI 의견**\n시험나의 불량 항목을 먼저 확인하세요." if len(self.history) == 2
                else "앞서 조회한 시험 라인 중 시험나의 NG가 더 많습니다.")
        return SimpleNamespace(content=[{"type": "text", "text": text}], stop_reason="end_turn")


async def run():
    model = Model()
    db = demo._connect("""
    CREATE TABLE inspection(line TEXT, checked INT, defects INT);
    INSERT INTO inspection VALUES ('시험가',40,0),('시험나',60,3);
    """)
    sources = Sources([SqliteSource("spc", db, title="격리된 합성 검사 자료")])
    graph = service.ChatGraphService(model, sources)
    assert graph.store == "memory"
    cid = str(uuid.uuid4())
    turns = []
    first_q = "오늘 불량라인정리"
    for turn in range(3):
        q = (first_q if turn == 0 else turns[0]["frames"][-2]["payload"]["examples"][0]
             if turn == 1 else "그중 NG가 더 많은 라인은?")
        frames = [e async for e in graph.stream(q, cid)]
        assert all(e["conversation_id"] == cid for e in frames)
        expected = ("clarification", "ok", "no_data")[turn]
        assert frames[-1]["type"] == "done" and frames[-1]["payload"]["status"] == expected, (q, len(model.history), frames[-2:])
        if not turn:
            assert not model.history and frames[-2]["type"] == "clarification"
        turns.append({"question": q, "frames": frames})
    first = turns[1]["frames"]
    assert len(model.history) == 3
    tables = [f["payload"] for f in first if f["type"] == "card" and f["payload"].get("type") == "table"]
    assert len(tables) == 1, model.history[1][-850:]
    assert tables[0]["rows"][0]["group"] == "시험나"
    assert tables[0]["total"]["불량률"] == 3
    assert "오늘 불량라인정리" in model.history[-1] and "그중 NG" in model.history[-1]
    assert not blocked, blocked
    output.write_text(json.dumps(turns, ensure_ascii=False), encoding="utf-8")
    print("PASS Seohan clarification, SQLite make_table, real LangGraph checkpoint, 3 turns, simulated model, no network")


with tempfile.TemporaryDirectory() as tmp:
    prev = os.getcwd()
    try:
        os.chdir(tmp)
        loop.run_until_complete(run())
        loop.run_until_complete(loop.shutdown_default_executor())
    finally:
        loop.close()
        os.chdir(prev)

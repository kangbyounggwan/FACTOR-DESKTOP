"""Offline acceptance test for the report LangGraph in a disposable directory."""

from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo
import asyncio
import os
import sys
import tempfile
import shutil


def isolate():
    if not sys.flags.isolated or not sys.dont_write_bytecode:
        raise RuntimeError("Run with python -I -B -X utf8")
    for key in list(os.environ):
        if key.upper() not in {"TEMP", "TMP", "PATH", "WINDIR", "SYSTEMROOT", "COMSPEC", "LANG"}:
            os.environ.pop(key, None)

    def forbid(event, args):
        if event in ("socket.connect", "socket.getaddrinfo", "socket.sendto", "socket.bind"):
            # Windows asyncio uses a loopback socket pair to wake the event loop.
            peer = args[0] if event == "socket.getaddrinfo" else args[1]
            if (peer[0] if isinstance(peer, tuple) else peer) not in (
                "127.0.0.1",
                "::1",
                "localhost",
            ):
                raise PermissionError("No external network in this test")
        if (
            event == "open"
            and isinstance(args[0], (str, bytes))
            and Path(os.fsdecode(args[0])).name.startswith(".env")
        ):
            raise PermissionError("No dotenv files in this test")

    sys.addaudithook(forbid)


@contextmanager
def prepare(source, unified=False):
    if unified:
        module = source / "app/chat_graph/desktop_tasks.py"
        if module.read_text(encoding="utf8") != Path(__file__).with_name("desktop_tasks.py").read_text(encoding="utf8"):
            raise ValueError("Unexpected task policy")
        sys.path.insert(0, str(source))
        yield
        return
    import stage_desktop_tasks

    with tempfile.TemporaryDirectory(prefix="factor-task-check-") as tmp:
        dest = Path(tmp) / "test"
        stage_desktop_tasks.stage(source, dest)
        shutil.copytree(
            source / "app" / "chat_graph",
            dest / "app" / "chat_graph",
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns("graph.py", "desktop_tasks.py", ".env*", "__pycache__"),
        )
        if (source / "app/chat_graph/report_query.py").exists():
            shared = dest / "app/factor_harness"
            shared.mkdir()
            for name in ("__init__.py", "turns.py", "report_turns.py"):
                shutil.copyfile(source / "app/factor_harness" / name, shared / name)
        sys.path.insert(0, str(dest))
        yield


class Client:
    def __init__(self, turns):
        self.turns = iter(turns)
        self.requests = []
        self.messages = self

    async def create(self, **args):
        self.requests.append(args)
        blocks = next(self.turns)
        stop = "tool_use" if any(b["type"] == "tool_use" for b in blocks) else "end_turn"
        return SimpleNamespace(content=blocks, stop_reason=stop)


async def verify():
    from app.chat_graph import demo, desktop_tasks as tasks
    from app.chat_graph.graph import build, ask, Limits
    from langgraph.checkpoint.memory import InMemorySaver

    now = datetime(2026, 12, 16, 8, 30, tzinfo=ZoneInfo("Asia/Seoul"))
    valid = {"title": "품질 회의 준비", "date": "2026-12-17", "time": "14:00", "daily": False}
    question = "업무 자료를 조회하고 후속 일정도 제안해 주세요."
    for change in [
        {"id": "other"},
        {"approval": True},
        {"daily": "yes"},
        {"daily": True},
        {"time": "24:00"},
        {"time": "3시"},
        {"date": "2026-02-30"},
        {"date": "2026-12-16", "time": "07:00"},
        {"title": "https://example.invalid"},
        {"title": "a" * 161},
        {"title": "비밀번호 확인"},
        {"title": "db_table"},
        {"title": "a\u202eb"},
        {"title": "<i>제목</i>"},
    ]:
        assert tasks.validate({**valid, **change}, now, question) is None
    assert tasks.validate(valid, now, "일정 제안하지 마") is None
    daily = {**valid, "daily": True}
    assert tasks.validate(daily, now, "매일 회의") == daily
    assert tasks.cards({"desktop_task": valid}, False) == []
    assert tasks.cards({"desktop_task": valid, "clarification": {"message": "?"}}, True) == []
    final = [{"type": "text", "text": "결과를 확인했습니다."}]
    limits = Limits(opinion=False, cover=False)

    async def run(client):
        graph = build(
            client, demo.build(), limits=limits, now=lambda: now, checkpointer=InMemorySaver()
        )
        return graph, await ask(graph, question, thread_id="sample", limits=limits)

    off = Client([final])
    _, disabled = await run(off)
    assert all(t["name"] != tasks.NAME for t in off.requests[0]["tools"])
    assert not disabled.cards
    os.environ["FACTOR_DESKTOP_TASKS"] = "1"

    def call(i, name, fields):
        return {"id": f"tool{i}", "type": "tool_use", "name": name, "input": fields}

    # Query the graph's own demo source. No production schema or rows are needed.
    probe = call(1, "run_sql", {"source": "lms", "sql": "SELECT COUNT(*) AS n FROM machine"})
    suggestion = call(2, tasks.NAME, valid)
    duplicate = call(3, tasks.NAME, {**valid, "title": "다른 회의"})
    client = Client([[probe, suggestion, duplicate], final, final])
    graph, result = await run(client)
    assert [t["name"] for t in client.requests[0]["tools"]].count(tasks.NAME) == 1
    assert result.status == "ok" and result.tool_calls == 3, (result.status, result.tool_calls)
    rows = [x for x in result.calls if x.get("tool") == tasks.NAME]
    assert [c["status"] for c in rows] == ["proposed", "error"]
    assert all("title" not in c and "task" not in c for c in rows)
    assert result.cards == [{"type": "task_suggestion", "task": valid}], [
        (r.get("tool"), r.get("status"), r.get("error")) for r in result.calls
    ]
    again = await ask(graph, "다음 질문입니다.", thread_id="sample", limits=limits)
    assert not again.cards
    if "--unified" in sys.argv[2:]:
        # A private MCP read must not advertise or execute the proposal tool.
        restricted = Client([[probe, suggestion], final])
        locked = build(restricted, demo.build(), limits=limits, now=lambda: now,
                       checkpointer=InMemorySaver())
        limited = await ask(locked, question, thread_id="mcp:locked", limits=limits)
        assert all(t["name"] != tasks.NAME for t in restricted.requests[0]["tools"])
        assert any(c.get("tool") == tasks.NAME and c["status"] == "denied" for c in limited.calls)
        assert not limited.cards
        print("PASS read-only MCP stays read-only when report proposals are enabled")
    print(
        "PASS original LangGraph and demo source, default off, opt-in tool, one review card, no reuse or external requests"
    )


if __name__ == "__main__":
    isolate()
    sys.path.insert(0, str(Path(__file__).parent))
    with prepare(Path(sys.argv[1]).resolve(), unified="--unified" in sys.argv[2:]):
        asyncio.run(verify())

"""Ephemeral FastMCP over loopback TLS. Contains no accounts or company data."""

import json
import os
import secrets
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

for key in list(os.environ):
    if key.startswith(
        ("ANTHROPIC_", "FACTOR_", "SUPABASE_", "MCP_", "LANGCHAIN_", "LANGSMITH_", "OTEL_")
    ):
        del os.environ[key]
os.environ["FASTMCP_SHOW_SERVER_BANNER"] = "false"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations/factor-mes"))
from common_local import prepare
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastmcp import FastMCP
import uvicorn
from starlette.responses import JSONResponse

server = FastMCP("Desktop access fixture")
secret = secrets.token_urlsafe(32)
seen = []


@server.tool(annotations={"readOnlyHint": True, "destructiveHint": False})
async def ask_factory(question: str) -> dict:
    if question != "예시 자료 한 건":
        raise ValueError("unexpected question")
    seen.append(question)
    return {
        "answer": "승인한 예시 한 건입니다.",
        "cards": [
            {
                "type": "table",
                "title": "표본",
                "columns": [{"key": "sample", "label": "건수"}],
                "rows": [{"group": "가상", "cells": {"sample": 1}}],
            }
        ],
        "clarification": None,
        "conversation_id": "not-for-client",
    }


@server.tool(annotations={"readOnlyHint": True, "destructiveHint": False})
async def metric_catalog() -> dict:
    seen.append("metric_catalog")
    return {"metrics": ["output"]}


@server.tool(annotations={"readOnlyHint": True, "destructiveHint": False})
async def query_metric(metric: str) -> dict:
    assert metric == "output"
    seen.append("query_metric")
    return {"rows": [{"value": 73}], "unit": "EA"}


@server.tool
async def unrelated() -> dict:
    raise RuntimeError("must not run")


app = server.http_app(path="/mcp", stateless_http=True, json_response=True)


async def authenticated(scope, receive, send):
    if scope["type"] == "http":
        headers = dict(scope["headers"])
        if scope["path"] == "/anonymous":
            return await JSONResponse({"ok": True})(scope, receive, send)
        if headers.get(b"authorization") != ("Bearer " + secret).encode():
            return await JSONResponse({}, status_code=401, headers={"WWW-Authenticate": "Bearer"})(
                scope, receive, send
            )
    await app(scope, receive, send)


with tempfile.TemporaryDirectory(prefix="factor-company-") as tmp:
    folder = Path(tmp) / "tls"
    prepare(folder)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    target = f"https://127.0.0.1:{sock.getsockname()[1]}/mcp"
    signing = Ed25519PrivateKey.generate()
    payload = json.dumps(
        dict(
            track="cloud",
            expires=int(time.time()) + 180,
            approved=[
                dict(
                    name="예시 제조",
                    server={"type": "http", "url": target},
                    readOnlyTools=["ask_factory"],
                    claudeTools=["metric_catalog", "query_metric"],
                )
            ],
        ),
        ensure_ascii=False,
    )
    envelope = json.dumps(dict(payload=payload, signature=signing.sign(payload.encode()).hex()))
    backend = uvicorn.Server(
        uvicorn.Config(
            authenticated,
            access_log=False,
            log_level="error",
            ws="none",
            ssl_certfile=str(folder / "server.pem"),
            ssl_keyfile=str(folder / "private-key.pem"),
        )
    )
    thread = threading.Thread(target=backend.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    for _ in range(300):
        if backend.started:
            break
        time.sleep(0.02)
    assert backend.started
    try:
        print(
            "READY "
            + json.dumps(
                dict(
                    ca=(folder / "ca.der").read_bytes().hex(),
                    policy=envelope,
                    key=signing.public_key().public_bytes_raw().hex(),
                    token=secret,
                )
            ),
            flush=True,
        )
        for line in sys.stdin:
            if line.strip() == "quit":
                break
            print(len(seen), flush=True)
    finally:
        backend.should_exit = True
        thread.join(5)

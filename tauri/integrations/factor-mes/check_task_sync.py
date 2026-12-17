"""Offline task contract shared by real SQLite and PostgreSQL via PGlite."""

import argparse
import asyncio
import hashlib
import json
import os
from unittest.mock import patch
import secrets
import tempfile
from pathlib import Path
from uuid import uuid5, NAMESPACE_DNS

import httpx
from fastapi import FastAPI

import task_sync


class Auth:
    async def subject(self, bearer):
        return {"Bearer test-user-a": "person-A", "Bearer test-user-b": "person-B"}.get(bearer)


def sample(title="제작 자료 준비", i="task-1"):
    return dict(
        id=str(uuid5(NAMESPACE_DNS, i)),
        title=title,
        time="09:45",
        firstOn="2030-06-02",
        completedOn="",
        dismissedOn="",
        dated=False,
        daily=False,
        snoozeUntil=0,
    )


async def test(folder, pg=None):
    moment = [1800000000]
    key, secret, alt = (secrets.token_urlsafe(32) for _ in range(3))
    sites = {"report-1": secret, "report-2": alt}
    path = folder / "test-tasks.sqlite3"

    def connect(master):
        if pg:
            return pg.connect(master, sites)
        return task_sync.Schedules(path, master, sites, clock=lambda: moment[0])

    def advance(seconds):
        if pg:
            pg.advance(seconds)
        moment[0] += seconds

    db = connect(key)
    if pg:
        assert db.health()
        print("PASS idempotent migration, invoker grants, RLS and RPC transport")

    api = FastAPI()
    task_sync.mount(api, Auth(), db)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=api), base_url="http://test.invalid"
    ) as client:

        async def ask(user, op, **kwargs):
            endpoint = task_sync.PATH
            data = {"op": op, **kwargs}
            if user in {"a", "b"}:
                headers = {"authorization": "Bearer test-user-" + user}
            else:
                index = 2 if user.endswith("two") else 1
                headers = {
                    "authorization": "Bearer " + (alt if index == 2 else secret),
                    "x-factor-report": f"report-{index}",
                }
                data = {
                    "actor": hashlib.sha256(user.partition("-")[0].encode()).hexdigest(),
                    "payload": data,
                }
                endpoint += "/report"
            response = await client.post(endpoint, json=data, headers=headers)
            assert response.status_code == 200, response.status_code
            assert response.headers["cache-control"] == "no-store"
            return response.json()

        for headers in (
            {},
            {"authorization": "Bearer not-valid"},
            {"origin": "https://test.invalid", "authorization": "Bearer test-user-a"},
        ):
            assert (
                await client.post(task_sync.PATH, json={"op": "status"}, headers=headers)
            ).status_code == 401
        assert (
            await client.post(
                task_sync.PATH + "/report",
                json={},
                headers={"authorization": "Bearer " + alt, "x-factor-report": "report-1"},
            )
        ).status_code == 401
        assert (
            await client.post(
                task_sync.PATH,
                headers={"authorization": "Bearer test-user-a", "Content-Type": "application/json"},
                content=b"x" * (task_sync.MAX_BODY + 1),
            )
        ).status_code == 400
        assert (await ask("a", "status", who="b"))["kind"] == "invalid"
        assert (await ask("a", "claim", code="A" * 12, items=[]))["kind"] == "invalid"
        assert (await ask("w", "start"))["kind"] == "invalid"
        assert (await ask("w", "claim", code="A" * 12, items=[]))["kind"] == "code"
        print("PASS missing login, site isolation, operation/size restrictions")
        inv = await ask("a", "start")
        assert inv["ttl"] == 300
        web = await ask("w", "claim", code=inv["code"], items=[sample()])
        assert (await ask("x", "claim", code=inv["code"], items=[]))["kind"] == "code"
        assert (await ask("b", "confirm", ticket=inv["ticket"], pin=web["pin"], items=[]))[
            "kind"
        ] == "expired"
        assert (await ask("x", "status", ticket=web["ticket"]))["state"] == "off"
        assert (await ask("w", "status", ticket=web["ticket"]))["state"] == "pending"
        for _ in range(4):
            assert (
                await ask(
                    "a",
                    "confirm",
                    ticket=inv["ticket"],
                    pin=f"{(int(web['pin'])+1)%1000000:06d}",
                    items=[],
                )
            )["kind"] == "pin"
        assert (
            await ask(
                "a",
                "confirm",
                ticket=inv["ticket"],
                pin=f"{(int(web['pin'])+1)%1000000:06d}",
                items=[],
            )
        )["kind"] == "expired"
        assert (await ask("w", "status", ticket=web["ticket"]))["state"] == "off"
        inv = await ask("a", "start")
        web = await ask("w", "claim", code=inv["code"], items=[sample()])
        await ask("w", "cancel", ticket=web["ticket"])
        assert (await ask("a", "confirm", ticket=inv["ticket"], pin=web["pin"], items=[]))[
            "kind"
        ] == "expired"
        inv = await ask("a", "start")
        advance(301)
        assert (await ask("w", "claim", code=inv["code"], items=[]))["kind"] == "code"
        print("PASS pairing possession, single claim, cancellation, attempt and time limits")

        async def pair(left, right):
            inv = await ask("a", "start")
            web = await ask("w", "claim", code=inv["code"], items=right)
            return await ask("a", "confirm", ticket=inv["ticket"], pin=web["pin"], items=left)

        both = await pair(
            [sample(), dict(sample("다음 회의", "mtg"), time="")],
            [dict(sample(i="duplicate"), completedOn="2030-06-02"), sample("별도 준비")],
        )
        assert len(both["items"]) == 3 and both["items"][0]["completedOn"] == "2030-06-02"
        assert len({t["id"] for t in both["items"]}) == 3
        assert (await ask("w", "status")) == both
        assert (await ask("w-two", "status"))["state"] == "off"
        assert (await ask("x", "status"))["state"] == "off"
        assert (await ask("b", "status"))["state"] == "off"
        assert (await ask("a", "start"))["kind"] == "linked"
        assert (await ask("w", "claim", code="A" * 12, items=[]))["kind"] == "linked"

        def version(reply):
            return {k: reply[k] for k in ("link", "revision")}

        assert "items" not in (await ask("a", "status", **version(both)))
        for bad in (
            dict(sample(), title=""),
            dict(sample(), firstOn="2022-02-29"),
            dict(sample(), daily=1),
            dict(sample(), time="25:01"),
            dict(sample(), title="x\u202er"),
            dict(sample(), question="private"),
            dict(sample(), title="🙂" * 81),
        ):
            assert (await ask("w", "sync", **version(both), items=[bad]))["kind"] == "invalid"
        for batch in ([sample(), sample()], [sample(i=str(i)) for i in range(101)]):
            assert (await ask("w", "sync", **version(both), items=batch))["kind"] == "invalid"
        assert (await ask("b", "sync", **version(both), items=[]))["kind"] == "detached"
        print(
            "PASS combined schedule, stable IDs, duplicate, malformed items, different users and tenants"
        )
        a, b = await asyncio.gather(
            ask("a", "sync", **version(both), items=[sample("desk")]),
            ask("w", "sync", **version(both), items=[sample("web")]),
        )
        assert sum(1 for v in [a, b] if v.get("stale")) == 1
        assert a["revision"] == b["revision"] == 2
        current = await ask("w", "status")
        assert current["items"] in ([sample("desk")], [sample("web")])
        assert (await ask("a", "unlink", **version(both)))["stale"]
        saved = await ask("w", "sync", **version(current), items=[sample()])
        again = connect(key)
        assert again.act("desktop", "person-A", {"op": "status"})["items"] == [sample()]
        if pg:
            again.close()
            snapshots = [
                json.dumps(x, ensure_ascii=False).encode() for x in [pg.command("read"), pg.calls]
            ]
            wrong = connect(secrets.token_urlsafe(32))
            assert not wrong.health()
            assert wrong.act("desktop", "person-A", {"op": "status"})["kind"] == "unavailable"
            wrong.close()
            other = pg.connect(key, sites, space="different")
            assert other.act("desktop", "person-A", {"op": "status"}) == {"state": "off"}
            other.close()
            assert all(
                k not in p for p in pg.calls for k in ("code", "pin", "items", "title", "actor_id")
            )
        else:
            snapshots = [file.read_bytes() for file in folder.iterdir()]
            try:
                connect(secrets.token_urlsafe(32))
                assert False
            except ValueError:
                pass
        for raw in snapshots:
            for phrase in [sample()["title"], "person-A", "test-user-a", secret, "task-1", key]:
                assert phrase.encode() not in raw
        with (
            patch.dict(
                os.environ,
                {
                    "FACTOR_TASK_SYNC_BACKEND": "supabase" if pg else "sqlite",
                    "FACTOR_TASK_SYNC_DB": str(path),
                    "FACTOR_TASK_SYNC_KEY": secrets.token_urlsafe(32),
                    "FACTOR_TASK_SYNC_REPORTS": json.dumps(sites),
                },
                clear=True,
            ),
            patch.object(task_sync.logging.Logger, "error") as warn,
        ):
            assert task_sync.configured() is None
            assert warn.call_count == 1
            assert str(path) not in str(warn.call_args)
        print("PASS atomic revisions, restart, encrypted data, isolated task configuration failure")
        assert (await ask("a", "unlink", **version(saved)))["state"] == "off"
        assert (await ask("w", "status"))["state"] == "off"
        assert (await ask("a", "sync", **version(saved), items=[]))["kind"] == "detached"
        restored = await pair([], [])
        assert restored["link"] != saved["link"] and restored["items"] == [sample()]
        assert (await ask("w", "sync", **version(saved), items=[]))["kind"] == "detached"
        await ask("w", "unlink", **version(restored))
        advance(task_sync.RETENTION + 1)
        db.sweep()
        fresh = await pair([], [])
        assert fresh["items"] == []
        await ask("w", "unlink", **version(fresh))
        over = await pair([sample(str(i), str(i)) for i in range(100)], [sample("another")])
        # Archived pair restores existing data even if local originals subsequently changed.
        assert over["items"] == []
        await ask("a", "unlink", **version(over))
        advance(task_sync.RETENTION + 1)
        assert (await pair([sample(str(i), str(i)) for i in range(100)], [sample("another")]))[
            "kind"
        ] == "limit"
        assert (await ask("w", "status"))["state"] == "off"
        for i in range(8):
            assert (await ask("other", "claim", code="Z" * 12, items=[]))["kind"] == "code"
        assert (await ask("other", "claim", code="Z" * 12, items=[]))["kind"] == "rate"
        print(
            "PASS unlink, stale token rejection, pair-specific restore, retention, capacity and rate limits"
        )

    if pg:
        db.close()


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument(
        "--pglite", type=Path, help="Local installation directory of @electric-sql/pglite"
    )
    directory = args.parse_args().pglite
    with tempfile.TemporaryDirectory() as folder:
        if directory:
            from check_task_postgres import Postgres

            postgres = Postgres(directory)
            try:
                asyncio.run(test(Path(folder), postgres))
            finally:
                postgres.close()
        else:
            asyncio.run(test(Path(folder)))

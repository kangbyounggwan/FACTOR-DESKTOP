import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reportAdapterPlugin } from "../scripts/report-adapter.mjs";
import { frames, bytes, canonical, message } from "./fixtures/journal.mjs";

const src = (name) =>
  readFileSync(
    new URL(
      "../.cache/19805f7/report-web/src/vendor/chat-client/" + name + ".js",
      import.meta.url,
    ),
    "utf8",
  );
const uri = (s) =>
  "data:text/javascript;base64," + Buffer.from(s).toString("base64");
const plugin = reportAdapterPlugin();
const transformed = (name) =>
  plugin.transform(src(name), "/src/vendor/chat-client/" + name + ".js").code;
const { streamChat } = await import(
  uri(
    transformed("stream").replace(
      "'./sse.js'",
      JSON.stringify(uri(src("sse"))),
    ),
  )
);
const root = "https://chat.invalid/chat-api";
const turn = crypto.randomUUID(),
  thread = crypto.randomUUID();
const get = root + "/api/chat/v3/turns/" + turn;
const post = root + "/api/chat/v2/stream";
const good = frames(turn, thread);
const question = "제품 37개의 근거";
const headers = {
  "Content-Type": "text/event-stream",
  "X-Factor-Harness": "3",
  "X-Conversation-Id": thread,
};
const res = (lines) => new Response(bytes(lines), { headers });
const read = {
  type: "desktop_tool_call",
  payload: {
    version: 1,
    callId: "abc_1",
    schemaHash: "a".repeat(64),
    server: "허용 서버",
    tool: "read",
    arguments: { line: "F18" },
  },
};
const card = { type: "card", payload: { type: "metric", value: 37 } };
async function run(answers, opt = {}) {
  let visible = "";
  const ledger = [],
    calls = [],
    conversations = [],
    progress = [];
  const reply = await streamChat(
    { message: question, conversation_id: null },
    {
      baseUrl: root,
      turnId: turn,
      timeouts: { retryDelay: 0, total: 3000 },
      authHeaders: async () => ({ Authorization: "Bearer offline-ticket" }),
      fetchImpl: async (url, init) => {
        const body = init.body && JSON.parse(init.body);
        calls.push([init.method, url, body]);
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        assert.equal(init.headers.Authorization, "Bearer offline-ticket");
        if (init.method === "GET") assert.equal(init.body, undefined);
        const next = answers[calls.length - 1];
        if (typeof next === "function") return await next(url, init);
        if (next instanceof Error) throw next;
        if (next instanceof Response) return next;
        return res(next || []);
      },
      onConversationId: (v) => conversations.push(v),
      onProgress: (p) => progress.push(p),
      onEvent: (e) => {
        if (e.type === "text") visible += e.payload.text;
        if (e.type === "harness_reset") visible = "";
        ledger.push(e.type);
      },
      ...opt,
    },
  );
  assert.equal(
    calls.filter(([method, url]) => method === "POST" && url === post).length,
    1,
  );
  assert.equal(calls[0][2].client_turn_id, turn);
  return { visible, reply, ledger, calls, progress, conversations };
}

for (const code of [400, 401, 403, 409, 422, 429, 502, 503, 504])
  test("no fallback or loss of thread on HTTP " + code, async () => {
    let count = 0;
    await assert.rejects(
      streamChat(
        { message: question, conversation_id: thread },
        {
          baseUrl: root,
          turnId: turn,
          authHeaders: async () => ({ Authorization: "Bearer offline-ticket" }),
          fetchImpl: async (url, opts) => {
            count++;
            assert.equal(url, post);
            assert.equal(JSON.parse(opts.body).conversation_id, thread);
            return new Response(null, {
              status: code,
              headers: { "Retry-After": "7" },
            });
          },
          onConversationReset: () => assert.fail("must preserve conversation"),
        },
      ),
      { status: code },
    );
    assert.equal(count, 1);
  });

test("lost admission response is recovered without another inference request", async () => {
  const x = await run([new TypeError("lost"), good]);
  assert.equal(x.reply.outcome, "done");
  assert.deepEqual(x.conversations, [thread]);
  assert.deepEqual(x.calls[1], ["GET", get + "/events?after=0", undefined]);
  assert.equal(x.visible, "37개");
});

test("identical sequence replays once, equal next sequence remains", async () => {
  const a = frames(turn, thread, [message("37"), message("37"), message("개")]);
  const x = await run([[a[0], a[1], a[1], ...a.slice(2)]]);
  assert.equal(x.reply.outcome, "done");
  assert.equal(x.visible, "3737개");
  assert.equal(x.calls.length, 1);
});

test("resume after the last accepted frame never repeats a number", async () => {
  const x = await run([good.slice(0, 2), good.slice(1)]);
  assert.equal(x.reply.outcome, "done");
  assert.equal(x.visible, "37개");
  assert.deepEqual(x.calls[1], ["GET", get + "/events?after=2", undefined]);
});

for (const [reason, bad] of Object.entries({
  conflict: [...good.slice(0, 2), good[1].replace("37", "98")],
  gap: [good[0], ...good.slice(2)],
  corrupt: [...good.slice(0, 2), "{", ...good.slice(2)],
  mismatch: [
    good[0],
    good[1].replace('"text":"37"', '"text":"99"'),
    ...good.slice(2),
  ],
  otherTurn: [good[0], good[1].replace(turn, crypto.randomUUID())],
  otherConversation: [good[0], good[1].replace(thread, crypto.randomUUID())],
  doneOnly: [good[0], good[1], "[DONE]"],
  noOpening: [good[1]],
  wrongAttempt: [good[0], good[1].replace('"attempt_id":1', '"attempt_id":0')],
  outOfOrder: [good[0], good[1], good[2].replace('"step_id":3', '"step_id":1')],
}))
  test(
    "discard broken prefix and recover canonical frame set: " + reason,
    async () => {
      const x = await run([bad, good]);
      assert.equal(x.reply.outcome, "done");
      assert.equal(x.calls.length, 2);
      assert.equal(x.visible, "37개");
      assert.equal(x.ledger.filter((x) => x === "done").length, 1);
      assert.equal(x.ledger.filter((x) => x === "harness_reset").length, 1);
      assert.equal(x.calls[1][1], get + "/events?after=0");
    },
  );

test("semantic done cut before wire marker is re-read and rechecked", async () => {
  const x = await run([good.slice(0, -1), good.slice(-2)]);
  assert.equal(x.reply.outcome, "done");
  assert.equal(x.ledger.filter((v) => v === "done").length, 1);
  assert.equal(x.calls[1][1], get + "/events?after=3");
  assert.equal(x.visible, "37개");
});

test("unrecoverable gap never publishes cards, conversation or approval", async () => {
  const a = frames(turn, thread, [message("37"), card, read]);
  a.splice(-2, 1);
  const x = await run([a, a, a]);
  assert.equal(x.reply.outcome, "cut");
  assert.deepEqual(x.conversations, []);
  assert.equal(x.calls.length, 3);
  assert(
    !x.ledger.some((e) =>
      ["card", "desktop_tool_call", "done", "[DONE]"].includes(e),
    ),
  );
});

test("only one reserved, sealed read action is offered, a replay cannot re-arm it", async () => {
  const a = frames(turn, thread, [message("37개"), card, read]);
  const ok = Response.json({ turn_id: turn, call_id: "abc_1", offered: true });
  const x = await run([a, ok]);
  assert.equal(x.reply.outcome, "done");
  assert.equal(x.calls[1][1], get + "/offer");
  assert.deepEqual(Object.keys(x.calls[1][2]).sort(), ["call_hash", "call_id"]);
  assert.deepEqual(x.ledger, [
    "text",
    "card",
    "desktop_tool_call",
    "done",
    "[DONE]",
  ]);
  const replay = await run([a, new Response(null, { status: 409 })]);
  assert.equal(replay.reply.outcome, "done");
  assert(!replay.ledger.includes("desktop_tool_call"));
});

test("on-site Report v2 sends the original body once and does not call v3 routes", async () => {
  const local = "http://127.0.0.1:8765/chat-api";
  const questionBody = {
    message: question,
    conversation_id: thread,
    client: { surface: "report", version: "test" },
  };
  for (const mode of ["ok", "cut", "abort", "401"]) {
    for (const surface of ["desktop", "report"]) {
      const abort = new AbortController();
      const calls = [],
        events = [];
      const result = streamChat(questionBody, {
        baseUrl: local + "/",
        turnId: surface === "desktop" ? turn : undefined,
        signal: abort.signal,
        onEvent: (e) => events.push(e.type),
        authHeaders: async () => ({ Authorization: "Bearer offline-ticket" }),
        fetchImpl: async (url, init) => {
          calls.push([url, init.method, init.body]);
          if (mode === "abort") abort.abort();
          if (mode === "401") return new Response("ignored", { status: 401 });
          if (mode === "cut") throw new Error("lost");
          return new Response(
            bytes([
              canonical(message("초안")),
              canonical({ type: "text_final", payload: { text: "확정" } }),
              canonical(card),
              canonical({ type: "done", payload: { status: "ok" } }),
              "[DONE]",
            ]),
          );
        },
      });
      if (mode === "401") await assert.rejects(result, (e) => e.status === 401);
      else {
        const { outcome } = await result;
        assert.equal(
          outcome,
          { ok: "done", cut: "cut", abort: "stopped" }[mode],
        );
      }
      assert.deepEqual(calls, [
        [local + "/api/chat/v2/stream", "POST", JSON.stringify(questionBody)],
      ]);
      if (mode === "ok")
        assert.deepEqual(events, [
          "text",
          "harness_reset",
          "text",
          "card",
          "done",
          "[DONE]",
        ]);
      else assert.deepEqual(events, []);
    }
  }
});

test("Seohan graph replaces draft text before emitting final cards", async () => {
  const x = await run([
    new Response(
      bytes([
        canonical(message("초안 100")),
        canonical({ type: "text_final", payload: { text: "확정 78" } }),
        canonical(card),
        canonical({ type: "done", payload: { status: "ok" } }),
        "[DONE]",
      ]),
    ),
  ]);
  assert.equal(x.reply.outcome, "done");
  assert.equal(x.visible, "확정 78");
  assert.deepEqual(x.ledger, [
    "text",
    "harness_reset",
    "text",
    "card",
    "done",
    "[DONE]",
  ]);
});

test("Seohan v2 no_data preserves only the corrected explanation", async () => {
  const x = await run([
    new Response(
      bytes([
        canonical(message("잘못된 수치")),
        canonical({ type: "text_reset", payload: {} }),
        canonical(message("해당 월에 자료가 없습니다.")),
        canonical({ type: "done", payload: { status: "no_data" } }),
        "[DONE]",
      ]),
    ),
  ]);
  assert.equal(x.reply.outcome, "done");
  assert.equal(x.visible, "해당 월에 자료가 없습니다.");
});

for (const [name, list] of Object.entries({
  "reset without final": [
    message("초안"),
    { type: "text_reset", payload: {} },
    { type: "done", payload: { status: "no_data" } },
    "[DONE]",
  ],
  "invalid final": [
    message("초안"),
    { type: "text_final", payload: { text: 123 } },
    { type: "done", payload: { status: "ok" } },
    "[DONE]",
  ],
  "correction after card": [
    card,
    { type: "text_final", payload: { text: "123" } },
    { type: "done", payload: { status: "ok" } },
    "[DONE]",
  ],
  "wire only": [message("가"), "[DONE]"],
  "no wire": [message("가"), { type: "done", payload: {} }],
  malformed: [message("가"), "{", { type: "done", payload: {} }, "[DONE]"],
  "bad status": [
    message("가"),
    { type: "done", payload: { status: "failed" } },
    "[DONE]",
  ],
  "claim prohibited": [
    message("가"),
    read,
    { type: "done", payload: {} },
    "[DONE]",
  ],
}))
  test("legacy fails closed: " + name, async () => {
    const x = await run([
      new Response(
        bytes(list.map((e) => (typeof e === "string" ? e : canonical(e)))),
      ),
    ]);
    assert.equal(x.reply.outcome, "cut");
    assert.equal(x.calls.length, 1);
    assert(!x.ledger.some((e) => ["desktop_tool_call", "[DONE]"].includes(e)));
  });

test("cancellation sends only an empty cancellation body and never attaches a second ticket", async () => {
  const c = new AbortController();
  const pending = new ReadableStream({
    start(out) {
      out.enqueue(new TextEncoder().encode(bytes(good.slice(0, 2))));
    },
  });
  const x = await run(
    [new Response(pending, { headers }), new Response(null)],
    {
      signal: c.signal,
      onEvent: (e) => {
        if (e.type === "text") c.abort();
      },
    },
  );
  assert.equal(x.reply.outcome, "stopped");
  assert.deepEqual(x.calls[1], ["POST", get + "/cancel", undefined]);
  assert.equal(x.calls.length, 2);
  assert.deepEqual(x.conversations, []);
});

test("direct report reducer drops uncommitted cards and assistant text on every bad outcome", async () => {
  const code = transformed("reducer");
  const cleanup = code.slice(
    code.indexOf("const hasBody ="),
    code.indexOf("export function noticeText"),
  );
  const { finishMessage, failMessage } = await import(
    uri("const notice=x=>x,NOTICE_TEXT={};" + cleanup)
  );
  const initial = {
    state: "streaming",
    text: "37",
    rawCards: [card],
    cards: [card],
    clarification: { message: "1" },
  };
  for (const value of ["cut", "stopped", "timeout", "error", null]) {
    const x = finishMessage(initial, value);
    assert.equal(x.text, "");
    assert(!x.rawCards.length && !x.cards.length && !x.clarification);
  }
  assert.equal(failMessage(initial, "unavailable").text, "");
  assert.equal(finishMessage(initial, "done").text, "37");
});

test("two SSE cuts restore exactly the final authorised status without a second POST", async () => {
  const saved = () =>
    Response.json({
      turn_id: turn,
      status: "completed",
      conversation_id: thread,
      last_seq: good.length - 1,
      events: good.slice(0, -1),
    });
  const x = await run([good.slice(0, 2), good.slice(2, 3), saved()]);
  assert.equal(x.reply.outcome, "done");
  assert.deepEqual(x.calls[2], ["GET", get, undefined]);
  assert.equal(x.visible, "37개");
  assert.deepEqual(x.conversations, [thread]);
  assert.equal(x.ledger.filter((e) => e === "done").length, 1);
  const y = await run([new Response(null, { status: 502, headers }), good]);
  assert.equal(y.reply.outcome, "done");
  assert.equal(y.calls[1][0], "GET");
});
test("wrong snapshot, extra attempt after output and forged status cannot finalize or offer a read", async () => {
  const wrong = frames(turn, thread, [
    message("37"),
    { ...message("개"), attempt_id: 2 },
    read,
  ]);
  for (const override of [
    {},
    { turn_id: crypto.randomUUID() },
    { last_seq: 2 },
    { status: "running" },
  ]) {
    const end = Response.json({
      turn_id: turn,
      status: "completed",
      conversation_id: thread,
      last_seq: wrong.length - 1,
      events: wrong.slice(0, -1),
      ...override,
    });
    const x = await run([wrong, wrong, end]);
    assert.equal(x.reply.outcome, "cut");
    assert.equal(x.ledger.includes("desktop_tool_call"), false);
    assert.equal(x.ledger.includes("done"), false);
    assert.deepEqual(x.conversations, []);
  }
});

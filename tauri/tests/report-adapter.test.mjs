import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reportAdapterPlugin } from "../scripts/report-adapter.mjs";
import { createChatAuth, guardedStream } from "../scripts/report-auth.mjs";
import { createServer } from "node:http";
import { once } from "node:events";

const root = new URL("../.cache/19805f7/report-web/", import.meta.url);
const source = (path) => readFileSync(new URL(path, root), "utf8");
const plugin = reportAdapterPlugin();
test("Vite resolves the shared log from the pinned report component and its TS script only", () => {
  const file = "/pinned/src/components/chat/ToolActivity.vue";
  for (const suffix of ["", "?vue&type=script&setup=true&lang.ts"])
    assert.equal(
      plugin.resolveId("./tool-activity.mjs", file + suffix),
      "\0virtual:factor-tool-activity",
    );
  assert.equal(
    plugin.resolveId("./tool-activity.mjs", "/pinned/other.vue"),
    undefined,
  );
});
const paths = [
  "src/stores/chat.js",
  "src/views/reports/Generate.vue",
  "src/lib/chat/chatAuth.js",
  "src/lib/chat/reportCards.js",
  "src/lib/chat/chatReport.js",
  "src/api/chat.js",
  "src/api/session.js",
  "src/vendor/chat-client/stream.js",
  "src/vendor/chat-client/client.js",
  "src/vendor/chat-client/reducer.js",
  "src/composables/useTypingReveal.js",
  "src/main.js",
  "src/components/auth/AuthShell.vue",
  "src/components/chat/ChatThread.vue",
  "src/components/chat/ChatMessage.vue",
  "src/components/chat/ChatReportPanel.vue",
  "src/views/reports/RunDetail.vue",
  "src/components/chat/ChatProgress.vue",
  "src/components/chat/ChatSteps.vue",
  "src/components/chat/ChatReportCard.vue",
  "src/components/chat/ChatReportBack.vue",
  "src/views/reports/Chat.vue",
  "src/layout/shell.js",
  "src/layout/AppSidebar.vue",
];
const transformed = Object.fromEntries(
  paths.map((path) => [
    path,
    plugin.transform(source(path), "/pinned/" + path).code,
  ]),
);
test("report answers, hints and document cards have no duration counters", () => {
  for (const name of [
    "ChatMessage",
    "ChatProgress",
    "ChatSteps",
    "ChatReportCard",
    "ChatReportBack",
  ]) {
    const code = transformed["src/components/chat/" + name + ".vue"];
    assert.doesNotMatch(
      code,
      /elapsedText|durationText|timeTip|secs\.value|ETA\[|setInterval\(\(\) => \(now\.value/,
    );
  }
  assert.match(
    transformed["src/components/chat/ChatMessage.vue"],
    /class="cm-time [^"]+">\{\{ time \}\}/,
  );
});
const importData = (code) =>
  import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
test("a saved preview uses the exact opened HTML once and keeps login isolation", async () => {
  const { createChatReportSaver } = await importData(
    transformed["src/lib/chat/chatReport.js"],
  );
  let session = 1,
    loads = 0,
    previews = 0;
  const writes = [];
  const saver = createChatReportSaver({
    scope: () => session,
    find: async () => ({}),
    fetchHtml: async () => {
      loads++;
      return "direct web";
    },
    save: async (body) => {
      writes.push(body.html);
      return { run_id: "r1" };
    },
  });
  const doc = {
    id: "a".repeat(32),
    url: "/chat-api/api/chat/v2/reports/" + "a".repeat(32),
    sections: [{ title: "검사" }],
  };
  const preview = (url) => {
    previews++;
    assert.equal(url, doc.url);
    return "shown preview";
  };
  const results = await Promise.all([
    saver.ensure(doc, "c", preview),
    saver.ensure(doc, "c", preview),
  ]);
  assert.deepEqual(
    results.map((r) => r.state),
    ["saved", "saved"],
  );
  assert.deepEqual([loads, previews, writes], [0, 1, ["shown preview"]]);
  session = 2;
  const pending = saver.ensure(doc, "c", preview);
  session = 3;
  assert.equal((await pending).state, "stale");
  assert.equal((await saver.ensure(doc, "c")).state, "saved");
  assert.deepEqual(
    [loads, previews, writes],
    [1, 1, ["shown preview", "direct web"]],
  );
  session = 4;
  const closed = await saver.ensure(doc, "c", () => {
    throw Error("closed document");
  });
  assert.equal(closed.state, "failed");
  assert.equal(writes.length, 2);
});
test("report chat groups tool traces, preserves the log on text correction, and clears it on replay", async () => {
  const reducer = await importData(
    transformed["src/vendor/chat-client/reducer.js"]
      .replace(
        "'virtual:factor-tool-activity'",
        JSON.stringify(
          new URL("../src/tool-activity.mjs", import.meta.url).href,
        ),
      )
      .replace(
        "'./cards.js'",
        "'data:text/javascript,export%20function%20toCardVM(){}'",
      ),
  );
  let msg = reducer.newAssistantMessage({ id: 1, ask: "질문" });
  const consume = (evt) => {
    msg = reducer.applyEvent(msg, evt);
  };
  const trace = {
    stage: "tool_activity",
    call_id: "a",
    kind: "read",
    status: "running",
    name: "private-path",
    step: "private-data",
    arguments: { token: "private-token" },
  };
  consume({ type: "trace", payload: trace });
  consume({ type: "trace", payload: trace });
  assert.equal(msg.desktopActivity.items.length, 1);
  assert.equal(msg.desktopActivity.items[0].name, "Read");
  assert.doesNotMatch(JSON.stringify(msg), /private/);
  consume({ type: "harness_reset", proseOnly: true });
  consume({ type: "trace", payload: { ...trace, status: "completed" } });
  assert.equal(msg.desktopActivity.items[0].state, "completed");
  consume({ type: "trace", payload: { stage: "executor", step: "표 만들기" } });
  assert.equal(msg.desktopActivity.items[1].name, "make_table");
  assert.equal(msg.steps.length, 0);
  consume({ type: "trace", payload: { stage: "check", step: "검증 완료" } });
  assert.equal(msg.steps.length, 1);
  assert.equal(reducer.resetAssistantMessage(msg).desktopActivity, undefined);
  consume({ type: "harness_reset" });
  assert.equal(msg.desktopActivity, undefined);
  consume({ type: "text", payload: { text: JSON.stringify(trace) } });
  assert.equal(msg.desktopActivity, undefined);
});

const sseUrl =
  "data:text/javascript;base64," +
  Buffer.from(source("src/vendor/chat-client/sse.js")).toString("base64");
const streamCode = transformed["src/vendor/chat-client/stream.js"].replace(
  "'./sse.js'",
  JSON.stringify(sseUrl),
);
const { streamChat, ChatApiError } = await importData(streamCode);
test("the first turn after a ticket rotation succeeds without posting the stale ticket", async () => {
  const getSession = () => "signed-in";
  const base = "https://service.invalid/rapi/chat-api";
  const posts = [],
    events = [];
  let active = "previous";
  const auth = createChatAuth({
    groupware: true,
    getSession,
    root: "https://service.invalid/rapi",
    jwtExpMs: () => null,
    fetchImpl: async () =>
      Response.json({ access_token: active, expires_in: 600 }),
  });
  assert.equal(await auth.getChatToken(), "previous");
  active = "rotated";
  const response = await guardedStream(
    { message: "test" },
    {
      onEvent: (e) => events.push(e.payload?.text ?? e.type),
      fetchImpl: async (url, init) => {
        posts.push([url, init.method, init.headers.Authorization]);
        if (init.headers.Authorization !== "Bearer " + active)
          return new Response(null, { status: 401 });
        return new Response(
          'data: {"type":"text","payload":{"text":"OK"}}\n\ndata: {"type":"done","payload":{}}\n\ndata: [DONE]\n\n',
          {
            headers: { "Content-Type": "text/event-stream" },
          },
        );
      },
    },
    {
      getSession,
      auth,
      base,
      subscribe: () => () => {},
      stream: (body, opts) =>
        streamChat(body, {
          ...opts,
          baseUrl: base,
          authHeaders: auth.chatAuthHeaders,
        }),
    },
  );
  assert.equal(response.outcome, "done");
  assert.deepEqual(events, ["OK", "done", "[DONE]"]);
  assert.deepEqual(posts, [
    [base + "/api/chat/v2/stream", "POST", "Bearer rotated"],
  ]);
});
test("an issuer rotation refreshes a cached ticket before the only POST and discards any rejected ticket", async () => {
  let issued = 0,
    posts = 0;
  const base = "https://service.invalid/chat-api";
  const getSession = () => "logged-in";
  const auth = createChatAuth({
    groupware: true,
    getSession,
    root: "https://service.invalid/rapi",
    jwtExpMs: () => null,
    fetchImpl: async () =>
      Response.json({ access_token: "ticket-" + ++issued, expires_in: 600 }),
  });
  assert.equal(await auth.getChatToken(), "ticket-1");
  const call = () =>
    guardedStream(
      { message: "test" },
      {
        fetchImpl: async (url, init) => {
          assert.equal(url, base + "/api/chat/v2/stream");
          assert.equal(init.method, "POST");
          assert.equal(init.headers.Authorization, "Bearer ticket-2");
          posts++;
          return new Response(null, { status: 401 });
        },
      },
      {
        getSession,
        auth,
        base,
        subscribe: () => () => {},
        stream: (body, opts) =>
          streamChat(body, {
            ...opts,
            baseUrl: base,
            authHeaders: auth.chatAuthHeaders,
          }),
      },
    );
  await assert.rejects(call(), { status: 401 });
  assert.equal(issued, 2);
  assert.equal(posts, 1);
  assert.equal(await auth.getChatToken(), "ticket-3");
});
test("a delayed 401 cannot erase another account or block v3 readback and cancellation", async () => {
  let issued = 0,
    finish;
  let account = "A";
  const auth = createChatAuth({
    groupware: true,
    getSession: () => account,
    root: "https://issuer.invalid",
    jwtExpMs: () => null,
    fetchImpl: async () =>
      Response.json({ access_token: "ticket-" + ++issued, expires_in: 600 }),
  });
  const base = "https://service.invalid";
  const send = auth.bindStream(
    base,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = send(base + "/api/chat/v2/stream", {
    method: "POST",
    headers: await auth.chatAuthHeaders(),
  });
  account = "B";
  assert.equal(await auth.getChatToken(), "ticket-2");
  finish(new Response(null, { status: 401 }));
  await pending;
  assert.equal(await auth.getChatToken(), "ticket-2");
  const view = auth.bindStream(
    base,
    async () => new Response(null, { status: 200 }),
  );
  for (const [path, method] of [
    ["/events?after=2", "GET"],
    ["/cancel", "POST"],
    ["/offer", "POST"],
  ])
    assert.equal(
      (await view(base + "/api/chat/v3/turns/fixture" + path, { method }))
        .status,
      200,
    );
});
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const tick = () => new Promise((r) => setImmediate(r));

test("report credentials and chat tickets use only the report window session", () => {
  const session = transformed["src/api/session.js"];
  assert.ok(session.includes("return window.sessionStorage;"));
  assert.ok(!session.includes("window.localStorage"));
  const auth = plugin.load("\0virtual:factor-report-auth");
  assert.ok(auth.includes("globalThis.sessionStorage"));
  assert.ok(!auth.includes("globalThis.localStorage"));
  assert.throws(
    () =>
      plugin.transform(
        source("src/api/session.js").replace(
          "window.localStorage",
          "somethingElse",
        ),
        "/src/api/session.js",
      ),
    /window-scoped session/,
  );
});

test("report design preserves the pinned script, control bindings and calendar styles", () => {
  const path = "src/views/reports/Generate.vue";
  const before = source(path).replaceAll("\r\n", "\n");
  const after = transformed[path];
  const controls = (s) =>
    [
      ...s.matchAll(
        /\s((?:v-model|@click|@keydown[\w.]*|:disabled|:disabledDates|:inputId|:loading|:minDate|:maxDate)="[^"]*")/g,
      ),
    ]
      .map((m) => m[1])
      .sort();
  const standardizeId = (v) =>
    v.replace("`fmt-${f.value}`", "'fmt-' + f.value");
  const expected = controls(before).map(standardizeId);
  if (!expected.includes('@keydown.space.prevent="selectKind(k)"'))
    expected.push('@keydown.space.prevent="selectKind(k)"');
  assert.deepEqual(controls(after).map(standardizeId).sort(), expected.sort());
  assert.ok(controls(after).includes('@click="submit"'));
  assert.equal(
    after.slice(0, after.indexOf("<template>")),
    before.slice(0, before.indexOf("<template>")),
  );
  assert.equal(
    after.slice(after.indexOf("</style>")),
    before.slice(before.indexOf("</style>")),
  );
  assert.ok(
    after.includes('class="gen-grid"') &&
      after.includes('aria-labelledby="step1"'),
  );
  assert.throws(
    () =>
      plugin.transform(
        before.replace('@click="submit"', '@click="skip"'),
        "/pinned/" + path,
      ),
    /generate mismatch/,
  );
});

test("all pinned modules transform without editing the original app and require every hook", () => {
  plugin.buildEnd();
  assert.throws(
    () => reportAdapterPlugin().buildEnd(),
    /Missing report adapters/,
  );
  assert.throws(
    () => plugin.transform("changed upstream", "/src/api/chat.js"),
    /mismatch/,
  );
  assert.equal(plugin.transform("unrelated", "/src/App.vue"), undefined);
  assert.equal(
    plugin.transform(
      "subrequest",
      "/src/layout/AppSidebar.vue?vue&type=script",
    ),
    undefined,
  );
  assert.ok(
    transformed["src/layout/AppSidebar.vue"].includes(
      "리포트 웹 {{ version }}",
    ),
  );
  assert.ok(
    transformed["src/main.js"].includes(
      "router.isReady().then(startReportBridge)",
    ),
  );
  // SPA navigation is owned by the bridge (allowed paths, acknowledgement), not a bare listener.
  assert.ok(!transformed["src/main.js"].includes("factor:navigate"));
  const entry = plugin.load(plugin.resolveId("virtual:factor-report-entry"));
  assert.ok(
    entry.includes("import router from '@/router'") &&
      entry.includes("navigate: path => router.push(path)"),
  );
  assert.ok(source("src/router/index.js").includes("export default router;"));
  assert.ok(
    transformed["src/api/chat.js"].includes("error.ticketFailure = reason;"),
  );
  assert.ok(
    !transformed["src/components/auth/AuthShell.vue"].includes(
      "<ReportDesktopBar />",
    ),
  );
  assert.ok(
    transformed["src/layout/AppSidebar.vue"].includes("<ReportDesktopBar />"),
  );
  assert.ok(
    transformed["src/components/auth/AuthShell.vue"].includes(
      ".auth-shell .auth-brand { display:none; }",
    ),
  );
  assert.ok(
    transformed["src/layout/shell.js"].includes(
      "const MOBILE_QUERY = '(min-width: 0px)';",
    ),
  );
  assert.ok(
    transformed["src/views/reports/Chat.vue"].includes(".cc-box:focus-within"),
  );
  const thread = transformed["src/components/chat/ChatThread.vue"];
  const rail = plugin.resolveId(
    "./FactorRail.vue",
    "/pinned/src/components/chat/ChatThread.vue",
  );
  assert.ok(plugin.load(rail).includes('data-testid="conversation-rail"'));
  assert.ok(
    thread.includes("railTurns.length>1") &&
      thread.includes(':target="scrollEl()"'),
  );
  assert.ok(
    thread.includes('@jump="measure"') &&
      thread.includes(':streaming="messages.at(-1)'),
  );
  assert.ok(!thread.includes("localStorage") && !thread.includes("invoke("));
  assert.ok(source("src/main.js").includes("app.mount('#app');"));
  assert.ok(!source("src/main.js").includes("startReportBridge"));
});

test("real transformed auth gate rejects missing headers", async () => {
  const code = transformed["src/api/chat.js"];
  const start = code.indexOf("export const chatAuthHeaders =");
  const end = code.indexOf("export const hasChatIdentity", start);
  const { chatAuthHeaders } = await importData(
    `class ChatApiError extends Error { constructor(kind, status) {super(kind); this.status = status} }; const chatAuth = {chatAuthHeaders: async () => ({})};\n${code.slice(start, end)}`,
  );
  await assert.rejects(chatAuthHeaders(), {
    status: 0,
    ticketFailure: "session",
  });
});

test("cancel during token fetch aborts issuance and never posts chat", async () => {
  const c = new AbortController();
  let tokenSignal,
    posts = 0;
  const auth = createChatAuth({
    groupware: true,
    root: "offline",
    getSession: () => "A",
    jwtExpMs: () => null,
    fetchImpl: (_url, opts) => {
      tokenSignal = opts.signal;
      return new Promise(() => {});
    },
  });
  const pending = streamChat(
    { message: "question" },
    {
      signal: c.signal,
      authHeaders: async (opts) => {
        const headers = await auth.chatAuthHeaders(opts);
        if (!headers.Authorization) throw new ChatApiError("unavailable", 401);
        return headers;
      },
      fetchImpl: async () => {
        posts++;
        assert.fail("must not post");
      },
    },
  );
  c.abort();
  assert.equal((await pending).outcome, "stopped");
  assert.equal(tokenSignal.aborted, true);
  assert.equal(posts, 0);
});

test("total timeout includes token issuance and never posts chat", async () => {
  const auth = createChatAuth({
    groupware: true,
    root: "offline",
    getSession: () => "A",
    jwtExpMs: () => null,
    fetchImpl: () => new Promise(() => {}),
  });
  await assert.rejects(
    streamChat(
      {},
      {
        timeouts: { total: 5 },
        authHeaders: async (opts) => {
          const headers = await auth.chatAuthHeaders(opts);
          if (!headers.Authorization)
            throw new ChatApiError("unavailable", 401);
          return headers;
        },
        fetchImpl: () => assert.fail("must not post"),
      },
    ),
    { kind: "timeout" },
  );
});

test("late HTTP response after stop is cancelled without conversation or text callbacks", async () => {
  const c = new AbortController(),
    response = deferred();
  let cancelled = false;
  const pending = streamChat(
    {},
    {
      signal: c.signal,
      authHeaders: async () => ({ Authorization: "Bearer mock" }),
      fetchImpl: () => response.promise,
      onEvent: () => assert.fail(),
      onConversationId: () => assert.fail(),
    },
  );
  await tick();
  c.abort();
  response.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { "X-Conversation-Id": "late" } },
    ),
  );
  assert.equal((await pending).outcome, "stopped");
  assert.equal(cancelled, true);
});

test("typed SSE uses real parser, handles split chunks and explicit done", async () => {
  const events = [],
    ids = [];
  const wire =
    'data: {"type":"text","payload":{"text":"hello"}}\n\ndata: {"type":"done","payload":{}}\n\ndata: [DONE]\n\n';
  const body = new ReadableStream({
    start(controller) {
      for (let i = 0; i < wire.length; i += 7)
        controller.enqueue(new TextEncoder().encode(wire.slice(i, i + 7)));
      controller.close();
    },
  });
  const result = await streamChat(
    {},
    {
      authHeaders: async () => ({ Authorization: "Bearer mock" }),
      fetchImpl: async () =>
        new Response(body, {
          headers: { "X-Conversation-Id": "conversation" },
        }),
      onEvent: (e) => events.push(e),
      onConversationId: (id) => ids.push(id),
    },
  );
  assert.equal(result.outcome, "done");
  assert.deepEqual(
    events.map((x) => x.type),
    ["text", "done", "[DONE]"],
  );
  assert.deepEqual(ids, ["conversation"]);
});

test("stopping while reader is pending suppresses late frames and releases reader", async () => {
  const c = new AbortController(),
    events = [];
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"type":"text","payload":{"text":"first"}}\n\n',
        ),
      );
    },
    cancel() {
      cancelled = true;
    },
  });
  const pending = streamChat(
    {},
    {
      signal: c.signal,
      fetchImpl: async () => new Response(body),
      authHeaders: async () => ({ Authorization: "Bearer mock" }),
      onEvent: (e) => events.push(e),
    },
  );
  await tick();
  c.abort();
  assert.equal((await pending).outcome, "stopped");
  assert.equal(cancelled, true);
  assert.equal(events.length, 1);
});

test(
  "loopback SSE delivers Korean deltas before completion, does not replay a 502 and rejects a cut stream",
  { timeout: 10000 },
  async (t) => {
    let tries = 0;
    const requests = [],
      events = [],
      first = deferred(),
      resume = deferred();
    const peer = createServer(async (req, res) => {
      requests.push([req.url, req.method, req.headers.authorization]);
      req.resume();
      if (++tries === 1) {
        res.writeHead(502);
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      res.write('data: {"type":"text","payload":{"text":"생산"}}\n\n');
      if (tries > 2) {
        res.end();
        return;
      }
      await resume.promise;
      const second = Buffer.from(
        'data: {"type":"text","payload":{"text":"실적"}}\n\ndata: {"type":"done","payload":{}}\n\ndata: [DONE]\n\n',
      );
      const cut = second.indexOf("실") + 1;
      res.write(second.subarray(0, cut));
      await tick();
      res.end(second.subarray(cut));
    });
    t.after(() => {
      resume.resolve();
      peer.closeAllConnections();
      peer.close();
    });
    peer.listen(0, "127.0.0.1");
    await once(peer, "listening");
    const opts = {
      baseUrl: "http://127.0.0.1:" + peer.address().port,
      authHeaders: async () => ({ Authorization: "Bearer local-fixture" }),
      onEvent: (e) => {
        events.push(e.payload?.text || e.type);
        first.resolve();
      },
    };
    await assert.rejects(streamChat({ message: "전송 실패" }, opts), {
      status: 502,
    });
    assert.equal(tries, 1);
    const pending = streamChat({ message: "테스트" }, opts);
    await first.promise;
    assert.deepEqual(events, ["생산"]);
    resume.resolve();
    assert.equal((await pending).outcome, "done");
    assert.deepEqual(events, ["생산", "실적", "done", "[DONE]"]);
    assert.equal((await streamChat({ message: "중단" }, opts)).outcome, "cut");
    assert.deepEqual(
      requests,
      Array.from({ length: 3 }, () => [
        "/api/chat/v2/stream",
        "POST",
        "Bearer local-fixture",
      ]),
    );
  },
);
test("The embedded Report keeps text timestamps and still formats numeric and rate columns", () => {
  const code = transformed["src/lib/chat/reportCards.js"];
  assert.match(code, /c.kind === 'text' \? 'text'/);
  const expr = code.match(/const cellText = (.*);/u)?.[1];
  assert.ok(expr);
  const render = Function(
    "txt",
    "num",
    "fmtRate",
    "fmtNumber",
    "return " + expr,
  )(
    String,
    Number,
    (v) => v + "%",
    (v) => v.toLocaleString("en-US"),
  );
  assert.equal(
    render({ kind: "text" }, "2026-11-25 17:30<br/>당일<BR />확인"),
    "2026-11-25 17:30\n당일\n확인",
  );
  assert.equal(render({ kind: "text" }, "0.001"), "0.001");
  assert.equal(render({ kind: "number" }, "1234"), "1,234");
  assert.equal(render({ kind: "rate" }, "78.3"), "78.3%");
  assert.throws(
    () =>
      plugin.transform(
        "upstream changed",
        "/pinned/src/lib/chat/reportCards.js",
      ),
    /mismatch/,
  );
});
test("Only the site build routes a Report issue image through its authenticated native viewer", async () => {
  const site = reportAdapterPlugin({ seohanSite: true });
  const path = "src/components/chat/cards/ChatIssuesCard.vue";
  const file = "/pinned/" + path;
  const pinned = source(path);
  const { code } = site.transform(pinned, file);
  assert.match(code, /FactorIssuePhoto :item="images\[i\]" :read="readPhoto"/);
  assert.doesNotMatch(code, /<img\b|:href=|broken\.has/);
  const view = site.resolveId("./FactorIssuePhoto.vue", file);
  assert.match(site.load(view), /issue-photo/);
  assert.equal(plugin.resolveId("./FactorIssuePhoto.vue", file), undefined);
  assert.throws(
    () => site.transform(pinned.replace("it.photo &&", "false &&"), file),
    /mismatch/,
  );
  const expr = code.match(
    /async function readPhoto\(address\) \{[^]*?\n\}/u,
  )?.[0];
  assert.ok(expr);
  let active = "";
  const calls = [];
  const read = Function(
    "getToken",
    "invoke",
    "return " + expr,
  )(
    () => active,
    async (...args) => {
      calls.push(args);
      return "fixture";
    },
  );
  await assert.rejects(read("image"), /session/);
  assert.deepEqual(calls, []);
  active = "first";
  const old = read("image");
  active = "second";
  await assert.rejects(old, /session/);
  assert.equal(await read("image"), "fixture");
  assert.deepEqual(
    calls,
    Array(2).fill(["report_issue_photo", { address: "image" }]),
  );
});

// Claude in FACTOR's chat box, on the renderer side: the client that streams
// the pieces of one answer and the harness turn it fills. The IPC boundary is
// faked; no program starts and nothing leaves the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as vue from "vue";
import * as businessCopy from "../src/business-copy.mjs";
import * as legacySchema from "../src/legacy-schema.mjs";
import * as activity from "../src/tool-activity.mjs";
import * as conversationTitle from "../src/conversation-title.mjs";
import * as langgraph from "@langchain/langgraph/web";

const turnGraph = moduleFor("turn-graph", {
  "@langchain/langgraph/web": langgraph,
});
import * as reportRead from "../src/report-read.mjs";

// Plain helpers a newer harness or chat client imports; loaded only when one
// is asked for, so the same test runs before and after they exist.
const helpers = {
  "./conversation-title.mjs": () => conversationTitle,
  "./turn-graph": () => turnGraph,
  "./chat-safety": () => moduleFor("chat-safety"),
  "./chat-history": () => moduleFor("chat-history"),
  "./example-context": () => moduleFor("example-context"),
  "./clarification": () =>
    moduleFor("clarification", { "./legacy-schema.mjs": legacySchema }),
};

// Transpile a renderer module with its imports and timers supplied here.
function moduleFor(file, deps = {}, timers = {}) {
  const source = readFileSync(
    new URL("../src/" + file + ".ts", import.meta.url),
    "utf8",
  );
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const result = {};
  Function(
    "require",
    "exports",
    "setTimeout",
    "clearTimeout",
    code,
  )(
    (id) => {
      if (id === "./business-copy.mjs") return businessCopy;
      if (!(id in deps) && id in helpers) return helpers[id]();
      if (!(id in deps)) throw Error("Unexpected import " + id);
      return deps[id];
    },
    result,
    timers.set ?? setTimeout,
    timers.clear ?? clearTimeout,
  );
  return result;
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A channel as the renderer holds it: the handler is set, the IPC calls it.
class Channel {
  onmessage = () => {};
}
function agentModule(invoke) {
  return moduleFor("agent-link", {
    "./claude-models": moduleFor("claude-models"),
    "@tauri-apps/api/core": { Channel, invoke },
    vue,
    "./tool-activity.mjs": activity,
  });
}
const agent = agentModule(async () => null);

test("The chat client streams the pieces in order and hands over the checked answer", async () => {
  const calls = [];
  let reply = { text: "첫 답변" };
  let sink;
  const client = agentModule(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd !== "agent_chat") return null;
    sink = args.sink;
    sink.onmessage("첫 ");
    sink.onmessage(42);
    sink.onmessage("x".repeat(16385));
    sink.onmessage("답변");
    if (typeof reply === "function") return reply();
    return reply;
  }).createClaudeChat(7);
  const pieces = [];
  const turn = { id: "t-1", question: "질문", phase: "streaming" };
  assert.deepEqual(
    await client.ask(turn, "c-1", (piece) => pieces.push(piece)),
    { text: "첫 답변" },
  );
  assert.deepEqual(pieces, ["첫 ", "답변"]);
  // The command gets the login generation, the question and the channel.
  assert.equal(calls[0][0], "agent_chat");
  assert.deepEqual(Object.keys(calls[0][1]).sort(), [
    "generation",
    "input",
    "sink",
  ]);
  assert.equal(calls[0][1].generation, 7);
  // With the model and effort picked: Opus 5.5 at high until another.
  assert.deepEqual(calls[0][1].input, {
    id: "t-1",
    conversation: "c-1",
    text: "질문",
    model: "claude-opus-5-5",
    effort: "high",
  });
  // A piece that comes after the answer is not shown.
  sink.onmessage("늦은 조각");
  assert.deepEqual(pieces, ["첫 ", "답변"]);
  // The answer must be text within FACTOR's limit.
  for (const bad of [
    null,
    {},
    { text: "" },
    { text: " \n" },
    { text: 3 },
    { text: "x".repeat(131073) },
  ]) {
    reply = bad;
    await assert.rejects(
      client.ask(turn, "c-1", () => {}),
      (e) => e === "AGENT_CHAT_BROKEN",
    );
  }
  // A refusal passes through as its code, for the harness to read.
  reply = () => Promise.reject("AGENT_CHAT_SIGNED_OUT");
  await assert.rejects(
    client.ask(turn, "c-1", () => {}),
    (e) => e === "AGENT_CHAT_SIGNED_OUT",
  );
  // Stopping names the login and the turn, nothing else.
  calls.length = 0;
  await client.stop("t-9");
  assert.deepEqual(calls, [["agent_chat_stop", { generation: 7, id: "t-9" }]]);
  assert.deepEqual(
    client.problem("AGENT_CHAT_SIGNED_OUT"),
    agent.chatProblem("AGENT_CHAT_SIGNED_OUT"),
  );
});

test("An answer with company data asks for it and passes each read on, checked", async () => {
  const calls = [];
  const client = agentModule(async (cmd, args) => {
    calls.push([cmd, args]);
    for (const message of [
      { tool: { id: "1", name: "query_metric", state: "running" } },
      { tool: { id: "1", name: "query_metric", state: "completed" } },
      { tool: { id: "2", name: "api_token", state: "running" } },
      { tool: { id: "5", name: "query_metric", state: "running", rows: [1] } },
      { tool: { id: "9", name: "query_metric", state: "running" } },
      { tool: { id: "3", name: "../x", state: "running" } },
      { tool: { id: "4", name: "query_metric", state: "observed" } },
      { data: "unavailable" },
      [{ tool: {} }],
      "답",
    ])
      args.sink.onmessage(message);
    return {
      text: "답변",
      unread: true,
      calls: [
        { id: "1", name: "query_metric", state: "completed" },
        { id: "2", name: "api_token", state: "failed" },
        { id: "0", name: "query_metric", state: "failed" },
      ],
    };
  }).createClaudeChat(3);
  const reads = [];
  const pieces = [];
  const reply = await client.ask(
    { id: "t-2", question: "어제 불량률" },
    "c-2",
    (piece) => pieces.push(piece),
    { reads: true, read: (event) => reads.push(event) },
  );
  assert.deepEqual(reply, { text: "답변", unread: true });
  assert.equal(calls[0][1].input.data, true);
  assert.deepEqual(pieces, ["답"]);
  const read = (id, name, state) => ({ kind: "integration", name, state, id });
  assert.deepEqual(reads, [
    read("1", "query_metric", "running"),
    read("1", "query_metric", "completed"),
    // A name that reads like a secret shows as a connection only.
    read("2", "MCP", "running"),
    // Only the number, the name and the state cross.
    read("5", "query_metric", "running"),
    // The last state of each read comes with the answer too.
    read("1", "query_metric", "completed"),
    read("2", "MCP", "failed"),
  ]);
  // Without company data the question carries no such word.
  calls.length = 0;
  await client.ask({ id: "t-3", question: "요약" }, "c-2", () => {});
  assert.ok(!("data" in calls[0][1].input));
  assert.equal(
    agent.chatProblem("AGENT_CHAT_DATA").line,
    "회사 데이터 연결 확인 필요 · 기업 MCP 다시 연결 또는 회사 데이터 조회 끄기",
  );
});

test("A company opens reads to Claude by name and title only", () => {
  const { claudeData } = moduleFor("company-chat", {
    "@tauri-apps/api/core": { invoke: async () => null },
    vue,
    "./report-read.mjs": reportRead,
    "./api": { cancelRequest: async () => {} },
    "./graph-preview": {},
    "./legacy-schema.mjs": legacySchema,
  });
  const tools = [
    { name: "metric_catalog", title: "지표 목록" },
    { name: "query_metric", title: "" },
  ];
  assert.deepEqual(claudeData({ name: "예시 제조", tools }), {
    name: "예시 제조",
    allowed: false,
    tools,
  });
  assert.equal(
    claudeData({ name: "회사", tools, allowed: true }).allowed,
    true,
  );
  assert.equal(
    claudeData({ name: "회사", tools, allowed: "true" }).allowed,
    false,
  );
  for (const bad of [
    null,
    [],
    "예시 제조",
    { name: "", tools },
    { name: "예시 제조", tools: [] },
    { name: "예시 제조", tools: [{ name: "bad name", title: "" }] },
    { name: "예시 제조", tools: [{ name: "a", title: "x".repeat(41) }] },
    { name: "예시 제조", tools: Array(9).fill({ name: "a", title: "" }) },
  ])
    assert.equal(claudeData(bad), null, JSON.stringify(bad));
});

test("The model and effort picked go with the next answer, from closed lists", async () => {
  const sent = [];
  const mod = agentModule(async (cmd, args) => {
    if (cmd === "agent_chat")
      sent.push(args.input.model + " " + args.input.effort);
    return { text: "답변" };
  });
  const client = mod.createClaudeChat(1);
  const turn = { id: "t-1", question: "질문" };
  await client.ask(turn, "c-1", () => {});
  mod.pickModel("claude-sonnet-5-5");
  mod.pickEffort("max");
  await client.ask(turn, "c-1", () => {});
  // Nothing outside the lists becomes a pick.
  for (const odd of ["--settings", "opus", "claude-opus-4-8", "Opus 5.5", ""])
    mod.pickModel(odd);
  for (const odd of ["ultracode", "High", "--max", ""]) mod.pickEffort(odd);
  await client.ask(turn, "c-1", () => {});
  // Haiku 4.5 takes no effort level: none goes with it.
  mod.pickModel("claude-haiku-4-5");
  await client.ask(turn, "c-1", () => {});
  mod.pickModel("claude-fable-5-2");
  await client.ask(turn, "c-1", () => {});
  assert.deepEqual(sent, [
    "claude-opus-5-5 high",
    "claude-sonnet-5-5 max",
    "claude-sonnet-5-5 max",
    "claude-haiku-4-5 null",
    "claude-fable-5-2 max",
  ]);
});

test("A pick kept by the earlier version reads as the model it stood for", () => {
  const kept = { "factor.claude-model": "fable", "factor.claude-effort": "x" };
  globalThis.localStorage = {
    getItem: (key) => kept[key] ?? null,
    setItem: (key, value) => (kept[key] = value),
  };
  try {
    const mod = agentModule(async () => null);
    assert.equal(mod.claudeModel.value, "claude-fable-5-2");
    assert.equal(mod.claudeEffort.value, "high");
    mod.pickModel("claude-haiku-5-5");
    mod.pickEffort("low");
    assert.deepEqual(kept, {
      "factor.claude-model": "claude-haiku-5-5",
      "factor.claude-effort": "low",
    });
  } finally {
    delete globalThis.localStorage;
  }
});

function fakeClaude() {
  const asked = [];
  const stopped = [];
  let respond = async (_turn, _conversation, delta) => {
    delta("답");
    return { text: "답" };
  };
  return {
    asked,
    stopped,
    set: (fn) => (respond = fn),
    client: {
      ask(turn, conversation, delta, read) {
        asked.push({ id: turn.id, question: turn.question, conversation });
        return respond(turn, conversation, delta, read);
      },
      stop: async (id) => void stopped.push(id),
      problem: agent.chatProblem,
    },
  };
}
function harnessWith(t, claude, extra = {}) {
  const tasks = new Map();
  const calls = [];
  const profile = vue.ref({
    identifier: "fixture",
    track: "cloud",
    approved: [],
    api: null,
    chat: null,
    policyStatus: "valid",
  });
  const invoke = async (cmd) => {
    calls.push(cmd);
    if (cmd === "workspace") return profile.value;
  };
  const core = { invoke, Channel: class {} };
  const api = moduleFor("api", { "@tauri-apps/api/core": core });
  const { useHarness } = moduleFor(
    "harness",
    {
      "@tauri-apps/api/core": core,
      "./api": api,
      "./planner": moduleFor("planner"),
      "./seohan": moduleFor("seohan"),
      "./chat-timing": moduleFor("chat-timing"),
      "./factor-chat": moduleFor("factor-chat", {
        "@tauri-apps/api/core": core,
        "./legacy-schema.mjs": legacySchema,
      }),
      "./tool-activity.mjs": activity,
      "./answer-insights": moduleFor("answer-insights"),
      "./report-context": moduleFor("report-context"),
      "./graph-preview": moduleFor("graph-preview", {
        "./legacy-schema.mjs": legacySchema,
      }),
      vue: { ...vue, onUnmounted: vue.onScopeDispose },
    },
    {
      set(fn, ms) {
        tasks.set(fn, ms);
        return fn;
      },
      clear(key) {
        tasks.delete(key);
      },
    },
  );
  const usage = [];
  // FACTOR's own chat must not be asked while Claude is picked.
  const factor = {
    ask: async () => {
      throw Error("FACTOR chat asked");
    },
    abort: async () => {},
  };
  const scope = vue.effectScope();
  const h = scope.run(() =>
    useHarness(
      profile,
      async () => {},
      (kind) => usage.push(kind),
      {
        claude,
        factor,
        ...extra,
      },
    ),
  );
  t.after(() => scope.stop());
  return {
    h,
    calls,
    usage,
    tick(ms) {
      for (const [fn, delay] of [...tasks])
        if (ms >= delay) {
          tasks.delete(fn);
          fn();
        }
    },
  };
}

test("Automation reruns can only share their own result and stay out of company routing", async (t) => {
  const fake = fakeClaude();
  const reads = [];
  let session = "1111111111111111";
  const latest = "2222222222222222";
  const threads = [];
  const { h } = harnessWith(t, fake.client, {
    company: { plan: (q) => void reads.push(q) },
    runs: {
      threads: () => threads,
      take: (q) =>
        q.startsWith("다시")
          ? { kind: "run", conditions: [], rest: "요약해줘" }
          : undefined,
      start: async (turn) => {
        turn.run = { automation: "demo", scheduled: false, session: latest };
        return "";
      },
      ended: async () => {},
      share: (thread) => (thread.share === false ? undefined : session),
      said: () => {},
    },
  });
  h.open({
    id: crypto.randomUUID(),
    automation: "demo",
    title: "조건별 조회",
    target: "claude",
    draft: "",
    turns: [],
  });
  await h.send("다시 실행하고 요약해줘");
  assert.equal(h.active.phase, "failed");
  assert.match(h.active.answer, /이번 실행 결과/);
  assert.equal(fake.asked.length, 0);

  session = latest;
  await h.send("다시 실행하고 요약해줘");
  assert.equal(h.active.share, latest);
  assert.equal(h.active.phase, "done");
  h.current.share = false;
  await h.send("다시 실행하고 요약해줘");
  assert.equal(h.active.share, undefined);
  assert.equal(fake.asked.length, 2);
  h.changeTarget("factor");
  await h.send("우리 공장 생산현황 확인해");
  assert.equal(h.active.askAccount, true);
  assert.deepEqual(reads, []);
  assert.equal(fake.asked.length, 2);
  assert.equal(h.current.title, "조건별 조회");
  const previous = h.current;
  threads.push(previous);
  h.changeTarget("company");
  previous.draft = "회사 질문 초안";
  previous.turns.push({ id: "company", enterprise: "company" });
  h.newChat();
  h.forgetCompany("company");
  assert.equal(previous.target, "factor");
  assert.equal(previous.draft, "");
  assert.equal(previous.savedDrafts.company, undefined);
  assert.equal(
    previous.turns.some((turn) => turn.id === "company"),
    false,
  );
  assert.equal(previous.turns.filter((turn) => !!turn.run).length, 3);
  assert.equal(previous.title, "조건별 조회");
});

test("Claude picked: one send, one streamed answer from the user's own account", async (t) => {
  const fake = fakeClaude();
  const x = harnessWith(t, fake.client);
  x.h.changeTarget("claude");
  const seen = [];
  fake.set(async (_turn, _conversation, delta) => {
    delta("첫 ");
    seen.push([x.h.active.phase, x.h.active.answer]);
    delta("답변");
    seen.push([x.h.active.phase, x.h.active.answer]);
    return { text: "첫 답변" };
  });
  await x.h.send("  주간 회의 안건 정리  ");
  const turn = x.h.active;
  assert.equal(turn.source, "account");
  assert.equal(turn.phase, "done");
  assert.equal(turn.answer, "첫 답변");
  assert.deepEqual(seen, [
    ["streaming", "첫 "],
    ["streaming", "첫 답변"],
  ]);
  assert.deepEqual(fake.asked, [
    {
      id: turn.id,
      question: "주간 회의 안건 정리",
      conversation: x.h.current.id,
    },
  ]);
  assert.equal(x.h.busy, false);
  // No usage meter, and no other chat, server or tool call.
  assert.deepEqual(x.usage, []);
  for (const cmd of [
    "factor_chat",
    "submit_chat",
    "stop_chat",
    "subscribe_report",
    "field_request",
    "mcp_request",
    "agent_chat",
  ])
    assert.ok(!x.calls.includes(cmd), cmd);
  // The same FACTOR conversation goes on; a new one has its own.
  await x.h.send("이어서");
  assert.equal(fake.asked[1].conversation, fake.asked[0].conversation);
  x.h.newChat();
  x.h.changeTarget("claude");
  await x.h.send("새 대화");
  assert.notEqual(fake.asked[2].conversation, fake.asked[0].conversation);
  // FACTOR's own chat stays the default target, and never gets the turn.
  x.h.newChat();
  assert.equal(x.h.current.target, undefined);
});

test("Claude reads company data: each read in the turn, a longer limit, a note when none could run", async (t) => {
  const fake = fakeClaude();
  fake.client.reads = () => true;
  const x = harnessWith(t, fake.client);
  x.h.changeTarget("claude");
  const read = (id, name, state) => ({ kind: "integration", name, state, id });
  let live;
  fake.set(async (_turn, _conversation, delta, report) => {
    report(read("1", "query_metric", "running"));
    live = x.h.active.activity.items.map((i) => [i.origin, i.name, i.state]);
    report(read("1", "query_metric", "completed"));
    report(read("2", "metric_catalog", "running"));
    delta("답변");
    return { text: "답변", unread: true };
  });
  await x.h.send("어제 가공 라인 불량률");
  const turn = x.h.active;
  assert.deepEqual(live, [["mcp", "query_metric", "running"]]);
  assert.equal(turn.phase, "done");
  assert.equal(turn.source, "account");
  // A read still open when the answer ends closes with it.
  assert.deepEqual(
    turn.activity.items.map((i) => [i.origin, i.name, i.state]),
    [
      ["mcp", "query_metric", "completed"],
      ["mcp", "metric_catalog", "completed"],
    ],
  );
  assert.equal(activity.summarize(turn.activity), "도구 호출 · 완료 2건");
  assert.equal(activity.activitySource(turn.activity.items[0]), "승인된 MCP");
  assert.equal(activity.activityTitle(turn.activity.items[0]), "지표 조회");
  assert.equal(turn.intro, "FACTOR 데이터 연결 실패 · 조회 없이 작성한 답변");
  // The user's approvals take time: ten minutes before the turn gives up.
  fake.set(() => new Promise(() => {}));
  void x.h.send("응답 없음");
  await flush();
  const late = x.h.active;
  x.tick(310000);
  assert.equal(late.phase, "streaming");
  x.tick(610000);
  assert.equal(late.phase, "failed");
  assert.equal(late.answer, "Claude 답변 시간 초과 · 다시 시도");
});

test("Claude refusals: AI 공급자 계정 for the account, Claude's own words otherwise, a stop is a stop", async (t) => {
  const fake = fakeClaude();
  const x = harnessWith(t, fake.client);
  x.h.changeTarget("claude");
  fake.set(async () => Promise.reject("AGENT_CHAT_SIGNED_OUT"));
  await x.h.send("질문");
  assert.equal(x.h.active.phase, "setup");
  assert.equal(x.h.active.needsAccount, true);
  assert.equal(
    x.h.active.answer,
    "Claude 계정 연결 필요 · AI 공급자 계정에서 계정 연결",
  );
  fake.set(async () => Promise.reject("AGENT_ACK"));
  await x.h.send("질문 2");
  assert.equal(x.h.active.phase, "setup");
  assert.equal(
    x.h.active.answer,
    "본인 계정 확인 필요 · AI 공급자 계정에서 계정 연결",
  );
  fake.set(async () =>
    Promise.reject("AGENT_CHAT_CLAUDE:You've hit your limit · resets 3pm"),
  );
  await x.h.send("질문 3");
  assert.equal(x.h.active.phase, "failed");
  assert.ok(!x.h.active.needsAccount);
  assert.equal(x.h.active.answer, "Claude 사용 한도 도달 · 오후 3시에 초기화");
  fake.set(async () => Promise.reject(new Error("C:\\Users\\Kim secret")));
  await x.h.send("질문 4");
  assert.equal(x.h.active.answer, "Claude 답변 수신 실패 · 다시 시도");

  // Stopped while it answers: the program is asked to stop at once.
  let release;
  fake.set(
    (_turn, _conversation, delta) =>
      new Promise((_resolve, reject) => {
        delta("일부");
        release = () => reject("AGENT_CHAT_CANCELLED");
      }),
  );
  const pending = x.h.send("긴 답");
  await flush();
  const stopped = x.h.active;
  assert.equal(stopped.phase, "streaming");
  assert.equal(stopped.answer, "일부");
  await x.h.cancel();
  assert.deepEqual(fake.stopped, [stopped.id]);
  assert.equal(stopped.phase, "cancelled");
  release();
  await pending;
  assert.equal(stopped.phase, "cancelled");

  // Too long: the turn's own time limit stops it the same way.
  fake.set(() => new Promise(() => {}));
  void x.h.send("응답 없음");
  await flush();
  const late = x.h.active;
  x.tick(310000);
  assert.equal(late.phase, "failed");
  assert.equal(late.answer, "Claude 답변 시간 초과 · 다시 시도");
  assert.deepEqual(fake.stopped, [stopped.id, late.id]);
  assert.equal(x.h.busy, false);
});

test("FACTOR's own chat never carries a Claude answer, and the reply streams as FACTOR's does", () => {
  const { factorHistory } = moduleFor("factor-chat", {
    "@tauri-apps/api/core": {},
    "./legacy-schema.mjs": legacySchema,
  });
  const factor = {
    question: "요약",
    answer: "요약입니다",
    source: "factor",
    phase: "done",
  };
  const claude = {
    question: "클로드 질문",
    answer: "클로드 답",
    source: "account",
    phase: "done",
  };
  assert.deepEqual(factorHistory([factor, claude, factor]), [
    { question: "요약", answer: "요약입니다" },
    { question: "요약", answer: "요약입니다" },
  ]);
  const { liveServerReply } = moduleFor("chat-timing");
  assert.equal(
    liveServerReply({ source: "account", phase: "streaming", timing: {} }),
    true,
  );
  assert.equal(
    liveServerReply({ source: "account", phase: "done", timing: {} }),
    false,
  );
});

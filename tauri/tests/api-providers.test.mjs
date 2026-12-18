// API 공급자 on the renderer side: the settings requests, the refusal lines,
// and the chat client that has the picked API answer instead of Claude Code.
// The IPC boundary is faked; nothing leaves the test and no key is real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as vue from "vue";
import * as activity from "../src/tool-activity.mjs";

function moduleFor(file, deps = {}) {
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
    code,
  )((id) => {
    if (!(id in deps)) throw Error("Unexpected import " + id);
    return deps[id];
  }, result);
  return result;
}
class Channel {
  onmessage = () => {};
}
function load(invoke) {
  const tauri = { "@tauri-apps/api/core": { Channel, invoke } };
  const agent = moduleFor("agent-link", {
    "./claude-models": moduleFor("claude-models"),
    ...tauri,
    vue,
    "./tool-activity.mjs": activity,
  });
  return moduleFor("api-providers", {
    "./chat-history": moduleFor("chat-history"),
    ...tauri,
    vue,
    "./agent-link": agent,
  });
}
const read = (file) =>
  readFileSync(new URL("../" + file, import.meta.url), "utf8");
const MONO = {
  id: "a1b2c3d4",
  name: "MonoGPT",
  base: "https://monogpt.kr/api/monorouter/v1",
  models: ["gpt-5", "claude-opus-5-5"],
  checkedAt: 1,
  hasKey: true,
};

test("Settings requests carry the key once and the typed models", () => {
  const api = load(async () => null);
  assert.deepEqual(api.typedModels(" gpt-5, claude-opus-5-5\n gpt-5 ,, "), [
    "gpt-5",
    "claude-opus-5-5",
  ]);
  assert.deepEqual(
    api.saveRequest({
      name: " MonoGPT ",
      base: " https://monogpt.kr/api/monorouter/v1 ",
      key: " mono-key-123 ",
      models: "",
    }),
    {
      kind: "save",
      name: "MonoGPT",
      base: "https://monogpt.kr/api/monorouter/v1",
      key: "mono-key-123",
    },
  );
  // Changing a provider: the id, no key when none was typed.
  assert.deepEqual(
    api.saveRequest({
      id: "a1b2c3d4",
      name: "MonoGPT",
      base: MONO.base,
      key: "  ",
      models: "gpt-5",
    }),
    {
      kind: "save",
      id: "a1b2c3d4",
      name: "MonoGPT",
      base: MONO.base,
      models: ["gpt-5"],
    },
  );
  assert.deepEqual(api.apiCopy.preset, {
    name: "MonoGPT",
    base: "https://monogpt.kr/api/monorouter/v1",
  });
});

test("A settings change keeps the list the Rust side returns, errors as lines", async () => {
  let reply = { providers: [MONO] };
  const calls = [];
  const api = load(async (cmd, args) => {
    calls.push([cmd, args]);
    if (typeof reply === "string") throw reply;
    return reply;
  });
  assert.deepEqual(await api.changeApis(3, { kind: "list" }), { ok: true });
  assert.deepEqual(api.apiList.value, [MONO]);
  assert.deepEqual(calls, [
    ["api_providers", { generation: 3, request: { kind: "list" } }],
  ]);
  for (const [code, line] of [
    ["API_KEY", "API 키 확인 필요 · AI 공급자 계정에서 키 다시 등록"],
    ["API_ADDRESS", "API 주소 확인 · https 주소만"],
    ["API_MODELS", "모델 목록을 읽지 못함 · 모델 직접 입력"],
    ["API_FULL", "API 공급자는 4개까지"],
    ["something new", "상태 확인 실패 · 다시 시도"],
  ]) {
    reply = code;
    assert.deepEqual(await api.changeApis(3, { kind: "list" }), {
      ok: false,
      error: line,
    });
  }
  // The list stays as it was after a refusal.
  assert.deepEqual(api.apiList.value, [MONO]);
  assert.equal(
    api.apiError("API_SAID:Insufficient credits\u0007 for gpt-5\u202e"),
    "API · Insufficient credits for gpt-5",
  );
  assert.equal(api.apiError("API_SAID:  "), "상태 확인 실패 · 다시 시도");
});

test("Chat refusals: the key and the provider lead to AI 공급자 계정", () => {
  const api = load(async () => null);
  assert.deepEqual(api.apiProblem("API_KEY"), {
    line: "API 키 확인 필요 · AI 공급자 계정에서 키 다시 등록",
    setup: true,
    cancelled: false,
  });
  assert.equal(api.apiProblem("API_GONE").setup, true);
  assert.equal(api.apiProblem("API_LIMIT").setup, false);
  assert.equal(api.apiProblem("API_CANCELLED").cancelled, true);
  assert.equal(
    api.apiProblem("API_SAID:model not found").line,
    "API · model not found",
  );
  assert.equal(
    api.apiProblem("toString").line,
    "API 답변 수신 실패 · 다시 시도",
  );
});

test("The history an API conversation goes on with: six pairs, 16,000 characters", () => {
  const api = load(async () => null);
  let history = [];
  for (let i = 0; i < 9; i++)
    history = api.nextHistory(history, { question: "q" + i, answer: "a" + i });
  assert.deepEqual(
    history.map((p) => p.question),
    ["q3", "q4", "q5", "q6", "q7", "q8"],
  );
  const long = api.nextHistory(history, {
    question: "가".repeat(5000),
    answer: "나".repeat(9000),
  });
  assert.equal(long.at(-1).question.length, 4000);
  assert.equal(long.at(-1).answer.length, 8192);
  assert.ok(
    long.reduce((n, p) => n + p.question.length + p.answer.length, 0) <= 16000,
  );
});

test("The account client: Claude Code until an API model is picked, then that API", async () => {
  const calls = [];
  const api = load(async (cmd, args) => {
    const { sink: _sink, ...rest } = args ?? {};
    calls.push([cmd, structuredClone(rest)]);
    if (cmd === "agent_chat") return { text: "Claude 답변" };
    if (cmd === "api_chat") {
      args.sink.onmessage("모노 ");
      args.sink.onmessage("답변 " + args.input.history.length);
      return { text: "모노 답변 " + args.input.history.length };
    }
    return null;
  });
  const client = api.createAccountChat(5);
  const turn = (id, question) => ({ id, question, phase: "streaming" });

  // No API yet: Claude Code answers, as before.
  const first = turn("t-1", "첫 질문");
  assert.equal(client.name(first), "Claude");
  assert.deepEqual(await client.ask(first, "c-1", () => {}), {
    text: "Claude 답변",
  });
  assert.equal(first.via, undefined);
  assert.equal(calls[0][0], "agent_chat");

  // An API model picked: it answers, with the conversation so far.
  api.apiList.value = [MONO];
  api.pickApi({ provider: MONO.id, model: "gpt-5" });
  const second = turn("t-2", "모노에 질문");
  assert.equal(client.name(second), "MonoGPT");
  const pieces = [];
  assert.deepEqual(await client.ask(second, "c-1", (p) => pieces.push(p)), {
    text: "모노 답변 0",
  });
  assert.deepEqual(pieces, ["모노 ", "답변 0"]);
  assert.equal(second.via, "MonoGPT · gpt-5");
  assert.equal(client.name(second), "MonoGPT");
  assert.deepEqual(calls.at(-1), [
    "api_chat",
    {
      generation: 5,
      input: {
        id: "t-2",
        provider: MONO.id,
        model: "gpt-5",
        question: "모노에 질문",
        history: [],
      },
    },
  ]);
  const third = turn("t-3", "이어서");
  await client.ask(third, "c-1", () => {});
  assert.deepEqual(calls.at(-1)[1].input.history, [
    { question: "모노에 질문", answer: "모노 답변 0" },
  ]);
  // Another conversation starts with no history.
  await client.ask(turn("t-4", "새 대화"), "c-2", () => {});
  assert.deepEqual(calls.at(-1)[1].input.history, []);

  // Stopping names the command of whoever answered the turn.
  calls.length = 0;
  await client.stop("t-2");
  await client.stop("t-1");
  assert.deepEqual(
    calls.map(([cmd, args]) => [cmd, args.id]),
    [
      ["api_chat_stop", "t-2"],
      ["agent_chat_stop", "t-1"],
    ],
  );
  // Refusals read by their kind.
  assert.equal(client.problem("API_KEY").setup, true);
  assert.equal(
    client.problem("AGENT_CHAT_SIGNED_OUT").line,
    "Claude 계정 연결 필요 · AI 공급자 계정에서 계정 연결",
  );

  // A pick whose provider or model is gone falls back to Claude Code.
  api.apiList.value = [{ ...MONO, models: ["claude-opus-5-5"] }];
  calls.length = 0;
  const fifth = turn("t-5", "다시");
  await client.ask(fifth, "c-1", () => {});
  assert.equal(calls[0][0], "agent_chat");
  assert.equal(fifth.via, undefined);
  api.pickApi(null);
});

test("Only Claude Code reads company data: an API model answers without it", async () => {
  const calls = [];
  const api = load(async (cmd, args) => {
    const { sink: _sink, ...rest } = args ?? {};
    calls.push([cmd, structuredClone(rest)]);
    return cmd === "agent_chat" || cmd === "api_chat" ? { text: "답" } : null;
  });
  let on = true;
  const client = api.createAccountChat(5, () => on);
  const turn = (id) => ({ id, question: "어제 불량률", phase: "streaming" });
  assert.equal(client.reads(), true);
  await client.ask(turn("t-1"), "c-1", () => {});
  assert.equal(calls.at(-1)[0], "agent_chat");
  assert.equal(calls.at(-1)[1].input.data, true);
  // Turned off: Claude Code answers without it.
  on = false;
  assert.equal(client.reads(), false);
  await client.ask(turn("t-2"), "c-1", () => {});
  assert.ok(!("data" in calls.at(-1)[1].input));
  // An API model picked: no company data, whatever the switch says.
  on = true;
  api.apiList.value = [MONO];
  api.pickApi({ provider: MONO.id, model: "gpt-5" });
  assert.equal(client.reads(), false);
  await client.ask(turn("t-3"), "c-1", () => {});
  assert.equal(calls.at(-1)[0], "api_chat");
  assert.ok(!JSON.stringify(calls.at(-1)[1]).includes("data"));
  api.pickApi(null);
  // An account client made without the switch never reads.
  assert.equal(api.createAccountChat(5).reads(), false);
});

test("An empty or oversized API answer is refused", async () => {
  let reply = { text: "" };
  const api = load(async (cmd) => (cmd === "api_chat" ? reply : null));
  api.apiList.value = [MONO];
  api.pickApi({ provider: MONO.id, model: "gpt-5" });
  const client = api.createAccountChat(1);
  for (const bad of [
    null,
    {},
    { text: " \n" },
    { text: 3 },
    { text: "x".repeat(131073) },
  ]) {
    reply = bad;
    await assert.rejects(
      client.ask({ id: "t-9", question: "질문" }, "c-9", () => {}),
      (e) => e === "API_BROKEN",
    );
  }
  api.pickApi(null);
});

test("The settings screen takes the key once and never shows it back", () => {
  const screen = read("src/SettingsApiProviders.vue");
  const inputs = screen.match(/<input\b[^>]*>/g) ?? [];
  assert.equal(inputs.length, 4);
  const key = inputs.find((tag) => tag.includes('data-testid="api-key"'));
  assert.match(key, /type="password"/);
  assert.match(key, /autocomplete="off"/);
  // The typed key is cleared after every save, and nothing renders it.
  assert.match(screen, /form\.key = "";\r?\n\s+busy\.value = "";/);
  assert.ok(!/\{\{[^}]*form\.key[^}]*\}\}/.test(screen));
  assert.ok(!/:value="form\.key"/.test(screen));
  // This side keeps no key: the one thing it stores is the picked model.
  const module = read("src/api-providers.ts");
  assert.ok(!module.includes("console."));
  assert.deepEqual(module.match(/localStorage\.setItem\([^,]+,/g), [
    "localStorage.setItem(pickKey,",
  ]);
});

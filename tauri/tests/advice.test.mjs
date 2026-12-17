// 메티스라이브 (src/advice.ts): what is stored, what is typed in and what the
// Rust side sends are each checked before use. The IPC boundary is a stub;
// no screen is read and nothing leaves the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as vue from "vue";

const models = {};
Function(
  "exports",
  ts.transpileModule(
    readFileSync(new URL("../src/claude-models.ts", import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText,
)(models);
function load(invoke = async () => null, stored = null) {
  const source = readFileSync(
    new URL("../src/advice.ts", import.meta.url),
    "utf8",
  );
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const store = new Map(stored ? [["factor.advice", stored]] : []);
  const localStorage = {
    get length() {
      return store.size;
    },
    key: (i) => [...store.keys()][i] ?? null,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  const result = {};
  Function(
    "require",
    "exports",
    "localStorage",
    code,
  )(
    (id) => {
      if (id === "vue") return vue;
      if (id === "./claude-models") return models;
      if (id === "@tauri-apps/api/core") return { invoke };
      throw Error("Unexpected import " + id);
    },
    result,
    localStorage,
  );
  return { advice: result, store };
}

test("Stored settings keep only valid programs and domains, and stay off without a program", () => {
  const { advice } = load();
  const config = advice.configOf({
    on: true,
    apps: [
      { file: "OUTLOOK.EXE", name: "Outlook" },
      { file: "outlook.exe", name: "Outlook again" },
      { file: "C:\\Windows\\evil.exe", name: "path" },
      { file: "notes.txt", name: "not a program" },
      { file: "chrome.exe", name: "" },
      "msedge.exe",
    ],
    domains: ["Example.com", "www.example.co.kr"],
    always: "yes",
  });
  assert.deepEqual(config, {
    on: true,
    apps: [{ file: "OUTLOOK.EXE", name: "Outlook" }],
    domains: ["example.com", "example.co.kr"],
    always: false,
    opinion: false,
    model: "factor",
  });
  for (const model of [undefined, "unknown", "claude-typo-5-5", null, {}])
    assert.equal(advice.configOf({ opinion: true, model }).opinion, false);
  for (const model of ["factor", ...models.claudeModels.map((m) => m.id)])
    assert.equal(advice.configOf({ opinion: true, model }).opinion, true);
  assert.equal(advice.configOf({ opinion: "on" }).opinion, false);
  assert.equal(advice.configOf({ on: true, apps: [] }).on, false);
  assert.deepEqual(advice.configOf("garbage"), {
    on: false,
    apps: [],
    domains: [],
    always: false,
    opinion: false,
    model: "factor",
  });
  const loaded = load(
    undefined,
    JSON.stringify({ on: true, apps: [{ file: "a.exe", name: "A" }] }),
  ).advice;
  // The previous unscoped setting has no verified owner.
  assert.equal(loaded.advice.config.on, false);
  assert.equal(load(undefined, "{not json").advice.advice.config.on, false);
});

test("Company domains are typed as plain host names, ten at most", () => {
  const { advice } = load();
  assert.deepEqual(
    advice.domainsOf(
      " https://www.Example.com/notice, example.co.kr · example.com ",
    ),
    ["example.com", "example.co.kr"],
  );
  assert.deepEqual(advice.domainsOf(""), []);
  assert.equal(advice.domainsOf("seohan"), null);
  assert.equal(advice.domainsOf("서한.com"), null);
  assert.equal(advice.domainsOf("-bad.com"), null);
  assert.equal(
    advice.domainsOf(
      Array.from({ length: 11 }, (_, i) => `a${i}.com`).join(","),
    ),
    null,
  );
});

test("Reviews and cards from the Rust side are checked field by field", () => {
  const { advice } = load();
  const review = {
    level: "risk",
    verdict: "진행 보류 권장",
    findings: [
      {
        rule: "account_change",
        level: "risk",
        title: "계좌 변경 요청",
        detail: "기존 연락처로 전화해 확인",
      },
    ],
  };
  assert.deepEqual(advice.reviewOf(review), review);
  assert.deepEqual(advice.reviewOf({ ...review, level: null, findings: [] }), {
    level: null,
    verdict: "진행 보류 권장",
    findings: [],
  });
  for (const bad of [
    null,
    [],
    { ...review, level: "fatal" },
    { ...review, verdict: "" },
    { ...review, findings: [{ ...review.findings[0], level: "loud" }] },
    { ...review, findings: Array(7).fill(review.findings[0]) },
  ])
    assert.equal(advice.reviewOf(bad), null);
  assert.deepEqual(advice.cardOf({ app: "Outlook", review }), {
    app: "Outlook",
    review,
  });
  const provider = "Claude Code";
  const told = (opinion) =>
    advice.cardOf({ app: "Outlook", review, opinion, provider });
  assert.equal(
    advice.cardOf({ app: "Outlook", review, opinion: { state: "ask" } }),
    null,
  );
  assert.equal(
    advice.cardOf({
      app: "Outlook",
      review,
      opinion: { state: "ask" },
      provider: "unknown",
    }),
    null,
  );
  for (const opinion of [
    { state: "ask" },
    { state: "asking" },
    { state: "answer", lines: [{ text: "판단: 확인 후 진행", rows: 1 }] },
    { state: "failed", why: "Claude Code 연결 필요" },
  ])
    assert.deepEqual(told(opinion), {
      app: "Outlook",
      review,
      opinion,
      provider,
    });
  assert.deepEqual(told(null), { app: "Outlook", review });
  for (const bad of [
    "ask",
    { state: "sent" },
    { state: "answer", lines: [] },
    { state: "answer", lines: Array(5).fill({ text: "가", rows: 1 }) },
    { state: "answer", lines: [{ text: "가".repeat(101), rows: 2 }] },
    { state: "answer", lines: [{ text: "가", rows: 3 }] },
    { state: "answer", lines: ["가", null] },
    { state: "failed", why: "" },
  ])
    assert.equal(told(bad), null, JSON.stringify(bad));
  assert.equal(advice.cardOf({ app: 3, review }), null);
  assert.equal(
    advice.cardOf({ app: "Outlook", review: { level: "risk" } }),
    null,
  );
});

test("Turning on starts the watch with the allowed files; a refused start says so", async () => {
  const sent = [];
  let watching = true;
  const { advice, store } = load(async (cmd, args) => {
    sent.push([cmd, args]);
    if (args.request.kind === "status") return { settingsKey: "a".repeat(64) };
    return { watching };
  });
  await advice.beginAdvice(7);
  await advice.changeAdvice(7, {
    apps: [{ file: "OUTLOOK.EXE", name: "Outlook" }],
    domains: ["example.com"],
  });
  assert.deepEqual(sent.at(-1), [
    "advice_watch",
    { generation: 7, request: { kind: "stop" } },
  ]);
  await advice.changeAdvice(7, { on: true });
  assert.deepEqual(sent.at(-1), [
    "advice_watch",
    {
      generation: 7,
      request: {
        kind: "start",
        apps: ["OUTLOOK.EXE"],
        domains: ["example.com"],
        always: false,
      },
    },
  ]);
  assert.equal(advice.advice.watching, true);
  assert.equal(
    JSON.parse(store.get("factor.advice." + "a".repeat(64))).on,
    true,
  );
  assert.equal(store.has("factor.advice"), false);
  watching = false;
  await advice.applyAdvice(7);
  assert.equal(
    advice.advice.error,
    "메티스라이브를 시작하지 못했습니다. 다시 켜 주세요.",
  );
  // Removing the last program turns the mode off.
  await advice.changeAdvice(7, { apps: [] });
  assert.equal(advice.advice.config.on, false);
});

test("Opt-in and late app lists do not cross logins, even on the same PC", async () => {
  const starts = [];
  let finishScan;
  const oldScan = new Promise((resolve) => (finishScan = resolve));
  const app = { file: "notes.exe", name: "Notes" };
  const { advice, store } = load(
    async (_, { generation, request }) => {
      if (request.kind === "status")
        return { settingsKey: (generation === 8 ? "b" : "a").repeat(64) };
      if (request.kind === "apps") return oldScan;
      if (request.kind === "start") starts.push(generation);
      return { watching: request.kind === "start" };
    },
    JSON.stringify({ on: true, apps: [app] }),
  );
  await advice.beginAdvice(7);
  assert.deepEqual(starts, []);
  await advice.changeAdvice(7, {
    on: true,
    apps: [app],
    domains: ["company.example"],
  });
  const scan = advice.scanApps(7);
  advice.clearAdvice(7);
  await advice.beginAdvice(8);
  finishScan({ apps: [app] });
  await scan;
  await advice.changeAdvice(7, { on: true, apps: [app] });
  assert.deepEqual(advice.advice.config, advice.configOf(null));
  assert.deepEqual(advice.advice.apps, []);
  assert.equal(advice.advice.watching, false);
  assert.equal(store.has("factor.advice." + "b".repeat(64)), false);
  assert.deepEqual(starts, [7]);
  await advice.beginAdvice(9);
  assert.deepEqual(starts, [7, 9]);
  assert.deepEqual(advice.advice.config.apps, [app]);
  assert.deepEqual(advice.advice.config.domains, ["company.example"]);
  await advice.changeAdvice(9, { on: false });
  await advice.beginAdvice(10);
  assert.equal(advice.advice.config.on, false);
  assert.deepEqual(starts, [7, 9]);
});

test("Fresh login skips advice IPC until first open; a returning user resumes once", async () => {
  const sent = [];
  const { advice, store } = load(async (_, { request }) => {
    sent.push(request.kind);
    return { settingsKey: "c".repeat(64), watching: request.kind === "start" };
  });
  store.set("factor.advice", JSON.stringify({ on: true }));
  store.set("factor.advice.invalid", "{}");
  await advice.beginAdvice(1, "startup");
  assert.deepEqual(sent, []);
  await advice.beginAdvice(1);
  await advice.changeAdvice(1, {
    on: true,
    apps: [{ file: "a.exe", name: "A" }],
  });
  assert.deepEqual(sent, ["status", "start"]);
  advice.clearAdvice(1);
  await advice.beginAdvice(2, "startup");
  await advice.beginAdvice(2);
  assert.deepEqual(sent, ["status", "start", "status", "start"]);
  assert.equal(advice.advice.watching, true);
});

test("A stale status reply cannot restart a previous user's watch", async () => {
  let finish;
  const pending = new Promise((resolve) => (finish = resolve));
  const sent = [];
  const { advice, store } = load(async (_, { generation, request }) => {
    sent.push(request.kind);
    return generation === 1 ? pending : { settingsKey: "unverified" };
  });
  store.set(
    "factor.advice." + "a".repeat(64),
    JSON.stringify({ on: true, apps: [{ file: "notes.exe", name: "Notes" }] }),
  );
  const stale = advice.beginAdvice(1);
  await advice.beginAdvice(2);
  finish({ settingsKey: "a".repeat(64) });
  await stale;
  assert.equal(advice.advice.config.on, false);
  assert.equal(advice.advice.busy, false);
  assert.deepEqual(sent, ["status", "status"]);
});

test("Each account and reviewer needs its own grant, independent of chat", async () => {
  const sent = [];
  let claude = false;
  const { advice, store } = load(async (_, { request, generation }) => {
    sent.push(request);
    return {
      watching: request.kind === "start",
      claude,
      settingsKey: (generation === 7 ? "a" : "b").repeat(64),
    };
  });
  await advice.beginAdvice(7);
  await advice.changeAdvice(7, {
    on: true,
    apps: [{ file: "OUTLOOK.EXE", name: "Outlook" }],
  });
  assert.ok(!("opinion" in sent.at(-1)) && !("model" in sent.at(-1)));
  assert.equal(advice.advice.claude, false);
  await advice.changeAdvice(7, { opinion: true });
  assert.equal(sent.at(-1).model, "factor");
  assert.equal(sent.at(-1).opinion, true);
  await advice.changeAdvice(7, { model: "claude-opus-5-5", opinion: true });
  assert.ok(!("model" in sent.at(-1)));
  await advice.changeAdvice(7, { opinion: true });
  assert.ok(!("model" in sent.at(-1)));
  claude = true;
  await advice.scanApps(7);
  await advice.changeAdvice(7, { opinion: true });
  assert.equal(sent.at(-1).model, "claude-opus-5-5");
  assert.equal(sent.at(-1).opinion, true);
  assert.equal(
    JSON.parse(store.get("factor.advice." + "a".repeat(64))).opinion,
    true,
  );
  await advice.changeAdvice(7, { model: "claude-haiku-5-5" });
  assert.equal(advice.advice.config.opinion, false);
  assert.ok(!("model" in sent.at(-1)));
  await advice.changeAdvice(7, { opinion: true });
  assert.equal(sent.at(-1).model, "claude-haiku-5-5");
  await advice.beginAdvice(8);
  assert.equal(advice.advice.config.model, "factor");
  assert.equal(advice.advice.config.opinion, false);
  assert.match(advice.adviceCopy.lead(false), /이 PC에서만 처리/);
  assert.match(advice.adviceCopy.lead(true), /선택한 글/);
  assert.match(
    advice.adviceCopy.consent(false),
    /저장하거나 전송하지 않습니다/,
  );
  assert.match(advice.adviceCopy.consent(true), /누를 때만 선택한 글/);
});
test("Trial prevents misrouting, stale errors, storage of the selection and fallback", async () => {
  const sent = [];
  let fail;
  const { advice, store } = load(async (_, { request }) => {
    sent.push(request);
    if (request.kind === "check" && request.model)
      return new Promise((_, reject) => {
        fail = reject;
      });
    return {
      settingsKey: "a".repeat(64),
      review: { level: null, verdict: "참고", findings: [] },
    };
  });
  await advice.beginAdvice(7);
  await advice.reviewSelection(7, "sample", "factor");
  assert.equal(sent.length, 1);
  await advice.changeAdvice(7, { opinion: true });
  assert.equal(
    await advice.reviewSelection(7, "sample", "claude-opus-5-5"),
    null,
  );
  assert.equal(sent.length, 2);
  const local = await advice.reviewSelection(7, "sample");
  assert.equal(local.review.verdict, "참고");
  assert.ok(!("model" in sent.at(-1)));
  let valid = true;
  const wait = advice.reviewSelection(7, "sample", "factor", () => valid);
  assert.deepEqual(sent.at(-1), {
    kind: "check",
    text: "sample",
    domains: [],
    model: "factor",
  });
  valid = false;
  fail("이전 요청 오류");
  assert.equal(await wait, null);
  assert.equal(advice.advice.error, "");
  assert.equal(sent.length, 4);
  assert.ok(![...store.values()].join("").includes("sample"));
});
test("Errors from the Rust side show only short Korean messages", async () => {
  const { advice } = load(async () => {
    throw "이 버전에서는 메티스라이브를 쓸 수 없습니다.";
  });
  await advice.beginAdvice(1);
  await advice.scanApps(1);
  assert.equal(
    advice.advice.error,
    "이 버전에서는 메티스라이브를 쓸 수 없습니다.",
  );
  const raw = load(async () => {
    throw new Error("os error 5 at C:\\Users\\someone");
  }).advice;
  await raw.beginAdvice(1);
  await raw.reviewSelection(1, "text");
  assert.equal(raw.advice.error, "메티스라이브 요청 실패 · 다시 시도");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { createReportBridge } from "../scripts/report-bridge.mjs";
import {
  glossaryDraft,
  projectGlossaryChecks,
  readGlossaryChecks,
} from "../src/legacy-schema.mjs";

function compiled(entry) {
  const result = buildSync({
    entryPoints: ["src/" + entry + ".ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
  });
  const mod = { exports: {} };
  Function("module", "exports", result.outputFiles[0].text)(mod, mod.exports);
  return mod.exports;
}
const { parsePreview } = compiled("graph-preview");
const { describeAnswer } = compiled("answer-insights");
const { fieldPlan } = compiled("planner");

const word = "생산 목표";
const keys = "A.DAY = B.DAY · A.LINE = B.LINE";
const term = {
  id: "term:" + word,
  question: "'생산 목표' 정의를 이렇게 보고 답했습니다. 맞나요?",
  detail: "시험 예시",
  options: [
    { label: "맞아요", send: "용어 사전 · '생산 목표' 정의 맞음" },
    { label: "잘 모르겠어요", send: null, after: "untrusted-after" },
  ],
  other: { min: 4, send: "용어 사전 · '생산 목표' 정의: {text}" },
};
const join = {
  id: "join",
  question:
    "사전에 없는 연결로 찾은 결과가 섞여 있습니다(결과 2줄). 이 연결이 맞나요?",
  detail: keys,
  options: [
    { label: "맞아요", send: "용어 사전 · 연결 맞음: " + keys },
    { label: "아니에요", send: "용어 사전 · 연결 아님: " + keys },
    { label: "잘 모르겠어요", send: null },
  ],
  other: { min: 2, send: "용어 사전 · 연결 의견 (" + keys + "): {text}" },
};
const card = (...questions) => ({
  type: "choice",
  questions,
  title: "untrusted-title",
});
const table = {
  type: "table",
  title: "시험",
  columns: [{ key: "qty", label: "수량" }],
  rows: [{ group: "A", cells: { qty: 55 } }],
};
async function answer(events, outcome = "done") {
  const sent = [],
    calls = [];
  const bridge = createReportBridge({
    getSession: () => "test",
    resetAuth() {},
    buildBody: (v) => v,
    emit: (e) => sent.push(e),
    stream: async (body, opts) => {
      calls.push(body);
      for (const e of events)
        opts.onEvent(
          e.type === "harness_reset" ? e : { type: "card", payload: e },
        );
      return { outcome };
    },
  });
  await bridge.chat({ id: "id", question: "시험", conversationId: null });
  assert.equal(calls.length, 1);
  return sent.at(-1);
}

test("glossary checks are inert, preserve table data and suppress duplicate follow-ups", async () => {
  const result = await answer([table, card(term, join)]);
  assert.equal(result.type, "done");
  assert.doesNotMatch(
    result.preview,
    /untrusted|send|용어 사전 · |other|options/,
  );
  const view = parsePreview(result.preview, "의견");
  assert.equal(view.checks.length, 1);
  assert.equal(view.checks[0].subject, word);
  assert.ok(!JSON.stringify(view).includes(keys));
  assert.doesNotMatch(JSON.stringify(view), /이 연결이 맞나요/);
  assert.equal(view.omitted, false);
  assert.equal(view.blocks[0].rows[0][1], "55");
  assert.deepEqual(describeAnswer(view).questions, []);
  assert.doesNotMatch(view.plain, /용어 사전|시험 예시/);
});

test("only visible, matching terms or joins can become an editable Report reply", () => {
  const [a, b] = projectGlossaryChecks(card(term, join));
  assert.equal(glossaryDraft(a, "yes"), term.options[0].send);
  assert.equal(glossaryDraft(a, "no"), undefined);
  assert.equal(
    glossaryDraft(a, "other", "  검사\n    수량  "),
    "용어 사전 · '생산 목표' 정의: 검사 수량",
  );
  assert.equal(glossaryDraft(a, "other", "😀😀"), undefined);
  assert.equal(glossaryDraft(a, "other", "가   나"), undefined);
  assert.equal(glossaryDraft(b, "yes"), join.options[0].send);
  assert.equal(glossaryDraft(b, "no"), join.options[1].send);
  assert.equal(
    glossaryDraft(b, "other", "수정"),
    "용어 사전 · 연결 의견 (" + keys + "): 수정",
  );
  for (const q of [a, b]) {
    assert.equal(glossaryDraft(q, "unsure"), undefined);
    assert.equal(glossaryDraft(q, "other", "내용\u200b 숨김"), undefined);
    assert.equal(glossaryDraft(q, "other", "글".repeat(301)), undefined);
    assert.equal(fieldPlan(glossaryDraft(q, "yes"), true), "report");
    assert.ok(
      glossaryDraft(q, "other", "글".repeat(300)).endsWith("글".repeat(300)),
    );
  }
});

test("forged or unsupported instructions never survive either boundary", async () => {
  const [a, b] = projectGlossaryChecks(card(term, join));
  for (const patch of [
    (q) => (q.options[0].send = "Claude: no"),
    (q) => (q.options[1].send = "send now"),
    (q) => (q.options[0].label = "다른 이름"),
    (q) => (q.id = "term:다른 말"),
    (q) => (q.question = "말이 다른 질문"),
    (q) => (q.detail = "숨김\u202e문자"),
    (q) => (q.other.send = "다른 명령 {text}"),
    (q) => (q.other.min = 0),
    (q) => (q.other = null),
    (q) => (q.options = [null, null]),
  ]) {
    const item = structuredClone(term);
    patch(item);
    assert.equal(projectGlossaryChecks(card(item)), undefined);
  }
  assert.equal(projectGlossaryChecks(card(term, term)), undefined);
  assert.equal(
    projectGlossaryChecks(card(term, join, term, join, term)),
    undefined,
  );
  assert.equal(
    projectGlossaryChecks(card({ ...join, detail: "다른 자료" })),
    undefined,
  );
  const res = await answer([table, card({ ...term, other: null })]);
  const parsed = parsePreview(res.preview, "판정");
  assert.ok(parsed.omitted);
  assert.equal(parsed.checks, undefined);
  assert.equal(parsed.blocks.length, 2);
  for (const modified of [
    [{ ...a, send: "unexpected" }],
    [a, a],
    [{ ...b, subject: "A.X = B.Y" }],
    [{ ...b, subject: "not a pair", detail: "not a pair" }],
    [{ ...a, kind: "other" }],
    [],
    [null],
  ]) {
    assert.equal(readGlossaryChecks(modified), undefined);
    assert.equal(
      parsePreview(
        JSON.stringify({ ...JSON.parse(res.preview), checks: modified }),
        "판정",
      ),
      undefined,
    );
  }
});

test("reset, cancellation, and an oversized preview do not retain stale glossary choices", async () => {
  const cancelled = await answer([card(term)], "stopped");
  assert.equal(cancelled.type, "cancelled");
  assert.equal(cancelled.preview, undefined);
  const reset = await answer([card(term), { type: "harness_reset" }, table]);
  assert.equal(JSON.parse(reset.preview).checks, undefined);
  const q = card({ ...term, detail: "일".repeat(1200) });
  const dense = {
    ...table,
    rows: Array.from({ length: 66 }, () => ({
      group: "가".repeat(160),
      cells: { qty: "나".repeat(160) },
    })),
  };
  const large = await answer([q, dense]);
  assert.ok(Buffer.byteLength(large.preview) <= 65536);
  const preview = JSON.parse(large.preview);
  assert.equal(preview.tables[0].rows.length, 66);
  assert.equal(preview.checks, undefined);
  assert.equal(preview.omitted, true);
});

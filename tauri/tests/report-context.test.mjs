import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";

function load(name) {
  const result = buildSync({
    entryPoints: ["src/" + name + ".ts"],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
  });
  const mod = { exports: {} };
  Function("module", "exports", result.outputFiles[0].text)(mod, mod.exports);
  return mod.exports;
}
const { priorReportInputs } = load("report-context");
const { replyOpening } = load("reply-opening");
const { fieldPlan } = load("planner");
const questions = JSON.parse(
  readFileSync("integrations/seohan-pc/report-questions.json", "utf8"),
);
const brief = "위 내용 보고서로 만들어줘";
const same = (t) => t.thread === "current";
const table = {
  title: "시험 P91A",
  headers: ["작업일", "품번", "수량"],
  rows: [["2026-11-25", "시험 품번", "14"]],
  count: 1,
  partial: false,
};
function entry(index, extra = {}) {
  return {
    id: "t" + index,
    question: questions[index],
    source: "server",
    phase: "done",
    thread: "current",
    preview: { blocks: [table], choices: [] },
    ...extra,
  };
}

test("All six field examples stay on the Report path including the explicit send check", () => {
  assert.equal(questions.length, 6);
  assert.deepEqual(
    questions.map((q) => fieldPlan(q, true)),
    ["report", "report", "report", "report", "report-confirm", "report"],
  );
  assert.match(
    replyOpening(questions[0]),
    /2026년 11월 25일 P91A 라인 품번별 생산 목표량/,
  );
  assert.match(replyOpening(questions[1]), /미측정/);
  assert.match(replyOpening(questions[2]), /EIS 불량/);
  assert.match(replyOpening(questions[3]), /월간 집계와 작업일/);
  assert.match(replyOpening(questions[4]), /보고서/);
  assert.match(replyOpening(questions[5]), /12월 9일 오픈이슈의 현상과 사진/);
});
test("An opening uses the user's unambiguous scope without echoing input or asserting an answer", () => {
  for (const q of [
    "2026-02-29 생산 목표량 9999개",
    "2026-11-25~2026-12-16 생산 실적",
    "오늘과 어제 생산 목표량",
    "P91A와 P92C의 목표량을 비교해줘",
    "P91A 제외한 생산량",
    "비밀번호 예시 P92C 오늘",
    "https://test.invalid/2026-11-25?현상",
    "사번 EXAMPLE P91A",
    "인증 토큰 TEST 2026-12-01",
  ])
    assert.doesNotMatch(
      replyOpening(q),
      /P91A|P92C|오늘|어제|\d|EXAMPLE|TEST|invalid|https/,
    );
  assert.match(replyOpening("2024-02-29 생산 실적"), /2월 29일/);
});
test("Only verified completed visuals from the selected line and day are available locally", () => {
  const turns = [entry(0), entry(1), entry(2), entry(3)];
  const copy = structuredClone(turns);
  for (const request of [brief, questions[4]]) {
    assert.deepEqual(priorReportInputs(turns, request, same), [
      "t0",
      "t1",
      "t2",
      "t3",
    ]);
  }
  assert.deepEqual(turns, copy);
  assert.deepEqual(priorReportInputs(turns, brief + ". SPC만", same), ["t1"]);
  assert.deepEqual(
    priorReportInputs([...turns, entry(0, { id: "new" })], brief, same),
    ["t1", "t2", "t3", "new"],
  );
  for (const request of [
    "새 보고서 생성",
    brief + " 2026년 11월 24일 P91A",
    brief + " P91B",
    brief + " 어제",
    brief + " 11월만",
    brief + " P91A와 P91B",
    brief + " 2026-02-29 P91A",
  ]) {
    assert.deepEqual(priorReportInputs(turns, request, same), []);
  }
  assert.deepEqual(priorReportInputs([entry(3)], brief, same), []);
  assert.deepEqual(
    priorReportInputs([entry(0), entry(1, { thread: "old" })], brief, same),
    [],
  );
  assert.deepEqual(
    priorReportInputs(
      [entry(0), entry(1, { phase: "cancelled" })],
      brief,
      same,
    ),
    [],
  );
});
test("No incomplete, unrelated or mismatched evidence is offered in a draft", () => {
  for (const extra of [
    { source: "mcp" },
    { phase: "streaming" },
    { thread: "old" },
    { workdayNote: { review: "limited" } },
    { workdayNote: { scopeMismatch: {} } },
    { workdayNote: { review: "unavailable" } },
    ...[
      { omitted: true },
      { noData: true },
      { choices: ["추가"] },
      { checks: [{}] },
      { blocks: ["텍스트만"] },
      { blocks: [{ type: "issues", title: "목록" }] },
      { blocks: [{ type: "chart", title: "P91B", data: [{}] }] },
      { blocks: [{ ...table, count: 2 }] },
      { blocks: [{ ...table, partial: true }] },
      { blocks: [{ ...table, rows: [["2026-11-24", "B", "1"]] }] },
      { blocks: [{ ...table, rows: [["2026-11-25", "P91B", "2"]] }] },
    ].map((x) => ({ preview: { blocks: [table], choices: [], ...x } })),
  ])
    assert.deepEqual(priorReportInputs([entry(0, extra)], brief, same), []);
});

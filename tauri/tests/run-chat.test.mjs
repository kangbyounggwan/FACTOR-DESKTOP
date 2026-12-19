// The conversation of an automation: what a message asks of its run, the
// days and entries it names, and the conditions a run carries.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const compiled = buildSync({
  stdin: {
    contents: 'export * from "./src/skills/conditions";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
const module = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  compiled,
)(module, module.exports, require);
const {
  conditionSchema,
  conditionText,
  daysIn,
  daysOf,
  daysText,
  entriesIn,
  fieldsOf,
  intentOf,
  keptText,
  resolve,
  ruleOf,
  sameConditions,
  savedSchema,
} = module.exports;

const now = new Date(2026, 11, 18, 9, 30);
const fields = [
  { name: "작업일자", kind: "days", value: "2026-12-18 ~ 2026-12-18" },
  {
    name: "교대",
    kind: "list",
    value: "전체",
    options: ["전체", "주간", "야간"],
  },
  {
    name: "작업자",
    kind: "list",
    value: "전체",
    options: ["전체", "김가상", "이가상", "박가상", "최가상"],
  },
  {
    name: "설비",
    kind: "list",
    value: "전체",
    options: ["전체", "CT-1", "CT-10", "DNC-01"],
  },
  { name: "품번", kind: "text" },
];
const context = (more = {}) => ({ fields, running: false, ...more });

test("Days are read off the words a person uses", () => {
  const day = (text) => daysIn(text, now);
  assert.deepEqual(day("금일 생산 현황"), {
    from: "2026-12-18",
    to: "2026-12-18",
  });
  assert.deepEqual(day("오늘"), { from: "2026-12-18", to: "2026-12-18" });
  assert.deepEqual(day("어제 야간"), { from: "2026-12-17", to: "2026-12-17" });
  assert.deepEqual(day("전일 실적"), { from: "2026-12-17", to: "2026-12-17" });
  assert.deepEqual(day("그저께"), { from: "2026-12-16", to: "2026-12-16" });
  assert.deepEqual(day("이번 주"), { from: "2026-12-14", to: "2026-12-18" });
  assert.deepEqual(day("지난주 불량"), {
    from: "2026-12-07",
    to: "2026-12-13",
  });
  assert.deepEqual(day("이번 달 실적"), {
    from: "2026-12-01",
    to: "2026-12-18",
  });
  assert.deepEqual(day("전월"), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(day("11월 실적"), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(day("12월 17일"), { from: "2026-12-17", to: "2026-12-17" });
  assert.deepEqual(day("12/3"), { from: "2026-12-03", to: "2026-12-03" });
  assert.deepEqual(day("2025-02-28 기준"), {
    from: "2025-02-28",
    to: "2025-02-28",
  });
  assert.deepEqual(day("12월 1일부터 12월 15일까지"), {
    from: "2026-12-01",
    to: "2026-12-15",
  });
  assert.deepEqual(day("12/15 ~ 12/1"), {
    from: "2026-12-01",
    to: "2026-12-15",
  });
  // A date that does not exist, or none at all.
  assert.equal(day("2월 30일"), undefined);
  assert.equal(day("불량 많은 설비"), undefined);
  assert.equal(day("CT-1 설비"), undefined);
});

test("Entries of the lists a page offered are read by name", () => {
  const found = (text) => entriesIn(text, fields);
  assert.deepEqual(found("박가상 야간 실적"), {
    found: [
      { name: "교대", value: "야간" },
      { name: "작업자", value: "박가상" },
    ],
    unclear: [],
  });
  // The longest entry wins over one inside it.
  assert.deepEqual(found("CT-10 불량").found, [
    { name: "설비", value: "CT-10" },
  ]);
  // Named with 전체, a field goes back to all.
  assert.deepEqual(found("작업자 전체로").found, [
    { name: "작업자", value: "전체" },
  ]);
  // A text field takes the word right after its name.
  assert.deepEqual(found("품번 TEST-103으로").found, [
    { name: "품번", value: "TEST-103" },
  ]);
  assert.deepEqual(found("품번별 실적").found, []);
  // Two entries of one length leave the field unclear.
  const both = entriesIn("김가상 이가상 비교", fields);
  assert.deepEqual(both, { found: [], unclear: ["작업자"] });
});

test("A message asks to run, stop, answer, or nothing of the run", () => {
  const ask = (text, more) => intentOf(text, context(more), now);
  assert.deepEqual(ask("실행해"), { kind: "run", conditions: [], rest: "" });
  assert.deepEqual(ask("지금 실행해 줘"), {
    kind: "run",
    conditions: [],
    rest: "",
  });
  assert.deepEqual(ask("한 번 더 돌려줘"), {
    kind: "run",
    conditions: [],
    rest: "",
  });
  assert.deepEqual(ask("실행하고 불량 많은 설비 알려줘"), {
    kind: "run",
    conditions: [],
    rest: "불량 많은 설비 알려줘",
  });
  // Conditions with the request to run.
  assert.deepEqual(ask("작업자 박가상으로 다시 조회해 줘"), {
    kind: "run",
    conditions: [{ kind: "field", name: "작업자", value: "박가상" }],
    rest: "",
  });
  // A question that names other days or entries runs it by them first,
  // and is answered once the run is over.
  assert.deepEqual(ask("금일 박가상 생산현황과 불량내용 확인해봐"), {
    kind: "run",
    conditions: [
      { kind: "days", from: "2026-12-18", to: "2026-12-18" },
      { kind: "field", name: "작업자", value: "박가상" },
    ],
    rest: "금일 박가상 생산현황과 불량내용 확인해봐",
  });
  // The same as the last run, a moment ago: answered from it.
  const last = {
    conditions: [
      { kind: "days", from: "2026-12-18", to: "2026-12-18" },
      { kind: "field", name: "작업자", value: "박가상" },
    ],
    started: now.getTime() - 5 * 60_000,
  };
  assert.equal(ask("금일 박가상 실적 확인", { last }), undefined);
  // Ten minutes on, the rows may have changed: looked at again.
  const older = { ...last, started: now.getTime() - 11 * 60_000 };
  assert.equal(ask("금일 박가상 실적 확인", { last: older })?.kind, "run");
  // A question about what was read, or about the run, runs nothing.
  assert.equal(ask("불량 많은 설비는?"), undefined);
  assert.equal(ask("실행 결과 요약해 줘"), undefined);
  assert.equal(ask("왜 실행이 안 됐어"), undefined);
  // A schedule is no run now.
  assert.deepEqual(ask("매일 8시에 실행해"), { kind: "schedule" });
  // Two people in one list are asked about.
  assert.deepEqual(ask("김가상 이가상 실적 조회"), {
    kind: "unclear",
    fields: ["작업자"],
  });
  // Stop only while it runs.
  assert.equal(ask("중지"), undefined);
  assert.deepEqual(ask("중지해", { running: true }), { kind: "stop" });
  assert.deepEqual(ask("멈춰", { running: true }), { kind: "stop" });
  // A question of the run is answered by its choices' words.
  const asking = ["retry", "skip", "stop"];
  assert.deepEqual(ask("건너뛰기", { asking, running: true }), {
    kind: "answer",
    choice: "skip",
  });
  assert.deepEqual(ask("다시 찾아", { asking, running: true }), {
    kind: "answer",
    choice: "retry",
  });
  assert.deepEqual(ask("계속", { asking: ["go", "stop"], running: true }), {
    kind: "answer",
    choice: "go",
  });
  // A word for a choice the question does not have is no answer.
  assert.equal(
    ask("건너뛰기", { asking: ["go", "stop"], running: true }),
    undefined,
  );
});

test("Conditions keep to their shapes and read as a person writes them", () => {
  assert.ok(
    conditionSchema.safeParse({
      kind: "days",
      from: "2026-12-01",
      to: "2026-12-18",
    }).success,
  );
  assert.ok(
    conditionSchema.safeParse({
      kind: "field",
      name: "작업자",
      value: "박가상",
    }).success,
  );
  for (const bad of [
    { kind: "days", from: "2026-12-32", to: "2026-12-18" },
    { kind: "field", name: "", value: "박가상" },
    { kind: "field", name: "작업자", value: "a\nb" },
    { kind: "field", name: "비밀번호", value: "password: x1" },
    { kind: "field", name: "작업자", value: "박가상", more: 1 },
    { kind: "sql", name: "a", value: "b" },
  ])
    assert.ok(!conditionSchema.safeParse(bad).success, JSON.stringify(bad));
  assert.ok(savedSchema.safeParse({ kind: "days", rule: "yesterday" }).success);
  assert.ok(!savedSchema.safeParse({ kind: "days", rule: "tomorrow" }).success);
  assert.equal(daysText("2026-12-18", "2026-12-18"), "2026-12-18");
  assert.equal(daysText("2026-11-01", "2026-11-30"), "2026-11");
  assert.equal(daysText("2026-12-01", "2026-12-18"), "2026-12-01 ~ 2026-12-18");
  assert.equal(conditionText({ kind: "days", rule: "yesterday" }), "기간 어제");
  assert.equal(
    keptText([
      { kind: "days", from: "2026-12-17", to: "2026-12-17", met: true },
      { kind: "field", name: "교대", value: "야간", met: false },
    ]),
    "기간 2026-12-17 · 교대 야간 (화면에 없음)",
  );
  // Pinned for a schedule by the rule its days had on the day it ran, and
  // resolved again on each day it runs.
  assert.equal(ruleOf("2026-12-17", "2026-12-17", now), "yesterday");
  assert.equal(ruleOf("2026-12-01", "2026-12-18", now), "this-month");
  assert.equal(ruleOf("2026-12-03", "2026-12-03", now), undefined);
  const later = new Date(2027, 0, 1, 9, 0);
  assert.deepEqual(
    resolve(
      [
        { kind: "days", rule: "yesterday" },
        { kind: "field", name: "교대", value: "야간" },
      ],
      later,
    ),
    [
      { kind: "days", from: "2026-12-31", to: "2026-12-31" },
      { kind: "field", name: "교대", value: "야간" },
    ],
  );
  assert.deepEqual(daysOf("last-month", later), {
    from: "2026-12-01",
    to: "2026-12-31",
  });
  assert.ok(
    sameConditions(
      [
        { kind: "field", name: "작업자", value: "박가상" },
        { kind: "days", from: "2026-12-18", to: "2026-12-18" },
      ],
      [
        { kind: "days", from: "2026-12-18", to: "2026-12-18" },
        { kind: "field", name: "작업 자", value: "박가상" },
      ],
    ),
  );
  // The fields of several pages, each name once.
  assert.deepEqual(
    fieldsOf([
      { fields: [fields[1]] },
      {},
      { fields: [{ ...fields[1], value: "야간" }, fields[4]] },
    ]).map((f) => f.name),
    ["교대", "품번"],
  );
});

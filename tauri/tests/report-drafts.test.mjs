import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as vue from "vue";

const code = ts.transpileModule(readFileSync("src/report-drafts.ts", "utf8"), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const lib = {};
Function(
  "require",
  "exports",
  code,
)((name) => {
  assert.equal(name, "vue");
  return vue;
}, lib);
const turn = {
  id: "u1",
  source: "local",
  phase: "done",
  question: "목표 대비 실적",
  answer: "달성률 78.3%",
  result: { actual: 783, target: 1000 },
};

test("right panel copies only explicit finished answers and verified local quantities", () => {
  for (const phase of [
    "failed",
    "uncertain",
    "approval",
    "cancelled",
    "streaming",
    "login",
  ]) {
    assert.equal(lib.canInclude({ ...turn, phase }), false);
    assert.throws(() => lib.sectionFor({ ...turn, phase }));
  }
  assert.throws(() => lib.sectionFor({ ...turn, answer: "    " }));
  const draft = lib.sectionFor({
    ...turn,
    approval: { token: "EXCLUDED" },
    intro: "확인 결과",
  });
  assert.deepEqual(draft, {
    id: "u1",
    title: turn.question,
    body: "확인 결과\n\n달성률 78.3%",
    quantities: turn.result,
  });
  for (const bad of [
    { source: "server" },
    { source: "mcp" },
    { result: { target: 0, actual: 45 } },
    { result: { target: 1, actual: Infinity } },
  ]) {
    assert.equal(lib.sectionFor({ ...turn, ...bad }).quantities, undefined);
  }
});
test("draft history reopens the original conversation, deduplicates answers and clears all on session reset", () => {
  const model = lib.useReportDrafts();
  const a = model.start("t1");
  assert.equal(model.start("t1").id, a.id);
  assert.equal(model.entries.value.length, 0);
  model.include("t1", turn);
  model.include("t1", turn);
  a.notes = "교대 시 참고";
  assert.equal(a.sections.length, 1);
  const b = model.include("t2", {
    ...turn,
    id: "u2",
    answer: "다른 답변",
    source: "server",
  });
  assert.notEqual(b.id, a.id);
  assert.equal(b.sections.length, 1);
  assert.equal(model.entries.value.length, 2);
  model.restore("t1");
  assert.equal(model.current.value.notes, a.notes);
  model.remove(a.id);
  assert.equal(model.current.value, undefined);
  model.restore("t2");
  assert.equal(model.current.value.id, b.id);
  model.reset();
  assert.equal(model.current.value, undefined);
  assert.equal(model.list.value.length, 0);
});
test("custom title and notes survive adding data, each report owns its own immutable copy", () => {
  const model = lib.useReportDrafts();
  const a = model.start("t1");
  a.title = "교대 보고";
  const source = structuredClone(turn);
  model.include("t1", source);
  source.result.target = 99;
  source.answer = "다른 값";
  assert.equal(lib.draftTitle(a), "교대 보고");
  assert.equal(a.sections[0].body, turn.answer);
  assert.equal(a.sections[0].quantities.target, 1000);
  const b = model.start("t1");
  assert.notEqual(a.id, b.id);
  assert.equal(lib.draftTitle(b), "제목 없는 보고서");
  assert.equal(b.sections.length, 0);
});
test("a workday qualification remains distinct from original content when copying or making a local draft", () => {
  const monthly = {
    ...turn,
    source: "server",
    answer: "서버의 원문",
    workdayNote: { cautions: ["일별 미확인"], questions: ["적어 보기"] },
  };
  assert.equal(
    lib.answerForExport(monthly),
    "데스크톱 확인 안내 · 일별 미확인\n\n서버의 원문",
  );
  assert.equal(lib.sectionFor(monthly).body, lib.answerForExport(monthly));
  assert.equal(monthly.answer, "서버의 원문");
  assert.equal(
    lib.answerForExport({
      ...monthly,
      preview: { plain: "표 원문", choices: [] },
    }),
    "데스크톱 확인 안내 · 일별 미확인\n\n표 원문",
  );
});

test("different-line evidence is unavailable to automatic drafts or copy", () => {
  const mixed = {
    ...turn,
    answer: "다른 라인의 수량 37",
    workdayNote: {
      scopeMismatch: { requested: "A11", other: "A12" },
      cautions: ["라인 미확인"],
    },
  };
  assert.equal(lib.canInclude(mixed), false);
  assert.throws(() => lib.sectionFor(mixed));
  assert.equal(lib.answerForExport(mixed), "라인 미확인");
});

test("Unavailable data is not a report section, partial answers retain their warning in a local draft", () => {
  const received = {
    ...turn,
    source: "server",
    answer: "서버 원문",
    workdayNote: { review: "unavailable", cautions: ["ERP 조회 실패"] },
  };
  assert.equal(lib.canInclude(received), false);
  assert.match(lib.answerForExport(received), /ERP 조회 실패\n\n서버 원문/);
  const incomplete = {
    ...received,
    workdayNote: { review: "limited", cautions: ["시간 한도"] },
  };
  assert.match(lib.sectionFor(incomplete).body, /시간 한도\n\n서버 원문/);
});

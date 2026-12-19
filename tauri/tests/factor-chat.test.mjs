import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { readTaskSuggestion } from "../src/legacy-schema.mjs";
const require = createRequire(import.meta.url);
const compiled = buildSync({
  entryPoints: ["src/factor-chat.ts"],
  platform: "node",
  packages: "external",
  bundle: true,
  write: false,
  format: "cjs",
}).outputFiles[0].text;
const mod = { exports: {} };
Function("module", "exports", "require", compiled)(mod, mod.exports, require);
const { companyReply, needsData, factorHistory, factorError } = mod.exports;

test("enterprise reply routing requires the immediately visible choices", () => {
  const turn = {
    enterprise: "company",
    phase: "done",
    preview: { choices: ["중부", "남부", "둘 다"] },
  };
  for (const q of [
    "전부 조회해줘",
    "두 항목을 다 확인해 줘",
    "2",
    "첫 번째",
    "3번",
    "남부만 보여 주세요",
    "중부와 남부 각각",
    "그럼 모두 알려줘.",
  ]) {
    assert.equal(companyReply(q, turn), true, q);
    assert.equal(companyReply(q), false, q);
    assert.equal(companyReply(q, { ...turn, phase: "failed" }), false, q);
    assert.equal(companyReply(q, { ...turn, enterprise: undefined }), false, q);
  }
  for (const q of [
    "4",
    "0",
    "10월 전부 조회해줘",
    "중부 말고",
    "전부 지워줘",
    "중부만으로 예시 문장 만들기",
    "중부와 친구들",
    "전부 조회하지 마",
  ]) {
    assert.equal(companyReply(q, turn), false, q);
  }
  const pick = (choices) => ({ ...turn, preview: { choices } });
  assert.equal(companyReply("전부", pick(["예", "아니오"])), false);
  assert.equal(companyReply("2", pick(["월", " 월 "])), false);
  assert.equal(
    companyReply("네 번째", pick(["봄", "여름", "가을", "겨울"])),
    true,
  );
});

test("site queries need a selected company, explanations and examples can use FACTOR", () => {
  for (const q of [
    "이번 달 공장별 생산 실적을 보여줘",
    "생산계획 확인해봐",
    "ERP에서 재고 좀 봐줘",
    "재고 수량 보여 주세요",
    "MES 계획 봐 주세요.",
    "생산 계획을 확인해 줘",
    "생산 계획 확인해 주세요.",
    "재고 수량 체크",
    "품질 내역 가져와",
    "불량라인별 리스트",
    "11월 클레임 비용",
    "2026년 11월 25일 P91A 자주검사에서 NG였던 항목을 알려줘",
    "서한 MCP 지표 목록",
    "LMS 목표량 알려줘",
    "금일 Open Issue 목록",
    "어제 시간대별 생산량 알려줘",
    "SPC 데이터를 조회해줘",
    "EIS 이번 주 현황 확인",
    "실제 생산 실적을 넣어 양식을 만들어 줘",
    "이번 달 출하량",
    "Show our company sales figures",
    "show this week's line defects",
    "사내 품질 데이터",
    "열처리 설비 조건 변경 이력 알려줘",
  ])
    assert.equal(needsData(q), true, q);
  for (const q of [
    "인사 메일 한 문단만 써 줘",
    "생산계획 확인 방법 알려줘",
    "ERP에서 재고 확인하는 방법이 뭐야?",
    "생산계획 예시 작성해 줘",
    "주간보고서 작성 방법",
    "SPC란 무엇인가요?",
    "가동률 계산 공식",
    "공장 불량률을 줄이기 위한 일반적인 방법은?",
    "내일 회의 순서를 정리해 줘",
    "일반적인 생산 실적 보고서 양식을 작성해줘",
    "오늘 생산 실적을 가상의 예시로 작성해 봐",
    "What is SPC?",
    "Give me an example of production targets",
    "불량 라인은 영어로 어떻게 표현해?",
  ])
    assert.equal(needsData(q), false, q);
  assert.equal(
    needsData("위 내용을 정리해줘", { enterprise: "company" }),
    true,
  );
  assert.equal(needsData("위 내용을 정리해줘", { source: "factor" }), false);
});

test("only clean completed plain replies from this side of a company boundary form history", () => {
  const a = {
    question: "요약",
    answer: "요약입니다",
    source: "factor",
    phase: "done",
    metadata: "ignore",
  };
  const pair = { question: a.question, answer: a.answer };
  for (const change of [
    { enterprise: "company" },
    { source: "server" },
    { source: "mcp" },
    { seohan: "seohan_query" },
    { needsConnector: true },
    { answer: "sk-ant-private" },
    { question: "github_pat_EXAMPLEONLY" },
    { answer: "-----BEGIN RSA PRIVATE KEY-----" },
    { answer: "https://example.invalid/?token=sensitive" },
    { question: "password=secret" },
    { answer: "X".repeat(8200) + " password=hidden" },
  ]) {
    assert.deepEqual(factorHistory([a, { ...a, ...change }, a]), [pair]);
  }
  for (const change of [
    { source: "local" },
    { phase: "cancelled" },
    { phase: "failed" },
    { taskAction: {} },
    { scheduling: true },
  ]) {
    assert.deepEqual(factorHistory([a, { ...a, ...change }, a]), [pair, pair]);
  }
  const timeline = Array.from({ length: 10 }, (_, i) => ({
    ...a,
    answer: String(i),
  }));
  const scoped = { ...a, workScope: "personal-partition" };
  for (const boundary of [a, { ...a, workScope: "old-affiliation" }]) {
    assert.deepEqual(
      factorHistory([scoped, boundary, scoped], scoped.workScope),
      [pair],
    );
  }
  assert.deepEqual(
    factorHistory(timeline).map((t) => t.answer),
    ["4", "5", "6", "7", "8", "9"],
  );
  const long = factorHistory(Array(4).fill({ ...a, answer: "X".repeat(6000) }));
  assert.equal(long.length, 4);
  assert.ok(
    long.reduce((n, p) => n + p.question.length + p.answer.length, 0) <= 16000,
  );
  assert.equal(long.at(-1).answer.length, 6000);
  const oversized = factorHistory([a, { ...a, answer: "X".repeat(8193) }]);
  assert.equal(oversized.length, 2);
  assert.match(oversized[1].answer, /\[…\]/u);
  assert.ok(oversized[1].answer.length <= 8192);
  assert.doesNotMatch(factorError("provider failure secret-only"), /secret/);
  assert.match(
    factorError("FACTOR_LOCAL_CHAT_UNREACHABLE"),
    /로컬 실행 바로가기/,
  );
  assert.doesNotMatch(
    factorError("FACTOR_LOCAL_CHAT_UNREACHABLE secret-only"),
    /secret|바로가기/,
  );
});

test("a task proposal is closed data, without extra fields, URLs, private text or invalid schedules", () => {
  const valid = {
    title: "회의 자료 검토",
    date: "2028-02-29",
    time: "09:00",
    daily: false,
  };
  assert.deepEqual(readTaskSuggestion(valid), valid);
  for (const change of [
    { auto: true },
    { name: "add_today_task" },
    { execution: "immediate" },
    { time: "24:01" },
    { date: "2027-02-29" },
    { time: "", daily: true },
    { daily: 1 },
    ...[
      "회사_코드 \u202E",
      "개인키",
      "인증 토큰",
      "sk-ant-fake",
      "https://example.invalid",
      "secret_source",
      "x".repeat(161),
    ].map((title) => ({ title })),
  ]) {
    assert.equal(readTaskSuggestion({ ...valid, ...change }), undefined);
  }
});

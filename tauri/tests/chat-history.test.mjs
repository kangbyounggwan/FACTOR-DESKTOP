import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildSync } from "esbuild";

const code = buildSync({
  stdin: {
    contents:
      'export * from "./src/chat-history"; export * from "./src/example-context";',
    resolveDir: process.cwd(),
  },
  platform: "node",
  bundle: true,
  format: "cjs",
  write: false,
}).outputFiles[0].text;
const mod = { exports: {} };
Function("module", "exports", code)(mod, mod.exports);
const { fitHistory, apiHistory, profileOnly, exampleActive } = mod.exports;
const size = (pairs) =>
  pairs.reduce((n, p) => n + p.question.length + p.answer.length, 0);

test("the Desktop and graph agree about independent profile lookups and hypothetical replies", () => {
  const cases = JSON.parse(
    readFileSync(
      new URL("../integrations/factor-mes/context_cases.json", import.meta.url),
      "utf8",
    ),
  );
  for (const c of cases) {
    assert.equal(!c.reply && profileOnly(c.q), c.profile, c.q);
    assert.equal(
      exampleActive(
        c.q,
        c.history.map((question) => ({ question })),
        !!c.reply,
      ),
      c.isolated,
      c.q,
    );
  }
});
test("history stays ordered, in scope, immutable and within wire limits at the old cutoff", () => {
  for (const length of [8191, 8192, 8193, 131072]) {
    const rows = Array.from({ length: 7 }, (_, i) =>
      Object.freeze({
        question: "질문 " + i,
        answer: ("🌿" + i)
          .repeat(Math.ceil(length / 3))
          .slice(0, length - (length % 3 === 1 ? 1 : 0)),
      }),
    );
    const wire = fitHistory(rows);
    assert.deepEqual(
      wire.map((p) => p.question),
      rows.slice(-6).map((p) => p.question),
    );
    assert.ok(size(wire) <= 16000);
    for (const p of wire) {
      assert.ok(p.answer.isWellFormed());
      assert.ok(p.answer.length > 0 && p.answer.length <= 8192);
    }
  }
});
test("an alias and corrected quantity in the middle survive; omitted numbers never appear as partial sums", () => {
  const answer =
    "첫 줄. " +
    "추가 문장. ".repeat(1150) +
    "서류묶음 13,507개 " +
    "나머지 문장. ".repeat(910) +
    "끝.";
  const original = [{ question: "명칭과 수량", answer }];
  for (const cut of [
    fitHistory(original, "서류묶음 수량"),
    apiHistory(original, "서류묶음 수량"),
  ]) {
    assert.match(cut[0].answer, /^첫 줄[\s\S]*서류묶음 13,507개[\s\S]*끝\.$/);
    assert.match(cut[0].answer, /[…]/);
  }
  assert.equal(original[0].answer, answer);
  const hugeNumber = "1,235.05".repeat(2500);
  assert.doesNotMatch(
    fitHistory([{ question: "계산", answer: hugeNumber }])[0].answer,
    /\d/,
  );
  const identifier = "AXL-503.61-HJ9";
  const largeTable = (identifier + " ").repeat(1600);
  const result = fitHistory([{ question: "확인", answer: largeTable }])[0];
  assert.ok(result.answer.includes(identifier));
  assert.doesNotMatch(result.answer.replaceAll(identifier, ""), /[\da-z]/iu);
});
test("the soft API window protects user turns, exact requests and original local history", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    question: "정정한 값 " + i,
    answer: "조건 " + i + " 설명 ".repeat(515),
  }));
  const wire = fitHistory(rows);
  const partial = apiHistory(wire, "어느 조건을 썼지?");
  assert.ok(size(partial) <= 5600);
  assert.equal(partial.length, 6);
  assert.deepEqual(apiHistory(wire, "앞 내용을 빠짐없이 번역해 줘"), rows);
  assert.deepEqual(apiHistory(wire, "모든 기록의 평균도 구해 줘"), rows);
  const long = rows.map((p) => ({
    ...p,
    question: "상황 ".repeat(400) + p.question,
  }));
  assert.deepEqual(
    apiHistory(fitHistory(long), "조건 확인").map((p) => p.question),
    long.map((p) => p.question),
  );
  assert.deepEqual(wire, rows);
});

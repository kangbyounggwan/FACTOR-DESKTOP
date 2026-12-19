import { test } from "node:test";
import assert from "node:assert/strict";
import { answerBlocks, answerSections } from "../src/answer-tables.mjs";

const rows = [
  "| 분류 | 건수 | 단위 |",
  "| :-- | --: | --- |",
  "| **정상** | 19 | 건 |",
  "| 점검\\|보류 | 0 | 건 |",
  "| 미확인 | — | 건 |",
].join("\n");

test("prose preserves original text order, escaped pipes, literal zero and missing cells", () => {
  const parts = answerBlocks(
    "**요약**\n" + rows + "\n설명\n명칭 | 비고\n-- | --\n장비 | 자료 없음\n끝",
  );
  assert.equal(parts.length, 5);
  assert.deepEqual(
    parts.filter((p) => typeof p === "string"),
    ["**요약**", "설명", "끝"],
  );
  assert.deepEqual(parts[1].headers, ["분류", "건수", "단위"]);
  assert.deepEqual(parts[1].rows, [
    ["정상", "19", "건"],
    ["점검|보류", "0", "건"],
    ["미확인", "—", "건"],
  ]);
  assert.equal(parts[1].ref, 0);
  assert.equal(parts[1].comparison, undefined);
  assert.equal(parts[3].count, 1);
});
test("unsupported tables and code stay inert and complete", () => {
  for (const src of [
    "~~~\n" + rows + "\n~~~",
    rows + "\n| 깨짐 |",
    rows.replace("19", "[문서](https://invalid.example)"),
    rows.replace("19", "<img>"),
    rows.replace("19", "\u202e12"),
    rows.replace("19", "가".repeat(161)),
    rows.replace("19", "3|4"),
    rows.replace("19", "\x60표현\x60"),
    rows.replace("--:", "설명"),
    "|항목|건수|\n|-|-|\n" + "|가|3|\n".repeat(101),
    "가".repeat(65536) + rows,
  ])
    assert.deepEqual(answerBlocks(src), [src]);
});
test("a closed code block does not suppress the next table and the table budget leaves remaining text visible", () => {
  const src = "~~~\n" + rows + "\n~~~\n" + Array(8).fill(rows).join("\n\n");
  const a = answerBlocks(src);
  assert.equal(a.filter((v) => typeof v === "object").length, 6);
  assert.equal(a[0], "~~~\n" + rows + "\n~~~");
  assert.equal(a.at(-1), rows + "\n\n" + rows);
});
test("report section dividers do not consume inline dashes, table separators or fenced text", () => {
  assert.deepEqual(answerSections("검사-1\r\n---\r\n**해설**"), [
    "검사-1",
    null,
    "**해설**",
  ]);
  assert.deepEqual(answerSections("---"), [null]);
  for (const raw of [
    "시험 --- 메모",
    "\x60\x60\x60\n---\n\x60\x60\x60",
    "    ---\na",
    "|---|---|",
    "a".repeat(66000) + "\n---\na",
  ]) {
    assert.deepEqual(answerSections(raw), [raw]);
  }
});

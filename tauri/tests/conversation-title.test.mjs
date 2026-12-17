import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../scripts/report.mjs";
import { conversationTitle as title } from "../src/conversation-title.mjs";

const pinned = join(root, "src/lib/chat/conversationTitle.js");
test(
  "desktop uses the pinned Report title implementation",
  {
    skip: !existsSync(root) && "bootstrap Report to compare the two copies",
  },
  () => {
    const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    assert.equal(
      read(new URL("../src/report-title.mjs", import.meta.url)),
      read(pinned),
    );
  },
);

test("Report topics keep identifiers, dates, units and thresholds", () => {
  for (const [question, expected] of [
    ["이번주 공구사용량 통계 및 특이사항 정리해줘", "이번주 공구사용·특이사항"],
    ["2026년 11월 20일 P91B-L 공구교체 현황", "26.11.20 P91B-L 공구교체"],
    ["P91A-R 11/20 공구 210회 미만 확인해줘", "P91A-R 11/20 공구 210회 미만"],
    [
      "안녕하세요. P92C 코일 사용률 70.5% 미만 보여줘. 기간도 적어줘.",
      "P92C 코일 사용률 70.5% 미만",
    ],
    [
      "지난주 SEOHAN · Dana JL 드릴 라인의 고장 횟수와 고장 시간을 정리해줘. 표와 차트로 보여줘.",
      "지난주 Dana JL 드릴 고장 횟수·시간",
    ],
    ["확인해줘", "확인해줘"],
    ["안녕하세요!!", "안녕하세요!!"],
    ["   ", ""],
  ]) {
    assert.equal(title(question), expected);
    assert.equal(title(expected), expected);
  }
});

test("explicit names are drawn from the user's first sentence only", () => {
  assert.equal(
    title(
      "가상의 회의 준비 목록을 별나무라고 부를게. 의자 7개와 예비 2개를 준비해야 해. 모두 몇 개야?",
    ),
    "별나무 회의 준비 목록",
  );
  assert.equal(
    title("시제품 일정을 ‘새벽빛’이라고 부르자."),
    "새벽빛 시제품 일정",
  );
  assert.equal(title("원가 내역을 A-12라고 불러 줘"), "A-12 원가 내역");
  assert.equal(
    title("회의 준비 목록을 보여줘. 고객을 별나무라고 불러 줘."),
    "회의 준비 목록",
  );
  assert.equal(
    title("내부 자료를 외부라고 부르면 안 돼"),
    "내부 자료를 외부라고 부르면 안 돼",
  );
});

test("long titles stay on one line and clipping preserves Unicode code points", () => {
  for (const input of [
    "일정\n\u202E파트별\t" + "항목 ".repeat(500),
    "🛠".repeat(110),
    "2026-11-20 P91A-R 공구교체 전후 파형과 가동률 그리고 불량률의 관계를 상세하게 비교해줘",
  ]) {
    const value = title(input);
    assert.ok(value.endsWith("…"));
    assert.ok(Array.from(value).length <= 28);
    assert.doesNotMatch(value, /[\n\r\t\u202e\ud800-\udfff]/u);
    assert.equal(title(value), value);
  }
});

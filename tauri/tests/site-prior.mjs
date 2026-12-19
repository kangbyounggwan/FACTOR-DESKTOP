// Only the six question strings come from the Seohan PC build. No real
// answer, server credentials or records are present in this offline fixture.
import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
const questions = JSON.parse(
  readFileSync("integrations/seohan-pc/report-questions.json", "utf8"),
);
export function priorCases() {
  const conversation_id = "71123056-1a1a-4724-9411-42a231fe5770";
  const series = (title, group_label, label, values) => ({
    type: "table",
    title,
    group_label,
    columns: [{ key: "qty", label }],
    rows: values.map(([group, qty]) => ({ group, cells: { qty } })),
  });
  const sample = (i, text, cards = [], step = "자료 조회") => ({
    question: questions[i],
    frames: [
      { type: "trace", payload: { stage: "nlu" } },
      { type: "trace", payload: { stage: "executor", step } },
      { type: "text", payload: { text } },
      ...cards.map((payload) => ({ type: "card", payload })),
      { type: "done", payload: { status: "ok" } },
    ].map((frame) => ({ ...frame, conversation_id })),
  });
  return [
    sample(
      0,
      "**품번별 생산 목표량**을 확인했습니다. 목표량과 집계 시점을 함께 확인하세요.",
      [
        series("시험 생산 목표", "품번", "목표량", [["시범 품번", 47]]),
        {
          type: "chart",
          kind: "bar",
          title: "생산 목표",
          unit: "개",
          x_label: "item_no",
          y_label: "target_qty",
          data: [{ category: "시범 품번", value: 47 }],
        },
      ],
    ),
    sample(1, "미측정 3건이 있습니다.", [
      series("시험 판정 분포", "판정", "건수", [
        ["합격", 9],
        ["미측정", 3],
        ["NG", 0],
      ]),
    ]),
    sample(
      2,
      "11월 전체 라인 목록에 해당 라인이 없습니다.",
      [],
      "ERP 포털 조회",
    ),
    sample(3, "두 원천의 집계입니다.", [
      series("원천별 조회", "원천", "건수", [
        ["EIS 월 집계", 0],
        ["LMS 작업일", 0],
        ["LMS 누적", 17],
      ]),
    ]),
    sample(4, "답을 마무리하기 전에 한 답의 시간 · 조회 한도에 걸렸습니다."),
  ];
}

export async function verifyPrior({ shell, report, sent, received, shot }) {
  const id = (k) => shell.getByTestId(k);
  const last = shell.locator(".turn").last();
  const latest = (k) => last.getByTestId(k);
  await expect(id("graph-chart")).toBeVisible();
  await expect(id("graph-table").first()).toContainText("47");
  await expect.poll(() => sent.length).toBe(1);
  for (const i of [1, 2, 3, 4]) {
    await id("toggle-examples").click();
    await id("report-examples").click();
    await id("report-example-" + i).click();
    await expect(id("composer")).toHaveValue(questions[i]);
    assert.equal(sent.length, i);
    await id("composer").press("Enter");
    if (i === 4) break;
    await expect.poll(() => received.length).toBe(i + 1);
    await expect(last.locator(".phase")).toHaveText("확인 필요");
    if (i === 1)
      await expect(latest("answer-cautions")).toContainText("판정별 분포");
    if (i === 2)
      await expect(latest("answer-cautions")).toContainText(
        "작업일 수량은 미확인",
      );
    if (i === 3) {
      await expect(latest("answer-lead")).toContainText("조회 기간이 달라");
      await expect(latest("comparison-bars")).toHaveCount(0);
      await shot("mixed-periods");
    }
  }
  await expect(id("approval")).toBeVisible();
  await expect(id("approval").locator("dl.local-quantities")).toHaveCount(0);
  const open = latest("open-prior-draft");
  await expect(open).toContainText("표 3개 · 그래프 1개");
  assert.equal(sent.length, 4);
  await shell.setViewportSize({ width: 1440, height: 940 });
  await open.click();
  const paper = id("draft-paper");
  await expect(paper.getByTestId("report-section")).toHaveCount(3);
  await expect(paper).not.toContainText("**");
  await expect(paper.locator(".draft-description strong").first()).toHaveText(
    "품번별 생산 목표량",
  );
  await expect(paper.getByTestId("graph-table")).toHaveCount(3);
  await expect(paper.getByTestId("graph-plot").locator("svg")).toBeVisible();
  await expect(paper).toContainText("미측정");
  await expect(paper).toContainText("작업일 수량은 미확인");
  await expect(paper).not.toContainText("두 원천의 집계입니다.");
  assert.equal(sent.length, 4);
  await shot("local-first");
  await paper.locator("input").fill("편집 내용 유지");
  await id("approval").getByRole("button", { name: "질문 전송 확인" }).click();
  await expect.poll(() => received.length).toBe(5);
  await expect(last.locator(".phase")).toHaveText("한도 도달");
  await expect(latest("answer-cautions")).toContainText(
    "열 수 있는 보고서가 도착하지 않았습니다",
  );
  await expect(latest("graph-report")).toHaveCount(0);
  await open.click();
  await expect(paper.locator("input")).toHaveValue("편집 내용 유지");
  await shell.setViewportSize({ width: 800, height: 600 });
  await shot("local-first-small");
  const requests = await report.evaluate(() =>
    offline.questions.map((q) => q.message),
  );
  assert.deepEqual(requests, questions.slice(0, 5));
  assert.deepEqual(await report.evaluate(() => offline.documents), []);
  assert.equal(sent.length, 5);
  console.log(
    "PASS earlier report tables and charts before sending; approval, limits, local-only draft, no duplicate query",
  );
}

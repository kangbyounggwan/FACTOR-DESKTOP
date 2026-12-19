// All data is synthetic. The workspace fixture forbids outbound requests.
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { resolve } from "node:path";

export function comparisonCases() {
  const conversation_id = "a23c1788-0caa-412b-841c-68088b83cda0";
  function turn(question, text, card) {
    const frames = [
      { type: "text", payload: { text } },
      ...(card ? [{ type: "card", payload: card }] : []),
      { type: "done", payload: { status: "ok" } },
    ].map((f) => ({ ...f, conversation_id }));
    return { question, frames };
  }
  const lines = [
    "| 판정 | 건수 |",
    "| --- | ---: |",
    "| 합격 | 21 |",
    "| 측정 대기 | 8 |",
    "| 재검 | 0 |",
    "| 제외 | — |",
  ];
  const reportId = "1a2b3c4d5e6f70718293a4b5c6d7e899";
  const doc = turn(
    "위 내용을 시험 보고서로 만들어줘.",
    "세 구역으로 정리했습니다.",
    {
      type: "chat_report",
      id: reportId,
      url: "/chat-api/api/chat/v2/reports/" + reportId,
      title: "시범-A 시험 보고서",
      made_at: "2026-03-05T09:00:00+09:00",
      sections: ["검사 판정", "제조 수량", "자료 기준"].map((title) => ({
        title,
        period: "시험일",
        source: "시범",
      })),
    },
  );
  doc.document =
    '<html><body><div class="page"><div class="section"><h2>시범-A 시험 보고서</h2><div class="r-frag r-answer"><p>검사 판정</p>' +
    lines.map((l) => "<p>" + l + "</p>").join("") +
    "<p>원문 유지</p><p>|구분|결과|</p><p>|--|--|</p><p>|미완성|</p></div>" +
    '<div class="r-frag"><div class="gnote">합계 줄 없음 · total=&#39;sum&#39;</div></div></div></div></body></html>';
  return [
    turn(
      "시험 검사 결과를 표와 막대 차트로 보여줘.",
      "검사 결과를 판정별로 정리했습니다.\n\n" +
        lines.join("\n") +
        "\n\n**확인 사항**\n측정 대기와 재검은 별개입니다.",
    ),
    turn("같은 기준으로 상세 표만 보여줘.", lines.join("\n")),
    turn(
      "시험 자료를 어디까지 확인했어?",
      "| 원천 | 조회 결과 |\n|---|---|\n| 시험 일보 | 자료 없음 |\n| 시험 월보 | 기준일 미확인 |",
    ),
    turn("시범 생산의 목표와 실적을 비교해줘.", "조회한 수량을 비교했습니다.", {
      type: "comparison",
      title: "시범 생산 수량",
      items: ["1공정", "2공정", "3공정"].map((name, i) => ({
        name,
        metrics: [
          { label: "목표", value: [90, 110, 70][i], unit: "개" },
          { label: "실적", value: [91, 74, 54][i], unit: "개" },
          { label: "전력", value: [11, 21, 34][i], unit: "kWh" },
        ],
      })),
    }),
    turn(
      "시범 일별 생산량 추이는?",
      "표시되지 않은 날짜는 관측값이 없습니다.\n\n일자 | 생산량\n--|--:\n2026-03-01 | 25개\n2026-03-02 | 21개\n2026-03-04 | 29개\n2026-03-05 | 23개",
    ),
    doc,
  ];
}

export async function verifyComparisons({
  shell,
  report,
  graph,
  shot,
  out,
  sent,
  received,
}) {
  const turn = shell.locator(".turn").last();
  const current = (k) => turn.getByTestId(k);
  const composer = shell.getByTestId("composer");
  const table = current("graph-table");
  const bars = current("comparison-bars");
  const toggle = current("comparison-detail");
  const advance = async (n) => {
    await composer.fill(graph[n].question);
    await composer.press("Enter");
    await expect.poll(() => received.length).toBe(n + 1);
    await expect(turn.locator(".phase")).toHaveAttribute("data-phase", "done");
    await expect(turn).toContainText(graph[n].question);
  };
  await expect(bars).toBeVisible();
  await expect(current("comparison-row")).toHaveCount(4);
  await expect(bars.locator(".value")).toHaveText(["21", "8", "0", "미확인"]);
  await expect(turn.locator(".answer-text strong")).toHaveText("확인 사항");
  await expect(current("answer-metrics")).toHaveCount(0);
  await expect(table).not.toBeVisible();
  await toggle.focus();
  await toggle.press("Enter");
  await expect(table).toBeVisible();
  await expect(table.locator("tbody td")).toHaveText(["21", "8", "0", "—"]);
  await shell.setViewportSize({ width: 1280, height: 1000 });
  await bars.scrollIntoViewIfNeeded();
  await shot("prose-plot");
  await toggle.press("Space");
  await expect(table).not.toBeVisible();
  await shell.emulateMedia({ media: "print" });
  await expect(table).toBeVisible();
  await shell.emulateMedia({ media: "screen" });
  await advance(1);
  await expect(table).toBeVisible();
  await expect(bars).toHaveCount(0);
  await advance(2);
  await expect(table).toBeVisible();
  await expect(table.locator("tbody td")).toHaveText([
    "자료 없음",
    "기준일 미확인",
  ]);
  await expect(bars).toHaveCount(0);
  await shot("unavailable-data");
  await advance(3);
  await expect(bars.locator(".legend li")).toHaveText(["목표", "실적"]);
  await expect(bars.locator(".value")).toHaveText([
    "90개",
    "91개",
    "110개",
    "74개",
    "70개",
    "54개",
  ]);
  await shot("paired-plot");
  await current("comparison-measure").selectOption({ label: "전력" });
  await expect(bars.locator(".value")).toHaveText([
    "11 kWh",
    "21 kWh",
    "34 kWh",
  ]);
  await shell.setViewportSize({ width: 800, height: 600 });
  await bars.scrollIntoViewIfNeeded();
  await shot("measure-small");
  await advance(4);
  await expect(
    current("comparison-trend").locator('svg path[stroke-width="3"]').first(),
  ).toBeVisible();
  const dataPath = await current("comparison-trend")
    .locator('svg path[stroke-width="3"]')
    .first()
    .getAttribute("d");
  assert.equal(
    dataPath.match(/M/g)?.length,
    2,
    "an unobserved day should break the line",
  );
  await current("comparison-trend").scrollIntoViewIfNeeded();
  for (const width of [800, 1024, 1440]) {
    await shell.setViewportSize({ width, height: width === 800 ? 600 : 840 });
    const trend = current("comparison-trend");
    await expect
      .poll(() =>
        trend.evaluate((host) => {
          const svg = host.querySelector("svg");
          if (
            !svg ||
            Math.abs(svg.getBoundingClientRect().width - host.clientWidth) > 1
          )
            return false;
          const box = svg.getBoundingClientRect();
          const ticks = [...svg.querySelectorAll("text")].filter((t) =>
            t.textContent.startsWith("2026-03-"),
          );
          return (
            ["2026-03-01", "2026-03-05"].every((date) =>
              ticks.some((t) => t.textContent === date),
            ) &&
            ticks.every(
              (t) =>
                t.getBoundingClientRect().left >= box.left - 1 &&
                t.getBoundingClientRect().right <= box.right + 1,
            )
          );
        }),
      )
      .toBe(true);
    if (width === 800) await shot("trend-small");
  }
  await toggle.click();
  await expect(table.locator("tbody tr")).toHaveCount(4);
  await shell.setViewportSize({ width: 1440, height: 1000 });
  await current("comparison-trend").scrollIntoViewIfNeeded();
  await shot("trend");
  await advance(5);
  await current("graph-report-open").click();
  const frame = report.frameLocator("[data-testid=report-document] iframe");
  await expect(frame.locator("table.factor-answer-table")).toHaveCount(1);
  await expect(frame.locator("tbody td")).toHaveText(["21", "8", "0", "—"]);
  await expect(frame.locator("body")).toContainText("|미완성|");
  await expect(frame.locator(".factor-table-bars")).toHaveCount(1);
  await expect(frame.locator(".factor-table-bars strong")).toHaveText([
    "21",
    "8",
    "0",
    "—",
  ]);
  await expect(frame.locator(".gnote")).not.toContainText("total=");
  await expect(frame.locator("script,a,iframe,object,img")).toHaveCount(0);
  await report.screenshot({ path: resolve(out, "restored-document.png") });
  await report.getByTestId("document-save").click();
  await expect(report.getByTestId("document-save")).toHaveText(
    "저장한 보고서 열기",
  );
  const saved = await report.evaluate(() => offline.documents);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].html, graph.at(-1).document);
  assert.equal(sent.length, 6);
  console.log(
    "PASS six desktop turns, metric switching, markdown truth, print, trends and exact archive original",
  );
}

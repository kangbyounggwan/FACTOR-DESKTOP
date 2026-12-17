// In-memory example through the same SSE and renderer paths as the on-site report.
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
export const original =
  "https://photos.example.invalid/Resources/Framework/ImageResize.aspx?src=2026%E2%82%A912%E2%82%A909%E2%82%A9example01.jpg";
export function issueCases() {
  const data = {
    type: "issues",
    title: "Open Issue 목록 · 2026-12-09",
    period: "2026-12-09",
    count: "5건",
    more: 2,
    more_text: "외 2건",
    items: [
      {
        no: "NCR-TEST-001",
        title: "샘플 A · 검사 기준 확인 요청",
        severity: "A",
        status: "접수",
        meta: "12-09 · 공정 · 검사 1라인",
        sub: "검출 공정 · 시험 부품 A",
        reason:
          "검사 기록과 작업 기준서의 표기가 다릅니다.\n검사 시점의 작업 기준을 확인해 주세요.\n확인할 항목은 기준서 개정일과 검사 장비입니다.\n재측정 결과는 아직 등록되지 않았습니다.",
        photo: original + "&width=480",
        photo_full: original,
        photo_cap: "현상 사진 · 예시",
        secret: "dropped-field",
      },
      {
        no: "NCR-TEST-002",
        title: "샘플 B · 치수 편차 확인",
        severity: "B",
        status: "조사 중",
        meta: "12-09 · 품질 · 검사 2라인",
        reason: "같은 로트에서 편차가 발견돼 재검사를 요청했습니다.",
        photo: original.replace("example01", "absent") + "&width=480",
      },
      {
        no: "NCR-TEST-003",
        title: "샘플 C · 검토 의견 반영",
        severity: "C",
        status: "조치 중",
        meta: "12-09 · 조립",
        reason: "부품 표기를 확인하고 있습니다.",
        photo: "https://images.invalid/private",
        photo_full: "javascript:alert(1)",
      },
    ],
  };
  const frames = [
    {
      type: "trace",
      payload: { stage: "executor", step: "ERP 화면 확인: 표시 제외" },
    },
    {
      type: "trace",
      payload: { stage: "executor", step: "ERP 포털 조회: 표시 제외" },
    },
    {
      type: "text",
      payload: {
        text: "[[카드 1]]\n\n12월 9일에 등록된 이슈는 **5건**입니다. 먼저 확인할 항목 3건을 정리했습니다.",
      },
    },
    { type: "card", payload: data },
    { type: "done", payload: { status: "ok" } },
  ].map((frame) => ({
    ...frame,
    conversation_id: "1ad8bf0d-f760-4a80-b70e-a5cb3542903e",
  }));
  const extra = (question, text, card, step = "ERP 포털 조회") => ({
    question,
    frames: [
      { type: "trace", payload: { stage: "executor", step } },
      { type: "text", payload: { text } },
      ...(card ? [{ type: "card", payload: card }] : []),
      frames.at(-1),
    ].map((frame) => ({
      ...frame,
      conversation_id: frames[0].conversation_id,
    })),
  });
  const id = "0101abcd".repeat(4);
  const capped = extra(
    "앞의 조회 결과를 시험 보고서로 만들어 줘.",
    "답을 마무리하기 전에 한 답의 시간 · 조회 한도에 걸렸습니다.",
    {
      type: "chat_report",
      title: "조회 제한 시험 보고서",
      id,
      url: "/chat-api/api/chat/v2/reports/" + id,
      sections: [{ title: "시험 내역", period: "시험일", source: "검사" }],
    },
    "보고서 만들기",
  );
  capped.document =
    '<div class="page"><h2>시험 내역</h2><p>수신한 구역</p>' +
    '<p title="조회 결과 · 응답 시간 4초">EIS (process_<strong>defect</strong>_detail) 수량 7건</p>' +
    '<p aria-label="target_qty">검사일 2026-02-05 · 응답 시간 8초</p>' +
    '<section class="section"><div class="r-frag"><table><thead><tr><th>사진</th><th>제목</th></tr></thead><tbody>' +
    '<tr><td><img alt="현상 사진" src="' +
    original +
    '&amp;width=480"></td><td>시험 A&lt;br&gt;확인</td></tr>' +
    '<tr><td><img src="' +
    original.replace("example01", "absent") +
    '&amp;width=480"></td><td>시험 B</td></tr>' +
    '<tr><td><img src="https://images.invalid/private" data-factor-photo="0"></td><td>차단된 출처</td></tr>' +
    "</tbody></table></div></section>" +
    "<p>ERP (<code>ExampleRows</code>, <b>ExampleHeaders</b>) 등록 4건</p>" +
    "<table><thead><tr><th>조회 테이블</th><th>컬럼명</th><th>수량</th></tr></thead>" +
    '<tbody><tr><td title="ExampleTable">ExampleRows</td><td aria-label="ExampleField">ExampleField</td><td>21</td></tr></tbody></table></div>';
  capped.frames.splice(3, 0, {
    type: "card",
    conversation_id: frames[0].conversation_id,
    payload: {
      type: "table",
      title: "시험 검사 집계",
      group_label: "총 건수",
      columns: [{ key: "a", label: "NG건수" }],
      rows: [{ group: "34", cells: { a: 0 } }],
    },
  });
  return [
    { question: "12월 9일 오픈이슈를 정리해 줘.", frames },
    extra(
      "표로 전달된 오픈이슈는 어떻게 보이나요?",
      "목록에 한 건이 있습니다.",
      {
        type: "table",
        title: "Open Issue 목록",
        group_label: "번호",
        columns: [
          { key: "t", label: "제목" },
          { key: "r", label: "현상" },
          { key: "s", label: "단계" },
          { key: "v", label: "중요도" },
        ],
        rows: [
          {
            group: "NCR-EX-01",
            cells: {
              t: "샘플 D · 설비 확인",
              r: "체결 상태 확인<br> 점검 필요",
              s: "진행 중",
              v: "C",
            },
          },
        ],
      },
    ),
    extra(
      "2026년 10월 28일 A42C의 EIS 공정 불량을 확인해 줘.",
      "A42C 코드가 없어 가장 근접한 라인 A42B의 월 집계로 대체했습니다.",
      {
        type: "table",
        title: "A42B 공정불량",
        group_label: "라인",
        columns: [{ key: "v", label: "수량" }],
        rows: [{ group: "A42B", cells: { v: 888 } }],
      },
    ),
    extra("오픈이슈 재조회", "ERP 포털 HTTP 502 오류로 조회하지 못했습니다."),
    extra(
      "시험 품번별 목표를 그래프로 그려 줘.",
      "생산 목표입니다.",
      {
        type: "chart",
        kind: "bar",
        title: "시험 품번별 목표",
        x_label: "item_no",
        y_label: "target_qty",
        unit: "개",
        data: [
          { category: "시험 A", value: 7 },
          { category: "시험 B", value: 6 },
        ],
      },
      "자료 조회",
    ),
    extra(
      "시험 SPC 검사 결과는?",
      "합격 22건, 미측정 12건입니다.",
      undefined,
      "자료 조회",
    ),
    extra(
      "같은 작업일의 EIS 월 집계와 LMS 일별 불량 등록 내역을 대조해 줘.",
      "EIS (sample_defect_detail)와 LMS (demo_defect)를 대조했습니다.\n\n조회 테이블: hidden_source\n\n응답 시간 18초\\n첫 답변까지 11초",
      {
        type: "table",
        title: "원천별 불량 등록 내역",
        group_label: "원천",
        columns: [
          { key: "period", label: "조회 기간", kind: "text" },
          { key: "v", label: "defect_cnt" },
        ],
        rows: [
          {
            group: "EIS (ExampleRows, ExampleHeaders)",
            cells: { period: "2026년 2월 (월 집계)", v: 7 },
          },
          {
            group: "LMS (demo_defect)",
            cells: { period: "2026-02-05 (일별)", v: 2 },
          },
        ],
      },
      "자료 조회",
    ),
    capped,
  ];
}

export function installPhotoFixture() {
  const requests = (window.photoRequests = []);
  window.mockIssuePhoto = async ({ generation, address }) => {
    requests.push({ generation, address });
    if (address.includes("absent")) throw new Error("Photo unavailable");
    // A synthetic image is generated entirely in memory.
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 428;
    const g = canvas.getContext("2d");
    g.fillStyle = "#eef3fb";
    g.fillRect(0, 0, 640, 428);
    g.fillStyle = "#315ba2";
    g.beginPath();
    g.arc(320, 188, 128, 0, 2 * Math.PI);
    g.arc(320, 188, 74, 0, 2 * Math.PI);
    g.fill("evenodd");
    g.font = "500 38px sans-serif";
    g.textAlign = "center";
    g.fillText("시험 이미지", 320, 388);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
    return blob.arrayBuffer();
  };
}
export async function verifyIssues({ shell, report, received, sent, shot }) {
  const id = (k) => shell.getByTestId(k);
  const toggle = id("progress-toggle");
  await report.waitForFunction(() => !!window.offline.resume);
  await expect(id("live-stage")).toHaveText("등록 내역 조회");
  await expect(id("reply-opening").locator("[aria-hidden]")).toHaveText(
    /오픈이슈 목록/,
  );
  await expect(id("live-summary")).toHaveText("도구 2건");
  await expect(id("live-elapsed")).toHaveCount(0);
  await expect(id("tool-activity")).toHaveCount(0);
  await expect(id("timing")).toHaveCount(0);
  await expect(id("turn-details")).toHaveCount(0);
  await expect(id("progress-details")).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  for (const width of [1440, 800]) {
    await shell.setViewportSize({ width, height: width > 800 ? 900 : 600 });
    await shot("waiting-" + width);
  }
  await toggle.press("Enter");
  await expect(id("progress-details")).toBeVisible();
  await expect(id("progress-times")).toHaveCount(0);
  await expect(id("progress-details")).toBeInViewport({ ratio: 0.95 });
  await expect(id("tool-call")).toHaveCount(2);
  await expect(id("tool-call").last()).toContainText("등록 내역 조회");
  await expect(id("progress-details")).not.toContainText(
    /eis_grid|응답 시간|[0-9]+(?:ms|초)/,
  );
  await expect(id("progress-details")).not.toContainText("표시 제외");
  await shot("waiting-details");
  await toggle.press("Space");
  await expect(id("progress-details")).toBeHidden();
  await shell.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await toggle
      .locator(".wait")
      .evaluate((e) => getComputedStyle(e).animationName),
    "none",
  );
  await shell.setViewportSize({ width: 1280, height: 860 });
  await expect(id("slow-hint")).toHaveCount(0);
  await shot("waiting-long");
  await report.evaluate(() => {
    window.offline.pauseAfterProse = true;
    window.offline.resume();
  });
  await report.waitForFunction(() => !!window.offline.finishProse);
  await expect(id("receiving-answer")).toBeVisible();
  await expect(id("live-stage")).toHaveText("답변 수신 중");
  await expect(id("reply-opening")).toHaveCount(0);
  await expect(id("live-summary")).toHaveText("도구 2건");
  await expect(id("slow-hint")).toHaveCount(0);
  await expect(id("turn-details")).toHaveCount(0);
  await expect(id("tool-activity")).toHaveCount(0);
  await expect(toggle).toHaveCount(1);
  const prose = shell.locator(".answer-text.writing");
  await expect(prose.locator("strong")).toHaveText("5건");
  const plain = await prose.textContent();
  assert.ok(
    plain.startsWith("12월 9일") &&
      !plain.includes("[[") &&
      !plain.includes("**"),
  );
  await shot("receiving");
  await toggle.press("Enter");
  await expect(id("progress-times")).toHaveCount(0);
  await expect(id("tool-call")).toHaveCount(2);
  await report.evaluate(() => window.offline.finishProse());
  await expect(id("graph-issues")).toBeVisible();
  await expect(id("progress-toggle")).toHaveCount(0);
  await expect(id("graph-issues-count")).toHaveText("5건");
  await expect(id("graph-issue")).toHaveCount(3);
  await expect(id("graph-issues-more")).toHaveText("외 2건");
  await expect(id("graph-issue-tags").first()).toContainText("NCR-TEST-001");
  await expect(id("issue-photo")).toHaveCount(2);
  await expect(id("issue-photo-info")).toContainText("첨부·결과 사진과는 별도");
  await expect(id("issue-photo-unavailable")).toHaveCount(1);
  await expect(id("issue-photo").first().locator("img")).toHaveAttribute(
    "src",
    /^blob:/,
  );
  assert.equal(received.length, 1);
  assert.equal(sent.length, 1);
  const graph = id("graph-preview");
  await expect(
    id("graph-issues").getByRole("heading").first(),
  ).toBeInViewport();
  await expect(id("graph-issue").first()).toBeInViewport();
  await shell.setViewportSize({ width: 1440, height: 1190 });
  await expect(graph).not.toContainText("누락");
  await id("issue-photo").last().scrollIntoViewIfNeeded();
  await expect(id("issue-photo").last()).toContainText("다시 시도");
  assert.equal(
    await graph.evaluate(
      (e) =>
        !!(
          e
            .querySelector(".answer-text")
            .compareDocumentPosition(e.querySelector(".issue-list")) &
          Node.DOCUMENT_POSITION_FOLLOWING
        ),
    ),
    true,
  );
  await shot("issues");
  const fold = id("graph-issue-fold").first();
  await fold.press("Enter");
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await shot("issues-expanded");
  await fold.click();
  await id("issue-photo").first().press("Enter");
  await expect(id("issue-viewer").first()).toBeVisible();
  await expect(id("issue-viewer").first()).toContainText("현상 사진 · 예시");
  await expect(
    id("issue-viewer").first().getByTestId("issue-resolution"),
  ).toHaveText("원본");
  await expect(id("issue-viewer").first().locator("img")).toHaveAttribute(
    "data-resolution",
    "original",
  );
  await shot("issue-photo");
  await shell.keyboard.press("Escape");
  await expect(id("issue-viewer").first()).toBeHidden();
  await expect(id("issue-photo").first()).toBeFocused();
  const downloads = await shell.evaluate(() => window.photoRequests);
  assert.equal(downloads.length, 3);
  assert(downloads.every((x) => x.generation === 1));
  assert.equal(downloads.at(-1).address, original);
  assert(!downloads.some((x) => x.address.includes("invalid")));
  await shell.setViewportSize({ width: 800, height: 600 });
  await id("graph-issue").first().scrollIntoViewIfNeeded();
  await shot("issues-small");
  await shell.emulateMedia({ media: "print" });
  await expect(fold).toBeHidden();
  await shell.emulateMedia({ media: "screen" });
  await expect(id("timing")).toHaveCount(0);
  await expect(id("turn-details")).not.toContainText("응답 시간");
  await expect(id("tool-summary")).toContainText("처리 과정 · 도구 2건");
  assert.equal(
    await shell.evaluate(
      () => window.q.calls.filter((x) => x === "mcp_request").length,
    ),
    0,
  );
  const [, oldTable, mixed, failed, production, spc, monthly, capped] =
    issueCases();
  await shell.setViewportSize({ width: 1360, height: 880 });
  const ask = async (q) => {
    await id("composer").fill(q);
    await id("composer").press("Enter");
    const turn = shell.locator(".turn").last();
    await expect(turn.locator("[data-phase]")).toHaveAttribute(
      "data-phase",
      /done|uncertain/,
    );
    return turn;
  };
  const row = await ask(oldTable.question);
  await expect(row.getByTestId("graph-issue")).toContainText("점검 필요");
  await expect(row.getByTestId("issue-photo")).toHaveCount(0);
  await expect(row.getByTestId("graph-table")).toBeHidden();
  await expect(row).not.toContainText("<br>");
  await row.locator(".issue-table summary").click();
  await expect(row.getByTestId("graph-table")).toBeVisible();
  await expect(row.getByTestId("answer-lead")).toHaveCount(0);
  await shot("issues-table");
  const problem = await ask(mixed.question);
  await expect(problem.getByTestId("answer-cautions")).toContainText("A42B");
  await expect(problem.getByTestId("scope-original")).toBeVisible();
  await expect(problem.getByTestId("graph-table")).toHaveCount(0);
  await expect(problem.getByTestId("include-answer")).toHaveCount(0);
  await expect(problem.getByRole("button", { name: "답변 복사" })).toHaveCount(
    0,
  );
  await expect(
    problem.getByTestId("scope-original").locator("p").last(),
  ).toBeHidden();
  await shot("line-warning");
  await problem.locator(".scope-original summary").click();
  await expect(problem.getByTestId("scope-original")).toContainText("888");
  await problem.getByTestId("answer-question-0").click();
  await expect(id("composer")).toHaveValue(/10월 28일 A42C/);
  assert.equal(sent.length, 3);
  assert.equal(received.length, 3);
  assert.equal((await shell.evaluate(() => window.photoRequests)).length, 3);
  const error = await ask(failed.question);
  await expect(error.locator(".phase")).toHaveText("조회 실패");
  await expect(error.getByTestId("answer-cautions")).toContainText("502");
  await expect(error.getByTestId("include-answer")).toHaveCount(0);
  await expect(error.getByTestId("graph-issue")).toHaveCount(0);
  await shot("issue-upstream");
  const chart = await ask(production.question);
  await expect(chart.locator(".phase")).toHaveText("완료");
  await expect(chart.getByTestId("graph-chart")).toContainText("품번");
  await expect(chart.getByTestId("graph-plot").locator("svg")).toBeVisible();
  await expect(chart.getByTestId("graph-chart")).not.toContainText(
    /item_no|target_qty/,
  );
  await chart.getByTestId("graph-chart-view-values").click();
  await expect(chart.getByTestId("graph-chart").locator("thead")).toContainText(
    "목표량",
  );
  await expect(chart.getByTestId("graph-chart").locator("tbody")).toContainText(
    "시험 B",
  );
  assert.match(received.at(-1).preview, /target_qty/);
  await shot("axes-localized");
  const missing = await ask(spc.question);
  await expect(missing.locator(".phase")).toHaveText("확인 필요");
  await expect(missing.getByTestId("answer-cautions")).toContainText("무불량");
  const daily = await ask(monthly.question);
  await expect(daily.getByTestId("answer-cautions")).toContainText(
    "재조회 알림",
  );
  await expect(daily.getByTestId("answer-questions")).toHaveCount(0);
  await expect(daily.getByTestId("graph-table")).toContainText("불량 건수");
  await expect(daily.getByTestId("graph-table")).toContainText("2026-02-05");
  await expect(daily.getByTestId("graph-table").locator("tbody th")).toHaveText(
    ["EIS", "LMS"],
  );
  const technical =
    /process_defect|demo_defect|hidden_source|defect_cnt|target_qty|ExampleRows|ExampleHeaders|ExampleTable|ExampleField|첫 답변까지|응답 시간|경과 시간|처리 시간|\b\d+\s*ms\b/u;
  await expect(daily).not.toContainText(technical);
  assert.doesNotMatch(await daily.innerHTML(), technical);
  await expect(daily.getByTestId("source-opinion")).toHaveCount(1);
  assert.match(received.at(-1).preview, /demo_defect/);
  await expect(daily.getByTestId("tool-summary")).toHaveText(
    "처리 과정 · 도구 1건",
  );
  await expect(daily.locator(".process-details")).toHaveCount(0);
  assert.ok(
    await daily.evaluate(
      (el) =>
        !!(
          el
            .querySelector(".graph-preview")
            .compareDocumentPosition(el.querySelector(".calls")) &
          Node.DOCUMENT_POSITION_FOLLOWING
        ),
    ),
  );
  await shot("evidence-warning");
  const doc = await ask(capped.question);
  await expect(doc.locator(".phase")).toHaveText("한도 도달");
  await expect(doc.getByTestId("graph-report-state")).toHaveText("확인 필요");
  await expect(doc.getByTestId("answer-lead")).toHaveCount(0);
  await expect(doc.getByTestId("graph-table")).toContainText("34");
  await expect(doc.getByTestId("graph-report-open")).toBeEnabled();
  for (const width of [1360, 800]) {
    await shell.setViewportSize({ width, height: width > 800 ? 880 : 600 });
    await doc
      .getByTestId("graph-report")
      .evaluate((el) =>
        el.scrollIntoView({ block: "center", behavior: "instant" }),
      );
    await expect(doc.getByTestId("graph-report-open")).toBeInViewport({
      ratio: 1,
    });
    await shot("report-limited-" + width);
  }
  await doc.getByTestId("graph-report-open").click();
  await expect(report.frameLocator("dialog iframe").locator("h2")).toHaveText(
    "시험 내역",
  );
  const document = report.frameLocator("dialog iframe");
  await expect(report.getByTestId("document-photos")).toHaveText(
    "현상 사진 1/2장",
  );
  await expect(document.locator("img")).toHaveCount(1);
  await expect(document.locator("body")).toContainText("EIS 수량 7건");
  await expect(document.locator("body")).toContainText("검사일 2026-02-05");
  await expect(document.locator("body")).toContainText("ERP 등록 4건");
  await expect(document.locator("table").last().locator("tbody td")).toHaveText(
    ["관련 자료", "관련 항목", "21"],
  );
  await expect(document.locator("p[title]")).toHaveAttribute(
    "title",
    "조회 결과",
  );
  await expect(document.locator("p[aria-label]")).toHaveAttribute(
    "aria-label",
    "목표량",
  );
  assert.doesNotMatch(await document.locator("body").innerHTML(), technical);
  await expect(document.locator("img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  await expect(
    document.locator("tbody tr").first().locator("td").last(),
  ).toHaveText("시험 A 확인");
  await expect(document.getByText("사진 미확인", { exact: true })).toHaveCount(
    2,
  );
  await expect(report.getByTestId("document-print")).toBeEnabled();
  const documentPhotos = await report.evaluate(() =>
    window.photoRequests.splice(0),
  );
  assert.equal(documentPhotos.length, 2);
  assert(!documentPhotos.some((x) => x.address.includes("invalid")));
  await report.screenshot({
    path: ".cache/verify084/screens/document-photos.png",
  });
  await report.getByTestId("document-close").click();
  assert.equal(await report.evaluate(() => window.offline.documents.length), 0);
  assert.equal(sent.length, 8);
  assert.equal(received.length, 8);
  // Repeat the same question through Report's own composer, independently
  // of the workspace. No request to the real portal or any image host.
  await report.evaluate(() => {
    window.offline.turns = 0;
    window.offline.hold = false;
    window.dispatchEvent(
      new CustomEvent("factor:navigate", { detail: { seq: "200", path: "/" } }),
    );
  });
  await report.waitForURL("https://tauri.localhost/");
  const question = report.getByLabel("질문 입력", { exact: true });
  await question.fill(issueCases()[0].question);
  await question.press("Enter");
  const thumbs = report.getByTestId("issue-photo");
  await expect(thumbs).toHaveCount(2);
  await thumbs.first().scrollIntoViewIfNeeded();
  await expect(thumbs.first()).toHaveAttribute("data-state", "ready");
  await expect(thumbs.first().locator("img")).toHaveAttribute("src", /^blob:/);
  await thumbs.first().click();
  const viewer = report.locator("dialog[open][data-testid=issue-viewer]");
  await expect(viewer.locator("img")).toHaveAttribute(
    "data-resolution",
    "original",
  );
  await expect(viewer.getByTestId("issue-resolution")).toHaveText("원본");
  await expect(viewer).toContainText("현상 사진 · 예시");
  await report.screenshot({
    path: ".cache/verify084/screens/report-photo.png",
  });
  await report.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await thumbs.last().scrollIntoViewIfNeeded();
  await expect(thumbs.last()).toHaveAttribute("data-state", "error");
  await thumbs.last().click();
  await expect(thumbs.last()).toContainText("다시 시도");
  const calls = await report.evaluate(() => window.photoRequests);
  assert.equal(calls.length, 4);
  assert.equal(calls.filter((x) => x.address === original).length, 1);
  assert.equal(calls.filter((x) => x.address.includes("absent")).length, 2);
  assert(!calls.some((x) => x.address.includes("invalid")));
  await report.screenshot({
    path: ".cache/verify084/screens/report-issues.png",
  });
  // Independent Report composer. Skip to the same synthetic comparison.
  await report.evaluate(() => {
    window.offline.turns = 6;
  });
  await question.fill(monthly.question);
  await question.press("Enter");
  const reply = report.locator('[data-chat-ai="done"]').last();
  // Pinned Report uses ERP as its reader-facing alias for EIS.
  await expect(reply).toContainText("ERP와 LMS를 대조했습니다.");
  await expect(reply).toContainText("불량 건수");
  await expect(reply).toContainText("2026-02-05");
  await expect(reply).toContainText("2026-02-05");
  await expect(reply).not.toContainText(technical);
  assert.doesNotMatch(await reply.innerHTML(), technical);
  await report.screenshot({
    path: ".cache/verify084/screens/report-public-comparison.png",
  });
  console.log(
    "PASS safe labels in workspace, report chat, embedded document, metadata and chart axes",
  );
  console.log(
    "PASS embedded Report image, full-size preview, error & manual retry, no external navigation",
  );
  console.log(
    "PASS upstream error, source qualifications, readable axes, incomplete report opens without resubmission or save",
  );
  console.log(
    "PASS NCR table-only upgrade, preserve original, wrong-line separation, edit only",
  );
  console.log(
    "PASS compact progress, details, delay, issue list, image, blocked sources, keyboard, responsive layout and print",
  );
}

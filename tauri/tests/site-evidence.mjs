// Both UIs receive identical recorded frames from report-evidence-fixture.py.
// Only fixtures are permitted here. tests/site-web.mjs rejects any external request.
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { resolve } from "node:path";

async function verifyGlossary({
  shell,
  composer,
  current,
  choice,
  shot,
  sent,
  preview,
  focus,
}) {
  const q = choice.questions[0];
  assert.equal(preview.omitted, false);
  assert.equal(preview.checks[0].question, q.question);
  assert.equal(preview.checks[0].detail, q.detail);
  await expect(current("answer-question-0")).toHaveCount(0);
  await expect(current("tool-summary")).toContainText("처리 과정 · 도구 4건");
  await current("tool-summary").click();
  const calls = current("tool-call");
  await expect(calls).toHaveCount(4);
  const expected = [
    "자료 조회",
    "용어 사전에 적기",
    "표 만들기",
    "차트 그리기",
  ];
  await expect(current("tool-activity")).not.toContainText(
    /run_sql|update_glossary|make_table|make_chart/,
  );
  for (const [k, tool] of expected.entries()) {
    await expect(calls.nth(k)).toHaveAttribute("data-state", "observed");
    await expect(calls.nth(k)).toContainText(tool);
  }
  await expect(current("tool-activity")).not.toContainText(
    "demo_production_target",
  );
  await focus(current("tool-activity"));
  await shot("lms-tools");
  await current("tool-summary").click();
  const form = current("glossary-checks");
  await expect(form).toContainText(q.question);
  await expect(form).toContainText(q.detail);
  await focus(form);
  await shot("lms-choice");
  const yes = current("glossary-yes-0");
  const unsure = current("glossary-unsure-0");
  const field = current("glossary-text-0");
  const other = current("glossary-other-0");
  const apply = current("glossary-apply-0");
  await unsure.click();
  await expect(form).toContainText("담당자 확인");
  await expect(composer).toHaveValue("");
  await composer.fill("작성 중");
  await yes.click();
  await expect(composer).toHaveValue("작성 중");
  await expect(yes).toHaveAttribute("aria-pressed", "false");
  await expect(form).not.toContainText("지우면 다시 선택");
  await composer.clear();
  await yes.click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(q.options[0].send);
  await expect(yes).toHaveAttribute("aria-pressed", "true");
  await composer.clear();
  await expect(yes).toHaveAttribute("aria-pressed", "false");
  await shell.setViewportSize({ width: 800, height: 600 });
  await other.click();
  await expect(field).toBeFocused();
  await field.fill("한  글");
  await expect(apply).toBeDisabled();
  await field.press("Escape");
  await expect(other).toBeFocused();
  await other.click();
  await field.fill("교대별 기준 수량");
  await expect(apply).toBeEnabled();
  await focus(field);
  await shot("lms-choice-small");
  await field.press("Control+Enter");
  await expect(composer).toHaveValue(
    q.other.send.replace("{text}", "교대별 기준 수량"),
  );
  await expect(composer).toBeFocused();
  await composer.clear();
  assert.equal(sent.length, 1);
  await shell.setViewportSize({ width: 1440, height: 1360 });
  console.log(
    "PASS ordered LMS tools and glossary controls, drafts retained, no automatic post",
  );
}

export async function verifyVisualTurns({
  shell,
  ctx,
  report,
  graph,
  shot,
  sent,
  received,
  out,
}) {
  const composer = shell.getByTestId("composer");
  const area = shell.locator(".turn").last();
  const current = (id) => area.getByTestId(id);
  const focus = async (loc) =>
    loc.evaluate((el) =>
      el.scrollIntoView({ block: "center", behavior: "instant" }),
    );
  const tables = [];
  assert.equal(graph.length, 4);
  await shell.setViewportSize({ width: 1440, height: 1360 });
  for (const [i, turn] of graph.entries()) {
    if (i) {
      await composer.fill(turn.question);
      await composer.press("Enter");
    }
    if (i) await expect(shell.getByTestId("glossary-checks")).toHaveCount(0);
    const cards = turn.frames
      .filter((f) => f.type === "card")
      .map((f) => f.payload);
    if (i < 3) {
      await expect(current("graph-table").locator("caption")).toContainText(
        cards[0].title,
      );
      await expect(current("graph-plot").locator("svg")).toHaveCount(1);
      await expect(current("graph-plot")).toBeVisible();
      await expect(current("answer-lead")).toBeVisible();
      await expect(current("answer-context")).toBeVisible();
      if (!i) {
        await expect(current("answer-metrics")).toContainText("91%");
        await expect(current("answer-cautions")).toContainText(
          "행별 갱신 시각",
        );
        await expect(current("answer-cautions")).not.toContainText(
          "서버 전체의 갱신을 확인",
        );
      }
      const expected = cards[0].rows.map((r) => [
        r.group,
        ...cards[0].columns.map((c) => String(r.cells[c.key])),
      ]);
      const rows = await current("graph-table")
        .locator("tbody tr")
        .evaluateAll((rs) =>
          rs.map((r) => Array.from(r.cells, (c) => c.textContent.trim())),
        );
      assert.deepEqual(rows, expected);
      tables.push(rows);
      assert.equal(received.length, i + 1);
      const preview = JSON.parse(received[i].preview);
      assert.deepEqual(preview.cards[0].card.data, cards[1].data);
      assert.equal(preview.cards[0].card.kind, cards[1].kind);
      await expect(area).not.toContainText("[[카드");
      await expect(area.locator(".answer-text strong")).toContainText(
        "AI 의견",
      );
      await focus(current("graph-preview"));
      await shot(["lms", "spc", "eis"][i]);
      await current("graph-chart-view-values").click();
      await expect(current("graph-chart").locator("table")).toBeVisible();
      for (const p of cards[1].data) {
        await expect(current("graph-chart").locator("table")).toContainText(
          String(p.value),
        );
        await expect(current("graph-chart").locator("table")).toContainText(
          p.category,
        );
      }
      await current("graph-chart-view-chart").click();
      await current("graph-chart-zoom").click();
      await expect(current("graph-chart").locator("dialog")).toBeVisible();
      if (i === 1) await shot("spc-zoom");
      await shell.keyboard.press("Escape");
      await expect(current("graph-chart").locator("dialog")).not.toBeVisible();
      await expect(current("graph-chart-zoom")).toBeFocused();
      const choice = cards.find((c) => c.type === "choice");
      if (!i && choice) {
        await verifyGlossary({
          shell,
          composer,
          current,
          choice,
          shot,
          sent,
          preview,
          focus,
        });
      } else if (!i) {
        await current("answer-question-0").click();
        assert.ok((await composer.inputValue()).length > 5);
        assert.equal(sent.length, 1);
        await composer.clear();
      }
      await shell.setViewportSize({ width: 800, height: 600 });
      await focus(current("graph-chart"));
      await shot(["lms-small", "spc-small", "eis-small"][i]);
      await shell.setViewportSize({ width: 1440, height: 1360 });
    } else {
      await expect(current("graph-report")).toBeVisible();
      await expect(current("graph-report").locator("li")).toHaveCount(3);
      await expect(current("graph-report-state")).toHaveText("완성");
      await current("graph-report-remake").click();
      await expect(composer).toHaveValue(/다시 만들어줘/);
      assert.equal(sent.length, 4);
      await composer.clear();
      await focus(current("graph-report"));
      await shot("document-card");
      await current("graph-report-open").click();
      const dialog = report.getByTestId("report-document");
      await expect(dialog).toBeVisible();
      const frame = report.frameLocator("[data-testid=report-document] iframe");
      await expect(frame.locator("body")).toContainText("시범-A", {
        timeout: 16000,
      });
      await expect(frame.locator("body")).toContainText("가공면");
      await expect(frame.locator("body")).toContainText("외관");
      await expect(
        frame.locator("script,object,embed,iframe,a,form"),
      ).toHaveCount(0);
      await expect(dialog.locator("iframe")).toHaveAttribute(
        "sandbox",
        "allow-same-origin allow-modals",
      );
      await expect(report.getByTestId("document-print")).toBeEnabled();
      // Printing may paginate long sections but must keep small sections
      // together, including the heading and source above the table.
      await report.emulateMedia({ media: "print" });
      try {
        const sections = frame.locator(".page .section");
        expect(await sections.count()).toBeGreaterThanOrEqual(3);
        for (const selector of [".page", ".page th", ".page td"]) {
          await expect(frame.locator(selector).first()).toHaveCSS(
            "font-variant-numeric",
            "normal",
          );
        }
        await expect(sections.last()).toHaveCSS("break-inside", "avoid-page");
        await expect(sections.last().locator("h2")).toHaveCSS(
          "break-after",
          "avoid-page",
        );
      } finally {
        await report.emulateMedia({ media: "screen" });
      }
      assert.equal(await report.evaluate(() => offline.saved ?? 0), 0);
      // A global CSS reset in the report can otherwise pin the modal at (0,0).
      for (const [width, height] of [
        [800, 600],
        [1280, 720],
      ]) {
        await report.setViewportSize({ width, height });
        const bounds = await dialog.boundingBox();
        assert.ok(
          Math.abs(bounds.x * 2 + bounds.width - width) < 2 &&
            Math.abs(bounds.y * 2 + bounds.height - height) < 2,
        );
        await expect(report.getByTestId("document-close")).toBeInViewport();
        await expect(report.getByTestId("document-print")).toBeInViewport();
      }
      // Verify the button selects the inert document frame, without a system prompt.
      await dialog.locator("iframe").evaluate((el) => {
        el.dataset.prints = "0";
        el.contentWindow.print = () => {
          el.dataset.prints = String(+el.dataset.prints + 1);
        };
      });
      await report.getByTestId("document-print").click();
      await expect(dialog.locator("iframe")).toHaveAttribute(
        "data-prints",
        "1",
      );
      assert.equal(await report.evaluate(() => offline.saved ?? 0), 0);
      await report.screenshot({ path: resolve(out, "document-open.png") });
      await report.getByTestId("document-save").click();
      await expect(report.getByTestId("document-save")).toHaveText(
        "저장한 보고서 열기",
        { timeout: 16000 },
      );
      assert.equal(await report.evaluate(() => offline.saved), 1);
      const posted = await report.evaluate(() => offline.documents[0]);
      assert.equal(
        await report.evaluate(
          () =>
            offline.calls.filter((p) => p.startsWith("/api/chat/v2/reports/"))
              .length,
        ),
        1,
      );
      assert.equal(posted.html, turn.document);
      assert.equal(posted.chat_report_id, cards[0].id);
      assert.deepEqual(
        posted.sections,
        cards[0].sections.map((s) => s.title),
      );
      await report.getByTestId("document-close").click();
      await expect(dialog).toHaveCount(0);
    }
  }
  assert.equal(sent.length, 4);
  assert.equal(received.length, 4);
  assert.equal(new Set(sent).size, 4);
  assert.deepEqual(await shell.evaluate(() => q.field), []);
  assert.equal(
    await report.evaluate(
      () => offline.calls.filter((p) => p.endsWith("/v2/stream")).length,
    ),
    4,
  );
  console.log(
    "PASS desktop compiled graph, 3 tables/charts, small and expanded, source values, report open, save once, close, single dispatch",
  );

  // Exercise the bundled Report web client separately, without the desktop shell.
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 110)));
  page.setDefaultTimeout(10000);
  await page.goto("https://tauri.localhost/");
  await page.locator("input[autocomplete=username]").fill("EXAMPLE");
  await page.locator("input[type=password]").fill("fixture");
  await page.locator("button[type=submit]").click();
  const question = page.getByLabel("질문 입력", { exact: true });
  await expect(question).toBeVisible();
  for (const [index, turn] of graph.entries()) {
    await question.fill(turn.question);
    await question.press("Enter");
    const answer = page.locator('[data-chat-ai="done"]').nth(index);
    await expect(answer).toBeVisible({ timeout: 10000 });
    if (index < 3) {
      await expect(answer.locator(".ctb")).toHaveCount(1);
      await expect(answer.locator(".cch")).toHaveCount(1);
      for (const row of tables[index])
        for (const v of row)
          await expect(answer.locator(".ctb")).toContainText(v);
      const text = turn.frames
        .filter((f) => f.type === "text")
        .map((f) => f.payload.text)
        .join("")
        .split("**AI 의견**")
        .at(-1)
        .trim();
      if (text) {
        await expect(answer).toContainText(text);
        assert.ok(received[index].text.includes(text));
      }
    } else {
      await expect(answer.locator("[data-chat-report-doc]")).toHaveCount(1);
      for (const block of turn.frames.find((f) => f.type === "card").payload
        .sections)
        await expect(answer.locator("[data-chat-report-doc]")).toContainText(
          block.title,
        );
    }
    if (index === 3) {
      await expect(answer.locator("[data-chat-report-doc]")).toContainText(
        "보고서 이력에 저장됨",
      );
      assert.equal(await page.evaluate(() => offline.saved), 1);
      const snapshot = (p) =>
        p.evaluate(() => ({
          questions: offline.questions,
          documents: offline.documents,
        }));
      const reference = await snapshot(page),
        desktop = await snapshot(report);
      assert.equal(reference.questions.length, 4);
      assert.equal(reference.documents.length, 1);
      assert.deepEqual(
        desktop.documents,
        reference.documents,
        "same saved report",
      );
      const endpoint = await report.evaluate(
        () => window.__FACTOR_ENDPOINTS__.chat,
      );
      if (endpoint === "http://127.0.0.1:8765/chat-api") {
        // The local Python server only implements the Report v2 contract.
        assert.deepEqual(
          desktop.questions,
          reference.questions,
          "same v2 chat POST bodies",
        );
        for (const body of desktop.questions) {
          assert.deepEqual(Object.keys(body).sort(), [
            "client",
            "conversation_id",
            "message",
          ]);
          assert.equal(body.client.surface, "report");
        }
      } else {
        const ids = new Set();
        const business = (rows, desktopReads) =>
          rows.map(
            ({
              client_turn_id,
              harness_version,
              desktop_reads,
              ...payload
            }) => {
              assert.match(client_turn_id, /^[0-9a-f-]{36}$/);
              assert.ok(!ids.has(client_turn_id));
              ids.add(client_turn_id);
              assert.equal(harness_version, 3);
              assert.equal(desktop_reads, desktopReads);
              return payload;
            },
          );
        assert.deepEqual(
          business(desktop.questions, true),
          business(reference.questions, false),
        );
      }
    }
    await focus(answer);
    await page.screenshot({ path: resolve(out, "web-" + index + ".png") });
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => offline.errors), []);
  assert.equal(
    await page.evaluate(
      () => offline.calls.filter((p) => p.endsWith("/v2/stream")).length,
    ),
    4,
  );
  console.log(
    "PASS same recorded stream in compiled Report web, table contents, charts and report sections, 4 matching questions",
  );
}

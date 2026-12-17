// Only tests/site-web.mjs calls this. Both pages are the compiled release
// assets. The IPC / HTTP boundary is a test fixture, not a server connection.
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { verifyIssues, installPhotoFixture } from "./site-issues.mjs";
import { verifyComparisons } from "./site-comparisons.mjs";
import { verifyVisualTurns } from "./site-evidence.mjs";
import { runActivityPreview } from "./site-activity.mjs";
import { verifyPrior } from "./site-prior.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");
export async function runWorkspace({
  ctx,
  page: report,
  graph,
  cfg,
  comparisons = false,
  issues = false,
  prior = false,
  tasks = false,
}) {
  const evidence = Boolean(graph.at(-1)?.document);
  const out = resolve(
    tasks ? ".cache/login-qa/report" : issues || prior
      ? ".cache/verify084/screens"
      : comparisons
        ? ".cache/verify077/comparisons"
        : evidence
          ? ".cache/verify077/screens"
          : ".cache/pc075-journey",
  );
  mkdirSync(out, { recursive: true });
  if(tasks || comparisons || evidence)
    assert.ok(["kr.io.factor.workspace.seohan.verify","kr.io.factor.workspace.seohan.pc"].includes(cfg.identifier))
  else assert.equal(cfg.identifier, "kr.io.factor.workspace.seohan.pc");
  if (prior || issues) assert.equal(cfg.chat, "http://127.0.0.1:8765/chat-api", "Use desktop:seohan-local for field-only answer review");
  if (!evidence && !issues && !prior && !tasks)
    assert.equal(graph[0].question, "오늘 불량라인정리");
  const shell = await ctx.newPage();
  const id = (k) => shell.getByTestId(k);
  const faults = [],
    sent = [],
    received = [];
  let binding,
    at = 0;
  shell.setDefaultTimeout(6500);
  shell.on("pageerror", (e) => faults.push(String(e).slice(0, 160)));
  const shot = async (name) => {
    const failures = await shell.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          ".settings-content,.settings-side,.settings-side .rail,.workspace-body,.answer,.graph-preview,.approval,.top,.composer-bottom,.usage dl>div,.usage dd,.calls,.call-list,.call-name,.call-body",
        ),
      ]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className || el.tagName),
    );
    assert.deepEqual(failures, [], name);
    if (name.startsWith("usage-")) {
      const order = await shell.evaluate(() =>
        [...document.querySelectorAll(".usage dl")].every((list) => {
          const rows = [...list.children].map((child) =>
            child.getBoundingClientRect(),
          );
          return rows.every((r, i) => !i || r.top >= rows[i - 1].bottom);
        }),
      );
      assert.equal(
        order,
        true,
        "Usage rows must stack without text collisions",
      );
    }
    await shell.screenshot({
      path: resolve(out, name + ".png"),
      animations: "disabled",
    });
  };
  await report.exposeFunction("toWorkspace", async (event) => {
    if (event.type === "identity") {
      binding = event.signedIn ? event.binding : null;
      if (binding)
        assert.equal(event.scheduleKey, hash("factor.today.v1/EXAMPLE"));
      await shell.evaluate(
        (signedIn) =>
          window.q.sink.onmessage({
            type: "identity",
            generation: 1,
            signedIn,
          }),
        event.signedIn,
      );
    } else if (event.id && !["plugin", "navigated"].includes(event.type)) {
      assert.ok(binding && event.binding === binding);
      let out = {
        type: event.type,
        id: event.id,
        generation: 1,
        text: event.text,
        from: event.from,
        through: event.through,
      };
      if (event.type === "done") {
        const snap = event.snapshot;
        const sealed = event.preview ? [...snap, event.preview] : snap;
        assert.equal(event.seal, hash(JSON.stringify(sealed)));
        assert.equal(snap[2], "");
        assert.doesNotMatch(
          JSON.stringify(sealed),
          /"raw"|raw_count|test-short-ticket|EXAMPLE|fixture/,
        );
        Object.assign(out, {
          verified: true,
          text: snap[0],
          conversation: snap[1],
          proposal: snap[2],
          preview: event.preview,
        });
        received.push(out);
      }
      await shell.evaluate((packet) => window.q.sink.onmessage(packet), out);
    }
  });
  await shell.exposeFunction(
    "toReport",
    async ({ question, id, conversationId }) => {
      const index = sent.length;
      assert.equal(
        question,
        index < graph.length ? graph[index].question : "주간보고서 생성",
      );
      assert.equal(
        conversationId,
        index && index < graph.length
          ? graph[0].frames[0].conversation_id
          : null,
      );
      sent.push(id);
      await report.evaluate(
        (detail) =>
          window.dispatchEvent(new CustomEvent("factor:chat", { detail })),
        { question, id, conversationId, binding },
      );
    },
  );
  if (evidence)
    await shell.exposeFunction("openDocument", async ({ id, generation }) => {
      assert.equal(generation, 1);
      assert.equal(
        id,
        graph.at(-1).frames.find((f) => f.type === "card").payload.id,
      );
      await report.evaluate(
        (detail) =>
          window.dispatchEvent(new CustomEvent("factor:document", { detail })),
        { binding, id },
      );
    });
  if (issues) {
    await shell.addInitScript(installPhotoFixture);
    await report.addInitScript(installPhotoFixture);
  }
  await shell.addInitScript((p) => {
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    const q = (window.q = { calls: [], field: [] });
    let n = 0;
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace" },
        currentWebview: { label: "workspace", windowLabel: "workspace" },
      },
      transformCallback() {
        return ++n;
      },
      unregisterCallback() {},
      async invoke(cmd, args) {
        q.calls.push(cmd);
        if (cmd === "issue_photo" && window.mockIssuePhoto)
          return window.mockIssuePhoto(args);
        if (cmd === "factor_boot")
          return {
            options: { providers: [], emailEnabled: true, signupEnabled: true },
            account: {email:"tester@example.invalid",provider:"email",generation:1},
          };
        if (cmd === "factor_pulse") return;
        if (cmd === "workspace")
          return { ...p, approved: [], policyStatus: "missing" };
        if (cmd === "plugin:window|is_maximized") return false;
        if (cmd === "today_store") {
          if(args.update) q.saved=args.update.items;
          return { revision: "0", items: q.saved || [] };
        }
        if (cmd === "subscribe_report") {
          q.sink = args.sink;
          q.sink.onmessage({
            type: "identity",
            generation: 0,
            signedIn: false,
          });
        }
        if (cmd === "open_report" && args.document)
          return window.openDocument(args.document);
        if (cmd === "submit_chat") {
          if (q.preview) {
            q.preview = args.id;
            return;
          }
          return window.toReport(args);
        }
        if (cmd === "mcp_request") {
          if (
            args.server.type !== "builtin" ||
            args.call.name !== "production_rate" ||
            args.token
          )
            throw Error("Unexpected calculator call");
          const { target, actual } = args.call.arguments;
          return {
            content: [
              {
                type: "text",
                text:
                  "달성률 " +
                  ((actual / target) * 100).toFixed(1) +
                  "% · 잔여 수량 " +
                  (target - actual) +
                  "개",
              },
            ],
            structuredContent: {
              target,
              actual,
              rate: (actual / target) * 100,
              remaining: target - actual,
            },
          };
        }
        if (cmd === "field_request") {
          q.field.push(args.action);
          args.events.onmessage({ stage: "collector" });
          return {
            content: [
              {
                type: "text",
                text: "격리 시험 도구에서 요청 형식을 확인했습니다.",
              },
            ],
          };
        }
        if (cmd === "plugin_request") {
          if (args.request.action !== "list") {
            q.unexpectedPluginAction = true;
            throw Error(
              "Opening a settings row must only list available accounts",
            );
          }
          if (q.pauseAccounts) {
            q.pauseAccounts = false;
            await new Promise((resolve) => {
              q.resumeAccounts = resolve;
            });
          }
          return {
            links: [
              { service: "figma", state: "reauth", account: "synthetic" },
              { service: "drive", state: "connected", account: "synthetic" },
            ].filter((row) => row.service !== q.omit),
          };
        }
        return null;
      },
    };
  }, cfg);
  await shell.goto("https://tauri.localhost/desktop.html");
  const composer = id("composer");
  await expect(composer).toBeVisible();
  await shot("home");
  await composer.fill(graph[0].question);
  await composer.press("Enter");
  await expect(id("report-viewport")).toHaveCount(0);
  assert.equal(sent.length, 0);
  await id("settings").click();
  await id("settings-plugins").click();
  await id("register-report").click();
  await expect(id("report-viewport")).toBeVisible();
  assert.equal(sent.length, 0);
  await report.goto("https://tauri.localhost/history");
  await report.locator("input[autocomplete=username]").fill("EXAMPLE");
  await report.locator("input[type=password]").fill("fixture");
  await report.locator("button[type=submit]").click();
  await report.waitForURL("**/history");
  await expect(id("connected-report")).toBeVisible();
  await expect(id("approval")).toHaveCount(0);
  assert.equal(sent.length, 0);
  await report.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("factor:verify-employee", {
        detail: { nonce: "a".repeat(32) },
      }),
    ),
  );
  await report.waitForFunction(() => window.offline.challenges === 1);
  if (issues)
    await report.evaluate(() => {
      window.offline.hold = true;
    });
  await id("settings-close").click();
  await id("chat-source").click();
  await id("chat-source-report").click();
  await composer.fill(graph[0].question);
  await composer.press("Enter");
  if (tasks) {
    const card=id("task-action");
    await expect(card).toHaveAttribute("data-status","proposed");
    await expect(card).toContainText("품질 회의 준비");
    assert.equal(received.length,1);
    assert.deepEqual(JSON.parse(received[0].preview).task,graph[0].frames[1].payload.task);
    assert.equal(await shell.evaluate(()=>q.saved),undefined);
    await shot("01-confirm");
    await id("task-add").click();
    await expect(card).toHaveAttribute("data-status","added");
    await expect(id("todo-row")).toContainText("품질 회의 준비");
    assert.equal(await shell.evaluate(()=>q.saved.length),1);
    assert.equal(sent.length,1);
    assert.deepEqual(faults,[]);
    assert.deepEqual(await report.evaluate(()=>offline.errors),[]);
    await shot("02-in-list");
    console.log("PASS SSE card, sealed report receipt, click required, local LangGraph insertion, no extra submission");
    return;
  }
  if (issues || evidence || prior) {
    await (
      prior
        ? verifyPrior
        : issues
          ? verifyIssues
          : comparisons
            ? verifyComparisons
            : verifyVisualTurns
    )({
      shell,
      ctx,
      report,
      graph,
      shot,
      sent,
      received,
      out,
    });
    assert.deepEqual(faults, []);
    assert.deepEqual(await report.evaluate(() => offline.errors), []);
    return;
  }
  await expect(id("graph-option-0")).toBeVisible();
  assert.equal(received.length, 1);
  await expect(shell.locator(".turn").last()).toContainText(
    "어느 자료로 볼까요?",
  );
  await expect(shell.locator(".live-body[data-typing=true]")).toHaveCount(0);
  await shot("clarification");
  await id("toggle-examples").click();
  await expect(id("starter-4")).toBeVisible();
  await id("toggle-examples").click();
  await expect(id("starter-4")).toHaveCount(0);
  await composer.fill("보존할 초안");
  await id("graph-option-0").click();
  await expect(composer).toHaveValue("보존할 초안");
  await composer.clear();
  await id("graph-option-0").click();
  await expect(composer).toHaveValue(graph[1].question);
  assert.equal(sent.length, 1, "a suggestion must not send anything");
  await composer.press("Enter");
  await expect(id("graph-table")).toBeVisible();
  await expect(id("graph-table").locator("tbody tr")).toHaveCount(2);
  await expect(
    id("graph-table").locator("tbody tr").first().locator("td"),
  ).toHaveText(["60", "3", "5%"]);
  await expect(id("graph-table").locator("tfoot td")).toHaveText([
    "100",
    "3",
    "3%",
  ]);
  await expect(shell.locator(".turn").last()).toContainText(
    "시험나의 불량 항목",
  );
  await expect(shell.locator(".turn").last()).not.toContainText("[[카드");
  const reply = shell.locator(".turn").last();
  await expect(reply.locator(".answer-text strong")).toHaveText("AI 의견");
  await expect(reply).not.toContainText("**AI 의견**");
  assert.ok(
    await reply.evaluate((el) =>
      Boolean(
        el
          .querySelector("table")
          .compareDocumentPosition(el.querySelector(".answer-text")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ),
  );
  await shell.setViewportSize({ width: 1440, height: 1020 });
  await reply.scrollIntoViewIfNeeded();
  await shot("graph-table");
  const calls = reply.getByTestId("tool-activity");
  await expect(calls.getByTestId("tool-summary")).toContainText(
    "처리 과정 · 도구 1건",
  );
  await calls.locator("summary").click();
  await expect(calls.getByTestId("tool-call")).toContainText("표 만들기");
  await expect(calls).not.toContainText("make_table");
  await expect(calls).not.toContainText("실행 중");
  await calls.scrollIntoViewIfNeeded();
  await shot("graph-activity");
  await calls.locator("summary").click();
  await id("include-answer").last().click();
  await expect(shell.locator(".paper")).toContainText("라인별 검사 결과");
  await shot("draft");
  await composer.fill(graph[2].question);
  await composer.press("Enter");
  await expect(shell.locator(".turn").last()).toContainText(
    "새로 조회된 자료가 없습니다.",
  );
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent).size, 3);
  assert.equal(received.length, 3);
  assert.deepEqual(await shell.evaluate(() => window.q.field), []);
  const reportQa = await report.evaluate(() => ({
    errors: offline.errors,
    calls: offline.calls,
    persistent: !!localStorage.getItem("factor-report.session"),
  }));
  assert.deepEqual(reportQa.errors, []);
  assert.equal(reportQa.persistent, false);
  // The report history uses one ticket. The harness explicitly requests a
  // fresh ticket for each question, even within one graph conversation.
  assert.deepEqual(
    reportQa.calls.filter(
      (p) => p.endsWith("/auth/chat-token") || p.startsWith("/api/chat/"),
    ),
    ["conversations", "v2/stream", "v2/stream", "v2/stream"].flatMap(
      (route) => ["/api/reports/v1/auth/chat-token", "/api/chat/" + route],
    ),
  );
  assert.equal(
    reportQa.calls.filter((p) => p.endsWith("/v2/stream")).length,
    3,
  );
  await id("new-chat").click();
  await id("starter-4").click();
  await expect(id("approval")).toBeVisible();
  await id("approval").getByRole("button", { name: "승인 거부" }).click();
  await id("new-chat").click();
  await id("starter-4").click();
  await id("approval")
    .getByRole("button", { name: "확인하고 실행 승인" })
    .click();
  await expect(shell.locator(".turn").last()).toContainText(
    "요청 형식을 확인했습니다.",
  );
  const actions = await shell.evaluate(() => window.q.field);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].queries.length, 3);
  await id("tool-activity").locator("summary").click();
  await expect(id("tool-call")).toHaveCount(1);
  await expect(id("tool-call")).toContainText("조회 조건 3건");
  await shot("field-activity");
  assert.equal(sent.length, 3);
  await composer.fill("작성 중인 내용");
  await expect(
    shell.locator(".sidebar-bottom").getByTestId("settings"),
  ).toBeVisible();
  const rightWasOpen = await id("toggle-right").getAttribute("aria-expanded");
  await id("settings").click();
  await expect(
    shell.locator(".sidebar, #workspace-panel, .recent-list"),
  ).toHaveCount(0);
  await expect(id("toggle-right")).toHaveCount(0);
  await expect(id("settings")).toHaveCount(0);
  await expect(id("settings-rail").locator("nav button")).toHaveCount(6);
  const search = id("settings-search");
  await search.fill("계정");
  await expect(id("settings-rail").locator("nav button")).toHaveCount(1);
  await search.press("ArrowDown");
  await expect(id("settings-account")).toBeFocused();
  await search.fill("여기에는 없는 항목");
  await expect(id("settings-search-status")).toHaveText("검색 결과 없음");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("연동");
  await id("settings-search-clear").click();
  await expect(search).toBeFocused();
  await expect(id("settings-rail").locator("nav button")).toHaveCount(6);
  await expect(id("settings-general")).toHaveAttribute("aria-current", "page");
  await id("settings-general").focus();
  await shell.keyboard.press("ArrowDown");
  await expect(id("settings-account")).toBeFocused();
  await shell.keyboard.press("Enter");
  await expect(id("account-status")).toHaveText("연결됨");
  await expect(id("account-details")).toContainText("재연결");
  await expect(id("account-details")).toContainText("연결됨");
  await expect(id("account-group-reauth")).toContainText("Figma");
  await expect(id("account-group-connected")).toContainText("Google Drive");
  assert.ok(
    (await id("account-group-reauth").boundingBox()).y <
      (await id("account-group-connected").boundingBox()).y,
  );
  await shell.evaluate(() => {
    window.q.pauseAccounts = true;
  });
  await id("manage-figma").press("Enter");
  await shell.waitForFunction(() => !!window.q.resumeAccounts);
  await expect(id("account-link")).toHaveCount(0);
  await shell.evaluate(() => window.q.resumeAccounts());
  const figma = shell.locator('[data-service="figma"] .service-row');
  await expect(figma).toHaveAttribute("aria-expanded", "true");
  await expect(figma).toBeFocused();
  await expect(id("account-start")).toBeVisible();
  await shot("account-service");
  await id("settings-account").click();
  await expect(id("manage-figma")).toBeVisible();
  // The account may lose its grant during navigation. Don't re-use the old list.
  await shell.evaluate(() => {
    window.q.omit = "figma";
  });
  await id("manage-figma").click();
  await expect(
    shell.locator('[data-service="drive"] .service-row'),
  ).toBeVisible();
  await expect(figma).toHaveCount(0);
  await expect(id("account-link")).toHaveCount(0);
  assert.equal(
    await shell.evaluate(() => !!window.q.unexpectedPluginAction),
    false,
  );
  await shell.evaluate(() => {
    window.q.omit = null;
  });
  await id("settings-account").click();
  await id("account-plugins").click();
  await expect(id("settings-plugins")).toBeFocused();
  await search.fill("사용량");
  await search.press("Enter");
  await expect(id("settings-usage")).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(id("usage-total")).toHaveText("총 4건");
  await expect(id("usage-report")).toHaveText("3건");
  await expect(id("usage-field")).toHaveText("1건");
  await expect(id("usage-first")).toHaveCount(0);
  await expect(id("usage-complete")).toHaveCount(0);
  await id("toggle-nav").click();
  await expect(id("settings-rail")).toHaveCount(0);
  await expect(id("back-chat")).toBeVisible();
  await id("restore-settings-menu").click();
  await expect(id("settings-usage")).toHaveAttribute("aria-current", "page");
  await expect(id("settings-usage")).toBeFocused();
  await search.fill("일치하지않는검색어");
  await shell.setViewportSize({ width: 600, height: 530 });
  await expect(search).toBeHidden();
  await expect(id("settings-rail").locator("nav button")).toHaveCount(6);
  await expect(id("settings-usage")).toBeFocused();
  for (const width of [1440, 1024, 800, 640, 560]) {
    await shell.setViewportSize({ width, height: width >= 1200 ? 900 : 600 });
    for (const section of [
      "general",
      "account",
      "appearance",
      "plugins",
      "usage",
      "privacy",
    ]) {
      await id("settings-" + section).click();
      await expect(id("settings-" + section)).toHaveAttribute(
        "aria-current",
        "page",
      );
      const rail = await shell
        .locator("#workspace-nav.settings-side")
        .boundingBox();
      const pane = await shell.locator("#settings-pane").boundingBox();
      assert.ok(
        rail.x === 0 && rail.width === pane.x && pane.x + pane.width === width,
        "Only the left settings menu and its content should use the viewport",
      );
      await expect(shell.locator(".sidebar, #workspace-panel")).toHaveCount(0);
      await shot(section + "-" + width);
      at++;
    }
  }
  await shell.setViewportSize({ width: 1280, height: 820 });
  await id("settings-appearance").click();
  await id("chat-size-large").click();
  await id("chat-accent-green").click();
  await id("settings-close").click();
  await expect(composer).toHaveValue("작성 중인 내용");
  await expect(composer).toBeFocused();
  await expect(shell.locator(".question p").first()).toHaveCSS(
    "font-size",
    "17px",
  );
  await expect(shell.locator(".question p").first()).toHaveCSS(
    "background-color",
    "rgb(16, 101, 83)",
  );
  await expect(shell.locator(".answer-text").first()).toHaveCSS(
    "font-size",
    "17px",
  );
  await expect(id("toggle-right")).toHaveAttribute(
    "aria-expanded",
    rightWasOpen,
  );
  await id("toggle-nav").click();
  await expect(shell.locator(".top").getByTestId("settings")).toBeVisible();
  await id("settings").click();
  await expect(id("settings-general")).toBeVisible();
  await id("settings-appearance").click();
  await id("reset-preferences").click();
  await id("toggle-nav").click();
  await id("back-chat").click();
  await expect(shell.locator(".sidebar")).toHaveCount(0);
  await expect(composer).toHaveValue("작성 중인 내용");
  await expect(id("toggle-right")).toHaveAttribute(
    "aria-expanded",
    rightWasOpen,
  );
  await id("toggle-nav").click();
  await id("settings").click();
  await id("settings-privacy").click();
  await id("clear-chats").click();
  await id("clear-chats-confirm").click();
  await id("settings-usage").click();
  await expect(id("usage-total")).toHaveText("총 0건");
  await expect(id("usage-first")).toHaveCount(0);
  await id("settings-close").click();
  await runActivityPreview(shell, shot);
  assert.equal(sent.length, 3);
  // Reproduce the two messages from the local 0.7.3 screen. The packaged
  // WebView2 test exercises the actual calculator, this one tests auth stages.
  await shell.evaluate(() => {
    window.q.preview = false;
  });
  await shell.setViewportSize({ width: 1440, height: 900 });
  await id("new-chat").click();
  await composer.fill("목표 1000개 실적 783개 달성률과 잔여 수량 계산해");
  await composer.press("Enter");
  await id("approval")
    .getByRole("button", { name: "확인하고 실행 승인" })
    .click();
  await expect(id("result-summary")).toContainText("78.3%");
  await expect(id("result-summary")).toContainText("217");
  await expect(id("tool-summary")).toContainText("완료 1건");
  const beforeAuth = await report.evaluate(() => offline.calls.length);
  for (const stage of ["stream", "ticket"]) {
    await report.evaluate((s) => {
      offline.reject = s;
    }, stage);
    await composer.fill("주간보고서 생성");
    await composer.press("Enter");
    const failedTurn = shell.locator(".turn").last();
    await expect(failedTurn).toContainText(
      stage === "stream"
        ? "통행증을 발급했지만 채팅 요청이 거부됐습니다(401)"
        : "통행증을 발급받지 못했습니다(401). 질문은 전송하지 않았습니다",
    );
    await expect(failedTurn).not.toContainText(
      /test-short-ticket|EXAMPLE|hidden-|fixture/,
    );
    await shot("auth-401-" + stage);
  }
  const failures = await report.evaluate(
    (offset) => ({
      paths: offline.calls.slice(offset),
      errors: offline.errors,
    }),
    beforeAuth,
  );
  assert.deepEqual(failures.errors, []);
  assert.deepEqual(failures.paths, [
    "/api/reports/v1/auth/chat-token",
    "/api/chat/v2/stream",
    "/api/reports/v1/auth/chat-token",
  ]);
  assert.equal(sent.length, 5);
  console.log(
    "PASS issuer and stream 401 separated, single POST, no replay, no response leaked",
  );
  await id("settings").click();
  await shell.evaluate(() =>
    window.q.sink.onmessage({
      type: "identity",
      generation: 2,
      signedIn: false,
    }),
  );
  await id("settings-account").click();
  await expect(id("account-action")).toHaveText("등록 화면 열기");
  await expect(id("tool-activity")).toHaveCount(0);
  await shot("signed-out");
  assert.deepEqual(faults, []);
  console.log(
    "PASS compiled login, authorization, fresh short tickets, 3 LangGraph exchanges, 1 approved mock field batch, 0 external calls,",
    at,
    "settings layouts",
  );
}

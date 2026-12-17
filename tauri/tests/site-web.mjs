// Validate the actual embedded web bundle, with network blocked and a test
// transport. This intentionally does not claim that a real employee logged in.
import { chromium, expect } from "@playwright/test";
import { readFileSync, existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { issueCases } from "./site-issues.mjs";
import { comparisonCases } from "./site-comparisons.mjs";
import { priorCases } from "./site-prior.mjs";
import { runWorkspace } from "./site-workspace.mjs";
import assert from "node:assert/strict";
const graphArg = process.argv.indexOf("--graph");
const comparisons = process.argv.includes("--comparisons");
const issues = process.argv.includes("--issues");
const prior = process.argv.includes("--prior");
const tasks = process.argv.includes("--tasks");
const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate()+1);
const date = [tomorrow.getFullYear(),tomorrow.getMonth()+1,tomorrow.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
const graph = tasks ? [{
  question:"이번 주 업무와 후속 조치를 정리해 줘",
  frames:[
    {type:"text",payload:{text:"결과를 확인했습니다."}},
    {type:"card",payload:{type:"task_suggestion",task:{title:"품질 회의 준비",date,time:"14:00",daily:false}}},
    {type:"done",payload:{status:"ok"}},
  ].map(frame=>({...frame,conversation_id:"1ad8bf0d-f760-4a80-b70e-a5cb3542903e"}))
}] : prior
  ? priorCases()
  : issues
    ? issueCases()
    : comparisons
      ? comparisonCases()
      : graphArg < 0
        ? undefined
        : JSON.parse(readFileSync(process.argv[graphArg + 1], "utf8"));
const root = resolve("dist");
const cfg = JSON.parse(readFileSync(resolve(root, "profile.json"), "utf8"));
assert.equal(cfg.site, true);
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const ctx = await browser.newContext({
    locale: "ko-KR",
    serviceWorkers: "block",
  });
  const page = await ctx.newPage(),
    denied = [],
    errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 260)));
  await ctx.route("**/*", (r) => {
    const u = new URL(r.request().url());
    if (u.origin !== "https://tauri.localhost") {
      denied.push(u.origin);
      return r.abort();
    }
    let path = resolve(root, "." + decodeURIComponent(u.pathname));
    if (path !== root && !path.startsWith(root + sep)) return r.abort();
    if (!existsSync(path) || !u.pathname.includes("."))
      path = resolve(root, "index.html");
    return r.fulfill({ path });
  });
  page.setDefaultTimeout(6000);
  await ctx.addInitScript(
    ({ cfg, graph }) => {
      if (location.pathname === "/desktop.html") return;
      window.__FACTOR_ENDPOINTS__ = cfg;
      const events = [],
        calls = [],
        errors = [];
      window.offline = {
        events,
        calls,
        errors,
        turns: 0,
        challenges: 0,
        questions: [],
        documents: [],
      };
      const user = { sabun: "EXAMPLE", role: "USER", name: "검증" };
      const token =
        "dev." +
        btoa(
          JSON.stringify({
            sub: user.sabun,
            exp: Math.floor(Date.now() / 1000) + 600,
          }),
        ).replaceAll("=", "") +
        ".fixture";
      const ticket = "test-short-ticket";
      const dispatch = async (
        channel,
        data,
        type,
        headers = {},
        status = 200,
      ) => {
        let encoded = new TextEncoder().encode(data);
        const pauseAfter =
          window.offline.hold && type === "text/event-stream"
            ? new TextEncoder().encode(
                data.split("\n\n", 2).join("\n\n") + "\n\n",
              ).length
            : Infinity;
        const proseAfter =
          pauseAfter !== Infinity
            ? new TextEncoder().encode(
                data.split("\n\n", 3).join("\n\n") + "\n\n",
              ).length
            : Infinity;
        const send = (value) => channel.onmessage(value);
        send({
          type: "headers",
          status,
          headers: { "content-type": type, ...headers },
        });
        for (let k = 0; k < encoded.length; k += 71) {
          await new Promise((r) => setTimeout(r, 1));
          send({
            type: "data",
            data: btoa(String.fromCharCode(...encoded.subarray(k, k + 71))),
          });
          // The direct-chat test can hold a real SSE frame boundary long
          // enough to inspect progress before sending the end of the call.
          if (window.offline.hold && k + 71 >= pauseAfter) {
            window.offline.hold = false;
            await new Promise((resolve) => {
              window.offline.resume = resolve;
            });
          }
          if (window.offline.pauseAfterProse && k + 71 >= proseAfter) {
            window.offline.pauseAfterProse = false;
            await new Promise((resolve) => {
              window.offline.finishProse = resolve;
            });
          }
        }
        send({ type: "end" });
      };
      let id = 0;
      window.__TAURI_INTERNALS__ = {
        transformCallback() {
          return ++id;
        },
        unregisterCallback() {},
        async invoke(cmd, params) {
          if (cmd === "report_issue_photo" && window.mockIssuePhoto)
            return window.mockIssuePhoto(params);
          if (cmd === "report_event") {
            events.push(params.event);
            if (window.toWorkspace) await window.toWorkspace(params.event);
            return;
          }
          if (cmd === "field_verify") {
            if (params.token !== token || params.nonce !== "a".repeat(32))
              errors.push("unexpected employee session");
            window.offline.challenges++;
            return true;
          }
          if (cmd === "site_cancel") return;
          if (cmd !== "site_fetch") {
            errors.push("unexpected IPC " + cmd);
            throw Error("unexpected IPC");
          }
          const { events: channel, request: req } = params;
          const path = req.path.split("?")[0];
          calls.push(path);
          let response = {};
          if (path.endsWith("/auth/methods")) {
            if (!graph) {
              const n = calls.filter((p) => p.endsWith("/auth/methods")).length;
              if (n === 1)
                return dispatch(channel, "hidden-error", "text/plain", {}, 503);
              if (n === 2)
                return dispatch(
                  channel,
                  JSON.stringify({ password: false, groupware: false }),
                  "application/json",
                );
            }
            response = { password: true, groupware: false };
          } else if (path.endsWith("/auth/login")) {
            if (
              req.authorization ||
              req.method !== "POST" ||
              JSON.parse(req.body).sabun !== user.sabun
            )
              errors.push("invalid sign-in shape");
            response = { access_token: token, user };
          } else if (req.service === "report") {
            if (req.authorization !== "Bearer " + token)
              errors.push("invalid session");
            if (path.endsWith("/auth/me")) response = user;
            if (graph?.at(-1)?.document && path.includes("/chat-reports")) {
              const card = graph
                .at(-1)
                .frames.find((f) => f.type === "card").payload;
              if (req.method === "GET" && path.endsWith("/" + card.id))
                return dispatch(channel, "{}", "application/json", {}, 404);
              const saved = JSON.parse(req.body);
              if (
                req.method !== "POST" ||
                saved.chat_report_id !== card.id ||
                saved.sections.length !== 3 ||
                saved.conversation_id !== graph[0].frames[0].conversation_id ||
                !saved.html.includes("시범-A")
              )
                errors.push("incorrect report archive request");
              window.offline.documents.push(saved);
              window.offline.saved = (window.offline.saved ?? 0) + 1;
              response = { status: "completed", run_id: "synthetic-report" };
            }
            if (path.endsWith("/runs")) response = { runs: [] };
            if (
              path.endsWith("/auth/chat-token") &&
              window.offline.reject === "ticket"
            )
              return dispatch(
                channel,
                "hidden-issuer-response",
                "text/plain",
                {},
                401,
              );
            if (path.endsWith("/auth/chat-token"))
              response = { access_token: ticket, expires_in: 600 };
            if (path.endsWith("/plugins")) response = { links: [] };
          } else if (req.service === "chat") {
            if (req.authorization !== "Bearer " + ticket)
              errors.push("invalid chat token");
            if (
              graph?.at(-1)?.document &&
              path.startsWith("/api/chat/v2/reports/")
            ) {
              const turn = graph.at(-1);
              if (
                req.method !== "GET" ||
                "/chat-api" + path !==
                  turn.frames.find((f) => f.type === "card").payload.url
              )
                errors.push("unexpected document path");
              return dispatch(channel, turn.document, "text/html");
            }
            if (path.endsWith("/v2/stream")) {
              if (window.offline.reject === "stream") {
                if (
                  req.method !== "POST" ||
                  JSON.parse(req.body).message !== "주간보고서 생성"
                )
                  errors.push("wrong 401 test question");
                return dispatch(
                  channel,
                  "hidden-api-response",
                  "text/plain",
                  {},
                  401,
                );
              }
              if (graph) {
                const index = window.offline.turns++;
                const turn = graph[index];
                const body = JSON.parse(req.body);
                window.offline.questions.push(body);
                const cid = graph[0].frames[0].conversation_id;
                if (
                  !turn ||
                  req.method !== "POST" ||
                  body.message !== turn.question ||
                  (body.conversation_id || null) !== (index ? cid : null) ||
                  JSON.stringify(body).includes("EXAMPLE") ||
                  JSON.stringify(body).includes("fixture")
                )
                  errors.push("invalid report question or history");
                const text =
                  (turn?.frames || [])
                    .map((frame) => "data: " + JSON.stringify(frame) + "\n\n")
                    .join("") + "data: [DONE]\n\n";
                void dispatch(channel, text, "text/event-stream", {
                  "x-conversation-id": cid,
                });
                return;
              }
              if (
                req.method !== "POST" ||
                JSON.parse(req.body).message !== "검증 질문"
              )
                errors.push("invalid stream body");
              const cid = crypto.randomUUID();
              const lookup = {
                stage: "tool_activity",
                call_id: "lookup-1",
                kind: "tool",
                name: "query_metric",
              };
              const text =
                [
                  ["trace", { stage: "nlu" }],
                  [
                    "trace",
                    {
                      ...lookup,
                      status: "running",
                      arguments: { file: "private-input" },
                    },
                  ],
                  ["text", { text: "초안" }],
                  ["trace", { ...lookup, status: "completed" }],
                  ["text_final", { text: "최종 답변" }],
                  ["done", { status: "ok" }],
                ]
                  .map(
                    ([type, payload]) =>
                      "data: " +
                      JSON.stringify({ type, payload, conversation_id: cid }) +
                      "\n\n",
                  )
                  .join("") + "data: [DONE]\n\n";
              void dispatch(channel, text, "text/event-stream", {
                "x-conversation-id": cid,
              });
              return;
            }
            response = { conversations: [], more: false };
          } else errors.push("unrecognized service");
          void dispatch(channel, JSON.stringify(response), "application/json");
        },
      };
    },
    { cfg, graph },
  );
  try {
    if (graph) {
      await runWorkspace({ page, ctx, graph, cfg, comparisons, issues, prior, tasks });
      assert.deepEqual(errors, []);
      assert.deepEqual(denied, []);
    } else {
      await page.goto("https://tauri.localhost/history");
      for (const title of [
        "로그인 방법을 확인하지 못했습니다",
        "사용할 수 있는 로그인 방법이 없습니다",
      ]) {
        await expect(page.locator("h1")).toHaveText(title);
        await expect(page.locator("input[type=password]")).toHaveCount(0);
        await expect(page.locator("body")).not.toContainText(
          /그룹웨어로 로그인해 주세요|hidden-error/,
        );
        await page.getByTestId("retry-login-methods").click();
      }
      await page.locator("input[autocomplete=username]").fill("EXAMPLE");
      const attempts = await page.evaluate(() =>
        offline.calls.filter(
          (p) => p.endsWith("/auth/methods") || p.endsWith("/auth/login"),
        ),
      );
      assert.equal(attempts.length, 3);
      assert.ok(attempts.every((p) => p.endsWith("/auth/methods")));
      console.log(
        "PASS method lookup 503, disabled, then manual retry with no automatic login",
      );
      await page.locator("input[type=password]").fill("fixture");
      await page.locator("button[type=submit]").click();
      await page.waitForURL("**/history");
      await page.waitForFunction(
        () =>
          offline.calls.some((k) => k.endsWith("/runs")) &&
          offline.events.some((e) => e.signedIn),
      );
      await page.evaluate(() => {
        const binding = offline.events.find((e) => e.signedIn).binding;
        window.dispatchEvent(
          new CustomEvent("factor:plugin", {
            detail: { binding, id: "plugin-1", request: { action: "list" } },
          }),
        );
        window.dispatchEvent(
          new CustomEvent("factor:chat", {
            detail: {
              binding,
              id: crypto.randomUUID(),
              question: "검증 질문",
              conversationId: null,
            },
          }),
        );
      });
      await page.waitForFunction(() =>
        offline.events.some((e) => e.type === "done" || e.type === "error"),
      );
      await page.waitForFunction(() =>
        offline.events.some((e) => e.type === "plugin" && e.id === "plugin-1"),
      );
      const qa = await page.evaluate(() => ({
        paths: offline.calls,
        types: offline.events.map((e) => e.type),
        visible: offline.events.reduce(
          (v, e) =>
            e.type === "reset" ? "" : e.type === "delta" ? v + e.text : v,
          "",
        ),
        persisted: !!localStorage.getItem("factor-report.session"),
        errors: offline.errors,
      }));
      assert.deepEqual(qa.errors, []);
      assert.deepEqual(errors, []);
      assert.deepEqual(denied, []);
      assert.ok(qa.types.includes("done"));
      assert.equal(
        qa.paths.includes("/api/reports/v1/plugins"),
        new URL(cfg.api).protocol === "https:",
      );
      assert.equal(qa.visible, "최종 답변");
      assert.equal(qa.persisted, false);
      assert.equal(qa.paths.filter((p) => p.endsWith("/v2/stream")).length, 1);
      assert.equal(qa.types.filter((type) => type === "activity").length, 2);
      await page.evaluate(() => {
        window.offline.hold = true;
        window.dispatchEvent(
          new CustomEvent("factor:navigate", {
            detail: { seq: "1", path: "/" },
          }),
        );
      });
      await page.waitForURL("https://tauri.localhost/");
      const question = page.getByLabel("질문 입력", { exact: true });
      await question.fill("검증 질문");
      await question.press("Enter");
      const row = page.getByTestId("tool-activity");
      await expect(row.getByTestId("tool-summary")).toHaveText(
        "도구 1개 사용 중",
      );
      await expect(row.getByTestId("tool-current")).toContainText("지표 조회");
      await row.locator("summary").click();
      await page.waitForFunction(() => !!window.offline.resume);
      await page.evaluate(() => window.offline.resume());
      await expect(row.getByTestId("tool-call")).toHaveCount(1);
      await expect(row.getByTestId("tool-summary")).toContainText("완료 1건");
      await expect(row).toContainText("지표 조회");
      await expect(row).not.toContainText("query_metric");
      await expect(row).not.toContainText("private-input");
      await expect(row).not.toContainText(
        /응답 시간|소요 시간|경과 시간|[0-9]\s*(?:초|ms)/u,
      );
      await expect(page.locator('[data-chat-ai="done"]')).toContainText(
        "최종 답변",
      );
      assert.deepEqual(await page.evaluate(() => offline.errors), []);
      assert.deepEqual(errors, []);
      assert.deepEqual(denied, []);
      await page.screenshot({
        path: ".cache/pc075-journey/direct-report.png",
        animations: "disabled",
      });
      console.log(
        "PASS report chat, trace before completion, details, final text correction",
      );
      console.log(
        "PASS offline compiled site sign-in, history, plugins, short ticket, v2 correction, no web fallback",
        qa.paths,
        qa.types,
      );
    }
  } catch (e) {
    console.log(
      await page.evaluate(() => ({
        paths: window.offline?.calls,
        types: window.offline?.events.map((e) => e.type),
        errors: window.offline?.errors,
        href: location.pathname,
      })),
      errors,
      denied,
    );
    throw e;
  }
} finally {
  await browser.close();
}

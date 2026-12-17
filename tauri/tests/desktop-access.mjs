// Exercise the compiled desktop with Playwright. The only simulated boundary
// is Tauri IPC. No password, OAuth request or conversation leaves the browser.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const packed = process.argv.includes("--dist");
const independent = process.argv.includes("--cloud");
const replay =
  independent && process.env.FACTOR_TEST_SELECTION
    ? JSON.parse(readFileSync(process.env.FACTOR_TEST_SELECTION, "utf8"))
    : [];
const mode = independent ? "cloud" : "site";
const root = resolve(packed ? "dist" : ".cache/login-qa/shell");
const out = resolve(
  ".cache/login-qa",
  (packed ? "packaged" : "preview") + "-" + mode,
);
mkdirSync(out, { recursive: true });
if (!packed)
  await build({
    configFile: false,
    envFile: false,
    plugins: [vue()],
    logLevel: "error",
    cacheDir: ".cache/login-qa/vite",
    build: {
      emptyOutDir: true,
      outDir: root,
      rollupOptions: { input: "desktop.html" },
    },
  });
const browser = await chromium.launch({
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
  headless: true,
});
const problems = [];
try {
  const ctx = await browser.newContext({
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
    viewport: { width: 1280, height: 800 },
    serviceWorkers: "block",
  });
  await ctx.route("**/*", async (r) => {
    const url = new URL(r.request().url());
    const file = resolve(root, "." + decodeURIComponent(url.pathname));
    if (
      url.origin !== "https://workspace.invalid" ||
      !file.startsWith(root + sep)
    ) {
      problems.push("unexpected request to " + url.origin);
      return r.abort();
    }
    if (!existsSync(file)) {
      // Only the packaged client includes the pinned report chart engine.
      // The Vite-only replay also checks that the original table stays usable.
      if (!packed && replay.length && url.pathname === "/factor-charts.js")
        return r.fulfill({ status: 404 });
      if (!url.pathname.startsWith("/favicon."))
        problems.push("missing " + url.pathname);
      return r.fulfill({ status: 404 });
    }
    return r.fulfill({ path: file });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
  await page.addInitScript(() => {
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    let seq = 0,
      generation = 0,
      reportGeneration = 0,
      user = null;
    const schedules = new Map();
    const workflows = new Map();
    const qa = (window.qa = {
      calls: [],
      routes: [],
      writes: 0,
      questions: 0,
      social: [],
      errors: [],
      expired: false,
    });
    qa.common = [];
    const memories = new Map();
    qa.profile = null;
    qa.memoryWrites = 0;
    qa.enterprise = [];
    qa.company = null;
    qa.companyUrl = "https://company.invalid/mcp";
    qa.employeeUrl = "https://report.invalid/report/mcp";
    qa.companyAuthRequests = 0;
    qa.policyReads = 0;
    qa.accountPolicy = "validEmpty";
    function identify(signedIn) {
      qa.sink.onmessage({
        type: "identity",
        signedIn,
        generation: ++reportGeneration,
      });
    }
    qa.register = () => identify(true);
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace" },
        currentWebview: { label: "workspace", windowLabel: "workspace" },
      },
      transformCallback: () => ++seq,
      unregisterCallback() {},
      async invoke(cmd, a) {
        qa.calls.push(cmd);
        if (cmd === "factor_boot")
          return {
            account: user,
            options: {
              emailEnabled: true,
              signupEnabled: true,
              providers: [
                "google",
                "azure",
                "apple",
                "kakao",
                "github",
                "custom:naver",
                "facebook",
              ],
            },
          };
        if (cmd === "factor_login") {
          const r = a.request;
          if (r.kind === "social") {
            qa.social.push(r.provider);
            if (r.provider === "google")
              await new Promise(
                (_, reject) =>
                  (qa.abort = () => reject("로그인을 취소했습니다.")),
              );
            return (user = {
              generation: ++generation,
              email: "social@example.invalid",
              provider: r.provider,
            });
          }
          if (r.kind !== "password" || !r.email || !r.password)
            throw Error("invalid transport");
          if (r.signup) return null;
          if (r.password !== "test-password")
            throw "untrusted <input> sensitive-text";
          return (user = {
            generation: ++generation,
            email: r.email,
            provider: "email",
          });
        }
        if (cmd === "factor_cancel") return qa.abort();
        if (!user) {
          if (!cmd.startsWith("plugin:"))
            qa.errors.push("before login: " + cmd);
          return;
        }
        if (cmd === "factor_pulse") {
          if (qa.expired || a.generation !== user.generation)
            throw "FACTOR_SESSION_EXPIRED";
          return;
        }
        if (cmd === "factor_logout") {
          if (a.generation !== user.generation)
            qa.errors.push("wrong logout generation");
          qa.expired = false;
          user = null;
          reportGeneration = 0;
          return;
        }
        if (cmd === "factor_chat") {
          if (a.generation !== user.generation)
            qa.errors.push("wrong general generation");
          qa.common.push(structuredClone(a.input));
          const q = a.input.question;
          if (qa.nextReply) {
            const reply = qa.nextReply;
            qa.nextReply = undefined;
            if (reply.memory?.replaces === "current-rule") {
              const found =
                a.input.references?.findIndex((ref) => ref.source === "rule") ??
                -1;
              if (found < 0) qa.errors.push("rule not available on correction");
              reply.memory.replaces = found + 1;
            }
            return reply;
          }
          a.sink.onmessage("FACTOR ");
          if (q === "취소 대기") await new Promise((r) => (qa.finish = r));
          return { text: "FACTOR 일반 답변 " + qa.common.length, task: null };
        }
        if (cmd === "factor_abort") {
          qa.finish?.();
          return;
        }
        if (cmd === "company_connection") {
          if (a.generation !== user.generation)
            qa.errors.push("wrong company generation");
          if (a.action === "status") return qa.company;
          if (a.server.url === qa.employeeUrl && a.action === "register") {
            qa.companyAuthRequests++;
            if (a.token !== null || "password" in a || "sabun" in a)
              qa.errors.push("renderer must never send login credentials");
            if (qa.signInError) throw qa.signInError;
            return new Promise((resolve, reject) => {
              qa.cancel = () => reject("취소");
              qa.finishEmployee = () => resolve((qa.company = a.server.url));
            });
          }
          if (![qa.companyUrl, qa.employeeUrl].includes(a.server.url))
            throw Error("unknown server");
          if (a.action === "register") {
            if (a.token === "pause")
              return new Promise(
                (_, reject) => (qa.cancel = () => reject("취소")),
              );
            if (a.token !== "token-only-for-test") throw "invalid: do-not-leak";
            return (qa.company = a.server.url);
          }
          if (a.action === "disconnect") return (qa.company = null);
        }
        if (cmd === "cancel_mcp") {
          qa.cancel?.();
          return true;
        }
        if (cmd === "company_query") {
          if (
            a.generation !== user.generation ||
            a.server.url !== qa.company ||
            "token" in a ||
            "history" in a ||
            "conversationId" in a
          )
            qa.errors.push("wrong enterprise payload");
          a.started.onmessage("started");
          if (a.server.url === qa.employeeUrl) {
            if (
              !/^[0-9a-f-]{36}$/.test(a.reportThread) ||
              a.reportThread === a.requestId
            )
              qa.errors.push("missing separate report thread");
            (qa.employeeQueries ??= []).push(a.question);
            if (qa.replay?.length) {
              const [question, reply] = qa.replay.shift();
              if (question !== a.question)
                throw Error("unrecognized test prompt");
              (qa.handles ??= []).push(a.reportThread);
              return reply;
            }
            if (qa.employeeError) {
              if (qa.employeeError === "REPORT_LOGIN_REQUIRED")
                qa.company = null;
              throw qa.employeeError + ": private-sample";
            }
          } else {
            if ("reportThread" in a)
              qa.errors.push("report context sent to generic MCP");
            qa.enterprise.push(a.question);
          }
          return {
            answer: "권한이 있는 지표만 조회했습니다.",
            cards: [
              {
                type: "table",
                ref: 1,
                title: "생산 실적",
                group_label: "라인",
                columns: [{ key: "qty", label: "수량" }],
                rows: [{ group: "가상 라인", cells: { qty: 101 } }],
              },
              ...(qa.plot
                ? [
                    {
                      type: "chart",
                      kind: "bar",
                      ref: 2,
                      title: "라인별 실적",
                      unit: "개",
                      data: [
                        { category: "가상 라인", value: 101 },
                        { category: "다른 라인", value: 72 },
                      ],
                    },
                  ]
                : []),
              {
                type: "issues",
                items: [
                  {
                    no: "NCR-01",
                    title: "원인 확인",
                    photo: "https://outside.invalid/photo",
                    photo_cap: "private-sample",
                  },
                ],
              },
              {
                type: "chat_report",
                id: "do-not-open",
                url: "https://outside.invalid/",
              },
              {
                type: "task_suggestion",
                task: {
                  title: "무단 일정",
                  date: "2028-09-01",
                  daily: false,
                  time: "10:00",
                },
              },
            ],
          };
        }
        if (cmd === "workspace" && qa.cloud) {
          const lookup = a?.discoverFor !== undefined;
          if (lookup) {
            if (!user || a.discoverFor !== user.generation)
              throw Error("Account policy requested for a different session");
            qa.policyReads++;
          }
          const report = {
            name: "서한 리포트",
            server: { type: "http", url: qa.employeeUrl },
            readOnlyTools: ["ask_factory"],
            reportLogin: { clientId: "desktop-test", port: 41792 },
          };
          return {
            name: "FACTOR",
            track: "cloud",
            managedCompanies: true,
            identifier: "fixture",
            product: "FACTOR Desktop",
            verification: true,
            site: false,
            approved: qa.authorized
              ? [
                  {
                    name: "예시 제조",
                    server: { type: "http", url: qa.companyUrl },
                    readOnlyTools: ["ask_factory"],
                  },
                  {
                    name: "두 번째 회사",
                    server: { type: "http", url: "https://second.invalid/mcp" },
                    readOnlyTools: ["ask_factory"],
                  },
                  ...(qa.showEmployee ? [report] : []),
                ]
              : lookup && qa.accountPolicy === "valid"
                ? [report]
                : [],
            policyKey: "a".repeat(64),
            policyExpiresAt: Math.floor(Date.now() / 1000) + 3600,
            policyStatus: qa.authorized
              ? "valid"
              : lookup
                ? qa.accountPolicy
                : "missing",
            api: null,
            chat: null,
            storage: null,
          };
        }
        if (cmd === "workspace")
          return {
            name: "서한",
            track: "seohan",
            identifier: "fixture",
            product: "FACTOR",
            verification: true,
            site: true,
            approved: [
              {
                name: "예시 제조",
                server: { type: "http", url: qa.companyUrl },
                readOnlyTools: ["ask_factory"],
              },
            ],
            policyKey: "a".repeat(64),
            policyExpiresAt: Math.floor(Date.now() / 1000) + 3600,
            policyStatus: "valid",
            api: "https://report.invalid",
            chat: "https://chat.invalid",
            storage: null,
          };
        if (cmd === "subscribe_report") {
          qa.sink = a.sink;
          qa.sink.onmessage({
            type: "identity",
            signedIn: false,
            generation: reportGeneration,
          });
          return;
        }
        if (cmd === "open_report") {
          qa.routes.push(a.route);
          return;
        }
        if (cmd === "end_session") return identify(false);
        if (cmd === "plugin_request") return { links: [] };
        if (cmd === "work_profile" || cmd === "context_store") {
          if (!user || user.generation !== a.generation) throw "TODAY_IDENTITY";
          if (cmd === "work_profile") {
            if (qa.profileFailed) throw "network";
            return qa.profile;
          }
          let snap = memories.get(user.email) || {
            revision: "",
            data: {
              v: 1,
              enabled: true,
              profile: true,
              history: true,
              skills: false,
              bookmarks: [],
              rules: [],
            },
          };
          if (a.update) {
            if (a.update.revision !== snap.revision || qa.conflict)
              throw "SKILLS_CONFLICT";
            snap = {
              revision: String(Number(snap.revision) + 1),
              data: structuredClone(a.update.data),
            };
            memories.set(user.email, snap);
            qa.memoryWrites++;
          }
          return structuredClone(snap);
        }
        if (cmd === "skill_store") {
          if (!user || user.generation !== a.generation) throw "TODAY_IDENTITY";
          let snap = workflows.get(user.email) || {
            revision: "",
            data: { v: 1, skills: [], drafts: [], plans: [] },
          };
          if (a.update) {
            if (a.update.revision !== snap.revision) throw "SKILLS_CONFLICT";
            snap = {
              revision: String(Number(snap.revision) + 1),
              data: structuredClone(a.update.data),
            };
            workflows.set(user.email, snap);
          }
          return structuredClone(snap);
        }
        if (cmd === "today_sync") return { state: "off" };
        if (cmd === "today_store") {
          if (user.generation !== a.generation)
            qa.errors.push("wrong schedule generation");
          let s = schedules.get(user.email) || { revision: "0", items: [] };
          if (a.update) {
            if (a.update.revision !== s.revision) throw "TODAY_CONFLICT";
            s = {
              revision: String(+s.revision + 1),
              items: JSON.parse(JSON.stringify(a.update.items)),
            };
            schedules.set(user.email, s);
            qa.writes++;
          }
          return s;
        }
        if (cmd === "submit_chat") {
          if (!reportGeneration || a.generation !== reportGeneration)
            qa.errors.push("wrong connector generation");
          qa.questions++;
          const base = { id: a.id, generation: reportGeneration };
          const reply = qa.preview;
          qa.preview = undefined;
          const text =
            reply?.message ??
            "점검이 필요합니다.\n내일 오후 4시 품질 보고서를 제출해야 해요.";
          qa.sink.onmessage({ ...base, type: "delta", text });
          qa.sink.onmessage({
            ...base,
            type: "done",
            text,
            verified: true,
            conversation: "test",
            ...(reply ? { preview: JSON.stringify(reply.view) } : {}),
            proposal: "",
          });
          return;
        }
        if (cmd === "plugin:window|is_maximized") return false;
      },
    };
  });
  const id = (k) => page.getByTestId(k);
  const company = (name) => id("company-row").filter({ hasText: name });
  const composer = id("composer");
  const row = id("todo-row");
  const card = id("task-action").last();
  const qa = () =>
    page.evaluate(() => ({
      routes: qa.routes,
      questions: qa.questions,
      writes: qa.writes,
      errors: qa.errors,
      social: qa.social,
    }));
  const shot = async (name) => {
    await page.screenshot({
      path: resolve(out, name + ".png"),
      animations: "disabled",
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      name + " overflow",
    );
  };
  async function credentials(password = "test-password") {
    await id("factor-email").fill("desktop@example.invalid");
    await id("factor-password").fill(password);
    await id("factor-submit").click();
  }
  async function send(text) {
    await composer.fill(text);
    await composer.press("Enter");
    await expect(page.locator("[data-turn]").last()).toContainText(text);
  }
  if (process.argv.includes("--schedule")) {
    // Reproduce the user's PC clock independently of the host's date.
    await page.addInitScript(() => {
      if (location.search !== "?schedule") return;
      const epoch = new Date(2026, 11, 16, 18, 58, 30).getTime();
      window.Date = class extends Date {
        constructor(...args) {
          super(...(args.length ? args : [epoch]));
        }
        static now() {
          return epoch;
        }
      };
    });
    try {
      await page.goto("https://workspace.invalid/desktop.html?schedule");
      await page.evaluate((cloud) => {
        qa.cloud = cloud;
      }, independent);
      await credentials();
      await expect(composer).toBeVisible();
      await send("오늘 9시 서한 2공장 회의일정등록해");
      await expect(card).toHaveAttribute("data-status", "proposed");
      await expect(card).toContainText("09:00");
      await expect(card).toContainText("완료로 기록");
      await expect(row).toHaveCount(0);
      await card.getByTestId("task-dismiss").click();
      await send("오늘 저녁 9시 서한 2공장 회의일정등록해");
      await expect(row.first()).toContainText("21:00");
      await expect(row.first()).toContainText("2시간 2분 남음");
      await send("오늘 오전 10시에 생산팀회의했었어 추가해줘");
      await expect(card).toContainText("알림 없이 완료");
      await expect(card).toContainText("10:00");
      const done = row.filter({ hasText: "생산팀회의" });
      await expect(done.getByRole("checkbox")).toBeChecked();
      await expect(done).not.toContainText("했었어");
      await expect(id("todo-reminder")).toHaveCount(0);
      await expect(id("today-count")).toHaveText("완료 1 / 2");
      await shot("07-past-record");
      await send("매일 아침 9시에 LMS 불량 이상 상황 확인 일정 추가해");
      await expect(card).toContainText("12월 17일");
      await expect(card).toContainText("09:00");
      await expect(row).toHaveCount(3);
      const beforeList = await page.evaluate(() => qa.common.length);
      await id("toggle-right").click();
      await expect(id("new-todo")).not.toBeVisible();
      await send("오늘 할 일 목록 보여줘");
      await expect(id("new-todo")).toBeVisible();
      const listTurn = page.locator("[data-turn]").last();
      await expect(listTurn).toContainText("완료 1건, 남은 일 1건");
      await expect(listTurn).not.toContainText("생산팀회의");
      await send("내일은 무슨 일정이 있어?");
      await expect(listTurn).toContainText("내일 일정은 1건");
      await expect(listTurn).toContainText("1건은 매일 반복");
      await expect(row).toHaveCount(3);
      assert.equal(await page.evaluate(() => qa.common.length), beforeList);
      await shot("07-local-agenda");
      await send("생산계획 확인해봐");
      await expect(page.locator("[data-turn]").last()).toContainText(
        "기업 MCP",
      );
      await page.setViewportSize({ width: 800, height: 600 });
      if (!(await id("new-todo").isVisible())) await id("toggle-right").click();
      await id("new-todo").fill("오전 인계");
      await id("todo-time").fill("08:05");
      await expect(id("todo-record-hint")).toBeVisible();
      await id("new-todo").press("Enter");
      await expect(
        row.filter({ hasText: "오전 인계" }).getByRole("checkbox"),
      ).toBeChecked();
      await id("new-todo").fill("어제 방문");
      await id("todo-date").fill("2026-12-15");
      await id("new-todo").press("Enter");
      await expect(row.filter({ hasText: "어제 방문" })).toContainText("12/15");
      await expect(id("todo-reminder")).toHaveCount(0);
      await shot("07-past-record-small");
      assert.deepEqual(
        await page.evaluate(() => [
          qa.common.length,
          qa.enterprise.length,
          qa.questions,
        ]),
        [0, 0, 0],
      );
      assert.deepEqual(problems, []);
      console.log(
        "PASS clock, silent past records, daily roll-over, company check and zero outbound chat",
      );
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.evaluate(() => {
        qa.nextReply = {
          text: "내일 참고 자료를 차례로 읽어 보세요.",
          task: {
            title: "참고 자료 검토",
            date: "2026-12-17",
            time: "12:34",
            daily: false,
          },
        };
      });
      await send("참고 자료를 익힐 방법을 추천해줘");
      const proposalTurn = page.locator("[data-turn]").last();
      await expect(proposalTurn.getByTestId("task-action")).toHaveAttribute(
        "data-status",
        "proposed",
      );
      await expect(proposalTurn.getByTestId("tool-call")).toHaveCount(1);
      await expect(proposalTurn.getByTestId("tool-call")).toContainText(
        "일정 제안",
      );
      await proposalTurn.getByTestId("task-add").click();
      await expect(proposalTurn.getByTestId("task-action")).toHaveAttribute(
        "data-status",
        "added",
      );
      await expect(proposalTurn.getByTestId("tool-call")).toHaveCount(2);
      await expect(proposalTurn.getByTestId("tool-call").last()).toContainText(
        "오늘 할 일 추가",
      );
      await proposalTurn.getByTestId("tool-summary").click();
      await shot("07-proposal-and-action");
      console.log(
        "PASS a structured suggestion and confirmed local addition are separately attributed",
      );
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  }
  if (process.argv.includes("--clarify") || process.argv.includes("--titles")) {
    const { checkConversationTitles } =
      await import("./clarification-screens.mjs");
    await page.goto("https://workspace.invalid/desktop.html");
    await page.evaluate((cloud) => {
      qa.cloud = cloud;
    }, independent);
    await credentials();
    await expect(composer).toBeVisible();
    await checkConversationTitles({ page, id, shot, send });
    assert.deepEqual(problems, []);
  }
  if (process.argv.includes("--clarify")) {
    const { checkClarificationScreens } =
      await import("./clarification-screens.mjs");
    await page.goto("https://workspace.invalid/desktop.html");
    await page.evaluate((cloud) => {
      qa.cloud = cloud;
      qa.profile = {
        scope: "a".repeat(64),
        department: "구매운영팀",
        jobTitle: "조달 담당",
      };
    }, independent);
    await credentials();
    await expect(composer).toBeVisible();
    await checkClarificationScreens({ page, id, shot, send });
    assert.deepEqual(problems, []);
    assert.deepEqual(
      await page.evaluate(() => [
        qa.errors,
        qa.enterprise,
        qa.questions,
        qa.writes,
      ]),
      [[], [], 0, 0],
    );
    if (!independent) {
      const { checkReportScreens } =
        await import("./clarification-screens.mjs");
      await checkReportScreens({ page, id, shot, send });
      assert.deepEqual(problems, []);
      assert.deepEqual(
        await page.evaluate(() => [
          qa.errors,
          qa.enterprise,
          qa.questions,
          qa.writes,
        ]),
        [[], [], 2, 0],
      );
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  if (process.argv.includes("--skills")) {
    const { checkSkillsScreens } = await import("./skills-screens.mjs");
    await page.goto("https://workspace.invalid/desktop.html");
    await page.evaluate((cloud) => {
      qa.cloud = cloud;
    }, independent);
    await credentials();
    await expect(composer).toBeVisible();
    await checkSkillsScreens({ page, id, shot, out, send });
    assert.deepEqual(problems, []);
    assert.deepEqual(
      await page.evaluate(() => [
        qa.common.length,
        qa.enterprise.length,
        qa.questions,
      ]),
      [0, 0, 0],
    );
    console.log(
      "PASS work skills screen sizes, print and no model or company traffic",
    );
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  await page.goto("https://workspace.invalid/desktop.html");
  await expect(id("factor-submit")).toBeVisible();
  await expect(composer).toHaveCount(0);
  assert.equal(
    await page.evaluate(() => qa.calls.includes("workspace")),
    false,
  );
  await shot("01-login");
  // Invalid employee IDs and anonymous exploration must never authenticate,
  // open the actual workspace or write a schedule.
  const beforeExplore = await page.evaluate(() => qa.calls.length);
  await id("factor-email").fill("admin");
  await id("factor-password").fill("not-an-actual-password");
  await id("factor-submit").click();
  await expect(id("factor-email-error")).toContainText(
    "사번이나 리포트 아이디",
  );
  await expect(id("factor-email")).toBeFocused();
  await id("factor-email").fill("missing@");
  await id("factor-submit").click();
  await expect(id("factor-email-error")).toContainText("이메일 주소를 확인");
  await id("factor-explore").click();
  await expect(id("factor-signin")).toHaveCount(0);
  await expect(composer).toHaveCount(0);
  await expect(id("tour-back")).toBeFocused();
  await expect(id("task-add")).toBeVisible();
  await shot("01-explore");
  await id("task-add").click();
  await expect(id("tour-task")).toContainText("회의 자료 검토");
  await id("tour-task").click();
  await expect(id("tour-count")).toHaveText("1 / 1 완료");
  await id("tour-input").fill("오늘 메모 정리를 할 일에 추가해 줘");
  await id("tour-send").click();
  await expect(id("tour-result")).toContainText("메모 정리");
  await id("task-add").click();
  await expect(id("tour-task")).toHaveCount(2);
  await id("tour-input").fill("안녕하세요");
  await id("tour-send").click();
  await expect(id("tour-notice")).toContainText("로그인 후");
  await page.setViewportSize({ width: 800, height: 600 });
  await shot("01-explore-small");
  await page.keyboard.press("Escape");
  await expect(id("factor-explore")).toBeFocused();
  await expect(id("factor-password")).toHaveValue("");
  await id("factor-explore").click();
  await expect(id("tour-task")).toHaveCount(0);
  await id("tour-login").click();
  await expect(id("factor-email")).toBeFocused();
  await expect(id("factor-email-error")).toHaveCount(0);
  assert.deepEqual(
    await page.evaluate(
      (index) =>
        qa.calls.slice(index).filter((c) => !c.startsWith("plugin:window")),
      beforeExplore,
    ),
    [],
  );
  console.log(
    "PASS local anonymous tour, no IPC, password clear and inline email guidance",
  );
  await page.setViewportSize({ width: 800, height: 600 });
  await id("factor-more").click();
  await expect(id("factor-social-custom:naver")).toBeVisible();
  await shot("02-providers-small");
  await id("factor-social-google").click();
  await id("factor-cancel").click();
  await expect(id("factor-signin")).toContainText("로그인을 취소했습니다.");
  await id("factor-mode").click();
  await credentials();
  await expect(id("factor-signin")).toContainText("확인 메일");
  await expect(id("factor-password")).toHaveValue("");
  await expect(id("factor-password")).toHaveAttribute(
    "autocomplete",
    "current-password",
  );
  await expect(id("factor-email")).toHaveValue("desktop@example.invalid");
  await credentials("bad");
  await expect(page.getByRole("alert")).toContainText(
    "FACTOR 계정을 확인하지 못했습니다.",
  );
  await expect(page.locator("body")).not.toContainText("sensitive-text");
  await expect(id("factor-password")).toHaveValue("");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate((cloud) => {
    qa.cloud = cloud;
  }, independent);
  await credentials();
  await expect(composer).toBeVisible();
  assert.deepEqual(await qa(), {
    routes: [],
    questions: 0,
    writes: 0,
    errors: [],
    social: ["google"],
  });
  console.log(
    "PASS sign-in gate, provider list, cancel, signup, generic failures and password clearing",
  );
  await page.evaluate(
    (plot) => {
      qa.plot = plot;
    },
    packed && existsSync(resolve(root, "factor-charts.js")),
  );
  const last = () => page.locator("[data-turn]").last();
  async function choose(target) {
    await id("chat-source").click();
    await id("chat-source-" + target).click();
  }
  await expect(id("chat-source")).toHaveText("FACTOR");
  await expect(page.getByTitle("보고서 이력", { exact: true })).toHaveCount(0);
  await id("chat-source").click();
  await expect(id("chat-source-company")).toHaveCount(0);
  await expect(id("chat-source-report")).toHaveCount(0);
  await shot("01-sources");
  await page.keyboard.press("Escape");
  await send("안녕하세요");
  await expect(last()).toContainText("FACTOR 일반 답변 1");
  await send("짧게 줄여 줘");
  await expect(last()).toContainText("FACTOR 일반 답변 2");
  assert.deepEqual(await page.evaluate(() => qa.common[1].history), [
    { question: "안녕하세요", answer: "FACTOR 일반 답변 1" },
  ]);
  await send("취소 대기");
  await page.getByRole("button", { name: "현재 요청 취소" }).click();
  await expect(last()).toContainText("생성을 중단");
  assert.equal((await qa()).questions, 0);
  console.log(
    "PASS default FACTOR, history whitelist, multi-turn and cancellation without enterprise registration",
  );
  if (await id("new-todo").isVisible()) await id("toggle-right").click();
  await send("내일 오전 9시에 보고서 확인 추가해 줘");
  await expect(card).toHaveAttribute("data-status", "added");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("보고서 확인");
  await expect(row).toContainText("09:00");
  await expect(id("today-count")).toHaveCount(0);
  await id("new-todo").fill("직접 작성 중");
  await send("내일 09:00 보고서 확인을 일정에 추가해줘");
  await expect(card).toHaveAttribute("data-status", "duplicate");
  await expect(row).toHaveCount(1);
  await expect(id("new-todo")).toHaveValue("직접 작성 중");
  await send("내일 오후 3시 고객 미팅이 있어");
  await expect(card).toHaveAttribute("data-status", "proposed");
  await expect(row).toHaveCount(1);
  await shot("03-review");
  await card.getByTestId("task-add").click();
  await expect(card).toHaveAttribute("data-status", "added");
  await expect(row).toHaveCount(2);
  await expect(page.locator("[data-turn]").last()).not.toContainText(
    "추가할까요?",
  );
  await expect(
    page.locator("[data-turn]").last().getByTestId("include-answer"),
  ).toHaveCount(0);
  await expect(row).toContainText(["보고서 확인", "고객 미팅"]);
  await send("모레 10시 설비 점검이 있어");
  await card.getByTestId("task-dismiss").click();
  await expect(page.locator("[data-turn]").last()).toContainText(
    "추가하지 않았습니다.",
  );
  await expect(row).toHaveCount(2);
  assert.equal((await qa()).writes, 2);
  await shot("04-added");
  console.log(
    "PASS actual bundled LangGraph, explicit task and auto-open, draft, deduplication, suggestion and dismissal",
  );
  await send("어제 생산 실적을 정리해줘");
  await page.getByRole("button", { name: "플러그인 설정 열기" }).last().click();
  assert.deepEqual((await qa()).routes, []);
  assert.equal((await qa()).questions, 0);
  if (independent) {
    await expect(id("company-policy-help")).toBeVisible();
    await expect(id("register-report")).toHaveCount(0);
    await expect(id("company-token")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("서한");
    await shot("05-before-policy");
    assert.ok(await page.evaluate(() => qa.policyReads > 0));
    await page.evaluate(() => {
      qa.accountPolicy = "valid";
    });
    await id("reload-policy").click();
    await expect(id("company-row")).toHaveCount(1);
    await expect(company("서한 리포트")).toContainText("별도 비밀번호 없음");
    await expect(id("company-register")).toHaveText("FACTOR 계정으로 연결");
    await expect(id("mcp-connections").locator("input")).toHaveCount(0);
    await shot("05-single-account");
    const requestCount = () => page.evaluate(() => qa.companyAuthRequests);
    async function reviewAccount() {
      const prior = await requestCount();
      await id("company-register").click();
      const auth = id("company-auth");
      await expect(auth).toBeVisible();
      await expect(auth).toHaveAccessibleName("서한 리포트 인증");
      await expect(id("company-auth-account")).toHaveText(
        "desktop@example.invalid",
      );
      await expect(id("company-auth-url")).toHaveText(
        "https://report.invalid/report/mcp",
      );
      await expect(auth).toContainText("읽기 전용");
      await expect(auth.locator("input")).toHaveCount(0);
      await expect(auth.getByRole("heading")).toBeFocused();
      assert.equal(await requestCount(), prior);
      return prior;
    }
    async function connectReport() {
      const prior = await reviewAccount();
      await id("company-auth-confirm").click();
      await expect(id("company-auth")).toHaveCount(0);
      await expect.poll(requestCount).toBe(prior + 1);
    }
    await reviewAccount();
    await shot("05-company-auth");
    await page.keyboard.press("Enter");
    await expect(id("company-auth")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(id("company-auth")).toHaveCount(0);
    await expect(id("company-register")).toBeFocused();
    await page.setViewportSize({ width: 800, height: 600 });
    await reviewAccount();
    await shot("05-company-auth-compact");
    await id("company-auth-cancel").click();
    assert.equal(await requestCount(), 0);
    await expect(id("company-connected")).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    console.log(
      "PASS Report account authorization, destination, scope, focus, zero registration on open, Enter, Escape or cancel",
    );
    for (const [status, message] of [
      ["accountUnavailable", "승인 설정을 불러오지 못함"],
      ["accountExpired", "FACTOR 로그인 상태 확인 필요"],
      ["accountInvalid", "승인 서명 검증 실패"],
      ["validEmpty", "승인된 기업 MCP 없음"],
    ]) {
      await page.evaluate((value) => {
        qa.accountPolicy = value;
      }, status);
      await id("reload-policy").click();
      await expect(id("company-policy-help")).toContainText(message);
      await expect(id("company-register")).toHaveCount(0);
      await expect(id("company-token")).toHaveCount(0);
    }
    console.log(
      "PASS cloud account discovery, signed single connector, failure states",
    );
    await id("example-rate").click();
    await expect(composer).toHaveValue(/달성률/);
    await expect(id("approval")).toHaveCount(0);
    await composer.fill("");
    await id("chat-source").click();
    await id("chat-source-manage").click();
    await page.evaluate(() => {
      qa.authorized = true;
      qa.showEmployee = true;
    });
    await id("reload-policy").click();
    await expect(id("company-row")).toHaveCount(3);
    await expect(id("tool-row-rate")).toBeVisible();
    await expect(id("company-token")).toHaveCount(0);
    await company("예시 제조").getByTestId("company-connect").click();
    await id("company-token").fill("value-for-one-company-only");
    await company("두 번째 회사").getByTestId("company-connect").click();
    await expect(id("company-token")).toHaveValue("");
    await id("company-token").fill("another-company-test-token");
    await id("company-sheet-close").click();
    await expect(id("company-token")).toHaveCount(0);
    await expect(id("company-register")).toHaveText("FACTOR 계정으로 연결");
    await expect(id("mcp-connections").locator("input")).toHaveCount(0);
    await shot("05-employee");
    for (const [code, message] of [
      ["FACTOR_AUTH_FORBIDDEN", "회사 자료 조회 권한"],
      ["FACTOR_AUTH_EXPIRED", "FACTOR 로그인이 만료"],
      ["FACTOR_AUTH_UPDATE", "서버 업데이트"],
      ["FACTOR_AUTH_BUSY", "잠시 후"],
      ["FACTOR_AUTH_UNAVAILABLE", "인증 서버"],
      ["private-sample", "리포트 서버에 연결하지 못했습니다"],
    ]) {
      await page.evaluate((value) => {
        qa.signInError = value;
      }, code);
      await connectReport();
      const panel = id("mcp-connections");
      await expect(panel.getByRole("alert")).toContainText(message);
      await expect(panel).not.toContainText("private-sample");
      await expect(panel.locator("input")).toHaveCount(0);
    }
    await page.evaluate(() => {
      qa.signInError = "";
    });
    await connectReport();
    await expect(id("company-employee-guide")).toContainText("FACTOR 로그인");
    await expect(
      company("예시 제조").getByTestId("company-connect"),
    ).toBeDisabled();
    await id("company-cancel").click();
    await expect(id("mcp-connections")).toContainText("취소했습니다");
    await connectReport();
    await page.evaluate(() => qa.finishEmployee());
    await expect(id("company-connected")).toBeVisible();
    await expect(id("company-account")).toContainText(
      "desktop@example.invalid",
    );
    await expect(id("mcp-applied").getByTestId("company-row")).toContainText(
      "서한 리포트",
    );
    await expect(id("company-last-read")).toHaveText("첫 조회 전");
    await shot("05-employee-connected");
    await id("settings-close").click();
    await expect(id("chat-source")).toHaveText("FACTOR");
    await expect(id("company-shortcut")).toContainText("서한 리포트");
    await id("company-retry").last().click();
    await expect(composer).toHaveValue("어제 생산 실적을 정리해줘");
    await expect(id("chat-source")).toHaveText("서한 리포트");
    await composer.fill("");
    await id("chat-source").click();
    await id("chat-source-factor").click();
    await id("company-shortcut").click();
    await expect(id("chat-source")).toHaveText("서한 리포트");
    await id("chat-source").click();
    await id("chat-source-factor").click();
    await send("오늘 생산현황 확인해");
    await expect(id("approval")).toContainText("서한 리포트");
    await expect(id("approval")).toContainText("오늘 생산현황 확인해");
    await expect(id("approval")).not.toContainText("어제 생산 실적");
    await expect(id("chat-source")).toHaveText("FACTOR");
    await shot("05-direct-approval");
    await id("approval").getByRole("button", { name: "승인 거부" }).click();
    assert.deepEqual(await page.evaluate(() => qa.employeeQueries ?? []), []);
    assert.equal(await page.evaluate(() => qa.common.length), 3);
    const directQuestion = "오늘 생산현황 확인해";
    await send(directQuestion);
    await id("approval")
      .getByRole("button", { name: "연결 중 자동 조회 허용" })
      .click();
    await expect(last().getByTestId("graph-table")).toContainText("101");
    await expect(id("company-auto-stop")).toBeVisible();
    await expect(id("chat-source")).toHaveText("FACTOR");
    assert.deepEqual(await page.evaluate(() => qa.employeeQueries), [
      directQuestion,
    ]);
    if (replay.length) {
      assert.equal(replay.length, 2);
      await page.evaluate((pair) => {
        qa.replay = pair;
      }, replay);
      const readAgain = async (text) => {
        await send(text);
        await expect(id("approval")).toHaveCount(0);
        await expect(id("chat-source")).toHaveText("FACTOR");
      };
      await readAgain(replay[0][0]);
      await expect(last().getByTestId("graph-option-2")).toContainText("둘 다");
      await last().getByTestId("graph-option-1").click();
      await expect(composer).toHaveValue("포장비");
      await expect(id("chat-source")).toHaveText("서한 리포트");
      assert.equal(await page.evaluate(() => qa.handles.length), 1);
      await shot("05-report-clarify");
      // A chip edits the company draft. Exercise the separate free-text
      // continuation from the default, personal composer as well.
      await composer.fill("");
      await choose("factor");
      await readAgain(replay[1][0]);
      await expect(last()).toContainText("6원 낮습니다");
      await expect(last()).toContainText("1원 높습니다");
      const detail = last().getByTestId("comparison-detail");
      if (packed) {
        await expect(last().getByTestId("comparison-row")).toHaveCount(4);
        await detail.click();
      } else {
        await expect(detail).toHaveCount(0);
      }
      await expect(last().getByTestId("graph-table")).toBeVisible();
      await expect(
        last().getByTestId("graph-table").locator("tbody tr"),
      ).toHaveCount(4);
      await expect(last()).not.toContainText(
        /SalesCost|OPTION_CD|88888|99999|표에 4행을 표시/u,
      );
      const content = await last().getByTestId("graph-preview").innerText();
      assert.ok(
        content.indexOf("6원 낮습니다") >= 0 &&
          content.indexOf("6원 낮습니다") <
            content.indexOf("출하 단위 경비 · 계획과 실적"),
      );
      const handles = await page.evaluate(() => qa.handles);
      assert.equal(handles.length, 2);
      assert.equal(handles[0], handles[1]);
      await page.setViewportSize({ width: 1440, height: 1120 });
      await last().evaluate((el) => el.scrollIntoView({ block: "start" }));
      await shot("05-report-result");
      await page.setViewportSize({ width: 1280, height: 800 });
      console.log(
        "PASS cross-service report follow-up, preview without execution, one thread and four displayed cells",
      );
    }
    assert.equal(await page.evaluate(() => qa.common.length), 3);
    await id("company-auto-stop").click();
    await expect(id("company-auto-stop")).toHaveCount(0);
    await send(directQuestion);
    await expect(id("approval")).toContainText(directQuestion);
    await id("approval").getByRole("button", { name: "승인 거부" }).click();
    await id("chat-source").click();
    await id("chat-source-company").click();
    await expect(id("chat-source")).toHaveText("서한 리포트");
    await id("chat-source").click();
    await id("chat-source-manage").click();
    await expect(id("company-last-read")).toHaveText("최근 응답 수신");
    await id("company-chat").click();
    await expect(id("chat-source")).toHaveText("서한 리포트");
    await expect(composer).toHaveValue("");
    assert.deepEqual(await page.evaluate(() => qa.enterprise), []);
    const guardTrials = [
      [
        "2026년 10월 영업 출하 단위 경비의 계획과 실적은 EA당 각각 얼마야?",
        "2026년 10월 기준, 경비 종류별 계획·실적(원/EA)은 다음과 같습니다.\n\n| 항목 | 계획 | 실적 |\n|---|---:|---:|\n| 예시 항목 | 19원 | 17원 |",
        "영업·출하 경비인지 확인할 수 없어",
        "unverified-scope",
      ],
      [
        "영업 출하 단위 경비를 조회해줘",
        "생산 단위 경비(원/EA) 계획·실적입니다. 19원",
        "생산 경비가 돌아와",
        "different-measure",
      ],
      [
        "전부 조회해줘",
        "조회할 원천(자료)이 설정되어 있지 않아 자료를 가져올 수 없습니다.",
        "원천이 연결되어 있지",
        "missing",
      ],
      [
        "LMS 생산 목표량 알려줘",
        "LMS 자료가 이 서버에 연결돼 있지 않습니다.",
        "원천이 연결되어 있지",
        "lms",
      ],
      [
        "SPC 자주검사 NG 건수 알려줘",
        "이 서버에는 SPC 자료가 연결되어 있지 않습니다.",
        "원천이 연결되어 있지",
        "spc",
      ],
      [
        "2026년 12월 16일 EIS 전체 라인 가동률을 조회해서 총건수만 알려 줘.",
        "2026년 12월(기준 연월 202612) 자료가 있는 행의 총건수는 50건입니다. complete: false",
        "월간 자료로는",
        "different-period",
      ],
      [
        "EIS 월간 가동률 총건수",
        "complete: false로 일부만 반환된 상태입니다. 50건.",
        "전체 집계값을 확정할 수 없습니다",
        "partial",
      ],
    ];
    await page.evaluate((cases) => {
      qa.replay = cases.map(([q, text]) => [
        q,
        {
          answer: text,
          clarification: { message: null, examples: [] },
          cards: [
            {
              type: "table",
              group_label: "항목",
              columns: [{ key: "v", label: "내용" }],
              rows: [{ group: "조회 가능 여부", cells: { v: "확인 불가" } }],
            },
          ],
        },
      ]);
    }, guardTrials);
    for (const [question, , expected, label] of guardTrials) {
      await send(question);
      await expect(id("approval")).toHaveCount(0);
      await expect(last()).toContainText(expected);
      await expect(last()).not.toContainText(
        /complete:|조회 가능 여부|50건|19원/,
      );
      await expect(last().getByTestId("graph-table")).toHaveCount(0);
      await expect(last()).toContainText("실패");
      await expect(id("chat-source")).toHaveText("서한 리포트");
      await last().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await shot("guard-" + label);
    }
    const rejectedHandles = await page.evaluate(
      (count) => qa.handles.slice(-count),
      guardTrials.length,
    );
    assert.equal(
      new Set(rejectedHandles).size,
      guardTrials.length,
      "an unverified result must not become follow-up context",
    );
    console.log(
      "PASS partial totals, wrong data scopes, unavailable sources and status-only tables on packaged client",
    );
    const employeeQuestion = "서한 생산 실적을 확인해 줘";
    async function employeeAsk(error) {
      await page.evaluate((value) => {
        qa.employeeError = value;
      }, error);
      // Expiry revokes the connection and erases its turns before the next
      // paint. Verify the request count and notice rather than that turn.
      if (error === "REPORT_LOGIN_REQUIRED") {
        await composer.fill(employeeQuestion);
        await composer.press("Enter");
      } else await send(employeeQuestion);
      await expect(id("approval")).toHaveCount(0);
    }
    await employeeAsk("");
    await expect(last().getByTestId("graph-table")).toContainText("101");
    await employeeAsk("REPORT_CHAT_DENIED");
    await expect(last()).toContainText("채팅 서버가 리포트 인증을 거부");
    await expect(last()).not.toContainText("private-sample");
    await employeeAsk("REPORT_CHAT_FAILED");
    await expect(last()).toContainText("답변 생성을 완료하지 못했습니다");
    await expect(last()).not.toContainText("private-sample");
    await id("chat-source").click();
    await id("chat-source-manage").click();
    await expect(id("company-last-read")).toHaveText("최근 조회 실패");
    await shot("05-query-failed");
    await id("company-chat").click();
    await employeeAsk("REPORT_UNVERIFIED");
    await expect(last()).toContainText("답변의 근거를 확인하지 못했습니다");
    await expect(last()).not.toContainText("private-sample");
    await employeeAsk("REPORT_SOURCE_MISSING");
    await expect(last()).toContainText("원천이 연결되어 있지");
    await employeeAsk("REPORT_SOURCE_FAILED");
    await expect(last()).toContainText("원천 조회가 끝나지");
    await expect(last()).not.toContainText("private-sample");
    await employeeAsk("REPORT_THROTTLED");
    await expect(last()).toContainText("조회 요청이 많습니다");
    await expect(id("chat-source")).toHaveText("서한 리포트");
    await employeeAsk("REPORT_LOGIN_REQUIRED");
    await expect(id("chat-source")).toHaveText("FACTOR");
    await expect(page.locator("body")).toContainText(
      "FACTOR 계정으로 다시 연결하세요",
    );
    await expect(
      page.locator("[data-turn]").filter({ hasText: employeeQuestion }),
    ).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => qa.employeeQueries), [
      directQuestion,
      ...replay.map(([q]) => q),
      ...guardTrials.map(([q]) => q),
      ...Array(8).fill(employeeQuestion),
    ]);
    assert.equal(await page.evaluate(() => qa.common.length), 3);
    await id("chat-source").click();
    await id("chat-source-manage").click();
    await connectReport();
    await page.evaluate(() => qa.finishEmployee());
    await expect(id("company-connected")).toBeVisible();
    await expect(id("company-last-read")).toHaveText("첫 조회 전");
    await id("company-menu").click();
    await id("company-disconnect").click();
    await id("company-confirm-disconnect").click();
    await expect(
      company("서한 리포트").getByTestId("company-register"),
    ).toBeVisible();
    await expect(id("company-chat")).toHaveCount(0);
    const disconnectedRequests = await reviewAccount();
    await id("company-auth").getByRole("button", { name: "인증 취소" }).click();
    await expect(id("company-auth")).toHaveCount(0);
    await expect(id("company-register")).toBeFocused();
    assert.equal(await requestCount(), disconnectedRequests);
    await expect(id("company-connected")).toHaveCount(0);
    await page.evaluate(() => {
      qa.showEmployee = false;
    });
    await id("reload-policy").click();
    await expect(id("company-row")).toHaveCount(2);
    await company("예시 제조").getByTestId("company-connect").click();
    await expect(id("company-token")).toHaveValue("");
    console.log(
      "PASS employee registration, cancellation, approved query, upstream denial, expired login, reconnect and disconnect",
    );
  } else await id("company-connect").click();
  await shot("05-registration");
  await id("company-token").fill("pause");
  await id("company-register").click();
  await expect(id("company-token")).toHaveValue("");
  await id("company-cancel").click();
  await expect(id("mcp-connections")).toContainText("취소했습니다");
  await id("company-token").fill("bad");
  await id("company-register").click();
  await expect(id("mcp-connections")).toContainText("연결하지 못했습니다");
  await expect(page.locator("body")).not.toContainText("do-not-leak");
  await id("company-token").fill("token-only-for-test");
  await id("company-register").click();
  await expect(id("company-connected")).toBeVisible();
  await expect(id("mcp-applied").getByTestId("company-row")).toContainText(
    "예시 제조",
  );
  await expect(id("company-token")).toHaveCount(0);
  await expect(id("company-chat")).toBeVisible();
  await id("settings-account").click();
  await expect(id("account-enterprise")).toContainText("예시 제조");
  await id("account-enterprise").getByRole("button").click();
  await expect(id("company-connected")).toBeVisible();
  assert.equal(
    await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage]).includes(
        "token-only-for-test",
      ),
    ),
    false,
  );
  await id("settings-close").click();
  await expect(id("chat-source")).toHaveText("FACTOR");
  assert.equal(await page.evaluate(() => qa.common.length), 3);
  if (independent) {
    await send("도구 목록");
    await expect(last()).toContainText(
      "예시 제조 · 기업 데이터 조회 · 연결됨 · 읽기 전용",
    );
    await expect(last()).toContainText(
      "두 번째 회사 · 기업 데이터 조회 · 승인됨 · 연결 필요",
    );
    await expect(last()).not.toContainText("https://");
    assert.equal(await page.evaluate(() => qa.common.length), 3);
    assert.equal((await qa()).questions, 0);
    await shot("05-tool-directory");
  }
  await id("chat-source").click();
  await shot("05-source-choice");
  await id("chat-source-company").click();
  await expect(id("chat-source")).toHaveText("예시 제조");
  const ask = "이번 주 생산 실적을 표와 차트로 보여줘";
  await send(ask);
  await expect(id("approval")).toHaveCount(0);
  await expect(last()).not.toContainText("token-only-for-test");
  await expect(last()).toContainText("권한이 있는 지표만 조회했습니다");
  await expect(last().getByTestId("graph-table")).toContainText("101");
  await expect(last().getByTestId("graph-issue")).toContainText("원인 확인");
  await expect(last().getByTestId("task-action")).toHaveCount(0);
  await expect(last().getByTestId("graph-report")).toHaveCount(0);
  await expect(last()).not.toContainText("private-sample");
  if (await page.evaluate(() => qa.plot))
    await expect(
      last().locator('[data-testid="graph-plot"] svg'),
    ).toBeVisible();
  await shot("05-enterprise");
  assert.deepEqual(await page.evaluate(() => qa.enterprise), [ask]);
  await choose("factor");
  await send("신규 메일을 작성해줘");
  await expect(last()).toContainText("FACTOR 일반 답변 4");
  assert.deepEqual(await page.evaluate(() => qa.common.at(-1).history), []);
  await choose("company");
  await composer.fill("보내지 않은 회사 초안");
  await choose("factor");
  await expect(composer).toHaveValue("");
  await composer.fill("일반 초안만 유지");
  await choose("company");
  await expect(composer).toHaveValue("보내지 않은 회사 초안");
  await choose("factor");
  await page
    .locator("[data-turn]")
    .filter({ hasText: "권한이 있는 지표만 조회했습니다" })
    .getByTitle("질문 편집")
    .click();
  await expect(id("chat-source")).toHaveText("예시 제조");
  await expect(composer).toHaveValue("보내지 않은 회사 초안");
  await id("chat-source").click();
  await id("chat-source-manage").click();
  await id("company-menu").click();
  await id("company-disconnect").click();
  await id("company-confirm-disconnect").click();
  await expect(
    company("예시 제조").getByTestId("company-connect"),
  ).toBeVisible();
  await expect(id("company-chat")).toHaveCount(0);
  await id("settings-close").click();
  await expect(composer).toHaveValue("일반 초안만 유지");
  await composer.fill("");
  await expect(id("chat-source")).toHaveText("FACTOR");
  await expect(page.locator("[data-turn]")).not.toContainText([
    "권한이 있는 지표만 조회했습니다",
  ]);
  await expect(last()).toContainText("FACTOR 일반 답변 4");
  await expect(row).toHaveCount(2);
  console.log(
    "PASS company registration, direct read without a second prompt, table+issue, no replay or cross-source input, scoped disconnect",
  );
  if (!independent) {
    await id("chat-source").click();
    await id("chat-source-manage").click();
    await id("register-report").click();
    await expect(id("report-viewport")).toBeVisible();
    await page.waitForFunction(() => qa.routes.length === 1);
    assert.deepEqual((await qa()).routes, ["register"]);
    await page.evaluate(() => qa.register());
    await expect(id("connected-report")).toBeVisible();
    await id("settings-close").click();
    assert.equal((await qa()).questions, 0);
    await expect(id("chat-source")).toHaveText("FACTOR");
    await choose("report");
    await send("이번 주 점검 내용을 정리해줘");
    await expect(card).toHaveAttribute("data-status", "proposed");
    await expect(card).toContainText("품질 보고서");
    assert.equal((await qa()).questions, 1);
    assert.equal((await qa()).writes, 2);
    await shot("06-inferred");
    await card.getByTestId("task-add").click();
    await expect(row).toHaveCount(3);
    await id("end-session").click();
    await id("end-session-confirm").click();
    await expect(id("register-report")).toBeVisible();
    await id("settings-close").click();
    await expect(id("end-session")).toHaveCount(0);
    await expect(row).toHaveCount(3);
    await expect(id("task-action")).toHaveCount(3);
    await expect(id("chat-source")).toHaveText("FACTOR");
    await expect(last()).toContainText("FACTOR 일반 답변 4");
    await expect(
      page
        .locator("[data-turn]")
        .filter({ hasText: "이번 주 점검 내용을 정리해줘" }),
    ).toHaveCount(0);
    console.log(
      "PASS company credentials only on registration, no automatic replay, confirmed answer and MCP disconnect",
    );
  } else {
    await expect(page.locator("body")).not.toContainText("서한");
    assert.deepEqual(
      await page.evaluate(() =>
        qa.calls.filter((c) =>
          [
            "subscribe_report",
            "submit_chat",
            "open_report",
            "field_request",
            "seohan_read",
            "seohan_connect",
          ].includes(c),
        ),
      ),
      [],
    );
    console.log(
      "PASS standalone with no policy, two authorized companies, reset credentials on company changes, no Report or site requests",
    );
  }
  await id("open-factor-account").click();
  await expect(id("factor-email-address")).toHaveText(
    "desktop@example.invalid",
  );
  await id("factor-logout").click();
  await shot("07-logout");
  await id("factor-logout-confirm").click();
  await expect(id("factor-signin")).toBeVisible();
  await id("factor-social-apple").click();
  await expect(composer).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("보고서 확인");
  await page.evaluate(() => {
    qa.expired = true;
    window.dispatchEvent(new Event("focus"));
  });
  await expect(id("factor-signin")).toContainText("세션이 만료");
  await credentials();
  await expect(row).toHaveCount(independent ? 2 : 3);
  assert.deepEqual(await qa(), {
    routes: independent ? [] : ["register"],
    questions: independent ? 0 : 1,
    writes: independent ? 2 : 3,
    errors: [],
    social: ["google", "apple"],
  });
  assert.deepEqual(problems, []);
  console.log(
    "PASS FACTOR logout, another account, expiry, restoration and zero external requests",
  );
} catch (error) {
  console.error(problems);
  const [p] = browser.contexts()[0]?.pages() || [];
  if (p)
    await p.screenshot({ path: resolve(out, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}

// The conversation of an automation in headless Edge with Playwright: one
// row among the recent conversations, its runs as turns, a run asked for in
// it, a look again by other days and entries, a question about the result
// for Claude, and conditions kept for the schedule. The only simulated
// boundary is Tauri IPC: the run engine, the journal and Claude Code answer
// as their contracts say, and nothing starts, opens or leaves the browser.
// Screens go to .cache/research/run-chat.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";

setTimeout(() => {
  console.error("FAIL timed out", problems);
  process.exit(1);
}, 6 * 60_000).unref();
const out = resolve(".cache/research/run-chat");
const shell = resolve(out, "shell");
mkdirSync(out, { recursive: true });
await build({
  configFile: false,
  envFile: false,
  plugins: [vue()],
  logLevel: "error",
  cacheDir: resolve(out, "vite"),
  build: {
    emptyOutDir: true,
    outDir: shell,
    rollupOptions: { input: "desktop.html" },
  },
});
const browser = await chromium.launch({
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
  headless: true,
});
const problems = [];
const pass = (what) => console.log("PASS " + what);

const two = (n) => String(n).padStart(2, "0");
const dayOf = (d) =>
  [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join("-");
const today = dayOf(new Date());
const start = "https://mes.example.invalid/login.htm";
const press = (role, name, action) => ({
  action,
  reason: "",
  from: "click",
  at: 1,
  event: { role, name },
});
const library = {
  v: 1,
  plans: [],
  drafts: [],
  skills: [
    {
      id: "s-mes",
      name: "작업일보 확인",
      dept: "생산팀",
      purpose: "MES 작업일보에서 주간 · 야간 생산과 불량 확인",
      kind: "document",
      systems: ["MES"],
      terms: [],
      fields: [{ key: "arg0", label: "업무 내용", required: true }],
      steps: [
        press("menu", "생산", "‘생산’ 메뉴 선택"),
        press("link", "작업일보현황", "‘작업일보현황’ 링크 클릭"),
        press("link", "검색", "‘검색’ 링크 클릭"),
        { action: "결과 확인", reason: "", from: "manual", at: 9 },
      ],
      target: { kind: "browser", address: start },
    },
  ],
  automations: [
    {
      id: "s-daily",
      skillId: "s-mes",
      name: "생산 일일 점검",
      target: { kind: "browser", address: start },
      start: "2026-12-01",
      time: "09:00",
      repeat: "daily",
      // Today's run is taken: nothing starts by itself during the test.
      lastDay: today,
      enabled: true,
    },
  ],
};
// The made-up rows a work report shows, by who worked.
const rowsOf = (who) =>
  [
    ["1", "김가상", "CT-01", "520", "2", "치수 불량"],
    ["2", "박가상", "DNC-01", "480", "5", "버 발생"],
    ["3", "박가상", "DS-05", "300", "0", ""],
  ].filter((row) => !who || who === "전체" || row[1] === who);
const pageOf = (who = "전체", from = today, to = today) => ({
  step: 3,
  title: "작업일보현황",
  address: "https://mes.example.invalid/production/work",
  headings: [],
  fields: [
    { name: "작업일자", kind: "days", value: from + " ~ " + to },
    {
      name: "교대",
      kind: "list",
      value: "전체",
      options: ["전체", "주간", "야간"],
    },
    {
      name: "작업자",
      kind: "list",
      value: who,
      options: ["전체", "김가상", "박가상"],
    },
  ],
  tables: [
    {
      caption: "",
      head: ["순번", "작업자", "설비", "생산수량", "불량수량", "불량내용"],
      rows: rowsOf(who),
      more: 0,
    },
  ],
  text: "",
  changing: false,
});
const at = (days, hour) => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
};
const recordOf = (id, started, page) => ({
  id,
  automationId: "s-daily",
  skillId: "s-mes",
  name: "생산 일일 점검",
  kind: "browser",
  scheduled: true,
  started,
  ended: started + 40_000,
  reason: "finished",
  counts: { done: 3, skipped: 0, asked: 0, failed: 0, unsure: 0 },
  interrupted: false,
  labels: library.skills[0].steps.map((s) => s.action),
  log: [
    { step: null, status: "info", detail: "opened" },
    { step: 0, status: "done", detail: "" },
    { step: 1, status: "done", detail: "" },
    { step: 2, status: "done", detail: "" },
    { step: 3, status: "note", detail: "" },
  ],
  questions: [],
  pages: [page],
  result: {
    reason: "finished",
    started,
    ended: started + 40_000,
    pages: [page],
    sent: 0,
    unsure: [],
  },
  talk: [],
});
const journal = [
  recordOf(
    "00000000000000a1",
    at(1, 9),
    pageOf("전체", dayOf(new Date(at(1, 9)))),
  ),
  recordOf("00000000000000a2", at(0, 0) + 60_000, pageOf()),
];
journal[0].talk.push({
  id: "0b0a5f4e-3c2d-4e1f-8a9b-1c2d3e4f5a6b",
  at: at(1, 9) + 120_000,
  question: "불량 많은 설비는?",
  answer: "DNC-01 · 불량 5건으로 가장 많음",
  by: "Claude",
});

const ctx = await browser.newContext({
  timezoneId: "Asia/Seoul",
  locale: "ko-KR",
  viewport: { width: 1280, height: 800 },
  serviceWorkers: "block",
});
await ctx.route("**/*", async (r) => {
  const url = new URL(r.request().url());
  const file = resolve(shell, "." + decodeURIComponent(url.pathname));
  if (
    url.origin !== "https://workspace.invalid" ||
    !file.startsWith(shell + sep)
  ) {
    problems.push("unexpected request to " + url.origin);
    return r.abort();
  }
  if (!existsSync(file)) {
    if (!url.pathname.startsWith("/favicon."))
      problems.push("missing " + url.pathname);
    return r.fulfill({ status: 404 });
  }
  return r.fulfill({ path: file });
});
const page = await ctx.newPage();
page.setDefaultTimeout(9000);
page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
page.on("console", (m) => {
  if (m.type() === "error" && !/favicon|404/.test(m.text()))
    problems.push("console: " + m.text().slice(0, 180));
});
await page.addInitScript(
  ([library, journal, today]) => {
    const rowsAt = (who = "전체", from = today, to = today) => ({
      step: 3,
      title: "작업일보현황",
      address: "https://mes.example.invalid/production/work",
      headings: [],
      fields: [
        { name: "작업일자", kind: "days", value: from + " ~ " + to },
        {
          name: "교대",
          kind: "list",
          value: "전체",
          options: ["전체", "주간", "야간"],
        },
        {
          name: "작업자",
          kind: "list",
          value: who,
          options: ["전체", "김가상", "박가상"],
        },
      ],
      tables: [
        {
          caption: "",
          head: ["순번", "작업자", "설비", "생산수량", "불량수량", "불량내용"],
          rows: [
            ["1", "김가상", "CT-01", "520", "2", "치수 불량"],
            ["2", "박가상", "DNC-01", "480", "5", "버 발생"],
            ["3", "박가상", "DS-05", "300", "0", ""],
          ].filter((row) => !who || who === "전체" || row[1] === who),
          more: 0,
        },
      ],
      text: "",
      changing: false,
    });
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    let seq = 0;
    const user = {
      generation: 1,
      email: "kim@example.invalid",
      provider: "email",
    };
    let store = { revision: "1", data: library };
    const clone = (v) => structuredClone(v);
    const keys = (o) => Object.keys(o).sort().join();
    const qa = (window.qa = {
      errors: [],
      unknown: [],
      started: [],
      said: [],
      asked: [],
      // What the next answer of Claude Code says, and whether the user
      // declined to send the result with it.
      answer: "DNC-01 불량 5건 · 버 발생",
      unshared: false,
      saved: () => clone(store.data),
    });
    const records = clone(journal);
    const idle = () => ({
      state: "idle",
      index: 0,
      total: 0,
      log: [],
      shown: false,
      docked: false,
      page: null,
    });
    // The run engine: a run takes three polls, then reads the work report
    // by what its conditions asked for.
    let live = null,
      made = 0,
      ticks = 0;
    function engine(r) {
      if (r.kind === "start") {
        if (live && live.state === "running") throw "RUN_BUSY";
        if (keys(r) !== "kind,run") qa.errors.push("start fields");
        qa.started.push(clone(r.run));
        const id = (0xb0 + ++made).toString(16).padStart(16, "0");
        const conditions = (r.run.conditions ?? []).map((c) => ({
          ...c,
          met: true,
        }));
        records.push({
          id,
          automationId: r.run.id,
          skillId: r.run.skillId,
          name: r.run.name,
          kind: "browser",
          scheduled: r.run.scheduled,
          started: Date.now(),
          ended: null,
          reason: null,
          counts: { done: 0, skipped: 0, asked: 0, failed: 0, unsure: 0 },
          interrupted: false,
          labels: r.run.steps.map((s) => s.label),
          log: [],
          questions: [],
          pages: [],
          result: null,
          talk: [],
          ...(conditions.length ? { conditions } : {}),
        });
        live = {
          state: "running",
          run: { id: r.run.id, name: r.run.name, kind: "browser" },
          index: 0,
          total: r.run.steps.length,
          log: [{ step: null, status: "info", detail: "opened" }],
          shown: false,
          docked: false,
          page: null,
          session: id,
        };
        ticks = 3;
        return clone(live);
      }
      if (r.kind === "poll" && live?.state === "running" && --ticks <= 0) {
        const record = records.find((x) => x.id === live.session);
        const who = record.conditions?.find((c) => c.kind === "field")?.value;
        const days = record.conditions?.find((c) => c.kind === "days");
        const read = rowsAt(who, days?.from, days?.to);
        const ended = Date.now();
        const result = {
          reason: "finished",
          started: record.started,
          ended,
          pages: [read],
          sent: 0,
          unsure: [],
          ...(record.conditions
            ? { met: record.conditions.map(() => true) }
            : {}),
        };
        Object.assign(record, {
          ended,
          reason: "finished",
          counts: { done: 3, skipped: 0, asked: 0, failed: 0, unsure: 0 },
          pages: [read],
          result,
          log: [
            { step: null, status: "info", detail: "opened" },
            { step: 0, status: "done", detail: "" },
            { step: 1, status: "done", detail: "" },
            ...(record.conditions
              ? [{ step: 2, status: "info", detail: "filled" }]
              : []),
            { step: 2, status: "done", detail: "" },
            { step: 3, status: "note", detail: "" },
          ],
        });
        live = {
          ...live,
          state: "done",
          index: live.total,
          log: record.log,
          result,
        };
      } else if (r.kind === "poll" && live?.state === "running") live.index++;
      if (r.kind === "clear" && live && live.state !== "running") live = null;
      return live ? clone(live) : idle();
    }
    const head = (r) => {
      const told = {
        id: r.id,
        automationId: r.automationId,
        skillId: r.skillId,
        name: r.name,
        kind: r.kind,
        scheduled: r.scheduled,
        started: r.started,
        ended: r.ended,
        reason: r.reason,
        counts: r.counts,
        interrupted: r.interrupted,
      };
      if (r.conditions) told.conditions = r.conditions;
      if (r.talk.length) told.talk = r.talk.length;
      return told;
    };
    function sessions(a) {
      const r = a.request;
      if (keys(a) !== "generation,request")
        qa.errors.push("run_sessions arguments");
      if (r.kind === "read") {
        const found = records.find((s) => s.id === r.id);
        if (!found) throw "RUNS_MISSING";
        const { talk: _talk, ...session } = found;
        return clone({ session });
      }
      if (r.kind === "talk") {
        const talk = {};
        for (const s of records)
          if (s.automationId === r.automation && s.talk.length)
            talk[s.id] = s.talk;
        return clone({ talk });
      }
      if (r.kind === "say") {
        if (
          keys(r) !== "id,kind,said" ||
          keys(r.said) !== "answer,at,by,id,question"
        )
          qa.errors.push("say fields");
        const found = records.find((s) => s.id === r.id);
        if (!found) throw "RUNS_MISSING";
        found.talk = found.talk
          .filter((s) => s.id !== r.said.id)
          .concat(clone(r.said));
        qa.said.push(clone(r));
        return {};
      }
      if (r.kind !== "list") qa.errors.push("run_sessions " + r.kind);
      const newest = [...records].sort((x, y) => y.started - x.started);
      return { sessions: newest.map(head) };
    }
    const ready = {
      state: "ready",
      version: "2.1.346",
      tested: "2.1.346",
      outdated: false,
      install: "npm",
      account: "claude",
      reason: null,
      folder: null,
      publisher: "Anthropic, PBC",
      signingIn: false,
      checkedAt: Date.now(),
    };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace" },
        currentWebview: { label: "workspace", windowLabel: "workspace" },
      },
      transformCallback: () => ++seq,
      unregisterCallback() {},
      async invoke(cmd, a) {
        if (cmd === "factor_boot")
          return {
            account: user,
            options: {
              emailEnabled: true,
              signupEnabled: false,
              providers: [],
            },
          };
        if (cmd === "factor_pulse") return;
        if (cmd === "factor_profile")
          return { name: "김하나", phone: "", jobTitle: "", source: "account" };
        if (cmd === "workspace")
          return {
            name: "FACTOR Desktop",
            track: "cloud",
            identifier: "fixture",
            product: "FACTOR Desktop",
            verification: false,
            managedCompanies: true,
            site: false,
            approved: [],
            policyKey: null,
            policyStatus: "missingKey",
            api: null,
            chat: null,
            storage: null,
            agentLink: { claude: true, codex: false },
          };
        if (cmd === "company_connection") return null;
        if (cmd === "plugin_request") return { links: [] };
        if (cmd === "today_sync") return { state: "off" };
        if (cmd === "today_store") return { revision: "0", items: [] };
        if (cmd === "today_attention") return;
        if (cmd === "plugin:window|is_maximized") return false;
        if (cmd === "skill_store") {
          if (a.update) {
            if (a.update.revision !== store.revision) throw "SKILLS_CONFLICT";
            store = {
              revision: String(Number(store.revision) + 1),
              data: clone(a.update.data),
            };
          }
          return clone(store);
        }
        if (cmd === "skill_watch") return { watching: false, events: [] };
        if (cmd === "skill_run") return engine(a.request);
        if (cmd === "run_sessions") return sessions(a);
        if (cmd === "agent_link")
          return {
            tools: { claude: ready, codex: { ...ready, state: "off" } },
            acknowledged: true,
            sessions: [],
            inbox: [],
          };
        if (cmd === "agent_chat") {
          const input = a.input;
          const allowed = "conversation,effort,id,model,offset,run,text";
          const plain = "conversation,effort,id,model,text";
          if (![allowed, plain].includes(keys(input)))
            qa.errors.push("agent_chat input " + keys(input));
          qa.asked.push(clone(input));
          return {
            text: qa.answer,
            calls: [],
            unread: false,
            unshared: qa.unshared,
          };
        }
        if (cmd === "context_store")
          return {
            revision: "",
            data: {
              v: 1,
              enabled: false,
              profile: false,
              history: false,
              skills: false,
              bookmarks: [],
              rules: [],
            },
          };
        if (cmd === "work_profile") return null;
        if (cmd === "api_providers" && a?.request?.kind === "list")
          return { providers: [] };
        if (cmd !== "today_clock" && !cmd.startsWith("plugin:"))
          qa.unknown.push(cmd);
      },
    };
  },
  [library, journal, today],
);

const id = (k) => page.getByTestId(k);
const qa = (fn, arg) => page.evaluate(fn, arg);
const settle = () =>
  page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
  });
async function shot(name, sizes = [1280, 800]) {
  for (const width of sizes) {
    await page.setViewportSize({ width, height: width > 1000 ? 800 : 640 });
    await settle();
    await page.mouse.move(2, 2);
    await page.screenshot({
      path: resolve(out, name + "-" + width + ".png"),
      animations: "disabled",
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      name + " overflow at " + width,
    );
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await settle();
}
async function say(text) {
  await id("composer").fill(text);
  await id("composer").press("Enter");
}
const turns = () => id("run-turn");

try {
  await page.goto("https://workspace.invalid/desktop.html");
  await expect(id("composer")).toBeVisible();

  // One row for the automation, with a result nobody has seen yet.
  const row = id("recent-run");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("생산 일일 점검");
  await expect(row).toHaveAttribute("data-unread", "true");
  await expect(row).toContainText("새 결과");
  pass("one recent row per automation, marked while its last result is unseen");

  // Its conversation: the schedule on top, each run a turn, the older one
  // folded, the newest open on its result, what was said brought back.
  await row.click();
  await expect(id("run-chat-bar")).toBeVisible();
  await expect(id("run-chat-line")).toContainText("매일 09:00");
  await expect(id("run-chat-line")).toContainText("다음 실행");
  await expect(turns()).toHaveCount(2);
  await expect(turns().nth(0).getByTestId("run-turn-fold")).toBeVisible();
  await expect(turns().nth(1).getByTestId("run-result")).toBeVisible();
  await expect(turns().nth(1).getByTestId("run-turn-state")).toHaveText("완료");
  await expect(turns().nth(1).getByTestId("result-bar")).toContainText(
    "검색 조건 · 작업일자 " +
      today +
      " ~ " +
      today +
      " · 교대 전체 · 작업자 전체",
  );
  await expect(page.locator(".turn .question p").first()).toHaveText(
    "불량 많은 설비는?",
  );
  await expect(page.locator(".transcript")).toContainText(
    "DNC-01 · 불량 5건으로 가장 많음",
  );
  await expect(row).not.toHaveAttribute("data-unread", "true");
  await expect(id("run-share")).toBeVisible();
  await expect(id("composer")).toHaveAttribute("placeholder", /실행해/);
  await shot("01-conversation");
  pass(
    "the conversation shows its runs in order with what was said, and the row is seen",
  );

  // 실행해: the run starts from the conversation and goes on in it.
  await say("실행해");
  await expect.poll(() => qa(() => qa.started.length)).toBe(1);
  let started = await qa(() => qa.started[0]);
  assert.equal(started.id, "s-daily");
  assert.equal(started.scheduled, false);
  assert.equal(started.conditions, undefined);
  await expect(turns()).toHaveCount(3);
  await expect(turns().nth(2).getByTestId("run-turn-state")).toHaveText(
    "완료",
    {
      timeout: 8000,
    },
  );
  await expect(turns().nth(2).getByTestId("run-result")).toBeVisible();
  // A result the user had open stays so: nothing above moves.
  await expect(turns().nth(1).getByTestId("run-result")).toBeVisible();
  assert.deepEqual(await qa(() => qa.asked), [], "nothing went to Claude");
  pass(
    "‘실행해’ runs the automation in its conversation and nothing goes to an AI",
  );

  // Looked at again by another entry of a list its pages offered.
  await say("작업자 박가상으로 다시 조회해 줘");
  await expect.poll(() => qa(() => qa.started.length)).toBe(2);
  started = await qa(() => qa.started[1]);
  assert.deepEqual(started.conditions, [
    { kind: "field", name: "작업자", value: "박가상" },
  ]);
  const third = turns().nth(3);
  await expect(third.getByTestId("run-turn-state")).toHaveText("완료", {
    timeout: 8000,
  });
  await expect(third.getByTestId("run-turn-conditions")).toHaveText(
    "조건 · 작업자 박가상",
  );
  await expect(third.getByTestId("result-bar")).toContainText("작업자 박가상");
  await shot("02-looked-again");
  // Kept for each run of the schedule.
  await third.getByTestId("run-turn-pin").click();
  await expect(id("shell-notice")).toContainText(
    "다음 실행부터 사용 · 작업자 박가상",
  );
  assert.deepEqual((await qa(() => qa.saved())).automations[0].conditions, [
    { kind: "field", name: "작업자", value: "박가상" },
  ]);
  await expect(id("run-chat-line")).toContainText("조건 작업자 박가상");
  await expect(third.getByTestId("run-turn-pin")).toHaveCount(0);
  pass(
    "other entries run it again by them, and its conditions can be kept for the schedule",
  );

  // A question about the result goes to Claude with the latest run, and
  // what was said is kept with it.
  await say("불량 많은 설비는?");
  await expect.poll(() => qa(() => qa.asked.length)).toBe(1);
  let asked = await qa(() => qa.asked[0]);
  const latest = await third.getAttribute("data-session");
  assert.equal(asked.run, latest);
  assert.equal(asked.offset, 540);
  assert.equal(asked.text, "불량 많은 설비는?");
  await expect(page.locator(".turn").last()).toContainText(
    "DNC-01 불량 5건 · 버 발생",
  );
  await expect.poll(() => qa(() => qa.said.length)).toBe(1);
  const kept = await qa(() => qa.said[0]);
  assert.equal(kept.id, latest);
  assert.deepEqual(
    {
      question: kept.said.question,
      answer: kept.said.answer,
      by: kept.said.by,
    },
    {
      question: "불량 많은 설비는?",
      answer: "DNC-01 불량 5건 · 버 발생",
      by: "Claude",
    },
  );
  pass(
    "a question goes to Claude with the latest run's id and is kept under that run",
  );

  // A question that names other days and people runs it again first and is
  // answered with that result; the kept entry gives way to the asked one.
  await say("금일 김가상 실적 확인해봐");
  await expect.poll(() => qa(() => qa.started.length)).toBe(3);
  started = await qa(() => qa.started[2]);
  assert.deepEqual(started.conditions, [
    { kind: "days", from: today, to: today },
    { kind: "field", name: "작업자", value: "김가상" },
  ]);
  await expect
    .poll(() => qa(() => qa.asked.length), { timeout: 10000 })
    .toBe(2);
  asked = await qa(() => qa.asked[1]);
  const fourth = turns().nth(4);
  assert.equal(asked.run, await fourth.getAttribute("data-session"));
  await expect(fourth.getByTestId("run-turn-conditions")).toHaveText(
    "조건 · 기간 " + today + " · 작업자 김가상",
  );
  await expect(page.locator(".turn").last().locator(".question p")).toHaveText(
    "금일 김가상 실적 확인해봐",
  );
  await shot("03-run-then-answer");
  pass(
    "a question by other days and people runs first, then is answered with that result",
  );

  // The user declined to send the result in the Windows prompt: the answer
  // says so. Turned off here, no run goes with the question.
  await qa(() => (qa.unshared = true));
  await say("야간 비가동 원인은?");
  await expect.poll(() => qa(() => qa.asked.length)).toBe(3);
  await expect(page.locator(".turn").last()).toContainText(
    "실행 결과 전달 안 함 · 결과 없이 작성한 답변",
  );
  await qa(() => (qa.unshared = false));
  await id("run-share").locator("input").uncheck();
  await say("요약해 줘");
  await expect.poll(() => qa(() => qa.asked.length)).toBe(4);
  assert.equal((await qa(() => qa.asked[3])).run, undefined);
  pass(
    "a declined prompt is told on the answer, and the switch keeps the result back",
  );

  // A schedule is not a run now; stop only while a run goes.
  await say("매일 8시에 실행해");
  await expect(page.locator(".turn").last()).toContainText(
    "일정은 업무 스킬 → 예약 → 자동화에서 변경",
  );
  await say("중지");
  await expect.poll(() => qa(() => qa.asked.length)).toBe(5);
  assert.equal(await qa(() => qa.started.length), 3);
  pass("a schedule request is answered locally and starts nothing");

  // The record of a run, step by step, opens from its turn.
  await turns().nth(4).getByTestId("run-turn-record").click();
  await expect(id("run-session")).toBeVisible();
  await expect(id("session-title")).toHaveText("생산 일일 점검");
  pass("the record of a run opens from its turn");

  assert.deepEqual(await qa(() => qa.errors), []);
  assert.deepEqual(await qa(() => qa.unknown), []);
  assert.deepEqual(problems, []);
} catch (error) {
  console.error(problems);
  await page.screenshot({ path: resolve(out, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}

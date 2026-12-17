// Step proposals in headless Edge with Playwright. First the confirmation
// card alone in a compiled page; then the compiled desktop, where a run
// session and a skill page open Claude Code or Codex and show what comes
// back. The only simulated boundary is Tauri IPC: no program starts, no
// window opens, nothing leaves the browser and no file of this PC is read.
// Screens go to .cache/research/agent-link.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";

// A step that waits on something that never comes ends the run.
setTimeout(() => {
  console.error("FAIL timed out", problems);
  process.exit(1);
}, 8 * 60_000).unref();
const out = resolve(".cache/research/agent-link");
const root = resolve(out, "card");
const shell = resolve(out, "proposal-shell");
mkdirSync(out, { recursive: true });
await build({
  configFile: false,
  envFile: false,
  root: resolve("tests/fixtures/proposal-card"),
  base: "./",
  plugins: [vue()],
  logLevel: "error",
  cacheDir: resolve(out, "vite-card"),
  build: { emptyOutDir: true, outDir: root },
});
await build({
  configFile: false,
  envFile: false,
  plugins: [vue()],
  logLevel: "error",
  cacheDir: resolve(out, "vite-proposal"),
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
// Serves one compiled folder at one origin and nothing else.
async function contextFor(origin, folder) {
  const ctx = await browser.newContext({
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
    viewport: { width: 1280, height: 800 },
    serviceWorkers: "block",
  });
  await ctx.route("**/*", async (r) => {
    const url = new URL(r.request().url());
    const file = resolve(folder, "." + decodeURIComponent(url.pathname));
    if (url.origin !== origin || !file.startsWith(folder + sep)) {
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
  return ctx;
}
try {
  await cardScenes();
  await desktopScenes();
  assert.deepEqual(problems, []);
} catch (error) {
  console.error(problems);
  throw error;
} finally {
  await browser.close();
}

// ── The card alone ──
async function cardScenes() {
  const ctx = await contextFor("https://card.invalid", root);
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
  await page.goto("https://card.invalid/index.html");
  const id = (k) => page.getByTestId(k);
  const shot = async (name) => {
    await page.mouse.move(1, 1);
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
  const skill = {
    id: "s-0d3f",
    name: "설비 조회",
    dept: "생산팀",
    purpose: "설비 상태 확인",
    kind: "document",
    systems: [],
    terms: [],
    fields: [{ key: "arg0", label: "설비", required: true }],
    steps: [
      {
        action: "MES 열기",
        reason: "조회 화면 이동",
        from: "manual",
        at: null,
      },
      {
        action: "‘조회’ 버튼 클릭",
        reason: "상태 확인",
        from: "click",
        at: 1.5,
        event: {
          role: "button",
          name: "조회",
          id: "btn-query",
          address: "https://mes.example.invalid/equipment",
        },
      },
      { action: "결과 확인", reason: "정지 설비 표시", from: "scene", at: 3 },
    ],
    target: {
      kind: "browser",
      address: "https://mes.example.invalid/equipment",
    },
  };
  // The page computes the revision the way FACTOR does when it shares.
  const revision = await page.evaluate(
    (skill) => window.revisionOf(skill),
    skill,
  );
  const proposal = (change = {}) => ({
    id: "p-1",
    session: "s-1",
    tool: "claude",
    skillId: skill.id,
    revision,
    source: { kind: "skill" },
    title: skill.name,
    after: 2,
    add: [
      {
        action: "‘저장’ 버튼 클릭",
        role: "button",
        name: "저장",
        reason: "조회 결과 보관",
      },
      { action: "‘닫기’ 탭 선택", role: "tab", name: "닫기", reason: "" },
    ],
    edits: [
      {
        n: 3,
        action: "가동 상태 확인",
        reason: "정지 설비와 점검 예정 설비 표시",
      },
    ],
    note: "조회 결과를 저장하는 단계가 없어 추가 · 마지막 확인 단계는 가동 상태로 구체화",
    receivedAt: 1,
    ...change,
  });
  const show = (p, s = skill, busy = false) =>
    page.evaluate(
      ([p, s, busy]) =>
        Object.assign(window.card, { proposal: p, skill: s, busy, events: [] }),
      [p, s, busy],
    );
  const events = () =>
    page.evaluate(() => JSON.parse(JSON.stringify(window.card.events)));

  await show(proposal());
  await expect(id("proposal-card")).toHaveAttribute("data-state", "ready");
  await expect(id("proposal-heading")).toHaveText(
    "Claude Code 제안 · 단계 2개 추가 · 1개 수정",
  );
  await expect(id("proposal-card")).toContainText("업무 스킬 · 설비 조회");
  await expect(id("proposal-step-3")).toContainText("추가");
  await expect(id("proposal-step-3")).toContainText("‘저장’ 버튼");
  await expect(id("proposal-step-4")).toContainText("‘닫기’ 탭");
  await expect(id("proposal-step-5")).toContainText("수정");
  await expect(id("proposal-step-5")).toContainText("이전 · 결과 확인");
  await expect(id("proposal-step-2")).not.toContainText("추가");
  await expect(id("proposal-note")).toContainText(
    "조회 결과를 저장하는 단계가 없어 추가",
  );
  await expect(id("proposal-card")).toContainText(
    "적용하면 다음 실행부터 사용",
  );
  await shot("20-card-ready-1280");
  await page.setViewportSize({ width: 800, height: 600 });
  await shot("21-card-ready-800");
  await page.setViewportSize({ width: 1280, height: 800 });
  await id("proposal-apply").click();
  const [applied] = await events();
  assert.equal(applied.apply.steps.length, 5);
  assert.deepEqual(applied.apply.steps[2].event, {
    role: "button",
    name: "저장",
  });
  assert.equal(applied.apply.steps[2].from, "manual");
  assert.deepEqual(applied.apply.steps[1], skill.steps[1]);
  console.log(
    "PASS ready card: marked new and changed steps, note, apply hands over the merged skill",
  );

  await show(
    proposal({
      tool: "codex",
      add: [],
      after: null,
      edits: [{ n: 1, action: "MES 로그인 화면 열기" }],
      note: "",
    }),
  );
  await expect(id("proposal-heading")).toHaveText("Codex 제안 · 단계 1개 수정");
  await expect(id("proposal-note")).toHaveCount(0);
  await shot("22-card-edit-only-1280");
  await show(proposal({ source: { kind: "run", sessionId: "run-17" } }));
  await expect(id("proposal-card")).toContainText("자동화 실행 · 설비 조회");
  await shot("23-card-from-run-1280");

  // A proposal that cannot apply offers 취소 only.
  const changed = structuredClone(skill);
  changed.steps[0].reason = "바뀜";
  await show(proposal(), changed);
  await expect(id("proposal-card")).toHaveAttribute("data-state", "refused");
  await expect(id("proposal-problem")).toHaveText(
    "공유 뒤 스킬 변경 · 다시 열어 요청",
  );
  await expect(id("proposal-apply")).toHaveCount(0);
  await expect(id("proposal-cancel")).toBeEnabled();
  await shot("24-card-changed-1280");
  await id("proposal-cancel").click();
  assert.deepEqual(await events(), ["cancel"]);
  await show(proposal({ after: 7 }));
  await expect(id("proposal-problem")).toHaveText(
    "적용할 수 없는 제안 · 단계 형식 확인",
  );
  await expect(id("proposal-apply")).toHaveCount(0);
  await shot("25-card-invalid-1280");
  await page.setViewportSize({ width: 800, height: 600 });
  await shot("26-card-invalid-800");
  await page.setViewportSize({ width: 1280, height: 800 });
  await show(proposal({ skillId: "s-other" }));
  await expect(id("proposal-problem")).toHaveText("다른 스킬의 제안");
  await expect(id("proposal-apply")).toHaveCount(0);
  await shot("27-card-other-skill-1280");
  await show(proposal(), skill, true);
  await expect(id("proposal-card")).toHaveAttribute("data-state", "ready");
  await expect(id("proposal-apply")).toBeDisabled();
  await expect(id("proposal-cancel")).toBeDisabled();
  await shot("28-card-busy-1280");
  await id("proposal-apply").click({ force: true });
  assert.deepEqual(await events(), []);
  console.log(
    "PASS refused and busy cards: changed skill, invalid proposal, other skill, 취소 only, nothing applied",
  );
  await ctx.close();
}

// ── The desktop: a run session and a skill page ──
async function desktopScenes() {
  const start = "https://lms.example.invalid/work/result";
  const press = (at, role, name, action, more = {}) => ({
    action,
    reason: "",
    from: "click",
    at,
    event: { role, name, ...more },
  });
  const skillOf = (id, name, dept, purpose, steps, target) => ({
    id,
    name,
    dept,
    purpose,
    kind: "document",
    systems: [],
    terms: [],
    fields: [{ key: "arg0", label: "업무 내용", required: true }],
    steps,
    target,
  });
  const lmsSteps = [
    {
      ...press(2, "menu", "작업 실적", "‘작업 실적’ 메뉴 선택", {
        address: start,
      }),
      reason: "라인별 실적은 작업 실적 화면에서 확인",
    },
    press(5, "tab", "라인별", "‘라인별’ 탭 선택", { id: "tabLine" }),
    press(8, "button", "조회", "‘조회’ 버튼 클릭"),
    { action: "일일 보고에 실적 옮기기", reason: "", from: "manual", at: 12 },
  ];
  const qcSteps = [
    {
      ...press(2, "edit", "LOT 번호", "‘LOT 번호’ 입력"),
      reason: "LOT 번호는 검사 일지와 대조",
    },
    press(6, "combo", "판정", "‘판정’ 목록 선택"),
    press(9, "button", "등록", "‘등록’ 버튼 클릭"),
  ];
  const qms = "https://qms.example.invalid/inspection";
  const library = {
    v: 1,
    skills: [
      skillOf(
        "s-lms",
        "라인별 작업 실적 조회",
        "생산팀",
        "LMS에서 라인별 작업 실적을 조회해 일일 보고에 옮김",
        lmsSteps,
        { kind: "browser", address: start },
      ),
      skillOf(
        "s-qc",
        "검사 성적서 등록",
        "품질팀",
        "QMS에 검사 성적서 등록",
        qcSteps,
        { kind: "browser", address: qms },
      ),
    ],
    // The second skill is also scheduled as a draft: it is not edited in
    // place.
    plans: [
      {
        id: "s-qc-plan",
        skillId: "s-qc",
        values: { arg0: "LOT 2412-07 검사" },
        start: "2027-01-05",
        time: "09:00",
        repeat: "once",
        lastDay: "",
        enabled: true,
      },
    ],
    drafts: [],
    automations: [
      {
        id: "s-weekly",
        skillId: "s-lms",
        name: "주간 실적 점검",
        target: { kind: "browser", address: start },
        start: "2026-12-01",
        time: "09:00",
        repeat: "manual",
        lastDay: "",
        enabled: true,
      },
      {
        id: "s-qc-auto",
        skillId: "s-qc",
        name: "검사 성적서 등록",
        target: { kind: "browser", address: qms },
        start: "2026-12-01",
        time: "09:00",
        repeat: "manual",
        lastDay: "",
        enabled: true,
      },
    ],
  };
  const began = Date.now() - 2 * 3600000;
  const record = (id, automation, skill, name, labels, pages, at) => ({
    id,
    automationId: automation,
    skillId: skill,
    name,
    kind: "browser",
    scheduled: false,
    started: at,
    ended: at + 154000,
    reason: "finished",
    counts: {
      done: labels.length - 1,
      skipped: 0,
      asked: 0,
      failed: 0,
      unsure: 0,
    },
    interrupted: false,
    labels,
    log: [
      { step: null, status: "info", detail: "opened" },
      ...labels.map((_, step) =>
        step === labels.length - 1 && skill === "s-lms"
          ? { step, status: "note", detail: "" }
          : { step, status: "done", detail: "" },
      ),
    ],
    questions: [],
    pages,
    result: {
      reason: "finished",
      started: at,
      ended: at + 154000,
      pages: [],
      sent: 0,
      unsure: [],
    },
  });
  const journal = [
    record(
      "a1b2c3d4e5f60718",
      "s-weekly",
      "s-lms",
      "주간 실적 점검",
      lmsSteps.map((s) => s.action),
      [
        {
          step: 2,
          title: "작업 실적 · LMS",
          // Read with its query; it is shared as origin and path.
          address: start + "?line=3&token=abc#top",
          headings: ["라인별 작업 실적"],
          tables: [
            {
              caption: "라인별 실적",
              head: ["라인", "품목", "계획", "실적"],
              rows: [
                ["A1", "브래킷 BR-210", "1,200", "1,180"],
                ["A2", "하우징 HS-77", "900", "910"],
              ],
              more: 0,
            },
          ],
          text: "조회 기간 2026-12-16 · 라인 전체",
          changing: false,
        },
      ],
      began,
    ),
    record(
      "b2c3d4e5f6071829",
      "s-qc-auto",
      "s-qc",
      "검사 성적서 등록",
      qcSteps.map((s) => s.action),
      [],
      began + 600000,
    ),
  ];
  const ctx = await contextFor("https://workspace.invalid", shell);

  // One app per build: `gate` is the build profile's agentLink.
  async function open(gate, { journalError = false } = {}) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(9000);
    page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
    page.on("console", (m) => {
      if (m.type() === "error" && !/favicon|404/.test(m.text()))
        problems.push("console: " + m.text().slice(0, 180));
    });
    await page.addInitScript(
      ([library, journal, gate, journalError]) => {
        window.isTauri = true;
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
        let seq = 0;
        const user = {
          generation: 1,
          email: "kim@example.invalid",
          provider: "email",
        };
        let store = { revision: "1", data: library };
        const keys = (o) => Object.keys(o).sort().join();
        const clone = (v) => structuredClone(v);
        const info = (state, extra = {}) => ({
          state,
          version: null,
          tested: "2.1.346",
          outdated: false,
          install: null,
          account: null,
          reason: null,
          folder: null,
          publisher: null,
          signingIn: false,
          checkedAt: Date.now(),
          ...extra,
        });
        const ready = {
          claude: info("ready", {
            version: "2.1.346",
            install: "npm",
            account: "claude",
            publisher: "Anthropic, PBC",
          }),
          codex: info("ready", {
            version: "0.177.4",
            tested: "0.177.4",
            install: "npm",
            account: "chatgpt",
            publisher: "OpenAI OpCo, LLC",
          }),
        };
        const qa = (window.qa = {
          errors: [],
          unknown: [],
          run: [],
          journal: [],
          saved: () => clone(store.data),
        });
        // FACTOR's agent_link as its contract describes it, with its checks
        // of a shared item. No program starts behind it.
        const agent = (qa.agent = {
          calls: [],
          tools: clone(ready),
          ready,
          info,
          acknowledged: true,
          sessions: [],
          inbox: [],
          proposals: {},
          opened: [],
          discarded: [],
          made: 0,
          decline: 0,
          hold: null,
          // The status cannot be read at all.
          failStatus: false,
          set(tool, state, extra = {}) {
            agent.tools[tool] = { ...info(state), ...extra, state };
          },
          // A proposal arrives in FACTOR's inbox.
          push(p) {
            agent.proposals[p.id] = p;
            agent.inbox.push({
              id: p.id,
              session: p.session,
              tool: p.tool,
              skillId: p.skillId,
              source: p.source,
              title: p.title,
              added: p.add.length,
              edited: p.edits.length,
              receivedAt: p.receivedAt,
            });
          },
          status() {
            return clone({
              tools: {
                claude: gate.claude ? agent.tools.claude : info("off"),
                codex: gate.codex ? agent.tools.codex : info("off"),
              },
              acknowledged: agent.acknowledged,
              sessions: agent.sessions,
              inbox: agent.inbox,
            });
          },
          check(item) {
            const fail = (why) => {
              qa.errors.push("item " + why);
              throw "AGENT_ITEM:format";
            };
            const hex = /^[0-9a-f]{64}$/;
            const line = (s, most) =>
              typeof s === "string" &&
              !!s.trim() &&
              s.length <= most &&
              !/[\u0000-\u001f\u007f]/.test(s);
            if (!hex.test(item.revision)) fail("revision");
            if (!line(item.title, 60)) fail("title");
            if (item.kind === "run") {
              if (
                keys(item) !==
                "kind,labels,log,pages,revision,sessionId,skillId,title"
              )
                fail("run keys");
              if (
                !item.labels.length ||
                item.labels.length > 50 ||
                !item.labels.every((l) => line(l, 140))
              )
                fail("labels");
              if (item.log.length > 200 || !item.log.every((l) => line(l, 300)))
                fail("log");
              if (item.pages.length > 10) fail("pages");
              for (const p of item.pages) {
                if (keys(p) !== "address,headings,tables,text,title")
                  fail("page keys");
                if (
                  p.address &&
                  !/^https?:\/\/[^/?#@]+\/[^?#]*$/.test(p.address)
                )
                  fail("address");
                for (const t of p.tables)
                  if (keys(t) !== "caption,head,more,rows") fail("table keys");
              }
            } else if (item.kind === "skill") {
              if (keys(item) !== "kind,purpose,revision,skillId,steps,title")
                fail("skill keys");
              item.steps.forEach((s, i) => {
                if (
                  s.n !== i + 1 ||
                  !["action,n,reason", "action,n,name,reason,role"].includes(
                    keys(s),
                  )
                )
                  fail("step " + (i + 1));
              });
            } else fail("kind");
          },
          async handle(a) {
            const r = a.request;
            const bad = (why) => {
              qa.errors.push(
                "agent_link " + why + ": " + JSON.stringify(r).slice(0, 200),
              );
              throw "AGENT_STATE";
            };
            if (keys(a) !== "generation,request") bad("arguments");
            if (a.generation !== user.generation)
              throw "FACTOR_SESSION_EXPIRED";
            const shape = {
              status: ["kind,refresh", "kind,refresh,tool"],
              acknowledge: ["kind,on"],
              open: ["item,kind,tool"],
              peek: ["kind,proposal"],
              take: ["kind,proposal"],
              discard: ["kind,proposal"],
            };
            if (!shape[r.kind]?.includes(keys(r))) bad("fields");
            agent.calls.push(
              r.kind +
                (r.tool ? ":" + r.tool : "") +
                (r.proposal ? ":" + r.proposal : ""),
            );
            if (agent.hold) await agent.hold;
            switch (r.kind) {
              case "status":
                if (agent.failStatus) throw "AGENT_STATE";
                return agent.status();
              case "acknowledge":
                agent.acknowledged = r.on;
                return agent.status();
              case "open": {
                if (!gate[r.tool]) throw "AGENT_OFF";
                if (!agent.acknowledged) throw "AGENT_ACK";
                agent.check(r.item);
                // FACTOR's own allow prompt, answered 허용 안 함.
                if (agent.decline) {
                  agent.decline--;
                  throw "AGENT_DECLINED";
                }
                agent.opened.push(clone(r));
                agent.sessions.push({
                  id: "s-" + (++agent.made).toString(16).padStart(16, "0"),
                  tool: r.tool,
                  title: r.item.title,
                  tools: true,
                  connected: false,
                  startedAt: Date.now(),
                });
                return agent.status();
              }
              // A read leaves the proposal waiting; 적용 takes it out.
              case "peek": {
                const at = agent.inbox.findIndex((p) => p.id === r.proposal);
                if (at < 0) throw "AGENT_GONE";
                return clone(agent.proposals[r.proposal]);
              }
              case "take": {
                const at = agent.inbox.findIndex((p) => p.id === r.proposal);
                if (at < 0) throw "AGENT_GONE";
                agent.inbox.splice(at, 1);
                return clone(agent.proposals[r.proposal]);
              }
              case "discard":
                agent.inbox = agent.inbox.filter((p) => p.id !== r.proposal);
                agent.discarded.push(r.proposal);
                return null;
            }
          },
        });
        // The run journal; the engine is idle throughout.
        const head = (r) => ({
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
        });
        const records = clone(journal);
        function sessions(a) {
          const r = a.request;
          if (keys(a) !== "generation,request")
            qa.errors.push("run_sessions arguments");
          qa.journal.push(r.kind);
          if (r.kind === "read") {
            const found = records.find((s) => s.id === r.id);
            if (!found) throw "RUNS_MISSING";
            return clone({ session: found });
          }
          const newest = [...records].sort((x, y) => y.started - x.started);
          return {
            sessions: newest.map(head),
            ...(journalError ? { error: "RUNS_STORAGE" } : {}),
          };
        }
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
            if (cmd === "api_providers") {
              if (
                keys(a) !== "generation,request" ||
                a.generation !== user.generation ||
                keys(a.request) !== "kind" ||
                a.request.kind !== "list"
              )
                qa.errors.push("unexpected API provider mutation or identity");
              return { providers: [] };
            }
            if (cmd === "factor_profile")
              return {
                name: "김하나",
                phone: "",
                jobTitle: "",
                source: "account",
              };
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
                agentLink: gate,
              };
            if (cmd === "company_connection") return null;
            if (cmd === "plugin_request") return { links: [] };
            if (cmd === "today_sync") return { state: "off" };
            if (cmd === "today_store") return { revision: "0", items: [] };
            if (cmd === "today_attention") return;
            if (cmd === "plugin:window|is_maximized") return false;
            if (cmd === "skill_store") {
              if (a.update) {
                if (a.update.revision !== store.revision)
                  throw "SKILLS_CONFLICT";
                store = {
                  revision: String(Number(store.revision) + 1),
                  data: clone(a.update.data),
                };
              }
              return clone(store);
            }
            if (cmd === "skill_watch") return { watching: false, events: [] };
            if (cmd === "skill_run") {
              const r = a.request;
              qa.run.push(
                r.kind === "dock" ? "dock:" + JSON.stringify(r.area) : r.kind,
              );
              return {
                state: "idle",
                index: 0,
                total: 0,
                log: [],
                shown: false,
                docked: false,
                page: null,
              };
            }
            if (cmd === "run_sessions") return sessions(a);
            if (cmd === "agent_link") return agent.handle(a);
            // The work context of the sibling branch, as a merged tree asks
            // for it: nothing kept and no affiliation, so it stays out.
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
            if (cmd !== "today_clock" && !cmd.startsWith("plugin:"))
              qa.unknown.push(cmd);
          },
        };
      },
      [library, journal, gate, journalError],
    );
    await page.goto("https://workspace.invalid/desktop.html");
    await expect(page.getByTestId("composer")).toBeVisible();
    return page;
  }

  function tools(page) {
    const id = (k) => page.getByTestId(k);
    const qa = (fn, arg) => page.evaluate(fn, arg);
    const settle = () =>
      page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
    async function fits(name) {
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        name + " overflow",
      );
      const wide = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".share,.share-tools,.proposal,.session-wrap,.session-flow,.applied,.map-head,.map-share,.map-proposals,.sk-actions,.recent-list,.sk-modal[open]",
          ),
        ]
          .filter((e) => e.offsetWidth && e.scrollWidth > e.clientWidth + 2)
          .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
      );
      assert.deepEqual(wide, [], name + " inner overflow");
    }
    // One PNG per width; `at` puts the part under test in view first.
    async function shot(name, at, sizes = [1280, 800]) {
      for (const width of sizes) {
        await page.setViewportSize({ width, height: width > 1000 ? 800 : 600 });
        await settle();
        if (at) await at();
        await page.mouse.move(2, 2);
        await settle();
        await page.screenshot({
          path: resolve(out, name + "-" + width + ".png"),
          animations: "disabled",
        });
        await fits(name + " at " + width);
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await settle();
    }
    // An element of the session at the top of its view, by scrolling the
    // session itself.
    const reach = (testid) => () =>
      page.evaluate((testid) => {
        const box = document.querySelector("[data-testid=run-session]");
        const el = box.querySelector("[data-testid=" + testid + "]");
        box.scrollTop +=
          el.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
      }, testid);
    const calls = () => qa(() => qa.agent.calls);
    return { id, qa, shot, reach, calls, settle };
  }
  const proposalOf = (id, session, skill, revision, source, change) => ({
    id,
    session,
    tool: "claude",
    skillId: skill.id,
    revision,
    source,
    title: skill.name,
    after: null,
    add: [],
    edits: [],
    note: "",
    receivedAt: Date.now(),
    ...change,
  });

  let page = await open({ claude: true, codex: true });
  let { id, qa, shot, reach, calls } = tools(page);
  // A reloaded page asks once for a run that went on meanwhile, then takes
  // the FACTOR browser off any dock.
  await expect.poll(() => qa(() => qa.run.join())).toBe("poll,dock:null");
  assert.deepEqual(await qa(() => qa.run), ["poll", "dock:null"]);
  assert.deepEqual(await calls(), []);
  console.log(
    "PASS page load: one poll, one dock request with no area, nothing asked of agent_link",
  );

  // ── A session in each state of the programs ──
  // A run opens in the conversation of its automation; its record, with
  // what it can share, opens from there.
  const openSession = async (name) => {
    await id("recent-run").filter({ hasText: name }).click();
    await expect(id("run-chat-bar")).toBeVisible();
    await id("run-turn-record").last().click();
    await expect(id("run-session")).toBeVisible();
    await expect(id("session-title")).toHaveText(name);
  };
  // Away and back, so the session view reads the status again.
  const reopen = async (name) => {
    await id("nav-skills").click();
    await expect(id("skill-studio")).toBeVisible();
    await openSession(name);
  };
  // The first status waits, so the actions show while the state is read.
  await qa(() => {
    qa.agent.hold = new Promise((r) => (qa.agent.release = r));
  });
  await openSession("주간 실적 점검");
  await expect(id("agent-share-claude")).toHaveText("Claude Code 확인 중");
  await expect(id("agent-share-claude")).toBeDisabled();
  await expect(id("agent-share-line")).toHaveText("내 PC의 프로그램 확인 중");
  await shot("30-session-checking");
  await qa(() => {
    qa.agent.hold = null;
    qa.agent.release();
  });
  await expect(id("agent-share-claude")).toHaveText("Claude Code로 열기");
  await expect(id("agent-share-codex")).toHaveText("Codex로 열기");
  await expect(id("agent-share-claude")).toBeEnabled();
  await expect(id("agent-share-line")).toHaveText(
    "열린 창에서 단계 추가 요청 · 제안은 이 화면에 확인 카드로 도착",
  );
  await expect(id("agent-share-ack")).toHaveCount(0);
  await shot("31-session-ready");

  await qa(() => qa.agent.set("codex", "signed_out", { install: "npm" }));
  await reopen("주간 실적 점검");
  await expect(id("agent-share-codex")).toHaveText("Codex 로그인 필요");
  await expect(id("agent-share-codex")).toHaveAttribute(
    "title",
    "AI 공급자 계정 열기",
  );
  await expect(id("agent-share-claude")).toHaveText("Claude Code로 열기");
  await shot("32-session-codex-signed-out");
  // The way to sign in is AI 공급자 계정, as in the composer.
  await id("agent-share-codex").click();
  await expect(page.locator("#section-title")).toHaveText("AI 공급자 계정");
  await id("settings-close").click();

  await qa(() => {
    qa.agent.set("claude", "missing");
    qa.agent.set("codex", "untrusted", { install: "npm", reason: "signature" });
  });
  await reopen("주간 실적 점검");
  await expect(id("agent-share-claude")).toHaveText("Claude Code 설치 필요");
  await expect(id("agent-share-codex")).toHaveText("Codex 확인 필요");
  await expect(id("agent-share-line")).toHaveText(
    "AI 공급자 계정에서 상태 확인 후 열기",
  );
  await expect(id("agent-share-codex")).toHaveAttribute(
    "title",
    "게시자 서명 확인 실패 · 실행 중지 · 설치 안내대로 다시 설치 · AI 공급자 계정에서 확인",
  );
  await shot("33-session-missing-untrusted");

  await qa(() => {
    qa.agent.tools = structuredClone(qa.agent.ready);
    qa.agent.acknowledged = false;
  });
  await reopen("주간 실적 점검");
  await expect(id("agent-share-ack")).toContainText(
    "이 PC의 Claude Code · Codex 로그인은 본인 계정",
  );
  await expect(id("agent-share-claude")).toBeDisabled();
  await shot("34-session-acknowledge");
  await id("agent-share-ack").locator("input").check();
  await expect(id("agent-share-claude")).toBeEnabled();
  assert.equal(await qa(() => qa.agent.acknowledged), true);
  // FACTOR's own allow prompt answered 허용 안 함: nothing opens.
  await qa(() => (qa.agent.decline = 1));
  await id("agent-share-claude").click();
  await expect(id("agent-share-error")).toHaveText(
    "공유 허용 안 함 · 창 열지 않음",
  );
  assert.deepEqual(await qa(() => qa.agent.opened), []);
  await shot("35-session-declined");
  console.log(
    "PASS session actions: checking, ready, sign-in and install states with the way to AI 공급자 계정, acknowledgement, refusal",
  );

  // ── Opening shares the run; proposals come back as cards ──
  await id("agent-share-claude").click();
  await expect(id("agent-share-line")).toHaveText(
    "Claude Code 창 열림 · 열린 창에서 단계 추가 요청 · 제안은 이 화면에 확인 카드로 도착",
  );
  const [shared] = await qa(() => qa.agent.opened);
  assert.equal(shared.tool, "claude");
  const item = shared.item;
  assert.equal(item.kind, "run");
  assert.equal(item.sessionId, "a1b2c3d4e5f60718");
  assert.equal(item.skillId, "s-lms");
  assert.equal(item.title, "주간 실적 점검");
  assert.deepEqual(
    item.labels,
    lmsSteps.map((s) => s.action),
  );
  assert.deepEqual(item.log, [
    "준비 · 실행 위치 열림",
    "1. ‘작업 실적’ 메뉴 선택 · 자동 실행",
    "2. ‘라인별’ 탭 선택 · 자동 실행",
    "3. ‘조회’ 버튼 클릭 · 자동 실행",
    "4. 일일 보고에 실적 옮기기 · 기록 없음",
  ]);
  assert.deepEqual(item.pages, [
    {
      title: "작업 실적 · LMS",
      address: start,
      headings: ["라인별 작업 실적"],
      tables: journal[0].pages[0].tables,
      text: "조회 기간 2026-12-16 · 라인 전체",
    },
  ]);
  assert.ok(!JSON.stringify(item).includes("token"));
  await expect(id("agent-share-stalled")).toHaveCount(0);
  await shot("36-session-opened");
  // The program never connected FACTOR's tools within 20 s.
  await qa(() => (qa.agent.sessions[0].startedAt = Date.now() - 25000));
  await expect(id("agent-share-stalled")).toHaveText(
    "도구 연결 안 됨 · 폴더 신뢰 · 회사 설정 · 보안 프로그램 확인",
  );
  await shot("37-session-stalled");
  await qa(() => (qa.agent.sessions[0].connected = true));
  await expect(id("agent-share-stalled")).toHaveCount(0);
  console.log(
    "PASS open: the run's record with the skill's step names and origin-and-path addresses, the next step, tools not connected after 20 s",
  );

  const lms = library.skills[0];
  const first = item.revision;
  await qa(
    (p) => qa.agent.push(p),
    proposalOf(
      "p-1",
      "s-0000000000000001",
      lms,
      first,
      { kind: "run", sessionId: item.sessionId },
      {
        // FACTOR names a proposal after the item that was shared.
        title: item.title,
        after: 3,
        add: [
          {
            action: "‘엑셀 저장’ 버튼 클릭",
            role: "button",
            name: "엑셀 저장",
            reason: "실적 파일 보관",
          },
          { action: "‘닫기’ 탭 선택", role: "tab", name: "닫기", reason: "" },
        ],
        edits: [
          {
            n: 4,
            action: "일일 보고 시트에 실적 옮기기",
            reason: "라인별 합계 대조",
          },
        ],
        note: "조회 결과를 저장하는 단계가 없어 추가 · 마지막 단계는 옮길 위치를 구체화",
      },
    ),
  );
  const card = id("proposal-card");
  await expect(card).toHaveAttribute("data-state", "ready");
  await expect(card).toContainText("자동화 실행 · 주간 실적 점검");
  await expect(id("proposal-heading")).toHaveText(
    "Claude Code 제안 · 단계 2개 추가 · 1개 수정",
  );
  await expect(id("proposal-step-4")).toContainText("‘엑셀 저장’ 버튼");
  await expect(id("proposal-step-6")).toContainText(
    "이전 · 일일 보고에 실적 옮기기",
  );
  await expect(id("proposal-next")).toHaveText("적용하면 다음 실행부터 사용");
  // Read for its card, it waits in FACTOR's inbox until 적용 takes it.
  assert.ok((await calls()).includes("peek:p-1"));
  assert.ok(!(await calls()).includes("take:p-1"));
  await shot("38-session-card", reach("proposal-card"));
  await id("proposal-apply").click();
  await expect(id("proposal-applied")).toHaveText(
    "Claude Code 제안 적용 · 단계 2개 추가 · 1개 수정 · 다음 실행부터 사용",
  );
  await expect(card).toHaveCount(0);
  assert.ok((await calls()).includes("take:p-1"));
  const saved = await qa(() => qa.saved());
  const steps = saved.skills.find((s) => s.id === "s-lms").steps;
  assert.deepEqual(
    steps.map((s) => s.action),
    [
      "‘작업 실적’ 메뉴 선택",
      "‘라인별’ 탭 선택",
      "‘조회’ 버튼 클릭",
      "‘엑셀 저장’ 버튼 클릭",
      "‘닫기’ 탭 선택",
      "일일 보고 시트에 실적 옮기기",
    ],
  );
  assert.deepEqual(steps[3], {
    action: "‘엑셀 저장’ 버튼 클릭",
    reason: "실적 파일 보관",
    from: "manual",
    at: null,
    event: { role: "button", name: "엑셀 저장" },
  });
  assert.deepEqual(steps.slice(0, 3), lmsSteps.slice(0, 3));
  assert.deepEqual(
    saved.automations.map((a) => a.skillId),
    ["s-lms", "s-qc"],
  );
  await shot("39-session-applied", reach("proposal-applied"));

  // Made against the steps before 적용: refused, 취소 only.
  await qa(
    (p) => qa.agent.push(p),
    proposalOf(
      "p-2",
      "s-0000000000000001",
      lms,
      first,
      { kind: "run", sessionId: item.sessionId },
      {
        title: item.title,
        edits: [{ n: 1, action: "LMS 로그인 후 ‘작업 실적’ 메뉴 선택" }],
      },
    ),
  );
  await expect(card).toHaveAttribute("data-state", "refused");
  await expect(id("proposal-problem")).toHaveText(
    "공유 뒤 스킬 변경 · 다시 열어 요청",
  );
  await expect(id("proposal-apply")).toHaveCount(0);
  await shot("40-session-refused", reach("proposal-card"));
  await id("proposal-cancel").click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => qa(() => qa.agent.discarded)).toEqual(["p-2"]);
  assert.deepEqual(await qa(() => qa.agent.inbox), []);
  console.log(
    "PASS session cards: taken from the inbox, 적용 saved in place with the automation on the same skill, refusal with 취소 only",
  );

  // ── The skill page ──
  await id("nav-skills").click();
  await id("inspect-s-lms").click();
  await expect(id("map-name")).toHaveText("라인별 작업 실적 조회");
  await expect(id("skill-share-claude")).toHaveText("Claude Code로 열기");
  await expect(id("skill-share-codex")).toHaveText("Codex로 열기");
  // The applied line follows the skill to its page.
  await expect(id("proposal-applied")).toBeVisible();
  await expect(id("skill-share")).toHaveCount(0);
  await id("skill-share-codex").click();
  await expect(id("skill-share-line")).toHaveText(
    "Codex 창 열림 · 열린 창에서 단계 추가 요청 · 제안은 이 화면에 확인 카드로 도착",
  );
  const skillShared = (await qa(() => qa.agent.opened)).at(-1);
  assert.equal(skillShared.tool, "codex");
  assert.equal(skillShared.item.kind, "skill");
  assert.equal(skillShared.item.skillId, "s-lms");
  assert.equal(skillShared.item.steps.length, 6);
  assert.deepEqual(skillShared.item.steps[3], {
    n: 4,
    action: "‘엑셀 저장’ 버튼 클릭",
    reason: "실적 파일 보관",
    role: "button",
    name: "엑셀 저장",
  });
  assert.ok(
    !/tabLine|lms\.example|"at"|"from"/.test(JSON.stringify(skillShared.item)),
  );
  await qa(
    (p) => qa.agent.push(p),
    proposalOf(
      "p-3",
      "s-0000000000000002",
      { ...lms },
      skillShared.item.revision,
      { kind: "skill" },
      {
        tool: "codex",
        add: [
          {
            action: "‘인쇄’ 버튼 클릭",
            role: "button",
            name: "인쇄",
            reason: "결재용 출력",
          },
        ],
      },
    ),
  );
  await expect(card).toHaveAttribute("data-state", "ready");
  await expect(card).toContainText("업무 스킬 · 라인별 작업 실적 조회");
  await expect(id("proposal-heading")).toHaveText("Codex 제안 · 단계 1개 추가");
  await shot("41-skill-page-card");
  await id("proposal-apply").click();
  await expect(card).toHaveCount(0);
  await expect(id("map-steps").locator("li")).toHaveCount(7);
  await expect(id("map-steps")).toContainText("‘인쇄’ 버튼 클릭");
  // The session opened here shares the skill as it was: more is asked in a
  // session opened again.
  await expect(id("skill-share-line")).toHaveText(
    "스킬 변경됨 · 추가 요청은 다시 열기",
  );
  await expect(id("proposal-applied")).toHaveCount(2);
  await shot("42-skill-page-applied");
  // Back on the page after Codex signed out: its action leads to AI 공급자 계정.
  await qa(() => qa.agent.set("codex", "signed_out", { install: "npm" }));
  await id("new-chat").first().click();
  await expect(id("composer")).toBeVisible();
  await id("nav-skills").click();
  await expect(id("skill-share-codex")).toHaveText("Codex 로그인 필요");
  await expect(id("skill-share-claude")).toHaveText("Claude Code로 열기");
  await shot("43-skill-page-signed-out", () =>
    page.evaluate(() =>
      document.querySelector("[data-testid=skill-studio]").scrollTo(0, 0),
    ),
  );
  await id("skill-share-codex").click();
  await expect(page.locator("#section-title")).toHaveText("AI 공급자 계정");
  await id("settings-close").click();
  await qa(() => qa.agent.set("codex", "ready", qa.agent.ready.codex));
  await id("nav-skills").click();
  await expect(id("skill-share-codex")).toHaveText("Codex로 열기");
  console.log(
    "PASS skill page: open actions in the header, the skill shared without ids or addresses, card and 적용 on the page, the way to AI 공급자 계정",
  );

  // ── The status cannot be read: 다시 확인 in place of the programs ──
  await qa(() => (qa.agent.failStatus = true));
  await reopen("주간 실적 점검");
  await expect(id("agent-share-retry")).toHaveText("다시 확인");
  await expect(id("agent-share-claude")).toHaveCount(0);
  await expect(id("agent-share-error")).toHaveText(
    "상태 확인 실패 · 다시 시도",
  );
  await expect(id("agent-share-line")).toHaveCount(0);
  await shot("50-session-status-failed", reach("agent-share"));
  await qa(() => (qa.agent.failStatus = false));
  await id("agent-share-retry").click();
  await expect(id("agent-share-claude")).toHaveText("Claude Code로 열기");
  await expect(id("agent-share-retry")).toHaveCount(0);
  await id("nav-skills").click();
  await expect(id("skill-studio")).toBeVisible();
  console.log(
    "PASS status read failed: 다시 확인 asks again, the programs come back",
  );

  // ── A built-in template: shared as it is, its proposal opens as a copy ──
  await id("skills-library").click();
  await id("inspect-purchase").click();
  await expect(id("map-name")).toHaveText("자재 발주서");
  await expect(id("skill-share-claude")).toHaveText("Claude Code로 열기");
  await id("skill-share-claude").click();
  await expect(id("skill-share-line")).toContainText("Claude Code 창 열림");
  const templateShared = (await qa(() => qa.agent.opened)).at(-1).item;
  assert.equal(templateShared.skillId, "purchase");
  const templateSession = (await qa(() => qa.agent.sessions)).at(-1).id;
  await qa(
    (p) => qa.agent.push(p),
    proposalOf(
      "p-t",
      templateSession,
      { id: "purchase", name: "자재 발주서" },
      templateShared.revision,
      { kind: "skill" },
      {
        add: [
          {
            action: "‘단가 비교’ 탭 선택",
            role: "tab",
            name: "단가 비교",
            reason: "최근 견적과 대조",
          },
        ],
      },
    ),
  );
  await expect(card).toHaveAttribute("data-state", "ready");
  await expect(id("proposal-next")).toHaveText(
    "기본 양식 · 사본으로 검토 후 저장",
  );
  await expect(id("proposal-apply")).toHaveText("사본으로 검토");
  assert.ok(!(await calls()).includes("take:p-t"));
  await shot("51-template-card", () =>
    page.evaluate(() =>
      document.querySelector("[data-testid=skill-studio]").scrollTo(0, 0),
    ),
  );
  await id("proposal-apply").click();
  await expect(id("skill-review")).toBeVisible();
  await expect(id("review-name")).toHaveValue("자재 발주서 수정안");
  assert.ok((await calls()).includes("take:p-t"));
  assert.ok(
    !(await qa(() => qa.saved())).skills.some((s) => s.id === "purchase"),
  );
  await shot("52-template-copy-review");
  await id("skill-back").click();
  await id("discard-yes").click();
  console.log(
    "PASS template: 'Claude Code로 열기' on its page, the proposal opens as ‘… 수정안’ in review, the template untouched",
  );

  // ── A new skill drafted in a session, from the skill list ──
  await id("skills-library").click();
  await expect(id("draft-claude")).toHaveText("Claude Code로 만들기");
  await expect(id("draft-codex")).toHaveText("Codex로 만들기");
  await expect(id("new-skill")).toBeVisible();
  await shot("53-list-make", () =>
    page.evaluate(() =>
      document.querySelector("[data-testid=skill-studio]").scrollTo(0, 0),
    ),
  );
  await id("draft-claude").click();
  await expect(id("draft-line")).toHaveText(
    "Claude Code 창 열림 · 열린 창에서 새 스킬의 단계 요청 · 제안은 스킬 목록에 확인 카드로 도착",
  );
  const drafted = (await qa(() => qa.agent.opened)).at(-1).item;
  assert.match(drafted.skillId, /^new-/);
  assert.deepEqual(
    [drafted.title, drafted.purpose, drafted.steps],
    ["새 스킬", "", []],
  );
  const draftSession = (await qa(() => qa.agent.sessions)).at(-1).id;
  await qa(
    (p) => qa.agent.push(p),
    proposalOf(
      "p-n",
      draftSession,
      { id: drafted.skillId, name: "새 스킬" },
      drafted.revision,
      { kind: "skill" },
      {
        add: [
          {
            action: "‘설비 점검’ 메뉴 선택",
            role: "menu",
            name: "설비 점검",
            reason: "주간 점검 화면 이동",
          },
          {
            action: "‘조회’ 버튼 클릭",
            role: "button",
            name: "조회",
            reason: "이번 주 점검 대상 확인",
          },
        ],
        note: "주간 설비 점검",
      },
    ),
  );
  const draftCard = id("draft-proposals").getByTestId("proposal-card");
  await expect(draftCard).toHaveAttribute("data-state", "ready");
  await expect(draftCard.getByTestId("proposal-next")).toHaveText(
    "새 스킬로 검토 · 이름 · 부서 · 사용 목적 입력 후 저장",
  );
  await expect(draftCard.getByTestId("proposal-apply")).toHaveText(
    "새 스킬로 검토",
  );
  await expect(draftCard.getByTestId("proposal-step-2")).toContainText(
    "‘조회’ 버튼",
  );
  await shot("54-list-draft-card", () =>
    page.evaluate(() =>
      document.querySelector("[data-testid=skill-studio]").scrollTo(0, 0),
    ),
  );
  await draftCard.getByTestId("proposal-apply").click();
  await expect(id("skill-review")).toBeVisible();
  await expect(id("review-name")).toHaveValue("주간 설비 점검");
  await expect(id("review-dept")).toHaveValue("");
  assert.ok((await calls()).includes("take:p-n"));
  await shot("55-draft-review");
  await id("skill-back").click();
  await id("discard-yes").click();
  await id("skills-library").click();
  await expect(id("draft-proposals")).toHaveCount(0);
  await id("inspect-s-lms").click();
  await expect(id("map-name")).toHaveText("라인별 작업 실적 조회");
  console.log(
    "PASS new skill: 'Claude Code로 만들기' beside 스킬 만들기 shares an empty skill, its card opens the steps in review as a new skill",
  );

  // ── A skill that plans use: a copy in review, asked first over an open one ──
  await id("skill-clone").click();
  await expect(id("skill-review")).toBeVisible();
  await expect(id("review-name")).toHaveValue("라인별 작업 실적 조회 사본");
  await openSession("검사 성적서 등록");
  await id("agent-share-claude").click();
  await expect(id("agent-share-line")).toContainText("Claude Code 창 열림");
  const qcShared = (await qa(() => qa.agent.opened)).at(-1).item;
  assert.equal(qcShared.skillId, "s-qc");
  const qc = library.skills[1];
  await qa(
    (p) => qa.agent.push(p),
    proposalOf(
      "p-4",
      "s-0000000000000003",
      qc,
      qcShared.revision,
      { kind: "run", sessionId: qcShared.sessionId },
      {
        after: 2,
        add: [
          {
            action: "‘임시 저장’ 버튼 클릭",
            role: "button",
            name: "임시 저장",
            reason: "등록 전 판정 확인",
          },
        ],
      },
    ),
  );
  await expect(card).toHaveAttribute("data-state", "ready");
  await expect(id("proposal-next")).toHaveText(
    "예약에서 사용 중 · 사본으로 검토 후 저장",
  );
  await expect(id("proposal-apply")).toHaveText("사본으로 검토");
  await shot("44-session-copy-card", reach("proposal-card"));
  await id("proposal-apply").click();
  await expect(id("session-replace-dialog")).toBeVisible();
  await expect(id("session-replace-dialog")).toContainText(
    "검토 중인 내용을 바꿀까요?",
  );
  await shot("45-session-replace-confirm");
  await id("session-replace-yes").click();
  await expect(id("skill-review")).toBeVisible();
  await expect(id("review-name")).toHaveValue("검사 성적서 등록 수정안");
  await expect(id("skill-review")).toContainText(
    "Claude Code 제안 반영 사본 · 예약은 원래 스킬 사용",
  );
  await shot("46-review-copy");
  // Nothing was saved over the scheduled skill.
  const kept = await qa(() => qa.saved());
  assert.deepEqual(kept.skills.find((s) => s.id === "s-qc").steps, qcSteps);
  assert.equal(kept.skills.length, 2);
  console.log(
    "PASS copy: a skill that plans use opens as ‘… 수정안’ in review, after the confirm that an open review would be replaced",
  );
  assert.deepEqual(await qa(() => qa.errors), []);
  assert.deepEqual(await qa(() => qa.unknown), []);
  await page.close();

  // ── The journal that could not be read, and the builds without a program ──
  page = await open({ claude: true, codex: false }, { journalError: true });
  ({ id, qa, shot, calls } = tools(page));
  await expect(id("recent-fault")).toHaveText(
    "실행 세션 목록을 읽지 못함 · 이 PC 저장 공간 확인",
  );
  await expect(id("recent-fault")).toHaveCount(1);
  await shot("47-recent-fault", null, [1280]);
  await id("recent-run").filter({ hasText: "주간 실적 점검" }).click();
  await id("run-turn-record").last().click();
  await expect(id("agent-share-claude")).toHaveText("Claude Code로 열기");
  await expect(id("agent-share-codex")).toHaveCount(0);
  // Read again later, the line stays one line.
  await id("nav-skills").click();
  await expect(id("recent-fault")).toHaveCount(1);
  await page.close();
  page = await open({ claude: false, codex: false });
  ({ id, qa, calls } = tools(page));
  await id("recent-run").filter({ hasText: "주간 실적 점검" }).click();
  // The ended run shows what it found; its end facts fold with its steps.
  await expect(id("run-result")).toBeVisible();
  await expect(id("session-summary")).toBeHidden();
  await expect(id("agent-share")).toHaveCount(0);
  await id("nav-skills").click();
  await id("inspect-s-lms").click();
  await expect(id("skill-share-claude")).toHaveCount(0);
  assert.deepEqual(await calls(), []);
  assert.deepEqual(await qa(() => qa.errors), []);
  await page.close();
  console.log(
    "PASS journal fault told once in 최근 대화; standard build offers Claude Code only; a build without either asks nothing",
  );
  await ctx.close();
}

// AI 공급자 계정, the composer's Claude · Codex choice and a chat answer of
// Claude in the compiled desktop with Playwright. The only simulated boundary is Tauri IPC:
// no program starts, no account or request leaves the browser. Screens are
// written to .cache/research/agent-link.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";

const out = resolve(".cache/research/agent-link");
const root = resolve(out, "shell");
mkdirSync(out, { recursive: true });
await build({
  configFile: false,
  envFile: false,
  plugins: [vue()],
  logLevel: "error",
  cacheDir: resolve(out, "vite"),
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
    if (!url.pathname.startsWith("/favicon."))
      problems.push("missing " + url.pathname);
    return r.fulfill({ status: 404 });
  }
  return r.fulfill({ path: file });
});

// One app per build: `gate` is the build profile's agentLink. `company`:
// a connected company whose signed policy opens two reads to Claude.
async function open(gate, company = false) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
  await page.addInitScript(
    ({ gate, company }) => {
      window.isTauri = true;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      let seq = 0,
        generation = 0,
        user = null;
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
          email: "kim@example.invalid",
          plan: "max20x",
          folder: "C:\\Users\\Kim\\AppData\\Roaming\\npm",
          publisher: "Anthropic, PBC",
        }),
        codex: info("ready", {
          version: "0.177.4",
          tested: "0.177.4",
          install: "npm",
          account: "chatgpt",
          folder: "C:\\Users\\Kim\\AppData\\Roaming\\npm",
          publisher: "OpenAI OpCo, LLC",
        }),
      };
      const qa = (window.qa = {
        agent: [],
        opened: [],
        guides: [],
        errors: [],
        calls: [],
        chats: [],
        stops: [],
        apis: [],
        apiRequests: [],
        apiChats: [],
        // What the fake Claude Code answers: its pieces, or a refusal code.
        answer: [
          "주간 회의 안건 정리\n\n",
          "- **지난주 결정 사항** 확인 · 담당자별 진행 상황\n",
          "- 이번 주 일정 · 납기 위험 항목\n",
          "- 다음 회의 전까지 할 일과 담당자",
        ],
        readGrant: false,
        forgetReads: 0,
        // What Claude answers from the company's data.
        readAnswer: [
          "어제 가공 라인 불량률 상위 3개 (기준일 12월 17일 · 단위 %)\n\n",
          "- **가공 3** 2.4% · 전주 대비 0.8%p 상승\n",
          "- **가공 1** 1.9%\n",
          "- **가공 5** 1.1%\n\n",
          "가공 3은 공구 교체 주기 확인 필요",
        ],
        refuse: "",
        acknowledged: false,
        tools: structuredClone(ready),
        hold: false,
        info,
        ready,
        set(tool, state, extra = {}) {
          qa.tools[tool] = {
            ...info(state),
            ...extra,
            state,
            signingIn: false,
          };
        },
        // A sign-in window ends, as FACTOR reads it: a Claude Code sign-in
        // that ended well is recorded as the user's own, one that did not is
        // told on the row until the next try.
        signedOff(tool, ok) {
          qa.tools[tool] = ok
            ? { ...structuredClone(ready[tool]), signingIn: false }
            : { ...qa.tools[tool], signingIn: false, signInFailed: true };
          if (ok && tool === "claude") qa.acknowledged = true;
        },
      });
      const keys = {
        status: ["kind", "refresh", "tool"],
        guide: ["kind", "tool"],
        sign_in: ["kind", "tool"],
        acknowledge: ["kind", "on"],
        open: ["kind", "tool"],
      };
      const reply = () => ({
        tools: {
          claude: gate.claude
            ? structuredClone(qa.tools.claude)
            : info("off", { checkedAt: 0 }),
          codex: gate.codex
            ? structuredClone(qa.tools.codex)
            : info("off", { checkedAt: 0 }),
        },
        acknowledged: qa.acknowledged,
      });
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
                signupEnabled: false,
                providers: ["google"],
              },
            };
          if (cmd === "factor_login")
            return (user = {
              generation: ++generation,
              email: a.request.email,
              provider: "email",
            });
          if (!user) {
            if (!cmd.startsWith("plugin:"))
              qa.errors.push("before login: " + cmd);
            return;
          }
          if (cmd === "factor_pulse") return;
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
              approved: company
                ? [
                    {
                      name: "예시 제조",
                      server: {
                        type: "http",
                        url: "https://mcp.example.invalid/mcp",
                      },
                      readOnlyTools: ["ask_factory"],
                      claudeTools: ["metric_catalog", "query_metric"],
                    },
                  ]
                : [],
              policyKey: company ? "f".repeat(64) : null,
              policyStatus: company ? "valid" : "missingKey",
              policyExpiresAt: company
                ? Math.floor(Date.now() / 1000) + 86400
                : null,
              api: null,
              chat: null,
              storage: null,
              agentLink: gate,
            };
          if (cmd === "agent_link") {
            const r = a.request;
            qa.agent.push(structuredClone(r));
            const allowed = keys[r?.kind];
            if (
              Object.keys(a).sort().join() !== "generation,request" ||
              a.generation !== user.generation ||
              !allowed ||
              Object.keys(r).some((k) => !allowed.includes(k)) ||
              ("tool" in r && !["claude", "codex"].includes(r.tool))
            )
              qa.errors.push("unexpected agent_link " + JSON.stringify(a));
            if (qa.hold) await new Promise((done) => (qa.release = done));
            if ("tool" in r && r.kind !== "status" && !gate[r.tool])
              throw "AGENT_OFF";
            if (r.kind === "guide") {
              qa.guides.push(r.tool);
              return null;
            }
            if (r.kind === "acknowledge") qa.acknowledged = r.on;
            if (r.kind === "sign_in")
              Object.assign(qa.tools[r.tool], {
                signingIn: true,
                signInFailed: false,
              });
            if (r.kind === "open") {
              if (!qa.acknowledged) throw "AGENT_ACK";
              qa.opened.push(r.tool);
            }
            return reply();
          }
          if (cmd === "agent_chat") {
            // Only the closed question goes out: two ids, the text, and the
            // model and effort picked, from closed lists; Haiku 4.5 takes no
            // effort.
            const models = [
              "claude-opus-5-5",
              "claude-fable-5-2",
              "claude-sonnet-5-5",
              "claude-haiku-5-5",
              "claude-fable-5-1",
              "claude-haiku-4-5",
            ];
            const levels = ["low", "medium", "high", "xhigh", "max"];
            // Company data goes as one word, and only with a company that
            // opens reads to Claude.
            const reads = company && a.input?.data === true;
            if (
              Object.keys(a).sort().join() !== "generation,input,sink" ||
              a.generation !== user.generation ||
              Object.keys(a.input).sort().join() !==
                (reads
                  ? "conversation,data,effort,id,model,text"
                  : "conversation,effort,id,model,text") ||
              !models.includes(a.input.model) ||
              (a.input.model === "claude-haiku-4-5"
                ? a.input.effort !== null
                : !levels.includes(a.input.effort)) ||
              typeof a.sink?.onmessage !== "function"
            )
              qa.errors.push(
                "unexpected agent_chat " + JSON.stringify(a.input),
              );
            qa.chats.push(structuredClone(a.input));
            if (!gate.claude) throw "AGENT_OFF";
            if (!qa.acknowledged) throw "AGENT_ACK";
            if (qa.refuse) throw qa.refuse;
            // The user's Claude reads twice, each shown as it starts and ends.
            if (reads) qa.readGrant = true;
            const read = (id, name, state) => ({ tool: { id, name, state } });
            if (reads)
              for (const event of [
                read("1", "metric_catalog", "running"),
                read("1", "metric_catalog", "completed"),
                read("2", "query_metric", "running"),
              ]) {
                await new Promise((done) => setTimeout(done, 60));
                a.sink.onmessage(event);
              }
            if (reads) a.sink.onmessage(read("2", "query_metric", "completed"));
            const answer = reads ? qa.readAnswer : qa.answer;
            for (const piece of answer) {
              await new Promise((done) => setTimeout(done, 40));
              a.sink.onmessage(piece);
            }
            return reads
              ? {
                  text: answer.join(""),
                  calls: [
                    read("1", "metric_catalog", "completed").tool,
                    read("2", "query_metric", "completed").tool,
                  ],
                }
              : { text: answer.join("") };
          }
          if (cmd === "agent_chat_stop") {
            qa.stops.push(a.id);
            return null;
          }
          // The user's API, as the Rust side answers: the key goes in once
          // and never comes back in a reply.
          if (cmd === "api_providers") {
            const r = a.request;
            const allowed = {
              list: ["kind"],
              save: ["kind", "id", "name", "base", "key", "models"],
              refresh: ["kind", "id"],
              remove: ["kind", "id"],
            }[r?.kind];
            if (
              Object.keys(a).sort().join() !== "generation,request" ||
              a.generation !== user.generation ||
              !allowed ||
              Object.keys(r).some((k) => !allowed.includes(k))
            )
              qa.errors.push("unexpected api_providers " + JSON.stringify(r));
            qa.apiRequests.push(r.kind + (r.key ? ":key" : ""));
            if (r.kind === "save") {
              if (!r.id && !r.key) throw "API_KEY_FORMAT";
              if (r.key === "wrong-key-0000") throw "API_KEY";
              if (!r.base.startsWith("https://")) throw "API_ADDRESS";
              const found = qa.apis.find((p) => p.id === r.id);
              const entry = {
                id: r.id ?? "a1b2c3d4",
                name: r.name,
                base: r.base,
                models: r.models ?? [
                  "gpt-5",
                  "claude-opus-5-5",
                  "gemini-3-pro",
                ],
                checkedAt: Date.now(),
                hasKey: true,
              };
              if (found) Object.assign(found, entry);
              else qa.apis.push(entry);
            }
            if (r.kind === "remove")
              qa.apis = qa.apis.filter((p) => p.id !== r.id);
            return { providers: structuredClone(qa.apis) };
          }
          if (cmd === "api_chat") {
            if (
              Object.keys(a).sort().join() !== "generation,input,sink" ||
              Object.keys(a.input).sort().join() !==
                "history,id,model,provider,question" ||
              !qa.apis.some(
                (p) =>
                  p.id === a.input.provider && p.models.includes(a.input.model),
              )
            )
              qa.errors.push("unexpected api_chat " + JSON.stringify(a.input));
            qa.apiChats.push(structuredClone(a.input));
            for (const piece of ["모노 답변 · ", a.input.model]) {
              await new Promise((done) => setTimeout(done, 40));
              a.sink.onmessage(piece);
            }
            return { text: "모노 답변 · " + a.input.model };
          }
          if (cmd === "api_chat_stop") return null;
          if (cmd === "company_connection")
            return company && a.action === "status"
              ? "https://mcp.example.invalid/mcp"
              : null;
          if (cmd === "company_claude") {
            if (a.forget === true) {
              qa.readGrant = false;
              qa.forgetReads++;
            }
            return company && a.generation === user.generation
              ? {
                  name: "예시 제조",
                  allowed: qa.readGrant,
                  tools: [
                    { name: "metric_catalog", title: "지표 목록" },
                    { name: "query_metric", title: "지표 조회" },
                  ],
                }
              : null;
          }
          if (cmd === "plugin_request") return { links: [] };
          if (cmd === "skill_store")
            return {
              revision: "",
              data: { v: 1, skills: [], drafts: [], plans: [] },
            };
          if (cmd === "today_sync") return { state: "off" };
          if (cmd === "today_store") return { revision: "0", items: [] };
          if (cmd === "plugin:window|is_maximized") return false;
          if (/chat|submit/.test(cmd)) qa.errors.push("chat call " + cmd);
        },
      };
    },
    { gate, company },
  );
  await page.goto("https://workspace.invalid/desktop.html");
  const id = (k) => page.getByTestId(k);
  await id("factor-email").fill("member@example.invalid");
  await id("factor-password").fill("test-password");
  await id("factor-submit").click();
  await expect(id("composer")).toBeVisible();
  return page;
}

function tools(page) {
  const id = (k) => page.getByTestId(k);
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
  const qa = (fn, arg) => page.evaluate(fn, arg);
  const requests = () =>
    qa(() => qa.agent.map((r) => r.kind + (r.tool ? ":" + r.tool : "")));
  // The settings pane scrolls on its own: the narrow window gets a second
  // screen at the end of the page.
  const narrow = async (name) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await shot(name + "-800");
    await page
      .locator("#settings-pane")
      .evaluate((pane) => (pane.scrollTop = pane.scrollHeight));
    await shot(name + "-800-end");
    await page
      .locator("#settings-pane")
      .evaluate((pane) => (pane.scrollTop = 0));
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  return { id, shot, qa, requests, narrow };
}
async function openSettings(page) {
  const { id } = tools(page);
  await id("open-factor-account").click();
  await id("settings-agents").click();
  await expect(page.locator("#section-title")).toHaveText("AI 공급자 계정");
  await expect(id("agent-state-claude")).not.toHaveText("확인 중");
}
// A row's other actions wait in its menu: open it, then press the one.
async function rowAction(page, menu, item) {
  const { id } = tools(page);
  await id(menu).click();
  await id(item).click();
}

try {
  // ── Composer: the model choice, in the build with both programs ──
  let page = await open({ claude: true, codex: true });
  let { id, shot, qa, requests, narrow } = tools(page);
  await id("composer").fill("FACTOR에 보낼 초안");
  await id("chat-source").click();
  // One menu, as Orca has it: a search box, a rail of groups at the left,
  // the group's choices, and under Claude's models how much it thinks.
  await expect(id("chat-source-menu")).toBeVisible();
  await expect(id("chat-source-search")).toBeFocused();
  await expect(id("chat-source-search")).toHaveAttribute(
    "placeholder",
    "모델 · 대화 대상 검색",
  );
  await expect(id("chat-source-group-factor")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(id("chat-source-factor")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(id("chat-source-manage")).toBeVisible();
  await expect(id("chat-source-effort")).toHaveCount(0);
  await shot("01-picker-menu-1280");
  // One frame for every group: switching groups keeps the menu's height.
  const frame = () =>
    id("chat-source-menu").evaluate((menu) =>
      Math.round(menu.getBoundingClientRect().height),
    );
  const factorHeight = await frame();
  await id("chat-source-group-claude").click();
  await expect(id("chat-source-menu")).toContainText("Claude");
  await expect(id("chat-source-menu")).not.toContainText("내 계정");
  await expect(id("chat-source-menu")).toContainText(
    "내 PC의 Claude Code로 답변",
  );
  assert.equal(await frame(), factorHeight);
  // At its full height Claude's models fit without a scroll.
  if (factorHeight === 392)
    assert.ok(
      await page
        .locator("[data-testid=chat-source-menu] .list")
        .evaluate((list) => list.scrollHeight <= list.clientHeight + 1),
      "Claude's list scrolls",
    );
  const listed = await page
    .locator("[data-testid^=chat-source-model-] strong")
    .allTextContents();
  assert.deepEqual(listed, [
    "Opus 5.5",
    "Fable 5.2",
    "Sonnet 5.5",
    "Haiku 5.5",
    "Fable 5.1",
    "Haiku 4.5",
  ]);
  await expect(id("chat-source-model-claude-opus-5-5")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await expect(id("chat-source-agent-claude")).toHaveText(
    "Claude Code 창 열기",
  );
  await expect(id("chat-source-effort")).toContainText("생각 수준");
  await expect(id("chat-source-effort")).toContainText("높음");
  await expect(id("chat-source-effort-high")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(id("chat-source-manage")).toHaveCount(0);
  await shot("01b-picker-claude-1280");
  await id("chat-source-group-codex").click();
  await expect(id("chat-source-agent-codex")).toContainText("Codex");
  assert.equal(await frame(), factorHeight);
  // The search looks through every group at once.
  await id("chat-source-search").fill("sonnet");
  await expect(page.locator("[data-testid^=chat-source-model-]")).toHaveCount(
    1,
  );
  await expect(id("chat-source-model-claude-sonnet-5-5")).toContainText(
    "Claude · 빠른 업무 답변",
  );
  await id("chat-source-search").fill("기업");
  await expect(id("chat-source-menu")).toContainText("검색 결과 없음");
  await id("chat-source-search").fill("");
  await expect(id("chat-source-group-factor")).toBeVisible();
  assert.deepEqual(
    await requests(),
    [],
    "nothing is asked before a program is picked",
  );
  // The terminal way: the Claude Code window, as before.
  await id("chat-source-group-claude").click();
  await id("chat-source-agent-claude").click();
  await expect(id("agent-panel")).toBeVisible();
  await expect(id("composer")).toBeHidden();
  await expect(page.locator(".send-button")).toHaveCount(0);
  await expect(id("agent-panel-state")).toHaveText("사용 가능");
  await expect(id("agent-panel-line")).toHaveText(
    "열린 창에서 FACTOR 지시 확인 후 진행",
  );
  await expect(id("agent-open")).toBeDisabled();
  await expect(id("agent-panel-ack")).toContainText(
    "이 PC의 Claude Code · Codex 로그인은 본인 계정",
  );
  await expect(id("chat-source")).toContainText("Claude Code 창");
  await shot("02-panel-claude-ack-1280");
  await id("agent-panel-ack").locator("input").check();
  await expect(id("agent-open")).toBeEnabled();
  assert.equal(await qa(() => qa.acknowledged), true);
  await id("agent-open").click();
  await expect(id("agent-panel-line")).toHaveText(
    "Claude Code 창 열림 · 열린 창에서 FACTOR 지시 확인 후 진행",
  );
  assert.deepEqual(await qa(() => qa.opened), ["claude"]);
  await shot("03-panel-claude-opened-1280");
  // Back to FACTOR: the draft is where it was, and nothing was sent. The
  // menu opens on the group of what is chosen: Claude's here.
  await id("chat-source").click();
  await expect(id("chat-source-group-claude")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(id("chat-source-agent-claude")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await id("chat-source-group-factor").click();
  await id("chat-source-factor").click();
  await expect(id("composer")).toHaveValue("FACTOR에 보낼 초안");
  await expect(id("agent-panel")).toHaveCount(0);
  await expect(id("chat-source")).toHaveText("FACTOR");
  assert.deepEqual(await qa(() => qa.chats), []);
  console.log(
    "PASS picker: one menu with search, groups, Claude's models and effort, the Claude Code window as a second way in, Codex as before, draft kept",
  );

  // ── Claude in the chat box: the user's send, an answer streamed in ──
  await id("chat-source").click();
  await id("chat-source-group-claude").click();
  await id("chat-source-model-claude-opus-5-5").click();
  await expect(id("agent-panel")).toHaveCount(0);
  await expect(id("composer")).toBeVisible();
  // The button says the model and how much it thinks.
  await expect(id("chat-source")).toHaveText("Opus 5.5 · 높음");
  await expect(id("chat-source")).toHaveAttribute(
    "aria-label",
    "대화 대상: Claude · Opus 5.5 · 높음",
  );
  // The FACTOR draft stays with FACTOR; Claude's box starts empty.
  await expect(id("composer")).toHaveValue("");
  await expect(id("composer")).toHaveAttribute(
    "placeholder",
    "Claude에 질문 · 내 PC의 Claude Code 계정으로 답변",
  );
  assert.deepEqual(await qa(() => qa.chats), [], "picking sends nothing");
  await id("composer").fill("생산 회의 안건을 짧게 정리해 줘");
  await page.locator(".send-button").click();
  await expect(id("turn-source-account")).toHaveText("Claude");
  await expect(page.locator(".turn").last()).toContainText(
    "다음 회의 전까지 할 일과 담당자",
  );
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  const [chat] = await qa(() => qa.chats);
  assert.equal(chat.text, "생산 회의 안건을 짧게 정리해 줘");
  await page.waitForTimeout(400);
  await shot("30-chat-claude-answer-1280");
  await page.setViewportSize({ width: 800, height: 600 });
  await shot("31-chat-claude-answer-800");
  await page.setViewportSize({ width: 1280, height: 800 });
  // The next send goes on in the same FACTOR conversation.
  await id("composer").fill("둘째 항목만 자세히");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  const chats = await qa(() => qa.chats);
  assert.equal(chats.length, 2);
  assert.equal(chats[1].conversation, chats[0].conversation);
  assert.notEqual(chats[1].id, chats[0].id);
  // The model and effort of the next answer: Opus 5.5 at 높음 until the
  // user picks another in the menu.
  assert.deepEqual(
    chats.map((c) => c.model + " " + c.effort),
    ["claude-opus-5-5 high", "claude-opus-5-5 high"],
  );
  await id("chat-source").click();
  await expect(id("chat-source-group-claude")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(id("chat-source-model-claude-opus-5-5")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  // The effort row: a press, then the arrows, as a slider moves.
  await id("chat-source-effort-max").click();
  await expect(id("chat-source-effort")).toContainText("최대");
  await page.keyboard.press("ArrowLeft");
  await expect(id("chat-source-effort-xhigh")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await shot("34-picker-claude-effort-1280");
  await id("chat-source-model-claude-sonnet-5-5").click();
  await expect(id("chat-source")).toHaveText("Sonnet 5.5 · 매우 높음");
  await id("composer").fill("한 줄로 요약");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  const third = (await qa(() => qa.chats))[2];
  assert.equal(third.model + " " + third.effort, "claude-sonnet-5-5 xhigh");
  // Haiku 4.5 takes no effort: the row says so and none is sent.
  await id("chat-source").click();
  await id("chat-source-model-claude-haiku-4-5").click();
  await expect(id("chat-source")).toHaveText("Haiku 4.5");
  await id("chat-source").click();
  await expect(id("chat-source-effort")).toContainText("없음");
  await expect(id("chat-source-effort-low")).toBeDisabled();
  await page.keyboard.press("Escape");
  await id("composer").fill("짧게");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  const fourth = (await qa(() => qa.chats))[3];
  assert.deepEqual([fourth.model, fourth.effort], ["claude-haiku-4-5", null]);
  // A model's usage limit, in Korean, with the way to another model.
  await qa(
    () =>
      (qa.refuse =
        "AGENT_CHAT_CLAUDE:You've hit your Fable limit · resets Dec 22, 3pm (Asia/Seoul). Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue."),
  );
  await id("composer").fill("어제 P91AD 내용 정리");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn").last()).toContainText(
    "Claude Fable 사용 한도 도달 · 12월 22일 오후 3시에 초기화 · 입력창에서 다른 모델 선택 후 다시 질문",
  );
  await page.waitForTimeout(200);
  await shot("33-chat-claude-limit-1280");
  await qa(() => (qa.refuse = ""));
  // Back to Opus 5.5 at 높음 for what follows.
  await id("chat-source").click();
  await id("chat-source-model-claude-opus-5-5").click();
  await id("chat-source").click();
  await id("chat-source-effort-high").click();
  await page.keyboard.press("Escape");
  await expect(id("chat-source")).toHaveText("Opus 5.5 · 높음");
  // Not connected: the turn says so and leads to AI 공급자 계정.
  await qa(() => (qa.refuse = "AGENT_CHAT_SIGNED_OUT"));
  await id("composer").fill("로그인 확인");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn").last()).toContainText(
    "Claude 계정 연결 필요 · AI 공급자 계정에서 계정 연결",
  );
  await expect(id("turn-account-settings")).toHaveText("AI 공급자 계정 열기");
  await page.waitForTimeout(200);
  await shot("32-chat-claude-signed-out-1280");
  await qa(() => (qa.refuse = ""));
  await id("turn-account-settings").click();
  await expect(page.locator("#section-title")).toHaveText("AI 공급자 계정");
  await id("settings-close").click();
  assert.deepEqual(await qa(() => qa.stops), []);
  console.log(
    "PASS chat: Claude answers in the chat box, labelled Claude, one conversation, a refusal leads to settings",
  );

  // Signed out: the program's own sign-in, and the way to the settings page.
  await qa(() =>
    qa.set("claude", "signed_out", {
      install: "npm",
      publisher: "Anthropic, PBC",
    }),
  );
  await id("chat-source").click();
  await id("chat-source-agent-claude").click();
  await expect(id("agent-panel-state")).toHaveText("로그인 필요");
  await expect(id("agent-panel-line")).toHaveText(
    "계정 연결 시 브라우저에 Claude 로그인 화면 열림",
  );
  await expect(id("agent-sign-in")).toHaveText("Claude Code에서 로그인");
  await expect(id("agent-settings")).toHaveText("AI 공급자 계정 열기");
  await expect(id("agent-open")).toHaveCount(0);
  await shot("04-panel-claude-signed-out-1280");
  await id("agent-settings").click();
  await expect(page.locator("#section-title")).toHaveText("AI 공급자 계정");
  await expect(id("agent-state-claude")).toHaveText("로그인 필요");
  await id("settings-close").click();
  await expect(id("agent-panel-state")).toHaveText("로그인 필요");
  await id("agent-sign-in").click();
  await expect(id("agent-panel-state")).toHaveText("로그인 진행 중");
  await expect(id("agent-panel-line")).toHaveText(
    "브라우저 로그인 화면에서 진행 · 완료 시 자동 반영",
  );
  await expect(id("agent-sign-in")).toBeDisabled();
  await shot("05-panel-claude-signing-1280");
  // Coming back from the sign-in window reads the state again.
  await qa(() => {
    qa.set("claude", "ready", qa.ready.claude);
    qa.agent.length = 0;
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(id("agent-panel-state")).toHaveText("사용 가능");
  assert.ok((await requests()).every((r) => r === "status"));
  console.log(
    "PASS sign-in: program's own window, pending state, state read again on return",
  );

  await qa(() => qa.set("claude", "missing"));
  await id("agent-recheck").click();
  await expect(id("agent-panel-state")).toHaveText("설치 필요");
  await expect(id("agent-panel-line")).toHaveText(
    "이 PC에서 Claude Code 찾지 못함 · 설치 후 다시 확인",
  );
  await expect(id("agent-guide")).toBeVisible();
  await shot("06-panel-claude-missing-1280");
  await id("agent-guide").click();
  await expect.poll(() => qa(() => qa.guides)).toEqual(["claude"]);
  await qa(() =>
    qa.set("claude", "untrusted", { install: "npm", reason: "signature" }),
  );
  await id("agent-recheck").click();
  await expect(id("agent-panel-state")).toHaveText("확인 필요");
  await expect(id("agent-panel-line")).toHaveText(
    "게시자 서명 확인 실패 · 실행 중지 · 설치 안내대로 다시 설치",
  );
  await expect(id("agent-open")).toHaveCount(0);
  await expect(id("agent-sign-in")).toHaveCount(0);
  await expect(id("agent-guide")).toBeVisible();
  await shot("07-panel-claude-untrusted-1280");
  // A company certificate is not fixed by reinstalling: no install guide.
  await qa(() =>
    qa.set("claude", "untrusted", { install: "npm", reason: "certificate" }),
  );
  await id("agent-recheck").click();
  await expect(id("agent-panel-line")).toHaveText(
    "회사 인증서 설정으로 서명 확인 불가 · 전산 담당자 확인",
  );
  await expect(id("agent-guide")).toHaveCount(0);
  // A refused open reads as one short line.
  await qa(() => {
    qa.set("claude", "ready", qa.ready.claude);
    qa.acknowledged = true;
  });
  await id("agent-recheck").click();
  await expect(id("agent-open")).toBeEnabled();
  await qa(() => (qa.acknowledged = false));
  await id("agent-open").click();
  await expect(id("agent-error")).toHaveText("본인 계정 확인 후 열기");
  await page.setViewportSize({ width: 800, height: 600 });
  await id("chat-source").click();
  await id("chat-source-group-codex").click();
  await id("chat-source-agent-codex").click();
  await expect(id("agent-panel")).toHaveAttribute("data-tool", "codex");
  await expect(id("agent-panel-state")).toHaveText("사용 가능");
  await shot("08-panel-codex-800");
  await page.setViewportSize({ width: 1280, height: 800 });
  console.log(
    "PASS panel states: install guide, signature refusal, certificate without guide, Codex at 800",
  );

  // ── Settings: AI 공급자 계정, every state at 1280 and 800 ──
  await id("chat-source").click();
  await id("chat-source-group-factor").click();
  await id("chat-source-factor").click();
  await qa(() => {
    qa.tools = structuredClone(qa.ready);
    qa.acknowledged = true;
  });
  await openSettings(page);
  await expect(id("settings-agents")).toHaveText("AI 공급자 계정");
  const rail = await page
    .getByTestId("settings-rail")
    .locator("nav button")
    .evaluateAll((items) => items.map((b) => b.dataset.testid));
  assert.equal(
    rail.indexOf("settings-agents"),
    rail.indexOf("settings-plugins") + 1,
  );
  // 메티스라이브 follows in cloud builds, then 사용량.
  assert.equal(
    rail.indexOf("settings-advice"),
    rail.indexOf("settings-agents") + 1,
  );
  assert.equal(
    rail.indexOf("settings-usage"),
    rail.indexOf("settings-advice") + 1,
  );
  await expect(id("agent-row-factor")).toContainText("FACTOR");
  await expect(id("agent-row-factor")).toContainText("기본");
  // Signed in and acknowledged: connected, with the account and its plan,
  // two lines a row and one button for what comes next.
  const account = "kim@example.invalid · Claude Max 20x · 2.1.346";
  await expect(id("agent-state-claude")).toHaveText("연결됨");
  await expect(id("agent-summary-claude")).toHaveText(account);
  await expect(id("agent-connect-claude")).toHaveCount(0);
  await expect(id("agent-chat-claude")).toHaveText("대화 시작");
  await expect(id("agent-chat-claude")).toHaveAttribute(
    "title",
    "업무 대화로 이동 · 입력창에서 Claude 선택",
  );
  await expect(id("agent-state-codex")).toHaveText("사용 가능");
  await expect(id("agent-summary-codex")).toHaveText("ChatGPT 계정 · 0.177.4");
  // What is in use comes first, what can still be connected after it.
  await expect(id("agent-applied")).toContainText("사용 중인 공급자");
  for (const row of ["agent-row-factor", "agent-row-claude", "agent-row-codex"])
    await expect(id("agent-applied").getByTestId(row)).toBeVisible();
  await expect(id("agent-available")).toContainText("연결할 수 있는 공급자");
  await expect(id("agent-available").getByTestId("api-add-row")).toBeVisible();
  await expect(id("agent-refresh")).toHaveText("새로고침");
  // The rest waits in the row's menu: another account and the withdrawal
  // of the one acknowledgement.
  await id("agent-menu-claude").click();
  await expect(id("agent-switch-claude")).toHaveText("다른 계정으로 로그인");
  await expect(id("agent-ack-withdraw")).toHaveText("연결 해제");
  await expect(id("agent-ack-withdraw")).toHaveAttribute(
    "title",
    "FACTOR에서 이 PC의 Claude Code · Codex 로그인 사용 중지 · 다시 쓰려면 계정 연결",
  );
  await shot("10b-settings-row-menu-1280");
  await page.keyboard.press("Escape");
  await expect(id("agent-switch-claude")).toBeHidden();
  // No detail list, no expander and no account field.
  const accounts = page.locator("[data-testid=agent-accounts]");
  await expect(accounts.locator("dl, input")).toHaveCount(0);
  await expect(
    accounts.locator("[aria-expanded]:not([aria-haspopup])"),
  ).toHaveCount(0);
  await expect(accounts).not.toContainText("npm 전역 설치");
  await expect(accounts).not.toContainText("내 계정");
  await shot("10-settings-connected-1280");
  await narrow("11-settings-connected");

  const states = [
    [
      "12-settings-claude-signed-out",
      () =>
        qa.set("claude", "signed_out", {
          install: "npm",
          folder: "C:\\Users\\Kim\\AppData\\Roaming\\npm",
          publisher: "Anthropic, PBC",
          version: "2.1.346",
        }),
      "로그인 필요",
    ],
    [
      "13-settings-claude-missing",
      () => qa.set("claude", "missing"),
      "설치 필요",
    ],
    [
      "14-settings-signature",
      () => {
        qa.set("claude", "untrusted", {
          install: "npm",
          folder: "C:\\Users\\Kim\\AppData\\Roaming\\npm",
          reason: "signature",
        });
        qa.set("codex", "untrusted", {
          install: "npm",
          tested: "0.177.4",
          folder: "C:\\Users\\Kim\\AppData\\Roaming\\npm",
          reason: "certificate",
        });
      },
      "확인 필요",
    ],
    [
      "16-settings-no-ack",
      () => {
        qa.tools = structuredClone(qa.ready);
        qa.tools.claude.version = "2.1.300";
        qa.tools.claude.outdated = true;
        qa.acknowledged = false;
      },
      "본인 확인 필요",
    ],
  ];
  for (const [name, change, pill] of states) {
    await qa(change);
    await id("agent-refresh").click();
    await expect(id("agent-state-claude")).toHaveText(pill);
    // Not connected: the row waits among what can be connected.
    await expect(
      id("agent-available").getByTestId("agent-row-claude"),
    ).toBeVisible();
    if (name === "14-settings-signature") {
      // Reinstalling fixes a signature, not a company certificate.
      await expect(id("agent-guide-claude")).toBeVisible();
      await expect(id("agent-guide-codex")).toHaveCount(0);
      await expect(id("agent-summary-codex")).toHaveText(
        "회사 인증서 설정으로 서명 확인 불가 · 전산 담당자 확인",
      );
    }
    await shot(name + "-1280");
    await narrow(name);
  }
  // Not acknowledged: nothing to withdraw; an older program says so in
  // its account line.
  await expect(id("agent-menu-claude")).toHaveCount(0);
  await expect(id("agent-ack-withdraw")).toHaveCount(0);
  await expect(id("agent-summary-claude")).toHaveText(
    "kim@example.invalid · Claude Max 20x · 2.1.300 · 업데이트 권장",
  );
  // Signed in on this PC but not yet connected: 계정 연결 opens claude.ai's
  // login page through the program's own sign-in, with no question first.
  const title = "브라우저에 Claude 로그인 화면 열림 · 로그인 완료 시 연결";
  await expect(id("agent-connect-claude")).toHaveText("계정 연결");
  await expect(id("agent-connect-claude")).toHaveAttribute("title", title);
  await qa(() => (qa.agent.length = 0));
  await id("agent-connect-claude").click();
  await expect(id("agent-state-claude")).toHaveText("로그인 진행 중");
  await expect(id("agent-summary-claude")).toHaveText(
    "브라우저 로그인 화면에서 진행 · 완료 시 자동 반영",
  );
  await expect(id("agent-connect-claude")).toBeDisabled();
  assert.deepEqual(
    (await requests()).filter((r) => !r.startsWith("status")),
    ["sign_in:claude"],
  );
  // The window closed before signing in: not connected, and the row says
  // so by itself.
  await qa(() => qa.signedOff("claude", false));
  await expect(id("agent-summary-claude")).toHaveText(
    "로그인 미완료 · 다시 시도",
    { timeout: 8000 },
  );
  await expect(id("agent-state-claude")).toHaveText("본인 확인 필요");
  assert.equal(await qa(() => qa.acknowledged), false);
  await shot("16-settings-sign-in-unfinished-1280");
  // Signed in on claude.ai: connected by itself, no focus needed.
  await id("agent-connect-claude").click();
  await expect(id("agent-state-claude")).toHaveText("로그인 진행 중");
  await qa(() => qa.signedOff("claude", true));
  await expect(id("agent-state-claude")).toHaveText("연결됨", {
    timeout: 8000,
  });
  await expect(id("agent-summary-claude")).toHaveText(account);
  assert.equal(await qa(() => qa.acknowledged), true);
  // Withdrawn: the row asks again.
  await rowAction(page, "agent-menu-claude", "agent-ack-withdraw");
  await expect(id("agent-state-claude")).toHaveText("본인 확인 필요");
  assert.equal(await qa(() => qa.acknowledged), false);

  // Signed out, not connected: 계정 연결 opens the same sign-in.
  await qa(() => {
    qa.set("claude", "signed_out", {
      install: "npm",
      folder: "C:\\Users\\Kim\\AppData\\Roaming\\npm",
      publisher: "Anthropic, PBC",
      version: "2.1.346",
    });
    qa.agent.length = 0;
  });
  await id("agent-refresh").click();
  await expect(id("agent-state-claude")).toHaveText("로그인 필요");
  await expect(id("agent-summary-claude")).toHaveText(
    "계정 연결 시 브라우저에 Claude 로그인 화면 열림",
  );
  await expect(id("agent-connect-claude")).toHaveText("계정 연결");
  await expect(id("agent-connect-claude")).toHaveAttribute("title", title);
  await expect(id("agent-sign-in-codex")).toHaveCount(0);
  await shot("17-settings-connect-1280");
  await narrow("17-settings-connect");
  await id("agent-connect-claude").click();
  await expect(id("agent-state-claude")).toHaveText("로그인 진행 중");
  await shot("18-settings-connect-signing-1280");
  await narrow("18-settings-connect-signing");
  assert.deepEqual(
    (await requests()).filter((r) => !r.startsWith("status")),
    ["sign_in:claude"],
  );
  // The sign-in window closes: the row turns by itself, no focus needed.
  await qa(() => qa.signedOff("claude", true));
  await expect(id("agent-state-claude")).toHaveText("연결됨", {
    timeout: 8000,
  });
  await shot("19-settings-connected-1280");
  // Another account: the same program's sign-in.
  await qa(() => (qa.agent.length = 0));
  await rowAction(page, "agent-menu-claude", "agent-switch-claude");
  await expect(id("agent-state-claude")).toHaveText("로그인 진행 중");
  assert.deepEqual(
    (await requests()).filter((r) => !r.startsWith("status")),
    ["sign_in:claude"],
  );
  await shot("20-settings-other-account-1280");
  await narrow("20-settings-other-account");
  // Codex keeps its own sign-in button.
  await qa(() => {
    qa.set("claude", "ready", qa.ready.claude);
    qa.set("codex", "signed_out", { install: "npm", tested: "0.177.4" });
  });
  await id("agent-refresh").click();
  await expect(id("agent-sign-in-codex")).toHaveText("Codex에서 로그인");
  await expect(
    id("agent-available").getByTestId("agent-row-codex"),
  ).toBeVisible();
  // Claude's model and effort are picked in the composer's menu alone:
  // the settings page keeps no copy of them.
  await expect(id("agent-model")).toHaveCount(0);
  await expect(id("agent-accounts")).not.toContainText("Claude 답변 모델");
  await expect(id("agent-accounts")).not.toContainText("생각 수준");
  // Connected: one press back to the chat, Claude picked in the composer.
  await expect(id("agent-state-claude")).toHaveText("연결됨");
  await shot("21-settings-connected-next-1280");
  await narrow("21-settings-connected-next");
  await id("agent-chat-claude").click();
  await expect(id("composer")).toBeVisible();
  await expect(id("composer")).toBeFocused();
  // Picked in the composer's menu, the pick is kept for the next start.
  await id("chat-source").click();
  await id("chat-source-model-claude-sonnet-5-5").click();
  await id("chat-source").click();
  await id("chat-source-effort-medium").click();
  await page.keyboard.press("Escape");
  await expect(id("chat-source")).toHaveText("Sonnet 5.5 · 중간");
  assert.deepEqual(
    await page.evaluate(() => [
      localStorage.getItem("factor.claude-model"),
      localStorage.getItem("factor.claude-effort"),
    ]),
    ["claude-sonnet-5-5", "medium"],
  );
  await id("chat-source").click();
  await id("chat-source-model-claude-opus-5-5").click();
  await id("chat-source").click();
  await id("chat-source-effort-high").click();
  await page.keyboard.press("Escape");
  await openSettings(page);
  console.log(
    "PASS settings: in use above what can be connected, connect opens claude.ai's sign-in, an unfinished sign-in is told, connected after signing in with the account shown, 대화 시작, another account and withdrawal in the row menu, the model picked in the composer alone, Codex as before",
  );

  // ── API 공급자: MonoGPT's key, checked, then a model in the composer ──
  await expect(id("api-add-row")).toContainText("API 공급자 추가");
  await expect(id("api-add-row")).toContainText("MonoGPT(MonoRouter)");
  await id("api-add").click();
  await expect(id("api-name")).toHaveValue("MonoGPT");
  await expect(id("api-base")).toHaveValue(
    "https://monogpt.kr/api/monorouter/v1",
  );
  await expect(id("api-key")).toBeFocused();
  await expect(id("api-key")).toHaveAttribute("type", "password");
  // A key the API refuses: nothing kept, the field emptied, the line said.
  await id("api-key").fill("wrong-key-0000");
  await id("api-save").click();
  await expect(id("api-error")).toHaveText(
    "API 키 확인 필요 · AI 공급자 계정에서 키 다시 등록",
  );
  await expect(id("api-key")).toHaveValue("");
  await expect(page.locator("[data-testid^=api-row-]")).toHaveCount(0);
  await id("api-key").fill("mono-test-key-1234");
  await shot("23-settings-api-form-1280");
  await id("api-save").click();
  // Saved: it joins what is in use.
  await expect(
    id("agent-applied").getByTestId("api-row-a1b2c3d4"),
  ).toContainText("MonoGPT");
  await expect(id("api-row-a1b2c3d4")).toContainText("연결됨");
  await expect(id("api-summary-a1b2c3d4")).toHaveText(
    "모델 3개 · https://monogpt.kr/api/monorouter/v1",
  );
  await expect(id("api-form")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("mono-test-key");
  assert.deepEqual(await qa(() => qa.apiRequests.filter((r) => r !== "list")), [
    "save:key",
    "save:key",
  ]);
  await shot("24-settings-api-connected-1280");
  await narrow("24-settings-api-connected");
  // Its actions wait in its menu; removing asks once more in the row.
  await id("api-menu-a1b2c3d4").click();
  await expect(id("api-edit-a1b2c3d4")).toHaveText("키 바꾸기");
  await expect(id("api-refresh-a1b2c3d4")).toHaveText("모델 다시 읽기");
  await id("api-remove-a1b2c3d4").click();
  await expect(id("api-confirm-a1b2c3d4")).toContainText(
    "MonoGPT 삭제 · 이 PC에 보관한 주소 · 키 · 모델 목록도 삭제",
  );
  await expect(id("api-remove-cancel-a1b2c3d4")).toBeFocused();
  await shot("24b-settings-api-remove-1280");
  await page.keyboard.press("Escape");
  await expect(id("api-confirm-a1b2c3d4")).toHaveCount(0);
  assert.deepEqual(
    await qa(() => qa.apiRequests.filter((r) => r.startsWith("remove"))),
    [],
  );
  await id("settings-close").click();

  // The composer's menu: the API's own group, its models, its answer.
  await id("chat-source").click();
  await expect(id("chat-source-group-api-a1b2c3d4")).toBeVisible();
  await id("chat-source-group-api-a1b2c3d4").click();
  await expect(id("chat-source-menu")).toContainText("MonoGPT (API)");
  await expect(id("chat-source-menu")).toContainText(
    "내 API 키로 답변 · 이 대화창에서 사용",
  );
  await expect(id("chat-source-effort")).toHaveCount(0);
  await shot("35-picker-api-1280");
  await id("chat-source-api-a1b2c3d4-gpt-5").click();
  await expect(id("chat-source")).toHaveText("gpt-5");
  await expect(id("chat-source")).toHaveAttribute(
    "aria-label",
    "대화 대상: MonoGPT (API) · gpt-5",
  );
  await expect(id("composer")).toHaveAttribute(
    "placeholder",
    "MonoGPT에 질문 · 내 API 키로 답변",
  );
  await id("composer").fill("모노 질문");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  await expect(
    page.locator("[data-testid=turn-source-account]").last(),
  ).toHaveText("MonoGPT · gpt-5");
  await expect(page.locator(".turn").last()).toContainText("모노 답변 · gpt-5");
  await page.waitForTimeout(300);
  await shot("36-chat-api-answer-1280");
  assert.deepEqual(await qa(() => qa.apiChats), [
    {
      id: await qa(() => qa.apiChats[0].id),
      provider: "a1b2c3d4",
      model: "gpt-5",
      question: "모노 질문",
      history: [],
    },
  ]);
  // The next question goes on with the first.
  await id("composer").fill("이어서");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  assert.deepEqual(await qa(() => qa.apiChats[1].history), [
    { question: "모노 질문", answer: "모노 답변 · gpt-5" },
  ]);
  // Back to Claude Code: a Claude model in the menu.
  await id("chat-source").click();
  await id("chat-source-group-claude").click();
  await id("chat-source-model-claude-opus-5-5").click();
  await expect(id("chat-source")).toHaveText("Opus 5.5 · 높음");
  await expect(id("composer")).toHaveAttribute(
    "placeholder",
    "Claude에 질문 · 내 PC의 Claude Code 계정으로 답변",
  );
  console.log(
    "PASS API 공급자: MonoGPT key checked and kept out of the screen, its models in the composer, its answer labelled, the conversation goes on, back to Claude",
  );
  assert.deepEqual(await qa(() => qa.errors), []);
  await page.close();

  // ── Company data: Claude answers and reads the connected company ──
  page = await open({ claude: true, codex: false }, true);
  ({ id, shot, qa } = tools(page));
  await qa(() => (qa.acknowledged = true));
  await id("chat-source").click();
  await id("chat-source-group-claude").click();
  await id("chat-source-model-claude-opus-5-5").click();
  await id("chat-source").click();
  // Under Claude's models: the switch, on, naming the company.
  await expect(id("chat-source-reads")).toBeVisible();
  await expect(id("chat-source-reads-toggle")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(id("chat-source-reads")).toContainText("회사 데이터 조회");
  await expect(id("chat-source-reads")).toContainText(
    "예시 제조 · 첫 조회 때 한 번 허용",
  );
  await shot("40-picker-claude-company-data-1280");
  await page.keyboard.press("Escape");
  await id("composer").fill("어제 가공 라인 불량률 상위 3개");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  await expect(page.locator(".turn").last()).toContainText(
    "공구 교체 주기 확인 필요",
  );
  await expect(id("tool-activity").last()).toContainText(
    "도구 호출 · 완료 2건",
  );
  // The hint shows the native permission state and where results go.
  await expect(page.locator(".composer-hint")).toContainText(
    "예시 제조 · 읽기 허용 중 · 조회 결과는 Claude에 전달",
  );
  const [withData] = await qa(() => qa.chats);
  assert.equal(withData.data, true);
  await id("tool-activity").last().locator("summary").click();
  await expect(id("tool-activity").last()).toContainText("지표 조회");
  await expect(id("tool-activity").last()).toContainText("승인된 MCP");
  await page.waitForTimeout(300);
  await shot("41-chat-claude-company-data-1280");
  await page.setViewportSize({ width: 800, height: 600 });
  await shot("42-chat-claude-company-data-800");
  await page.setViewportSize({ width: 1280, height: 800 });
  await id("composer").fill("이어서 오늘도 확인");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  await expect(id("tool-activity").last()).toContainText(
    "도구 호출 · 완료 2건",
  );
  assert.equal((await qa(() => qa.chats))[1].data, true);
  await shot("43-chat-claude-read-again");
  // Turned off: the next answer goes without it, and the choice is kept.
  await id("chat-source").click();
  await expect(id("chat-source-reads")).toContainText(
    "예시 제조 · 연결 중 허용됨",
  );
  await id("chat-source-reads-toggle").click();
  await expect(id("chat-source-reads-toggle")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await page.keyboard.press("Escape");
  await id("composer").fill("회의 안건 정리");
  await page.locator(".send-button").click();
  await expect(page.locator(".turn .phase").last()).toHaveText("완료");
  const later = (await qa(() => qa.chats))[2];
  assert.ok(!("data" in later));
  assert.equal(await qa(() => qa.forgetReads), 1);
  assert.equal(await qa(() => qa.readGrant), false);
  await id("chat-source").click();
  await expect(id("chat-source-reads")).toContainText(
    "예시 제조 · 첫 조회 때 한 번 허용",
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("factor.claude-reads")),
    "off",
  );
  await page.evaluate(() => localStorage.removeItem("factor.claude-reads"));
  assert.deepEqual(await qa(() => qa.errors), []);
  await page.close();
  console.log(
    "PASS Claude company data: first approval, two reads on both questions, switch off revokes native grant and sends none",
  );

  // ── The standard build: Codex is off and not offered ──
  page = await open({ claude: true, codex: false });
  ({ id, shot, qa, requests, narrow } = tools(page));
  await id("chat-source").click();
  await expect(id("chat-source-group-claude")).toBeVisible();
  await expect(id("chat-source-group-codex")).toHaveCount(0);
  await id("chat-source-group-claude").click();
  await expect(id("chat-source-model-claude-opus-5-5")).toBeVisible();
  await expect(id("chat-source-agent-claude")).toBeVisible();
  await expect(id("chat-source-agent-codex")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await qa(() => (qa.acknowledged = true));
  await openSettings(page);
  // A program this build leaves off is not listed.
  await expect(id("agent-row-codex")).toHaveCount(0);
  // The withdrawal names Claude Code alone.
  await id("agent-menu-claude").click();
  await expect(id("agent-ack-withdraw")).toHaveAttribute(
    "title",
    "FACTOR에서 이 PC의 Claude Code 로그인 사용 중지 · 다시 쓰려면 계정 연결",
  );
  await page.keyboard.press("Escape");
  await shot("15-settings-codex-off-1280");
  await narrow("15-settings-codex-off");
  await id("settings-close").click();
  await qa(() => (qa.acknowledged = false));
  await id("chat-source").click();
  await id("chat-source-group-claude").click();
  await id("chat-source-agent-claude").click();
  await expect(id("agent-panel-ack")).toHaveText(
    "이 PC의 Claude Code 로그인은 본인 계정",
  );
  assert.deepEqual(await qa(() => qa.errors), []);
  await page.close();
  console.log(
    "PASS standard build: Codex not offered, the acknowledgement names Claude Code alone",
  );

  // ── A build without either program shows neither ──
  page = await open({ claude: false, codex: false });
  ({ id, qa, requests } = tools(page));
  await id("chat-source").click();
  // FACTOR's own sources only: no search box and no rail.
  await expect(id("chat-source-factor")).toBeVisible();
  await expect(id("chat-source-search")).toHaveCount(0);
  await expect(page.locator("[data-testid^=chat-source-group-]")).toHaveCount(
    0,
  );
  await expect(page.locator("[data-testid^=chat-source-model-]")).toHaveCount(
    0,
  );
  await expect(id("chat-source-agent-claude")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await id("open-factor-account").click();
  await expect(id("settings-agents")).toHaveCount(0);
  assert.deepEqual(await requests(), []);
  assert.deepEqual(await qa(() => qa.errors), []);
  await page.close();
  assert.deepEqual(problems, []);
  console.log(
    "PASS customer build: no picker entry, no settings page, no IPC, zero external requests",
  );
} catch (error) {
  console.error(problems);
  throw error;
} finally {
  await browser.close();
}

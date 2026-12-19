// 설정 › MCP 및 플러그인 in Playwright: the rows of what is in use and of
// what can still be connected, mounted alone with the app's styles. The
// component is given each state as props, as App gives it; no Tauri call,
// account or request leaves the browser. Screens are written to
// .cache/research/mcp-connections.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const out = resolve(".cache/research/mcp-connections");
const harness = resolve(out, "harness");
const root = resolve(out, "shell");
mkdirSync(harness, { recursive: true });
const src = resolve("src").replaceAll(sep, "/");
writeFileSync(
  resolve(harness, "index.html"),
  `<!doctype html><html lang="ko"><head><meta charset="utf-8" /></head>
<body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>`,
);
// The page: the settings pane's width, the component and its events.
writeFileSync(
  resolve(harness, "main.ts"),
  `import { createApp, h, reactive } from "vue";
import "${src}/style.css";
import "${src}/desktop.css";
import McpConnections from "${src}/McpConnections.vue";
const state = reactive(window.initial);
const events: unknown[][] = [];
Object.assign(window, { state, events });
const on = (name: string) => (...args: unknown[]) => events.push([name, ...args]);
createApp({
  render: () =>
    h("main", { style: "max-width:920px;margin:24px auto;padding:0 24px" }, [
      h(McpConnections, {
        ...state,
        onRegister: on("register"),
        onDisableReads: on("disableReads"),
        onCancel: on("cancel"),
        onDisconnect: on("disconnect"),
        onChat: on("chat"),
        onGateway: on("gateway"),
        onReport: on("report"),
        onReload: on("reload"),
        onExample: on("example"),
      }),
    ]),
}).mount("#app");
`,
);
await build({
  root: harness,
  configFile: false,
  envFile: false,
  plugins: [vue()],
  logLevel: "error",
  cacheDir: resolve(out, "vite"),
  build: { emptyOutDir: true, outDir: root },
});
const browser = await chromium.launch({
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
  headless: true,
});
const problems = [];
const ctx = await browser.newContext({
  locale: "ko-KR",
  viewport: { width: 1000, height: 760 },
  serviceWorkers: "block",
});
await ctx.route("**/*", async (r) => {
  const url = new URL(r.request().url());
  const file = resolve(root, "." + decodeURIComponent(url.pathname));
  if (url.origin !== "https://mcp.invalid" || !file.startsWith(root + sep)) {
    problems.push("unexpected request to " + url.origin);
    return r.abort();
  }
  if (!existsSync(file)) return r.fulfill({ status: 404 });
  return r.fulfill({ path: file });
});

const companies = [
  {
    id: "https://company.invalid/mcp",
    name: "예시 제조",
    url: "https://company.invalid/mcp",
  },
  {
    id: "https://report.invalid/report/mcp",
    name: "서한 리포트",
    url: "https://report.invalid/report/mcp",
    factorLogin: true,
    clientId: "example-client",
    expiresAt: Math.floor(Date.now() / 1000) + 600,
    sharesReads: true,
    readScope: ["read_items"],
  },
];
const base = {
  companies,
  account: {
    email: "review@example.invalid",
    generation: 1,
    provider: "email",
  },
  claudeEnabled: true,
  readsOn: true,
  connected: undefined,
  companyBusy: false,
  companyError: "",
  gateway: undefined,
  report: undefined,
  common: { shared: false, noKey: false, status: "valid" },
  reloading: false,
  locked: false,
};
async function open(initial, size) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  if (size) await page.setViewportSize(size);
  page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text().slice(0, 180));
  });
  await page.addInitScript((value) => {
    window.initial = value;
  }, initial);
  await page.goto("https://mcp.invalid/index.html");
  return page;
}
const set = (page, patch) =>
  page.evaluate((value) => Object.assign(window.state, value), patch);
const events = (page) => page.evaluate(() => window.events);
const shot = (page, name) =>
  page.screenshot({ path: resolve(out, name + ".png"), fullPage: true });
const focused = (page) =>
  page.evaluate(() => document.activeElement?.getAttribute("data-testid"));

// Cloud: tools in use; two companies, one by token and one by the FACTOR
// account; the token never stays when another company's field opens.
{
  const page = await open(base);
  const id = (k) => page.getByTestId(k);
  const company = (name) => id("company-row").filter({ hasText: name });
  await expect(id("mcp-applied")).toContainText("사용 중인 MCP · 도구");
  await expect(id("mcp-applied").getByTestId("tool-row-task")).toContainText(
    "기본 제공",
  );
  await expect(id("mcp-available").getByTestId("company-row")).toHaveCount(2);
  await expect(id("company-policy-help")).toHaveCount(0);
  await expect(company("서한 리포트")).toContainText("별도 비밀번호 없음");
  await expect(
    company("서한 리포트").getByTestId("company-register"),
  ).toHaveText("FACTOR 계정으로 연결");
  await company("예시 제조").getByTestId("company-connect").click();
  assert.equal(await focused(page), "company-token");
  await id("company-token").fill("typed-for-one-company");
  await shot(page, "01-token");
  await page.keyboard.press("Escape");
  await expect(id("company-token")).toHaveCount(0);
  assert.equal(await focused(page), "company-connect");
  await company("예시 제조").getByTestId("company-connect").click();
  await expect(id("company-token")).toHaveValue("");
  await id("company-sheet").getByTestId("company-register").click();
  await expect(id("company-sheet")).toContainText("토큰 입력 필요");
  await id("company-token").fill("  token-for-test  ");
  await id("company-sheet").getByTestId("company-register").click();
  await expect(id("company-token")).toHaveValue("");
  assert.deepEqual(await events(page), [
    ["register", companies[0].id, "token-for-test"],
  ]);
  await set(page, { companyBusy: true });
  await expect(company("예시 제조")).toContainText("연결 확인 중");
  await expect(
    company("서한 리포트").getByTestId("company-register"),
  ).toBeDisabled();
  await expect(id("reload-policy")).toBeDisabled();
  await shot(page, "02-checking");
  await set(page, {
    companyBusy: false,
    companyError:
      "기업 MCP를 연결하지 못했습니다. 토큰과 데이터 조회 권한을 확인하세요.",
  });
  await expect(company("예시 제조").getByRole("alert")).toContainText(
    "연결하지 못했습니다",
  );
  assert.equal(await focused(page), "company-token");
  await set(page, {
    companyError: "",
    connected: companies[0],
    lastRead: "none",
  });
  await expect(id("mcp-applied").getByTestId("company-row")).toContainText(
    "예시 제조",
  );
  await expect(id("company-last-read")).toHaveText("첫 조회 전");
  await expect(id("company-claude-state")).toContainText("직접 조회만 가능");
  await expect(id("company-token")).toHaveCount(0);
  await expect(
    company("서한 리포트").getByTestId("company-register"),
  ).toBeDisabled();
  await expect(company("서한 리포트")).toContainText(
    "한 번에 한 회사 · 연결 중인 회사를 해제한 뒤 연결",
  );
  await shot(page, "03-connected");
  await id("company-chat").click();
  await id("company-menu").click();
  await id("company-disconnect").click();
  await expect(id("company-confirm")).toContainText(
    "예시 제조 연결 해제 · 이 창의 회사 대화 · 초안 · 토큰도 삭제",
  );
  assert.equal(await focused(page), "company-keep");
  await shot(page, "04-disconnect-ask");
  await page.keyboard.press("Escape");
  await expect(id("company-confirm")).toHaveCount(0);
  assert.equal(await focused(page), "company-menu");
  await id("company-menu").click();
  await id("company-disconnect").click();
  await id("company-confirm-disconnect").click();
  await set(page, { companyBusy: true });
  await expect(id("company-connected")).toHaveText("해제 중");
  await set(page, { companyBusy: false, connected: undefined });
  await expect(id("company-confirm")).toHaveCount(0);
  await expect(id("mcp-available").getByTestId("company-row")).toHaveCount(2);
  assert.equal(await focused(page), "company-connect");
  assert.deepEqual((await events(page)).slice(1), [["chat"], ["disconnect"]]);
  await company("서한 리포트").getByTestId("company-register").click();
  await expect(id("company-auth")).toBeVisible();
  await expect(id("company-auth-account")).toHaveText(base.account.email);
  assert.deepEqual((await events(page)).at(-1), ["disconnect"]);
  await id("company-auth-confirm").click();
  assert.deepEqual((await events(page)).at(-1), ["register", companies[1].id]);
  await set(page, { companyBusy: true });
  await expect(id("company-employee-guide")).toContainText("FACTOR 로그인");
  assert.equal(await focused(page), "company-cancel");
  await expect(id("example-rate")).toBeDisabled();
  await set(page, { companyBusy: false });
  await id("example-rate").click();
  await id("reload-policy").click();
  assert.deepEqual((await events(page)).slice(-2), [
    ["example", "rate"],
    ["reload"],
  ]);
  const data = {
    name: companies[1].name,
    tools: [{ name: "read_items", title: "승인된 자료" }],
    allowed: false,
  };
  await set(page, { connected: companies[1], claudeData: data });
  await expect(id("company-claude-state")).toContainText(
    "첫 조회 때 한 번 허용",
  );
  await set(page, { claudeData: { ...data, allowed: true } });
  await expect(id("company-claude-state")).toContainText("연결 중 허용됨");
  await expect(id("company-account")).toHaveText(base.account.email);
  await shot(page, "05-claude-allowed");
  await id("company-menu").click();
  await id("company-disable-reads").click();
  assert.deepEqual((await events(page)).at(-1), ["disableReads"]);
  await set(page, { readsOn: false, claudeData: data });
  await expect(id("company-claude-state")).toContainText("조회 꺼짐");
  await expect(id("company-connected")).toHaveText("연결됨");
  console.log(
    "PASS direct-only, first-use, authorized and revoked Claude reads, company stays connected",
  );
  console.log(
    "PASS company rows by token and by account, token wiped, focus kept",
  );
  await page.close();
}

// Cloud with nothing approved: the policy's state in the list of what can
// be connected, by status.
{
  const page = await open({ ...base, companies: [] });
  const id = (k) => page.getByTestId(k);
  for (const [status, state, about] of [
    ["valid", "승인 없음", "승인된 기업 MCP 없음 · 승인 후 정책 새로고침"],
    ["expired", "승인 만료", "기업 MCP 승인 기간 종료"],
    ["accountUnavailable", "확인 실패", "계정의 승인 설정을 불러오지 못함"],
    ["accountExpired", "로그인 확인 필요", "FACTOR 로그인 상태 확인 필요"],
    ["accountInvalid", "검증 실패", "기업 MCP 승인 서명 검증 실패"],
  ]) {
    await set(page, { common: { shared: true, noKey: false, status } });
    await expect(id("company-policy-help")).toContainText(state);
    await expect(id("company-policy-help")).toContainText(about);
  }
  await expect(id("tool-row-task")).toContainText("리포트 웹과 동기화");
  await set(page, { reloading: true });
  await expect(id("company-policy-help")).toContainText("확인 중");
  await set(page, {
    reloading: false,
    common: { shared: false, noKey: true, status: "missing" },
  });
  await expect(id("company-policy-help")).toContainText(
    "기업 연결용 설치본 필요",
  );
  await expect(id("reload-policy")).toHaveCount(0);
  await shot(page, "05-no-policy");
  console.log("PASS policy states");
  await page.close();
}

// The gateway: browser sign-in, waiting, connected, asked and dropped; the
// Seohan track's report row beside it, with no tools and no policy.
{
  const page = await open({
    ...base,
    companies: [],
    common: undefined,
    gateway: { connected: false, busy: false, error: "" },
    report: { connected: false },
  });
  const id = (k) => page.getByTestId(k);
  await expect(id("mcp-applied")).toContainText("사용 중인 MCP");
  await expect(id("mcp-applied-empty")).toHaveText("연결된 MCP 없음");
  await expect(id("reload-policy")).toHaveCount(0);
  await expect(page.getByText("관리자가 승인한 MCP만 연결")).toHaveCount(0);
  await id("register-gateway").click();
  await set(page, { gateway: { connected: false, busy: true, error: "" } });
  await expect(id("connector-gateway")).toContainText("인증 대기");
  assert.equal(await focused(page), "cancel-gateway");
  await expect(id("register-report")).toBeDisabled();
  await shot(page, "06-gateway-waiting");
  await id("cancel-gateway").click();
  await set(page, {
    gateway: { connected: false, busy: false, error: "등록을 취소했습니다." },
  });
  await expect(id("connector-gateway").getByRole("alert")).toHaveText(
    "등록을 취소했습니다.",
  );
  assert.equal(await focused(page), "register-gateway");
  await set(page, {
    gateway: { connected: true, busy: false, error: "" },
    report: { connected: true },
  });
  await expect(
    id("mcp-applied").getByTestId("connected-gateway"),
  ).toBeVisible();
  await expect(id("mcp-applied").getByTestId("connected-report")).toBeVisible();
  await expect(id("mcp-available")).toHaveCount(0);
  await shot(page, "07-seohan-connected");
  await id("gateway-chat").click();
  await id("gateway-menu").click();
  await id("disconnect-gateway").click();
  await expect(page.getByRole("group")).toContainText(
    "다시 쓰려면 브라우저 인증 필요",
  );
  await id("disconnect-gateway-confirm").click();
  // A second press while the answer settles does nothing.
  await id("disconnect-gateway-confirm").click({ force: true });
  await id("report-menu").click();
  await id("disconnect-report").click();
  assert.deepEqual(await events(page), [
    ["gateway", "register"],
    ["gateway", "cancel"],
    ["gateway", "chat"],
    ["gateway", "disconnect"],
    ["report", "disconnect"],
  ]);
  console.log("PASS gateway and report rows, one disconnect per answer");
  await page.close();
}

// A narrow window: each row's button goes under its name.
{
  const page = await open(
    { ...base, connected: companies[0], lastRead: "failed" },
    { width: 430, height: 760 },
  );
  const id = (k) => page.getByTestId(k);
  await expect(id("company-last-read")).toHaveText("최근 조회 실패");
  const row = await id("mcp-applied").getByTestId("company-row").boundingBox();
  const chat = await id("company-chat").boundingBox();
  assert.ok(chat.y > row.y + 50, "the button sits under the name");
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= 430, "no sideways scroll: " + width);
  await shot(page, "08-narrow");
  console.log("PASS narrow rows");
  await page.close();
}

await browser.close();
assert.deepEqual(problems, []);
console.log("PASS no page errors or outside requests");

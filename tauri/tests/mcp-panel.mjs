// Isolated browser fixture: no Tauri app, saved profile, or remote MCP service is used.
import { build } from "esbuild";
import { parse, compileScript } from "@vue/compiler-sfc";
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const fixtureApi = `
export const local = {name:'생산 계산기',server:{type:'builtin'}};
export const checkSeohanGateway = () => { throw Error('unexpected gateway check'); };
export const destination = s => s.type === 'builtin' ? '이 PC에서만 실행' : s.url;
export async function request(server,call,token,id) {
 window.lastRequest = {server,call,token,id};
 if (!call && window.failList) throw window.failList;
 if (!call) return {tools:[{name:'production_rate',inputSchema:{type:'object',properties:{target:{type:'integer',minimum:1},actual:{type:'integer',minimum:0}},required:['target','actual'],additionalProperties:false}}]};
 if (window.holdRequest) return new Promise((resolve,reject)=>{window.rejectRequest=reject});
 return {content:[{type:'text',text:'요약 <img src=x onerror=alert(1)>'},{type:'image',data:'not-an-image',mimeType:'image/png'}],structuredContent:{rate:75,remaining:25}};
}
export async function cancelRequest(id) {window.cancelledId=id;window.rejectRequest?.('MCP_OUTCOME_UNKNOWN: 서버 기록을 확인하세요.');return true;}
`;
const bundle = await build({
  stdin: {
    contents: `import {createApp,h,ref} from 'vue'; import Panel from './src/McpPanel.vue';
    const epoch=ref(0);window.changeUser=()=>epoch.value++; window.busyEvents=[];
    const online=ref(false);window.signIn=()=>online.value=true;window.signOut=()=>{online.value=false;epoch.value++};
    const profile=ref({track:'seohan',identifier:'mcp-test',approved:[],policyStatus:'validEmpty',api:'https://report.invalid'});
    window.setPolicy=(status,expires)=>profile.value={...profile.value,policyStatus:status,policyExpiresAt:expires,approved:[{name:"사내 통계",server:{type:"http",url:"https://stats.invalid/mcp"}}]};
    createApp({render:()=>h(Panel,{profile:profile.value,authenticated:online.value,generation:online.value?epoch.value+1:0,sessionEpoch:epoch.value,onBusy:v=>window.busyEvents.push(v)})}).mount('#app')`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  loader: { ".svg": "dataurl", ".png": "dataurl", ".css": "empty" },
  define: {
    __VUE_OPTIONS_API__: "true",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
  plugins: [
    {
      name: "mcp-fixture",
      setup(b) {
        b.onResolve({ filter: /^\.\/api$/ }, () => ({
          path: "api",
          namespace: "fixture",
        }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: fixtureApi,
          loader: "js",
        }));
        b.onLoad(
          {
            filter:
              /(?:McpPanel|McpCatalog|CopyText|AccountConnect|PluginDialog|ServerEditor)\.vue$/,
          },
          (args) => ({
            contents: compileScript(
              parse(readFileSync(args.path, "utf8")).descriptor,
              { id: "mcp-test", inlineTemplate: true },
            ).content,
            loader: "ts",
            resolveDir: path.dirname(args.path),
          }),
        );
      },
    },
  ],
});
const browser = await chromium.launch({
  headless: true,
  ...(process.env.MCP_TEST_BROWSER_CHANNEL
    ? { channel: process.env.MCP_TEST_BROWSER_CHANNEL }
    : {}),
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: '<div id="app"></div>' }),
  );
  await page.goto("https://mcp.test");
  await page.addStyleTag({
    content: readFileSync("src/plugin-dialog.css", "utf8"),
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const row = page.locator('[data-service="figma"] .service-row');
  const catalogRows = page.locator(".service[data-service]");
  const catalogTotal = page.getByTestId("browse-catalog").locator("span");
  const total = async (count) => {
    await page.waitForFunction(
      (n) =>
        document.querySelector('[data-testid="browse-catalog"] span')
          ?.textContent === String(n),
      count,
    );
    assert.equal(await catalogRows.count(), count);
    assert.equal(await catalogTotal.innerText(), String(count));
  };
  await page.getByRole("button", { name: "서한 리포트 연결 위치로 이동" }).waitFor();
  await total(0);
  assert.equal(await page.getByLabel("기본 MCP 검색").count(), 0);
  await page.evaluate(() =>
    window.setPolicy("invalidSignature", Math.floor(Date.now() / 1000) + 10),
  );
  await total(0);
  await page.evaluate(() =>
    window.setPolicy("valid", Math.floor(Date.now() / 1000) + 2),
  );
  await total(1);
  await page.getByText("사내 통계", { exact: true }).first().waitFor();
  await total(0);
  assert.equal(await page.locator(".server-list button").count(), 1);
  await page.evaluate(() =>
    window.setPolicy("expired", Math.floor(Date.now() / 1000) - 30),
  );
  await total(0);
  await page.evaluate(() => {
    window.pluginRequests = [];
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, { request, generation }) => {
        if (cmd !== "plugin_request" || generation !== 1) throw "changed";
        window.pluginRequests.push(request.action);
        if (request.action === "start" && window.delayStart)
          return new Promise(
            (resolve) =>
              (window.releaseStart = () => resolve({ flow: "y".repeat(43) })),
          );
        if (request.action === "poll" && window.delayPoll)
          return new Promise(
            (resolve) =>
              (window.releasePoll = () =>
                resolve({ state: "review", account: "late@example.invalid" })),
          );
        if (request.action === "poll" && window.pollError)
          return { error: window.pollError };
        if (
          request.action === "finish" &&
          window.deferFinish &&
          request.proof === "012345"
        )
          return new Promise(
            (resolve) =>
              (window.completeFinish = () =>
                resolve({
                  state: "connected",
                  account: "account@example.invalid",
                })),
          );
        if (request.action === "list") {
          if (window.blockedService === "permission")
            return { error: "permission" };
          if (window.blockedService === "disabled")
            return {
              links: [
                { service: "figma", state: "ready" },
                { service: "drive", state: "ready" },
              ],
            };
          switch (window.pluginRequests.length) {
            case 1:
              return new Promise(
                (resolve) =>
                  (window.releaseList = () =>
                    resolve({ error: "unavailable" })),
              );
            case 2:
              return { links: [] };
            default:
              return {
                links: [
                  { service: "figma", state: "ready" },
                  { service: "drive", state: "disabled" },
                  { service: "fake", state: "ready" },
                ],
              };
          }
        }
        if (request.action === "open_login")
          return window.blockedService === "browser"
            ? { error: "browser" }
            : { state: "opened" };
        if (
          request.action === "start" &&
          window.blockedService &&
          window.blockedService !== "browser"
        )
          return { error: window.blockedService };
        if (request.action === "start") return { flow: "x".repeat(43) };
        if (request.action === "poll")
          return { state: "review", account: "account@example.invalid" };
        if (request.action === "finish")
          return request.proof === "012345"
            ? { state: "connected", account: "account@example.invalid" }
            : { error: "proof" };
        if (request.action === "cancel") return { state: "cancelled" };
        if (request.action === "disconnect") return { state: "ready" };
        return { error: "denied" };
      },
    };
    window.signIn();
  });
  await page
    .getByText("연결 가능한 플러그인을 확인하고 있습니다.", { exact: true })
    .waitFor();
  await total(0);
  await page.evaluate(() => window.releaseList());
  await page.getByText(/FACTOR 서버에 연결할 수 없습니다/).waitFor();
  await total(0);
  await page.getByRole("button", { name: "다시 확인" }).click();
  await page.getByText(/현재 계정이나 회사 정책/).waitFor();
  await total(0);
  await page.getByRole("button", { name: "다시 확인" }).click();
  await total(1);
  await row.click();
  const start = page.getByTestId("account-start");
  const press = async (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByTestId("plugin-dialog");
  async function modal(step) {
    await page.locator("dialog[open][data-modal='" + step + "']").waitFor();
    assert.equal(await dialog.count(), 1);
    assert.equal(
      await dialog.evaluate(
        (el) => el.matches(":modal") && el.contains(document.activeElement),
      ),
      true,
      "modal must contain focus: " + step,
    );
  }
  const closed = async () => dialog.waitFor({ state: "detached" });
  const action = (name) =>
    dialog.getByRole("button", { name, exact: true }).click();
  const launch = async () => {
    await start.click();
    await modal("consent");
    await action("브라우저에서 로그인");
  };
  await start.click();
  await modal("consent");
  await page.keyboard.press("Escape");
  await closed();
  assert(await start.evaluate((el) => el === document.activeElement));
  assert.equal(await page.evaluate(() => window.pluginRequests.length), 3);
  await launch();
  await modal("waiting");
  await action("연결 취소");
  await page.getByText("연결 요청을 취소했습니다.", { exact: true }).waitFor();
  await launch();
  const pin = page.getByTestId("account-code");
  await modal("proof");
  assert(await pin.evaluate((el) => el === document.activeElement));
  await pin.fill("abc");
  assert(
    await dialog
      .getByRole("button", { name: "연결 확인", exact: true })
      .isDisabled(),
  );
  await pin.fill("999999");
  await action("연결 확인");
  await modal("account-error");
  await dialog.getByText(/확인번호가 일치하지/).waitFor();
  await action("다시 시도");
  await modal("proof");
  assert.equal(await pin.inputValue(), "");
  await page.evaluate(() => (window.deferFinish = true));
  await pin.fill("012345");
  await pin.press("Enter");
  await modal("finishing");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.getByRole("button").count(), 0);
  await page.evaluate(() => window.completeFinish());
  await modal("connected");
  await dialog.getByText("FACTOR에 연결했습니다.", { exact: true }).waitFor();
  await action("닫기");
  await press("연결 해제");
  await modal("unlink");
  await page.keyboard.press("Enter");
  await action("취소");
  await press("연결 해제");
  await action("연결 해제 확인");
  await modal("disconnected");
  await action("확인");
  await start.waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginRequests), [
    "list",
    "list",
    "list",
    "start",
    "open_login",
    "cancel",
    "start",
    "open_login",
    "poll",
    "finish",
    "start",
    "open_login",
    "poll",
    "finish",
    "disconnect",
  ]);
  // Network and browser failures offer an explicit new request. Late responses from
  // a cancelled attempt can neither switch views nor transfer an old account.
  await page.evaluate(() => {
    window.blockedService = "browser";
  });
  await launch();
  await modal("account-error");
  assert.match(await dialog.innerText(), /기본 브라우저/);
  await page.evaluate(() => {
    window.blockedService = "";
    window.delayStart = true;
  });
  await action("다시 시도");
  await modal("opening");
  await dialog.getByTestId("plugin-dialog-close").click();
  await closed();
  await page.evaluate(() => {
    window.delayStart = false;
    window.releaseStart();
  });
  await page.waitForFunction(() => window.pluginRequests.at(-1) === "cancel");
  assert.deepEqual(await page.evaluate(() => window.pluginRequests.slice(-2)), [
    "start",
    "cancel",
  ]);
  await page.evaluate(() => {
    window.delayPoll = true;
  });
  await launch();
  await action("로그인 상태 확인");
  await page.waitForFunction(() => !!window.releasePoll);
  await page.keyboard.press("Escape");
  await closed();
  await page.evaluate(() => {
    window.delayPoll = false;
    window.releasePoll();
  });
  assert.equal(await pin.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.pluginRequests.slice(-4)), [
    "start",
    "open_login",
    "poll",
    "cancel",
  ]);
  await page.evaluate(() => {
    window.pollError = "denied";
  });
  await launch();
  await action("로그인 상태 확인");
  await modal("account-error");
  assert.match(await dialog.innerText(), /동의한 읽기 권한/);
  await page.evaluate(() => {
    window.pollError = "expired";
  });
  await action("다시 시도");
  await action("로그인 상태 확인");
  await modal("account-error");
  assert.match(await dialog.innerText(), /시간이 지났/);
  await action("닫기");
  await page.evaluate(() => {
    window.pollError = "";
  });
  // A sleeping PC can resume with a stale confirmation number. Test that the
  // local deadline is enforced even when the timer callback did not run.
  await launch();
  await action("로그인 상태 확인");
  await modal("proof");
  await page.evaluate(() => {
    window.actualNow = Date.now;
    Date.now = () => window.actualNow() + 301000;
  });
  await pin.fill("012345");
  await action("연결 확인");
  await modal("account-error");
  assert.match(await dialog.innerText(), /시간이 지났/);
  assert.equal(await page.evaluate(() => window.pluginRequests.at(-1)), "poll");
  await page.evaluate(() => (Date.now = window.actualNow));
  await action("닫기");
  // A refusal overrides even a stale listing. A fresh permission check is
  // explicit; closing or retrying this prompt never dispatches an OAuth start.
  for (const reason of [
    "disabled",
    "permission",
    "client_config",
    "unsupported_app",
  ]) {
    await page.evaluate((e) => (window.blockedService = e), reason);
    await launch();
    await modal("account-access");
    await page.getByTestId("catalog-access").waitFor();
    await total(reason === "disabled" ? 1 : 0);
    assert.equal(await row.count(), 0);
    assert.equal(await start.count(), 0);
    if (reason === "disabled")
      assert.equal(
        await page.locator('.service[data-service="drive"]').count(),
        1,
      );
    assert.deepEqual(
      await page.evaluate(() => window.pluginRequests.slice(-2)),
      ["start", "list"],
    );
    await page.evaluate(() => (window.blockedService = ""));
    if (reason === "unsupported_app") {
      assert.equal(
        await dialog.locator("h2").innerText(),
        "Figma에 로그인하지 못함",
      );
      assert.equal(
        await dialog.locator(".plugin-dialog-description").innerText(),
        "이 앱은 아직 지원되지 않습니다.",
      );
      await dialog.evaluate((el) =>
        Promise.all(el.getAnimations().map((a) => a.finished)),
      );
      const box = await dialog.boundingBox();
      assert.equal(box.width, 546);
      assert(Math.abs(box.height - 272) < 2);
      await page.setViewportSize({ width: 320, height: 290 });
      assert(
        await dialog.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth && el.offsetHeight <= innerHeight,
        ),
      );
      await page.setViewportSize({ width: 1280, height: 720 });
      await action("다시 시도");
    } else if (reason === "disabled") {
      await action("닫기");
      await closed();
      await press("다시 확인");
    } else await action("다시 확인");
    await row.waitFor();
    assert.equal(
      await page.evaluate(() => window.pluginRequests.at(-1)),
      "list",
    );
    await total(1);
    await row.click();
  }
  await launch();
  await pin.waitFor();
  await page.evaluate(() => window.signOut());
  await page.getByTestId("account-code").waitFor({ state: "detached" });
  assert.equal(await catalogTotal.innerText(), "0");
  assert.equal(await row.count(), 0);
  assert(
    !(await page.locator("body").innerText()).includes(
      "account@example.invalid",
    ),
  );
  assert(
    !/account@example|012345/.test(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    ),
  );
  await page.getByTestId("my-servers").click();
  // A connection failure shows a plain sentence and returns focus to the connect button.
  await page.evaluate(() => {
    window.failList = "MCP_TIMEOUT: 연결 또는 도구 조회 시간이 초과되었습니다.";
  });
  await page.getByRole("button", { name: "연결하고 도구 조회" }).click();
  await modal("connection-error");
  assert.equal((await dialog.innerText()).includes("MCP_"), false);
  assert.equal(
    await dialog.getByRole("button", { name: "입력 내용 다시 확인" }).count(),
    0,
  );
  await action("닫기");
  await closed();
  assert.equal(
    await page
      .getByRole("button", { name: "연결하고 도구 조회" })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await press("연결하고 도구 조회");
  await modal("connection-error");
  await page.evaluate(() => {
    window.failList = undefined;
  });
  await action("다시 시도");
  await closed();
  assert.equal(await page.locator("h1").count(), 0);
  assert.equal(await page.getByRole("heading", { level: 2 }).count(), 1);
  assert.equal(
    await page
      .getByRole("button", { name: "생산 계산기" })
      .getAttribute("aria-current"),
    "true",
  );
  const tool = page.getByRole("button", { name: "생산 달성률 계산" });
  assert.equal(await tool.getAttribute("aria-pressed"), "true");
  assert.equal(
    await page.getByRole("button", { name: /도구 실행/ }).count(),
    1,
  );
  await page.getByLabel("목표 수량 (필수)").fill("120");
  await page.getByRole("button", { name: "고급 JSON 입력" }).click();
  assert.match(await page.getByLabel("입력값 (JSON)").inputValue(), /120/);
  await page.getByLabel("입력값 (JSON)").fill('{"target":100,"actual":75}');
  await page.getByRole("button", { name: "간편 입력으로 전환" }).click();
  assert.equal(await page.getByLabel("목표 수량 (필수)").inputValue(), "100");
  await page.getByRole("button", { name: "도구 실행", exact: true }).click();
  await page.getByText("도구 응답을 받았습니다.", { exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("region", { name: "도구 실행 결과" })
      .evaluate((el) => el === document.activeElement),
    true,
  );
  assert.match(
    await page.getByRole("region", { name: "도구 실행 결과" }).innerText(),
    /75/,
  );
  assert.equal(await page.locator("img").count(), 0);
  assert.match(
    await page
      .locator("summary")
      .allTextContents()
      .then((a) => a.join(" ")),
    /image/,
  );
  const request = await page.evaluate(() => window.lastRequest);
  assert.deepEqual(request.call.arguments, { target: 100, actual: 75 });
  assert.match(request.id, /^[a-f0-9-]{36}$/);
  await page.getByLabel("목표 수량 (필수)").fill("0");
  await page.getByRole("button", { name: "도구 실행", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.equal(
    await page
      .getByRole("alert")
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.getByRole("button", { name: "입력 내용 다시 확인" }).click();
  await page.getByLabel("목표 수량 (필수)").fill("100");
  await page.evaluate(() => {
    window.holdRequest = true;
  });
  await page.getByRole("button", { name: "도구 실행", exact: true }).click();
  try {
    await page.getByRole("button", { name: "응답 대기 취소" }).click();
  } catch (error) {
    console.log(await page.locator("body").innerText());
    throw error;
  }
  await modal("unknown");
  assert.equal(await dialog.getByText("다시 시도").count(), 0);
  await action("확인 방법 보기");
  await closed();
  const acknowledge = page.getByRole("button", { name: "서버 기록 확인 완료" });
  await acknowledge.waitFor();
  assert.equal(await page.getByTestId("browse-catalog").isDisabled(), true);
  const execute = page.getByRole("button", { name: "도구 실행", exact: true });
  const lock = page.locator("#mcp-lock");
  assert.equal(await execute.isDisabled(), true);
  assert.equal(
    await lock.evaluate((el) => el === document.activeElement),
    true,
  );
  assert.match(await lock.innerText(), /생산 계산기 · 생산 달성률 계산/);
  assert.equal((await lock.innerText()).includes("MCP_"), false);
  assert.equal(
    await page.evaluate(() => window.cancelledId === window.lastRequest.id),
    true,
  );
  // Reselecting the tool, the server, or listing again must not release the lock.
  await tool.click();
  assert.equal(await execute.isDisabled(), true);
  await page.getByRole("button", { name: "생산 계산기" }).click();
  await acknowledge.waitFor();
  await page.evaluate(() => {
    window.holdRequest = false;
  });
  await page.getByRole("button", { name: "연결하고 도구 조회" }).click();
  await execute.waitFor();
  assert.equal(await execute.isDisabled(), true);
  assert.equal(await acknowledge.isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.busyEvents.at(-1)), true);
  const cancelled = await page.evaluate(() => window.cancelledId);
  await acknowledge.click();
  assert.equal(await page.getByTestId("browse-catalog").isEnabled(), true);
  assert.equal(await lock.count(), 0);
  assert.equal(await execute.isDisabled(), false);
  assert.deepEqual(await page.evaluate(() => window.busyEvents.at(-1)), false);
  assert.equal(
    await page.evaluate(() =>
      window.busyEvents.some((v, i, a) => v === a[i - 1]),
    ),
    false,
  );
  await execute.click();
  await page.getByText("도구 응답을 받았습니다.", { exact: true }).waitFor();
  assert.equal(cancelled.length, 36);
  await page.evaluate(() => window.changeUser());
  await page.getByRole("button", { name: "연결하고 도구 조회" }).waitFor();
  assert.equal(
    await page.getByRole("region", { name: "도구 실행 결과" }).count(),
    0,
  );
  assert.equal(await page.getByLabel("목표 수량 (필수)").count(), 0);
  await page.getByRole("button", { name: "연결하고 도구 조회" }).click();
  await page.evaluate(() => {
    window.holdRequest = true;
  });
  await execute.click();
  await page.getByRole("button", { name: "응답 대기 취소" }).waitFor();
  await page.evaluate(() => window.changeUser());
  await acknowledge.waitFor();
  assert.match(await lock.innerText(), /이전 사용자/);
  assert.equal(
    await page.evaluate(() => window.cancelledId === window.lastRequest.id),
    true,
  );
  await acknowledge.click();
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  assert.deepEqual(errors, []);
  console.log(
    "MCP panel: headings, active state, connection error focus, schema input, JSON round trip, mixed content safety, focus recovery, cancellation, uncertain lock after reselect, busy event, request ID and no persistence passed.",
  );
} finally {
  await browser.close();
}

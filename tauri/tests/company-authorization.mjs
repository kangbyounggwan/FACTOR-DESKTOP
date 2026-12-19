// Check stale controls that the whole-app test cannot reach while a modal is open.
// Use only a loopback component fixture, a synthetic identity and a local event sink.
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import vue from "@vitejs/plugin-vue";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const qa = resolve(".cache/consent-state");
mkdirSync(qa, { recursive: true });
writeFileSync(
  resolve(qa, "index.html"),
  `<html lang="ko"><body><div id="app"></div><script type="module">
import {createApp,h,reactive} from 'vue'
import Company from '/src/McpConnections.vue'
import '/src/style.css'
const state=window.caseData=reactive({account:{email:'qa.user@example.invalid',provider:'google',generation:1},server:{name:'서한 리포트',id:'corp',clientId:'case-1',url:'https://report.invalid/report/mcp',factorLogin:true,sharesReads:true,expiresAt:Math.floor(Date.now()/1000)+300},seen:[],busy:false})
createApp({render(){return h(Company,{companies:[state.server],account:state.account,companyBusy:state.busy,companyError:'',locked:false,reloading:false,onRegister:(...args)=>state.seen.push(args)})}}).mount('#app')
</script></body></html>`,
  "utf8",
);
const vite = await createServer({
  configFile: false,
  envFile: false,
  cacheDir: resolve(qa, "vite-cache"),
  plugins: [vue()],
  server: { host: "127.0.0.1", port: 0, hmr: false, open: false },
  logLevel: "error",
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({
    channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
    headless: true,
  });
  const url = "http://127.0.0.1:" + vite.httpServer.address().port;
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const issues = [];
  page.on("pageerror", (e) => issues.push(e.message.slice(0, 84)));
  await page.route("**/*", (r) =>
    new URL(r.request().url()).origin === url
      ? r.continue()
      : (issues.push("outside"), r.abort()),
  );
  await page.goto(url + "/.cache/consent-state/index.html");
  const id = (x) => page.getByTestId("company-" + x);
  const open = async () => {
    await id("register").click();
    await expect(id("auth")).toBeVisible();
  };
  const pending = () => page.evaluate(() => window.caseData.seen);
  await open();
  await expect(id("auth")).toContainText("Google");
  await expect(id("auth")).toContainText(
    "Claude에서 회사 자료를 처음 조회할 때 한 번",
  );
  await page.keyboard.press("Escape");
  for (const [obj, f, value] of [
    ["account", "generation", 2],
    ["account", "email", "new.account@example.invalid"],
    ["account", "provider", "azure"],
    ["server", "clientId", "fresh-id"],
    ["server", "url", "https://next.invalid/report/mcp"],
    ["server", "name", "권한 검토"],
    ["server", "readScope", ["read_a"]],
    ["server", "readScope", ["read_b"]],
    ["server", "sharesReads", false],
    ["server", "expiresAt", Math.floor(Date.now() / 1000) + 480],
  ]) {
    await open();
    await page.evaluate(
      ([key, prop, v]) => {
        const old = document.querySelector(
          "[data-testid=company-auth-confirm]",
        );
        window.caseData[key][prop] = v;
        queueMicrotask(() => old.click());
      },
      [obj, f, value],
    );
    await expect(id("auth")).toHaveCount(0);
    assert.deepEqual(await pending(), []);
  }
  console.log(
    "PASS 10 changes during review, expired controls cannot authorize the new identity, client or policy",
  );
  for (const [width, height] of [
    [360, 480],
    [800, 520],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await open();
    await expect(id("auth")).toContainText("Microsoft");
    await expect(id("auth")).not.toContainText("Claude에서 회사 자료");
    assert.equal(
      await id("auth").evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.offsetWidth <= innerWidth &&
          el.offsetHeight <= innerHeight,
      ),
      true,
    );
    await id("auth-cancel").click();
  }
  await open();
  await page.evaluate(() => {
    const timestamp = window.caseData.server.expiresAt;
    Date.now = () => timestamp * 1000;
  });
  await id("auth-confirm").click();
  await expect(id("auth")).toHaveCount(0);
  await expect(id("expired")).toContainText("승인 기간이 끝났습니다");
  assert.deepEqual(await pending(), []);
  await page.evaluate(() => {
    window.caseData.server.expiresAt += 600;
  });
  await open();
  await page.evaluate(() => {
    const b = document.querySelector("[data-testid=company-auth-confirm]");
    b.click();
    b.click();
  });
  assert.deepEqual(await pending(), [["corp"]]);
  assert.deepEqual(issues, []);
  console.log(
    "PASS Google and Microsoft, opt-in read-sharing text, 360-1280px, live policy expiry, stale clicks, one registration on double click, no external traffic",
  );
} finally {
  await browser?.close();
  await vite.close();
}

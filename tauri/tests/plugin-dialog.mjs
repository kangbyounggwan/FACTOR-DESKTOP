// Full desktop renderer + fake native channel. All requests stay inside the fixture.
// With --dist it checks the already packaged frontend. No OAuth browser is opened.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { managed, catalog } from "../src/mcp-catalog.mjs";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

const packed = process.argv.includes("--dist");
const root = path.resolve(packed ? "dist" : ".cache/dialog-test/shell");
const out = path.resolve(".cache/dialog-test", packed ? "packaged" : "preview");
mkdirSync(out, { recursive: true });
if (!packed)
  await build({
    configFile: false,
    envFile: false,
    plugins: [vue()],
    logLevel: "error",
    cacheDir: ".cache/dialog-test/vite",
    build: {
      emptyOutDir: true,
      outDir: root,
      rollupOptions: { input: "desktop.html" },
    },
  });
const services = catalog.filter((p) => managed(p.id));
const browser = await chromium.launch({
  headless: true,
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
});
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  locale: "ko-KR",
  timezoneId: "Asia/Seoul",
  serviceWorkers: "block",
});
const byId = (id) => page.getByTestId(id);
const dialog = byId("plugin-dialog");
const button = (name, p = dialog) =>
  p.getByRole("button", { name, exact: true });
const click = (name) => button(name).click();
const visit = (id) =>
  page.locator('.catalog [data-service="' + id + '"] .service-row').click();
const faults = [];
page.setDefaultTimeout(7000);
page.on("pageerror", (e) => faults.push(e.message));
page.on("console", (msg) => {
  if (msg.type() === "error") faults.push(msg.text().slice(0, 120));
});
await page.route("**/*", (route) => {
  const url = new URL(route.request().url());
  const file = path.resolve(root, "." + decodeURIComponent(url.pathname));
  if (
    url.origin !== "https://workspace.invalid" ||
    !file.startsWith(root + path.sep)
  ) {
    faults.push("unexpected request to " + url.origin);
    return route.abort();
  }
  if (!existsSync(file) && url.pathname.startsWith("/favicon."))
    return route.fulfill({ status: 204 });
  return route.fulfill({ path: file });
});
await page.addInitScript(
  (ids) => {
    const replies = new Set();
    const acct = "design@example.invalid";
    let count = 0;
    window.isTauri = true;
    window.steps = [];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace" },
        currentWebview: { label: "workspace", windowLabel: "workspace" },
      },
      transformCallback: () => ++count,
      unregisterCallback() {},
      async invoke(cmd, opt) {
        switch (cmd) {
          case "factor_boot":
            return {
            options: { providers: [], emailEnabled: true, signupEnabled: true },
            account: {email:"tester@example.invalid",provider:"email",generation:1},
          };
          case "factor_pulse":
            return;
          case "workspace":
            return {
              name: "서한",
              track: "seohan",
              identifier: "offline",
              product: "FACTOR",
              verification: true,
              approved: [],
              api: "https://report.invalid",
              chat: "https://chat.invalid/chat-api",
              storage: null,
              policyKey: null,
              policyStatus: "missing",
            };
          case "plugin:window|is_maximized":
            return false;
          case "today_store":
            return { revision: "0", items: [] };
          case "subscribe_report":
            window.endSession = () =>
              opt.sink.onmessage({
                type: "identity",
                signedIn: false,
                generation: 2,
              });
            opt.sink.onmessage({
              type: "identity",
              signedIn: true,
              generation: 1,
            });
            return;
          case "plugin_request": {
            const r = opt.request;
            window.steps.push(r.action);
            if (opt.generation !== 1) throw "changed";
            if (r.action === "list")
              return {
                links: ids.map((service) =>
                  replies.has(service)
                    ? { service, state: "connected", account: acct }
                    : { service, state: "ready" },
                ),
              };
            if (!ids.includes(r.service)) return { error: "permission" };
            if (window.fail?.action === r.action)
              return { error: window.fail.code };
            if (r.action === "start") return { flow: "X".repeat(43) };
            if (r.action === "open_login") return { state: "opened" };
            if (r.action === "poll")
              return window.allowed
                ? { state: "review", account: acct }
                : { state: "pending" };
            if (r.action === "finish") {
              if (r.proof !== "012345") return { error: "proof" };
              replies.add(r.service);
              return { state: "connected", account: acct };
            }
            if (r.action === "tools")
              return {
                tools: [
                  {
                    name: "figma_file",
                    inputSchema: {
                      type: "object",
                      required: ["file"],
                      properties: {
                        file: {
                          type: "string",
                          title: "Figma 파일 링크 또는 키",
                        },
                      },
                    },
                  },
                ],
              };
            if (r.action === "call")
              return {
                result: {
                  파일: "FACTOR Desktop",
                  페이지: ["업무 대화", "보고서", "플러그인"],
                },
              };
            if (r.action === "disconnect") {
              replies.delete(r.service);
              return { state: "ready" };
            }
            if (r.action === "cancel") return { state: "cancelled" };
            throw "denied";
          }
          default:
            return null;
        }
      },
    };
  },
  services.map((s) => s.id),
);
let count = 0;
async function shot(step, file) {
  await expect(dialog).toHaveAttribute("data-modal", step);
  await page.mouse.move(2, 68);
  const check = await dialog.evaluate(async (el) => {
    await document.fonts.ready;
    await Promise.all(el.getAnimations().map((a) => a.finished));
    await Promise.all([...el.querySelectorAll("img")].map((i) => i.decode()));
    const box = el.getBoundingClientRect();
    const inner = el.querySelector(".plugin-dialog-inner");
    return {
      modal: el.matches(":modal") && el.contains(document.activeElement),
      inside:
        box.left >= 0 &&
        box.right <= innerWidth + 0.25 &&
        box.top >= 0 &&
        box.bottom <= innerHeight + 0.25,
      fit: inner.scrollWidth <= inner.clientWidth + 1,
      noClip: [...el.querySelectorAll("button,input")].every(
        (b) => b.getBoundingClientRect().width <= inner.clientWidth + 1,
      ),
    };
  });
  assert(
    Object.values(check).every(Boolean),
    file + " " + JSON.stringify(check),
  );
  await page.screenshot({
    path: path.join(out, file + ".png"),
    animations: "disabled",
  });
  count++;
}
const fail = (action, code) =>
  page.evaluate(
    ([action, code]) => (window.fail = { action, code }),
    [action, code],
  );
const start = async () => {
  await byId("account-start").click();
  await click("브라우저에서 로그인");
};
try {
  await page.goto("https://workspace.invalid/desktop.html");
  await byId("composer").waitFor();
  await expect(page.locator(".shell")).toHaveAttribute(
    "data-signed-in",
    "true",
  );
  await byId("settings").click();
  await byId("settings-plugins").click();
  for (const item of services) {
    await visit(item.id);
    await byId("account-start").click();
    await expect(dialog).toHaveAttribute("data-service", item.id);
    await expect(dialog.locator("h2")).toContainText(item.name);
    await expect(dialog.locator("img")).toHaveAttribute("src", /^data:image\//);
    await dialog.locator("img").evaluate((img) => img.decode());
    if (["drive", "figma"].includes(item.id))
      await shot("consent", item.id + "-consent");
    await page.keyboard.press("Escape");
    await expect(byId("account-start")).toBeFocused();
    await visit(item.id);
  }
  assert.deepEqual(await page.evaluate(() => window.steps), ["list"]);
  await visit("figma");
  await start();
  await shot("waiting", "oauth-wait");
  await page.evaluate(() => (window.allowed = true));
  await click("로그인 상태 확인");
  await shot("proof", "oauth-confirm");
  const code = byId("account-code");
  await expect(code).toBeFocused();
  await code.fill("999999");
  await click("연결 확인");
  await shot("account-error", "oauth-error");
  await click("다시 시도");
  await code.fill("012345");
  await click("연결 확인");
  await shot("connected", "oauth-success");
  await fail("tools", "upstream");
  await click("조회 도구 보기");
  await shot("account-error", "tools-error");
  await fail("call", "unavailable");
  await click("다시 시도");
  const field = byId("account-link").getByLabel(/Figma 파일 링크/);
  await field.fill("DesignExample");
  await button("조회하기", page).click();
  await shot("account-error", "read-error");
  await fail("", "");
  await click("다시 시도");
  await expect(byId("account-result")).toContainText("업무 대화");
  await expect(field).toHaveValue("DesignExample");
  await button("연결 해제", byId("account-link")).click();
  await shot("unlink", "account-unlink");
  await click("연결 해제 확인");
  await shot("disconnected", "account-disconnected");
  await click("확인");
  await expect(byId("account-result")).toHaveCount(0);
  await expect(byId("account-start")).toBeFocused();
  // Only the successful read counts. Starting OAuth, retrying a failed read,
  // listing tools and unlinking a provider do not count as additional usage.
  await byId("settings-usage").click();
  await expect(byId("usage-account")).toHaveText("1건");
  await expect(byId("usage-total")).toHaveText("총 1건");
  await byId("settings-plugins").click();
  await visit("figma");
  await fail("start", "unsupported_app");
  await start();
  await shot("account-access", "figma-unsupported");
  await expect(page.locator('.catalog [data-service="figma"]')).toHaveCount(0);
  for (const [width, height] of [
    [1024, 680],
    [800, 600],
    [420, 360],
  ]) {
    await page.setViewportSize({ width, height });
    await shot("account-access", "figma-unsupported-" + width);
    await expect(button("다시 시도")).toBeInViewport();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await click("다시 시도");
  await visit("drive");
  await fail("start", "denied");
  await start();
  await shot("account-error", "google-denied");
  await fail("start", "unavailable");
  await click("다시 시도");
  await shot("account-error", "google-unavailable");
  await fail("", "");
  await click("다시 시도");
  await code.waitFor();
  await page.evaluate(() => window.endSession());
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(
    "design@example.invalid",
  );
  await byId("settings-usage").click();
  await expect(byId("usage-total")).toHaveText("총 0건");
  assert.deepEqual(faults, []);
  console.log(
    "PASS",
    services.length,
    "managed brands,",
    count,
    "dialog screenshots, sign-in, Figma reads, retry, revoke, clear and logout",
  );
} finally {
  await browser.close();
}

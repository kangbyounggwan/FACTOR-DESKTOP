// Offline desktop renderer test. Intercept every request and fake only Tauri's IPC.
import { chromium, expect } from "@playwright/test";
import { checkPreferences } from "./settings-preferences.mjs";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
const packed = process.argv.includes("--dist");
const root = resolve(packed ? "dist" : ".cache/status-qa/shell");
const out = resolve(".cache/status-qa", packed ? "packaged" : "preview");
mkdirSync(out, { recursive: true });
if (!packed)
  await build({
    configFile: false,
    envFile: false,
    plugins: [vue()],
    logLevel: "error",
    cacheDir: ".cache/status-qa/vite",
    build: {
      emptyOutDir: true,
      outDir: root,
      rollupOptions: { input: "desktop.html" },
    },
  });
const profile = packed
  ? JSON.parse(readFileSync(resolve(root, "profile.json"), "utf8"))
  : {
      name: "서한",
      product: "FACTOR",
      identifier: "offline",
      track: "seohan",
      site: true,
      verification: true,
      api: "https://report.invalid/report/rapi",
      chat: "https://report.invalid/report/chat-api",
      storage: "https://storage.invalid",
    };
assert.equal(profile.site, true);
const browser = await chromium.launch({
  headless: true,
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
});
const faults = [];
try {
  const ctx = await browser.newContext({
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 900 },
  });
  await ctx.route("**/*", (r) => {
    const u = new URL(r.request().url());
    const path = resolve(root, "." + decodeURIComponent(u.pathname));
    if (
      u.origin !== "https://workspace.invalid" ||
      !path.startsWith(root + sep)
    ) {
      faults.push(u.origin);
      return r.abort();
    }
    if (!existsSync(path) && u.pathname.startsWith("/favicon."))
      return r.fulfill({ status: 204 });
    return r.fulfill({ path });
  });
  await ctx.addInitScript((p) => {
    if (location.search === "?manual")
      Object.assign(p, {
        site: false,
        verification: true,
        identifier: "kr.io.factor.workspace.seohan.verify",
        name: "서한",
        product: "FACTOR Seohan Verify",
        api: null,
        chat: null,
        storage: null,
        fieldDataSha256: undefined,
        fieldPC: false,
      });
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    let n = 0;
    window.qa = {
      mode: "warn",
      calls: [],
      routes: [],
      copied: "",
      signedIn: !location.search,
    };
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (t) => {
          window.qa.copied = t;
        },
      },
    });
    const sample = (code = "ok", status = 200, elapsedMs = 56) => ({
      code,
      ok: code === "ok",
      status,
      elapsedMs,
      preflight: false,
      response: "sensitive-response",
    });
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace" },
        currentWebview: { label: "workspace", windowLabel: "workspace" },
      },
      transformCallback: () => ++n,
      unregisterCallback() {},
      async invoke(cmd, args) {
        const q = window.qa;
        q.calls.push(cmd);
        if (cmd === "factor_boot")
          return {
            options: { providers: [], emailEnabled: true, signupEnabled: true },
            account: {email:"tester@example.invalid",provider:"email",generation:1},
          };
        if (cmd === "factor_pulse") return;
        if (cmd === "workspace")
          return {
            ...p,
            approved: [],
            policyStatus: "missing",
            policyKey: null,
          };
        if (cmd === "plugin:window|is_maximized") return false;
        if (cmd === "today_store") return { revision: "0", items: [] };
        if (cmd === "subscribe_report") {
          args.sink.onmessage({
            type: "identity",
            generation: 1,
            signedIn: q.signedIn,
          });
          return;
        }
        if (cmd === "plugin_request") return { links: [] };
        if (cmd === "open_report") {
          q.routes.push(args.route);
          return;
        }
        if (cmd !== "diagnose") return null;
        if (q.pause) await new Promise((resolve) => (q.resume = resolve));
        if (q.mode === "fail") throw Error("sensitive-response");
        const r = {
          site: true,
          login: sample("ok", 200, 60),
          methods: sample("ok", 200, 70),
          report: sample(),
          ticket: sample(),
          chat: sample(),
        };
        if (q.mode === "warn")
          Object.assign(r, {
            ticket: sample("ticketMissing"),
            chat: sample("modelMissing"),
          });
        if (q.mode === "timeout")
          r.report = r.ticket = r.chat = sample("timeout", null, 8000);
        if (q.mode === "offline")
          for (const key of ["report", "methods", "login", "ticket", "chat"])
            r[key] = sample("network", null, 633);
        return r;
      },
    };
  }, profile);
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => faults.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") faults.push(m.text().slice(0, 120));
  });
  const id = (k) => page.getByTestId(k);
  const site = id("site-profile");
  const admin = site.locator("details");
  const fixture = "https://workspace.invalid/desktop.html";
  const shot = async (name) => {
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.mouse.move(1, 1);
    const overflow = await site.evaluate((el) =>
      [
        document.documentElement,
        el,
        ...el.querySelectorAll(".head,.summary,.group li,.mcp,.admin[open]"),
      ]
        .filter((x) => x.scrollWidth > x.clientWidth + 1)
        .map((x) => x.className || x.tagName),
    );
    assert.deepEqual(overflow, [], name);
    await page.screenshot({
      path: resolve(out, name + ".png"),
      animations: "disabled",
    });
  };
  await page.goto(fixture);
  await id("settings").click();
  await expect(site).toContainText("5개 중 3개 통과");
  await expect(site.locator(".account")).toHaveText("리포트 연결됨");
  await expect(site.locator(".group li")).toHaveCount(5);
  await expect(site.locator('[data-check="chat"] .ms')).toBeEmpty();
  const local =
    profile.api === "http://127.0.0.1:8765/rapi" &&
    profile.chat === "http://127.0.0.1:8765/chat-api";
  await expect(site.locator(".mcp")).toContainText(
    local ? "현장 전용" : "승인 필요",
  );
  if (local) {
    await expect(site.locator(".mcp")).toContainText("현장 수집기 승인");
    await expect(site).toContainText("현장 리포트");
  }
  await expect(id("open-pending")).toHaveText("보고서 이력");
  await expect(id("diagnostic-text")).toBeHidden();
  assert.doesNotMatch(
    await site.innerText(),
    /HTTP 200|https:|CHAT_SSO_SECRET|ANTHROPIC|sensitive-response/,
  );
  for (const [width, height] of [
    [1440, 900],
    [1280, 820],
    [1024, 680],
    [800, 600],
    [640, 480],
  ]) {
    await page.setViewportSize({ width, height });
    await shot("warn-" + width);
  }
  await page.setViewportSize({ width: 1280, height: 820 });
  await site.getByRole("button", { name: "진단 요약 복사" }).click();
  await expect(site).toContainText("복사했습니다");
  const copied = await page.evaluate(() => window.qa.copied);
  assert.match(copied, /model_key=false/);
  assert.match(copied, /chat_token=false/);
  assert.doesNotMatch(
    copied,
    /sensitive-response|\.invalid|reports\.example|supabase\.co|127\.0\.0\.1/,
  );
  await admin.locator("summary").click();
  await expect(admin).toContainText(profile.api);
  assert.equal(await id("diagnostic-text").textContent(), copied);
  await id("diagnostic-text").scrollIntoViewIfNeeded();
  await shot("admin");
  await admin.locator("summary").click();
  await page.evaluate(() => {
    qa.pause = true;
    qa.mode = "ok";
  });
  await id("diagnose").click();
  await expect(id("diagnose")).toBeDisabled();
  await expect(id("diagnostic-result")).toHaveAttribute("data-stale", "true");
  await expect(site.locator(".copy-button")).toHaveCount(0);
  await page.evaluate(() => {
    qa.pause = false;
    qa.resume();
  });
  await expect(site).toContainText("5개 중 5개 통과");
  await expect(site).toContainText("공개 상태만 확인했습니다");
  await expect(site.locator("h3")).toBeFocused();
  await expect(id("open-pending")).toHaveText("리포트 대화");
  await shot("ready");
  await page.evaluate(() => (qa.mode = "timeout"));
  await id("diagnose").click();
  await expect(site.locator('[data-check="ticket"]')).toContainText("미확인");
  await expect(site.locator('[data-check="chat"]')).toContainText("미확인");
  assert.doesNotMatch(await site.innerText(), /적용되지 않았습니다/);
  await shot("timeout");
  await page.evaluate(() => (qa.mode = "offline"));
  await id("diagnose").click();
  await expect(site).toContainText("5개 중 0개 통과");
  await expect(id("open-pending")).toHaveCount(0);
  await expect(
    site.getByRole("button", { name: "진단 요약 복사" }),
  ).toBeVisible();
  await shot("offline");
  await page.evaluate(() => (qa.mode = "fail"));
  await id("diagnose").click();
  await expect(site.getByRole("alert")).toBeVisible();
  await expect(id("diagnostic-result")).toHaveCount(0);
  assert.doesNotMatch(await site.innerText(), /sensitive-response|5개 중/);
  await page.evaluate(() => (qa.mode = "warn"));
  await id("diagnose").click();
  await expect(site).toContainText("5개 중 3개 통과");
  await site.getByRole("button", { name: "플러그인" }).click();
  await expect(id("settings-plugins")).toHaveAttribute(
    "aria-current",
    /page|true/,
  );
  await expect(id("reload-policy")).toBeVisible();
  await id("settings-general").click();
  await id("open-pending").click();
  await page.waitForFunction(() => qa.routes.length > 0);
  assert.deepEqual(await page.evaluate(() => qa.routes), ["history"]);
  await page.goto(fixture + "?signed-out");
  await id("settings").click();
  await expect(site).toContainText("5개 중 3개 통과");
  await expect(id("open-pending")).toHaveText("리포트 연결 화면 열기");
  await id("open-pending").click();
  await expect(id("register-report")).toBeVisible();
  assert.deepEqual(await page.evaluate(() => qa.routes), []);
  await id("register-report").click();
  await page.waitForFunction(() => qa.routes.length > 0);
  assert.deepEqual(await page.evaluate(() => qa.routes), ["register"]);
  // The editable deployment presents the address form in the same rail.
  await page.goto(fixture + "?manual");
  await id("composer").fill("검사 질문 초안");
  await id("settings").click();
  await expect(page.locator("main h1").first()).toBeFocused();
  await expect(id("settings-rail").locator("nav button")).toHaveCount(6);
  await expect(id("settings-general")).toHaveAttribute("aria-current", "page");
  await expect(id("toggle-right")).toHaveCount(0);
  await expect(page.locator(".sidebar, #workspace-panel")).toHaveCount(0);
  await expect(page.locator("#workspace-nav.settings-side")).toHaveCount(1);
  const api = page.locator("#address-api");
  const storage = page.locator("#address-storage");
  const chat = page.locator("#address-chat");
  for (const field of [api, chat, storage]) await expect(field).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(30, 25);
  for (const [width, height] of [
    [1953, 1072],
    [1440, 900],
    [1280, 800],
    [1024, 680],
    [950, 600],
    [800, 600],
    [760, 600],
    [640, 580],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        ),
    );
    const check = await page.evaluate(() => {
      const fields = [...document.querySelectorAll(".address-fields input")];
      const rail = document
        .querySelector(".settings-side")
        .getBoundingClientRect();
      const collisions = [
        ...document.querySelectorAll(
          "main,.settings-content,.rail,.setup,.setup-actions,.address-row,.top,.workspace-body",
        ),
      ]
        .filter((x) => x.clientWidth && x.scrollWidth > x.clientWidth + 1)
        .map((x) => x.className);
      return {
        collisions,
        left: rail.left,
        right: rail.right,
        visible:
          fields.length === 3 &&
          fields.every(
            (i) =>
              i.getBoundingClientRect().width > 130 &&
              i.getBoundingClientRect().left > rail.right &&
              i.getBoundingClientRect().right <= innerWidth,
          ),
      };
    });
    assert.deepEqual(check.collisions, [], width + " overflow");
    assert.ok(
      check.visible &&
        check.left === 0 &&
        check.right > 0 &&
        check.right < width / 2,
      width + " menu alignment",
    );
    await page.screenshot({
      path: resolve(out, "manual-" + width + ".png"),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await id("settings-account").click();
  await expect(id("account-action")).toHaveText("서버 설정");
  await id("account-action").click();
  await expect(id("settings-general")).toBeFocused();
  await api.fill("http://report.invalid");
  await id("apply-endpoints").click();
  await expect(api).toBeFocused();
  await expect(api).toHaveAttribute("aria-invalid", "true");
  await api.fill("https://report.invalid");
  await chat.fill("https://chat.invalid/chat-api");
  await storage.fill("https://files.invalid");
  await id("toggle-nav").click();
  await expect(id("settings-rail")).toHaveCount(0);
  await id("restore-settings-menu").click();
  await expect(api).toHaveValue("https://report.invalid");
  await page.locator(".paste-addresses summary").click();
  const paste = page.locator(".paste-addresses textarea");
  await paste.fill("unapplied fixture text");
  await id("settings-usage").click();
  await expect(id("usage-total")).toHaveText("총 0건");
  await id("settings-plugins").click();
  await id("settings-general").click();
  await expect(api).toHaveValue("https://report.invalid");
  await expect(chat).toHaveValue("https://chat.invalid/chat-api");
  await expect(storage).toHaveValue("https://files.invalid");
  await expect(paste).toHaveValue("");
  await expect(paste).toBeHidden();
  await id("settings-privacy").click();
  await expect(id("clear-chats")).toBeEnabled();
  await id("clear-chats").click();
  await page.getByRole("button", { name: "취소", exact: true }).click();
  await id("settings-close").click();
  await expect(id("composer")).toHaveValue("검사 질문 초안");
  await id("settings").click();
  for (const field of [api, chat, storage]) await expect(field).toHaveValue("");
  assert.deepEqual(
    await page.evaluate(() =>
      qa.calls.filter((cmd) =>
        ["diagnose", "open_report", "configure", "plugin_request"].includes(
          cmd,
        ),
      ),
    ),
    [],
  );
  await id("settings-close").click();
  await checkPreferences(
    page,
    (name) =>
      page.screenshot({
        path: resolve(out, name + ".png"),
        animations: "disabled",
      }),
    "kr.io.factor.workspace.seohan.verify",
  );
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name.endsWith(".display.v1")) throw new Error("storage unavailable");
      return save.call(this, name, value);
    };
  });
  await id("chat-source").click();
  await id("chat-source-manage").click();
  await id("settings-appearance").click();
  await id("chat-accent-green").click();
  await expect(id("preferences-error")).toBeVisible();
  await expect(id("appearance-preview").locator(".ask span")).toHaveCSS(
    "background-color",
    "rgb(16, 101, 83)",
  );
  await id("reset-preferences").click();
  await expect(id("preferences-error")).toHaveCount(0);
  assert.deepEqual(faults, []);
  console.log(
    "PASS: fixed site desktop, 5 sizes, copy, pending, refreshed, offline, error, plugin, routes; manual address form 8 sizes, draft lifetime, no external network",
  );
} finally {
  await browser.close();
}

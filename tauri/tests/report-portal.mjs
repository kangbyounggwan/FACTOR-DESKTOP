// Real same-origin Report web build, fixture API, MCP and Rust callback on loopback only.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const { url, cmd, callback, employee, leaf, scenario, testMenu } =
  JSON.parse(input);
const origin = new URL(url).origin;
assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/);
assert.match(callback, /^http:\/\/127\.0\.0\.1:\d+\/factor\/seohan\/callback$/);
assert.match(testMenu, /^[\w-]{43}$/);
const key = new X509Certificate(leaf).publicKey.export({
  type: "spki",
  format: "der",
});
const pin = createHash("sha256").update(key).digest("base64");
const shots = fileURLToPath(
  new URL("../.cache/report-mcp/shots/portal/", import.meta.url),
);
mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({
  channel: "msedge",
  headless: true,
  args: [
    "--ignore-certificate-errors-spki-list=" + pin,
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--no-proxy-server",
  ],
});
try {
  const ctx = await browser.newContext({
    locale: "ko-KR",
    viewport: { width: 1040, height: 760 },
    serviceWorkers: "block",
  });
  ctx.setDefaultTimeout(7000);
  const page = await ctx.newPage();
  const denied = [];
  const events = [];
  const decisions = [];
  const callbacks = [];
  const errors = [];
  const access = origin + "/report/access";
  const entry = origin + "/report/auth#" + testMenu;
  page.on("pageerror", (e) => errors.push(e.name));
  ctx.on("response", (r) => {
    const path = new URL(r.url()).pathname;
    if (r.url().startsWith(callback + "?")) callbacks.push(r.status());
    if (
      path.startsWith("/report/mcp/portal/") ||
      path.includes("/api/reports/v1/auth/")
    ) {
      events.push([path.split("/").pop(), r.status()]);
      if (r.status() >= 400)
        console.error("test auth response", path, r.status());
    }
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const dest = new URL(req.url());
    if (dest.origin === origin || req.url().startsWith(callback + "?")) {
      if (
        scenario === "password" &&
        dest.pathname === "/report/rapi/api/reports/v1/auth/methods"
      ) {
        // Mirror the existing password-only site. Credentials are still validated by Report.
        return route.fulfill({ json: { password: true, groupware: false } });
      }
      if (dest.pathname.endsWith("/portal/decision")) {
        const data = new URLSearchParams(req.postData());
        const action = data.get("action");
        decisions.push(action);
        const approval = action === "approve";
        assert.equal(data.get("displayed"), approval ? employee.sabun : null);
        assert.equal(Boolean(await req.headerValue("authorization")), approval);
      }
      return route.continue();
    }
    if (dest.href === "https://portal.example.invalid/" && scenario === "menu") {
      // Only this synthetic link is served. No requests leave the test browser.
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<a href="' + entry + '">리포트</a>',
      });
    }
    denied.push(dest.origin);
    return route.abort();
  });
  const panel = page.getByTestId("desktop-connect");
  const status = async (s) =>
    expect(panel).toHaveAttribute("data-state", s, { timeout: 8000 });
  async function layout(name) {
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() =>
      Promise.all(
        document.getAnimations().map((a) => a.finished.catch(() => {})),
      ),
    );
    for (const [width, height] of [
      [320, 510],
      [390, 780],
      [800, 530],
      [1040, 760],
    ]) {
      await page.setViewportSize({ width, height });
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll("button,a,dd")].every(
              (el) =>
                el.getBoundingClientRect().left >= 0 &&
                el.getBoundingClientRect().right <= innerWidth,
            ),
        ),
      );
      await page.screenshot({
        path: resolve(shots, name + "-" + width + ".png"),
        fullPage: true,
      });
    }
  }
  async function visitMenu(tab) {
    const received = tab.waitForResponse((r) =>
      new URL(r.url()).pathname.endsWith("/auth/groupware"),
    );
    if (scenario === "menu")
      await tab.getByRole("link", { name: "리포트" }).click();
    else await tab.goto(entry);
    assert.equal((await received).status(), 200);
    await tab.waitForURL(
      (u) => !u.hash && !u.pathname.startsWith("/report/auth"),
    );
  }
  if (scenario === "existing") {
    const tab = await ctx.newPage();
    await visitMenu(tab);
    await tab.waitForLoadState("networkidle");
    await tab.close();
    // Only count requests from the new Desktop authorization, after sign-in.
    events.length = 0;
    if (cmd === "login") {
      // Opening a bookmark or reloading the scrubbed URL must never display
      // the signed-in identity without a live Desktop request.
      await page.goto(origin + "/report/desktop-connect");
      await status("expired");
      await expect(page.locator("dd")).toHaveCount(0);
      await expect(page.getByTestId("desktop-approve")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(employee.sabun);
      assert.deepEqual(decisions, []);
      assert.deepEqual(callbacks, []);
      await layout("expired");
      console.error("PASS no identity or approval for a bare connection URL");
    }
  }
  const res = await page.goto(url);
  assert.equal(res.status(), 200);
  if (scenario !== "existing") {
    await status("login");
    await expect(page.locator("dd")).toHaveCount(0);
    if (scenario === "menu") {
      await expect(page.getByTestId("desktop-portal")).toHaveAttribute(
        "href",
        "https://portal.example.invalid/",
      );
      await layout("sign-in");
      await page.getByTestId("desktop-retry").click();
      await status("login");
    } else {
      await expect(page.getByTestId("desktop-portal")).toHaveCount(0);
      await expect(page.getByRole("heading")).toHaveText(
        "리포트 로그인이 필요합니다",
      );
      await layout("password");
    }
    const popup = ctx.waitForEvent("page");
    await page
      .getByTestId(
        scenario === "menu" ? "desktop-portal" : "desktop-report-login",
      )
      .click();
    const tab = await popup;
    await tab.waitForLoadState();
    assert.equal(await tab.evaluate(() => window.opener === null), true);
    if (scenario === "menu") {
      await visitMenu(tab);
    } else {
      assert.equal(tab.url(), access);
      await tab.locator('[autocomplete="username"]').fill(employee.sabun);
      await tab
        .locator('[autocomplete="current-password"]')
        .fill(employee.password);
      const signedIn = tab.waitForResponse((r) =>
        new URL(r.url()).pathname.endsWith("/auth/login"),
      );
      await tab.locator('button[type="submit"]').click();
      assert.equal((await signedIn).status(), 200);
      await tab.waitForURL((u) => u.pathname !== "/report/access");
    }
    await tab.waitForLoadState("networkidle");
    await tab.close();
    await page.bringToFront();
    await page.getByTestId("desktop-retry").click();
  }
  await status("ready");
  await expect(page.getByTestId("desktop-sabun")).toHaveText(employee.sabun);
  await expect(page.locator("dd")).toHaveText([
    "검증 사원",
    employee.sabun,
    "테스트",
  ]);
  assert.equal(page.url(), origin + "/report/desktop-connect");
  assert.equal(await page.evaluate(() => document.cookie), "");
  assert.deepEqual(callbacks, []);
  assert.ok(decisions.length && decisions.every((d) => d === "check"));
  if (scenario === "existing") {
    assert.deepEqual(decisions, ["check"]);
    assert.ok(
      !events.some(([path]) =>
        ["login", "groupware", "methods"].includes(path),
      ),
    );
    await expect(page.getByTestId("desktop-retry")).toHaveCount(0);
    if (cmd === "login") await layout("existing");
  }
  if (cmd === "cancel") {
    const other = await ctx.newPage();
    await other.goto(origin + "/report/");
    await other.locator("[data-shell-user]").click();
    await other.locator("[data-shell-logout]").click();
    await other.waitForURL((u) => u.pathname === "/report/access");
    await status("changed");
    await expect(page.getByTestId("desktop-sabun")).toHaveCount(0);
    await expect(page.getByTestId("desktop-approve")).toHaveCount(0);
    await other.waitForLoadState("networkidle");
    await other.close();
    await page.bringToFront();
    await layout("changed");
    await page.getByTestId("desktop-cancel").click();
  } else {
    if (scenario === "menu") await layout("approve");
    const approve = page.getByRole("button", {
      name: "FACTOR Desktop에 연결하기",
    });
    await approve.focus();
    await approve.press("Enter");
  }
  try {
    await page.waitForURL((u) => u.href.startsWith(callback + "?"), {
      timeout: 7000,
    });
  } catch {
    console.error(
      "Fixture states",
      events,
      errors,
      (await panel.count())
        ? await panel.getAttribute("data-state")
        : "navigated",
    );
    throw new Error("Desktop handoff did not arrive");
  }
  const cancelled = cmd === "cancel";
  await expect(page.locator("body")).toContainText(
    cancelled ? "로그인을 마치지 못했습니다" : "로그인 응답을 받았습니다",
  );
  assert.deepEqual(callbacks, [cancelled ? 400 : 200]);
  assert.deepEqual(
    decisions.filter((d) => d !== "check"),
    [cancelled ? "cancel" : "approve"],
  );
  assert.deepEqual(
    events.filter(([path]) => path === "finish"),
    [["finish", 303]],
  );
  await expect(page.locator("body")).not.toContainText(employee.sabun);
  assert.ok(events.some(([path, status]) => path === "me" && status === 200));
  assert.deepEqual(denied, []);
  assert.deepEqual(errors, []);
  await ctx.close();
  console.error("PASS local Report web", scenario, cmd);
} finally {
  await browser.close();
}

// Only called with fresh loopback fixture data by tests/interop.py.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const { url, cmd, callback, employee, leaf } = JSON.parse(input);
const origin = new URL(url).origin;
assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/);
assert.match(callback, /^http:\/\/127\.0\.0\.1:\d+\/factor\/seohan\/callback$/);
const key = new X509Certificate(leaf).publicKey.export({
  type: "spki",
  format: "der",
});
const pin = createHash("sha256").update(key).digest("base64");
const shots = fileURLToPath(
  new URL("../.cache/report-mcp/shots/", import.meta.url),
);
mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({
  channel: "msedge",
  headless: true,
  args: ["--ignore-certificate-errors-spki-list=" + pin],
});
try {
  const ctx = await browser.newContext({
    locale: "ko-KR",
    viewport: { width: 1100, height: 760 },
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const denied = [];
  page.on("response", async (res) => {
    if (
      res.status() >= 400 &&
      !(cmd === "cancel" && res.url().startsWith(callback + "?"))
    ) {
      const request = res.request();
      console.error(
        "loopback login error",
        res.status(),
        request.method(),
        new URL(res.url()).pathname,
        "same-origin",
        (await request.headerValue("origin")) === origin,
      );
    }
  });
  await page.route("**/*", (route) => {
    const address = route.request().url();
    if (
      new URL(address).origin === origin ||
      address.startsWith(callback + "?")
    )
      return route.continue();
    denied.push(new URL(address).origin);
    return route.abort();
  });
  const loginURL = new URL("./login", url).href;
  const entry = await page.goto(loginURL);
  assert.equal(entry.status(), 200);
  await expect(page.getByText("연결 요청 다시 확인")).toBeVisible();
  await expect(page.locator("form")).toHaveCount(0);
  const reply = await page.goto(url);
  assert.equal(reply.status(), 200);
  assert.equal(reply.url(), loginURL);
  assert.equal(reply.request().redirectedFrom().url(), url);
  assert.equal(reply.headers()["cache-control"], "no-store");
  assert.equal(await page.evaluate(() => document.cookie), "");
  await page.reload();
  await expect(page.locator("#sabun")).toBeFocused();
  await page.screenshot({ path: resolve(shots, "login.png") });
  if (cmd === "cancel") {
    await page.locator('[value="cancel"]').click();
  } else {
    await page.locator("#sabun").fill(employee.sabun);
    await page.locator("#password").fill("incorrect-fixture");
    await page.locator("#password").press("Enter");
    await expect(page.getByRole("alert")).toContainText("사번과 비밀번호");
    await expect(page.locator("#password")).toHaveValue("");
    assert.equal(
      await page.evaluate(() => localStorage.length + sessionStorage.length),
      0,
    );
    for (const [width, height] of [
      [320, 510],
      [800, 550],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await page.screenshot({
        path: resolve(shots, "wrong-" + width + ".png"),
        fullPage: true,
      });
    }
    await page.locator("#sabun").fill(employee.sabun);
    await page.locator("#password").fill(employee.password);
    await page.locator('[value="login"]').click();
  }
  await expect(page.locator("body")).toContainText("FACTOR Desktop");
  assert.ok(
    page.url().startsWith(callback + "?"),
    "browser did not reach the pinned loopback callback",
  );
  assert.deepEqual(denied, []);
} finally {
  await browser.close();
}

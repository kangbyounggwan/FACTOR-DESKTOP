// Local WebView2 smoke test, always on a fresh child. No login, no pairing, no Internet.
import { chromium, expect } from "@playwright/test";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { hostname, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { sha256, releaseVersion } from "../scripts/report.mjs";
import { checkNativeCharts } from "./chart-examples.mjs";
import { checkPreferences } from "./settings-preferences.mjs";

const version = releaseVersion(),
  dir = resolve("artifacts", "seohan-pc-" + version);
const manifest = JSON.parse(
  readFileSync(join(dir, "build-manifest.json"), "utf8"),
);
const desktop = "FACTOR Seohan PC.exe",
  worker = "FACTOR Seohan Data.exe";
assert.equal(manifest.fieldPC, true);
if (manifest.localReport) {
  const profile = JSON.parse(readFileSync("dist/profile.json", "utf8"));
  assert.equal(profile.api, "http://127.0.0.1:8765/rapi");
  assert.equal(profile.chat, "http://127.0.0.1:8765/chat-api");
  assert.equal(sha256("dist/profile.json"), manifest.profile);
  const csp = JSON.parse(readFileSync(".cache/track.json", "utf8")).app.security
    .csp;
  assert.doesNotMatch(csp, /127\.0\.0\.1|reports\.example/);
  assert.ok(readFileSync("dist/factor-charts.js", "utf8").length > 1000);
}
assert.equal(manifest.site, true);
assert.equal(manifest.track, "seohan");
assert.equal(manifest.verification, true);
assert.equal(manifest.kind, "release");
assert.deepEqual(
  Object.keys(manifest.outputs).sort(),
  [desktop, worker].sort(),
);
for (const name of [desktop, worker])
  assert.equal(sha256(join(dir, name)), manifest.outputs[name]);
const exe = join(dir, desktop);
execFileSync(exe, ["--check-field-profile", manifest.profile], {
  timeout: 30000,
  windowsHide: true,
});
assert.throws(
  () =>
    execFileSync(exe, ["--check-field-profile", "bad"], {
      timeout: 30000,
      windowsHide: true,
    }),
  (err) => err.status === 2,
);
execFileSync(exe, ["--check-mcp"], { timeout: 30000, windowsHide: true });
if (process.argv.includes("--package-only")) {
  console.log("Field package and built-in MCP verified");
  process.exit(0);
}
const port = await new Promise((ok, no) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => ok(p));
  });
  s.once("error", no);
});
const temp = mkdtempSync(join(tmpdir(), "factor-field-test-"));
const out = resolve(".cache", "pc-smoke");
mkdirSync(out, { recursive: true });
const child = spawn(exe, [], {
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: temp,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      "--remote-debugging-port=" +
      port +
      " --remote-debugging-address=127.0.0.1",
  },
  windowsHide: true,
});
let browser;
try {
  for (let i = 0; !browser && i < 45; i++) {
    assert.equal(child.exitCode, null);
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
        timeout: 1100,
      });
    } catch {
      await wait(250);
    }
  }
  assert.ok(browser);
  const ctx = browser.contexts()[0],
    page =
      ctx.pages()[0] || (await ctx.waitForEvent("page", { timeout: 6000 }));
  const faults = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => faults.push(e.message));
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (
      /^https?:$/.test(url.protocol) &&
      !["tauri.localhost", "ipc.localhost"].includes(url.hostname)
    )
      faults.push("unintended renderer request");
  });
  await page.waitForSelector('.shell[data-track="seohan"]');
  const shot = async (name) => {
    await page.screenshot({ path: join(out, name + ".png") });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
  };
  await expect(page.getByTestId("starter-0")).toHaveText("LMS·SPC 검산");
  await shot("home");
  if (manifest.localReport) {
    await checkNativeCharts(page);
    await page.getByTestId("report-examples").click();
    await expect(page.locator('[data-testid^="report-example-"]')).toHaveCount(
      6,
    );
    await shot("report-examples");
    await page.getByTestId("report-example-5").click();
    await expect(page.getByTestId("composer")).toHaveValue(
      /Open Issue.*사진 카드/,
    );
    await expect(page.locator(".turn")).toHaveCount(0);
    await page.getByTestId("composer").fill("");
  }
  // This test stays entirely offline. Opening the real employee login
  // requests /auth/methods. Its integration is tested with the site fixture.
  await expect(page.getByTestId("field-login")).toHaveText("서한 로그인");
  await expect(page.getByTestId("starter-4")).toHaveText("이전 질문 3개");
  await expect(page.getByTestId("starter-5")).toHaveText("오늘 불량 라인");
  await expect(
    page.getByRole("button", { name: "보고서 이력", exact: true }),
  ).toBeVisible();
  // Exercise a real built-in MCP call. Enter settings through the tools
  // shortcut so the fixed site's connection diagnosis cannot run.
  const id = (name) => page.getByTestId(name);
  // The release must stop before opening any page on a different computer.
  if (
    manifest.localReport &&
    createHash("sha256")
      .update(hostname().split(".")[0].toUpperCase())
      .digest("hex") !==
      readFileSync("integrations/seohan-pc/onsite-device.sha256", "utf8").trim()
  ) {
    const localOnly = "등록된 서한 현장 PC에서만 로그인할 수 있습니다.";
    await id("field-login").click();
    await expect(id("shell-notice")).toContainText(localOnly);
    await expect(id("report-viewport")).toHaveCount(0);
    await expect(id("composer")).toBeVisible();
    await shot("wrong-pc");
    assert.equal(ctx.pages().length, 1);
    console.log("PASS wrong PC explained before creating report webview");
  }
  await expect(
    page.locator(".sidebar-bottom").getByTestId("settings"),
  ).toBeVisible();
  await expect(page.locator(".top").getByTestId("settings")).toHaveCount(0);
  await id("open-calculator").click();
  await page.getByPlaceholder("목표 입력").fill("1000");
  await page.getByPlaceholder("실적 입력").fill("783");
  await page.locator("form.calc button.primary").click();
  await expect(page.locator("form.calc .result")).toContainText("78.3%");
  await page.keyboard.press("Escape");
  await id("composer-plugins").click();
  await expect(page.locator("#workspace-nav.settings-side")).toHaveCount(1);
  await expect(page.locator(".sidebar, #workspace-panel")).toHaveCount(0);
  await expect(id("toggle-right")).toHaveCount(0);
  assert.equal((await id("settings-rail").boundingBox()).x, 0);
  await expect(id("settings-plugins")).toHaveAttribute("aria-current", "page");
  await shot("settings-mcp");
  await id("settings-search").fill("사용량");
  await expect(id("settings-rail").locator("nav button")).toHaveCount(1);
  await shot("settings-search");
  await id("settings-search").press("Enter");
  await expect(id("settings-usage")).toBeFocused();
  await expect(id("settings-search")).toHaveValue("");
  await expect(id("usage-builtin")).toHaveText("1건");
  await expect(id("usage-total")).toHaveText("총 1건");
  await expect(id("usage-report")).toHaveText("0건");
  await expect(id("usage-first")).toHaveCount(0);
  await expect(id("usage-complete")).toHaveCount(0);
  await shot("settings-usage");
  // Run the same local server via the manual plugin flow. Listing the
  // tools and rejecting invalid input must not count as additional calls.
  await id("settings-plugins").click();
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("내 연결에서 생산 계산기 열기").click();
  await button("연결하고 도구 조회").click();
  const target = page.getByLabel("목표 수량 (필수)");
  await target.fill("0");
  await page.getByLabel("생산 수량 (필수)").fill("75");
  await button("도구 실행").click();
  await button("입력 내용 다시 확인").click();
  await target.fill("100");
  await button("도구 실행").click();
  await expect(
    page.getByRole("region", { name: "도구 실행 결과" }),
  ).toContainText("75.0%");
  await shot("settings-builtin");
  await id("settings-usage").click();
  await expect(id("usage-builtin")).toHaveText("2건");
  await expect(id("usage-total")).toHaveText("총 2건");
  await id("settings-account").click();
  await expect(id("account-action")).toHaveText("사번 로그인");
  await shot("settings-account");
  await id("settings-privacy").click();
  await expect(id("clear-chats")).toHaveText("사용량 지우기");
  await id("clear-chats").click();
  await expect(id("clear-chats-confirm")).toHaveText("사용량 지우기");
  await id("clear-chats-confirm").click();
  await expect(id("clear-chats")).toBeDisabled();
  await id("settings-usage").click();
  await expect(id("usage-total")).toHaveText("총 0건");
  await id("settings-close").click();
  await expect(
    page.locator(".sidebar-bottom").getByTestId("settings"),
  ).toBeVisible();
  await expect(id("composer")).toBeVisible();
  await id("composer").fill("목표 1000개 실적 783개 달성률과 잔여 수량 계산해");
  await id("composer").press("Enter");
  await expect(id("approval")).toBeVisible();
  await expect(id("tool-activity")).toHaveCount(0);
  await id("approval")
    .getByRole("button", { name: "확인하고 실행 승인" })
    .click();
  await expect(id("tool-summary")).toContainText("완료 1건");
  await id("tool-activity").locator("summary").press("Enter");
  await expect(id("tool-call")).toContainText("생산 달성률 계산");
  await expect(id("tool-call")).not.toContainText("production_rate");
  await expect(page.locator(".turn").last()).not.toContainText(
    /응답 시간|소요 시간|경과 시간|[0-9]\s*(?:초|ms)/u,
  );
  await expect(id("tool-call")).toContainText('{"target":1000,"actual":783}');
  await expect(id("result-summary")).toContainText("78.3%");
  await expect(id("result-summary")).toContainText("217");
  await id("tool-activity")
    .locator("summary")
    .evaluate(async (el) => {
      await Promise.all(
        el
          .getAnimations({ subtree: true })
          .filter((a) => a.effect?.getTiming().iterations === 1)
          .map((a) => a.finished.catch(() => {})),
      );
    });
  await shot("activity-calculation");
  await id("new-chat").click();
  await id("composer").fill("2026-11-31 P91A LMS 목표량");
  await id("composer").press("Enter");
  await expect(page.locator('.turn [data-phase="failed"]')).toHaveCount(1);
  await expect(id("approval")).toHaveCount(0);
  await shot("invalid-day");
  await id("composer").fill("서한 MCP 지표 목록");
  await id("composer").press("Enter");
  await expect(
    page.getByText(/지정 라인의 검사 상세 건수/).first(),
  ).toBeVisible();
  await shot("catalog");
  await checkPreferences(page, shot, "kr.io.factor.workspace.seohan.pc");
  assert.deepEqual(faults, []);
  console.log(
    "PASS field and report profile, wrong fingerprint, built-in MCP 78.3% and manual 75%, login control, workday guard, offline catalogue, settings and usage reset",
  );
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) child.kill();
  await wait(500);
  if (temp.startsWith(join(tmpdir(), "factor-field-test-")))
    rmSync(temp, {
      recursive: true,
      force: true,
      maxRetries: 15,
      retryDelay: 200,
    });
}

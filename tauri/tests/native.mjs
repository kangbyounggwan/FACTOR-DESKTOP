// Runs a *new* Windows test process, isolated from the installed user's WebView.
// HTTPS fixture interception covers application IPC/renderer behavior only.
// Internal DNS, CORS, TLS, live SSE and authentication must be verified on site.
import { chromium, expect } from "@playwright/test";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { rm } from "node:fs/promises";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { createServer } from "node:net";
import { prepareSigned } from "./signed-fixture.mjs";
import { exerciseLatency } from "./latency.mjs";
import { frames, bytes } from "./fixtures/journal.mjs";
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const signed =
  process.argv.length === 3 && process.argv[2] === "--signed-fixture"
    ? prepareSigned()
    : null;
const exe = path.resolve(
  signed?.exe ||
    process.argv[2] ||
    "artifacts/verify-" + version + "/FACTOR Seohan Verify.exe",
);
const expected = signed ? "signed" : process.argv[3] || "verify";
assert.ok(
  !!signed || ["cloud", "verify"].includes(expected),
  "Only Cloud and isolated verification profiles can be tested",
);
const out = path.resolve(".cache", "native-" + expected);
mkdirSync(out, { recursive: true });
const port = await new Promise((resolve, reject) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
  s.once("error", reject);
});
const dir = mkdtempSync(path.join(os.tmpdir(), "factor-test-"));
const child = spawn(exe, [], {
  windowsHide: true,
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: dir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      "--remote-debugging-port=" +
      port +
      " --remote-debugging-address=127.0.0.1",
  },
});
let browser, page, report, exitError;
child.on("error", (e) => {
  exitError = e;
});
const nativeWindow = (action, handle) =>
  promisify(execFile)(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "tests/window-fixture.ps1",
      "-ProcessId",
      String(child.pid),
      "-TestExecutable",
      exe,
      "-Action",
      action,
      ...(handle ? ["-WorkspaceHandle", String(handle)] : []),
    ],
    { timeout: 12000, windowsHide: true },
  );
let testingPreview = false;
const faults = [],
  observed = new WeakSet(),
  allowedFailures = new Set();
function watch(page) {
  if (observed.has(page)) return;
  observed.add(page);
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => faults.push("JS " + e.message));
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (
      res.status() >= 400 &&
      !allowedFailures.has(res.status() + " " + url.pathname)
    )
      faults.push("HTTP " + res.status() + " " + url.pathname);
  });
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    // WebView2 attempts its frame initialization in the script-free preview.
    // Allow just the expected sandbox denial on this page during that assertion.
    if (
      testingPreview &&
      page === report &&
      msg.text() ===
        "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set."
    )
      return;
    const location = msg.location().url;
    const u = location?.startsWith("https:") ? new URL(location) : null;
    if (
      u?.hostname === "report.invalid" &&
      u.pathname.endsWith("/auth/chat-token") &&
      [401, 403, 404].some(
        (status) =>
          allowedFailures.has(status + " " + u.pathname) &&
          msg.text().includes(String(status)),
      )
    )
      return;
    faults.push("Console " + msg.text().slice(0, 220));
  });
}
const snapshot = (p, name) =>
  p.screenshot({ path: path.join(out, name + ".png"), scale: "css" });
async function screens(name, selector) {
  const original = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    dpr: devicePixelRatio,
  }));
  const cdp = await page.context().newCDPSession(page);
  const cases =
    name === "home"
      ? [
          [2048, 1090, 1.25],
          [1230, 815, 1],
          [1024, 680, 1.25],
          [900, 640, 1.5],
          [800, 600, 2],
        ]
      : [[800, 600, 2]];
  try {
    for (const [width, height, deviceScaleFactor] of cases) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor,
        mobile: false,
      });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
      if (name === "today") await expect(testId("today-tasks")).toBeVisible();
      const metrics = await page.evaluate((sel) => {
        const target = document.querySelector(sel);
        const b = target.getBoundingClientRect();
        const sections = Array.from(
          document.querySelectorAll(
            ".shell,.content,.conversation,.today-panel,.turn-details,.sidebar,.setup,.mcp-layout,.composer,.top,.catalog,.service,.catalog-details,.connection-header",
          ),
        ).filter((el) => el.clientWidth > 0);
        const overflow = sections
          .filter((el) => el.scrollWidth > el.clientWidth + 2)
          .map((el) => [el.className, el.scrollWidth - el.clientWidth]);
        return {
          caption: [
            ...document.querySelectorAll(".window-controls button"),
          ].map((el) => el.getBoundingClientRect().toJSON()),
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
          overflow,
          visible: b.top >= 0 && b.bottom <= innerHeight + 1,
          clippedY: sections
            .filter((el) => el.scrollHeight > el.clientHeight + 2)
            .map((el) => [el.className, el.scrollHeight - el.clientHeight]),
        };
      }, selector);
      // WebView2 rounds device pixels on fractional scale factors.
      assert(
        Math.abs(metrics.width - width) <= 1 &&
          Math.abs(metrics.height - height) <= 1,
        JSON.stringify(metrics),
      );
      assert(Math.abs(metrics.dpr - deviceScaleFactor) < 0.02);
      assert.equal(metrics.caption.length, 3);
      for (const box of metrics.caption)
        assert(box.width >= 32 && box.height >= 32 && box.top <= 1);
      assert(Math.abs(metrics.caption.at(-1).right - metrics.width) <= 1);
      if (name === "home")
        assert(metrics.visible, "Composer must be reachable at " + width);
      if (name === "approval")
        await expect(
          testId("approval").locator("button.primary"),
        ).toBeInViewport();
      if (name.startsWith("server-stdio")) {
        const fit = await pluginDialog().evaluate((el) => {
          const inner = el.querySelector(".plugin-dialog-inner");
          const actions = el
            .querySelector(".plugin-dialog-actions")
            .getBoundingClientRect();
          const hidden = [
            ...el.querySelectorAll(
              "input,textarea,select,.plugin-dialog-hint,.plugin-dialog-error",
            ),
          ].filter((n) => {
            const b = n.getBoundingClientRect();
            return (
              b.bottom > actions.top + 1 ||
              b.top < inner.getBoundingClientRect().top ||
              b.width > inner.clientWidth
            );
          });
          return {
            hidden: hidden.length,
            scroll: inner.scrollHeight - inner.clientHeight,
          };
        });
        assert(
          fit.hidden === 0 && fit.scroll <= 1,
          name + " inputs covered by actions " + JSON.stringify(fit),
        );
      }
      await snapshot(page, name + "-" + width);
      if (name === "settings")
        await expect(testId("apply-endpoints")).toBeInViewport({ ratio: 1 });
      assert.deepEqual(metrics.overflow, [], name + " overflow at " + width);
      if (name === "home" && width === 1230)
        assert.deepEqual(metrics.clippedY, [], "Unexpected scroll at startup");
    }
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
    // WebView2 can acknowledge the protocol call before the restored resize
    // event reaches Vue. Don't toggle a panel using the last emulated width.
    await page.waitForFunction(
      ({ width, height, dpr }) =>
        Math.abs(innerWidth - width) <= 1 &&
        Math.abs(innerHeight - height) <= 1 &&
        Math.abs(devicePixelRatio - dpr) < 0.02,
      original,
    );
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        ),
    );
  }
}
const button = (label, p = page) =>
  p.getByRole("button", { name: label, exact: true });
const clickTitle = (name) =>
  page.locator('button[title="' + name + '"]').click();
const testId = (name) => page.getByTestId(name);
const pluginDialog = () => testId("plugin-dialog");
async function modalShot(step, name) {
  const dialog = pluginDialog();
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("data-modal", step);
  await dialog.evaluate(async (el) => {
    await document.fonts.ready;
    await Promise.all(el.getAnimations().map((a) => a.finished));
    await Promise.all(
      [...el.querySelectorAll("img")].map((img) => img.decode()),
    );
  });
  assert(
    await dialog.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return (
        el.matches(":modal") &&
        el.contains(document.activeElement) &&
        b.top >= -1 &&
        b.bottom <= innerHeight + 1 &&
        b.left >= -1 &&
        b.right <= innerWidth + 1 &&
        el.scrollWidth <= el.clientWidth + 1
      );
    }),
    "Dialog must be in view and own focus: " + step,
  );
  await snapshot(page, name);
}
const phase = async (name) =>
  expect(page.locator(".turn .phase").last()).toHaveAttribute(
    "data-phase",
    name,
    { timeout: 12500 },
  );
const ask = async (text) => {
  const c = testId("composer");
  await c.fill(text);
  await c.press("Enter");
};
const newChat = () => testId("new-chat").click();
// Capture only the synthetic test page's write, never the user's clipboard.
async function testCopy(label, expected) {
  await page.evaluate(() => {
    window.originalClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.testWrittenText = text;
        },
      },
    });
  });
  try {
    await button(label).first().click();
    await expect
      .poll(() => page.evaluate(() => window.testWrittenText))
      .toBe(expected);
    // Some managed WebViews disallow clipboard writes. Never read or write
    // the Windows clipboard when exercising the keyboard fallback.
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => {
        throw new Error("Denied in fixture");
      };
    });
    await button(label).first().click();
    const manual = page.locator(".copy-control .manual textarea");
    await expect(manual).toBeFocused();
    await expect(manual).toHaveValue(expected);
    assert(
      await manual.evaluate(
        (el) =>
          el.readOnly &&
          el.selectionStart === 0 &&
          el.selectionEnd === el.value.length,
      ),
    );
    await manual.press("Escape");
    await expect(manual).toHaveCount(0);
    await expect(button(label).first()).toBeFocused();
  } finally {
    await page.evaluate(() => {
      if (window.originalClipboard)
        Object.defineProperty(navigator, "clipboard", window.originalClipboard);
      else delete navigator.clipboard;
      delete window.testWrittenText;
      delete window.originalClipboard;
    });
  }
}
const answer = () => page.locator(".answer-text").last();
const loginButton = () =>
  page
    .locator('[data-testid="open-pending"]')
    .or(page.getByRole("button", { name: /사내 로그인 · 선택한 리포트 열기/ }))
    .first();
async function nextReport() {
  await expect
    .poll(
      () => {
        report = browser
          .contexts()
          .flatMap((ctx) => ctx.pages())
          .find((p) => p.url().startsWith("https://tauri.localhost"));
        return !!report;
      },
      { timeout: 12000 },
    )
    .toBe(true);
  watch(report);
  return report;
}
async function signin(sabun) {
  await report.locator("input[autocomplete=username]").fill(sabun);
  await report.locator("input[type=password]").fill("fixture");
  await report.locator("button[type=submit]").click();
  await expect(page.locator(".shell")).toHaveAttribute(
    "data-signed-in",
    "true",
    { timeout: 11000 },
  );
  const storage = await report.evaluate(() =>
    ["factor-report.session", "factor-report.user"].map((k) => [
      !!sessionStorage.getItem(k),
      !!localStorage.getItem(k),
    ]),
  );
  assert.deepEqual(
    storage,
    [
      [true, false],
      [true, false],
    ],
    "Sign-in must belong only to the open report window",
  );
}
async function openPlugins() {
  await expect(page.locator('.sidebar [title="MCP 도구 연결"]')).toHaveCount(0);
  await testId("settings").click();
  await expect(page.locator("#workspace-nav.settings-side")).toHaveCount(1);
  await expect(page.locator(".sidebar, #workspace-panel")).toHaveCount(0);
  await expect(testId("toggle-right")).toHaveCount(0);
  await expect(testId("settings-general")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await testId("settings-plugins").click();
  await expect(testId("settings-plugins")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator("main h1").first()).toHaveText("환경설정");
  await expect(testId("settings-plugins")).toBeFocused();
}
async function catalogTests() {
  // Keep the directory usable when offline. No server requests, discovery or OAuth on browse.
  const traffic = [];
  const record = (r) => {
    const url = new URL(r.url());
    // The frame checks its native placement on viewport changes. Exempt only
    // that local IPC command, keeping discovery and external images forbidden.
    if (
      url.origin === "http://ipc.localhost" &&
      decodeURIComponent(url.pathname) === "/plugin:window|is_maximized"
    )
      return;
    if (/^https?:/.test(r.url()))
      traffic.push(
        url.hostname + (url.hostname === "ipc.localhost" ? url.pathname : ""),
      );
  };
  page.on("request", record);
  try {
    const list = testId("mcp-catalog");
    const search = page.getByLabel("기본 MCP 검색");
    const rows = list.locator("[data-service]");
    const details = (id) =>
      list.locator('[data-service="' + id + '"] .service-row').click();
    const before = await page.locator(".server-list button").count();
    await testId("my-servers").click();
    await testId("browse-catalog").click();
    const total = testId("browse-catalog").locator("span");
    const count = expected === "cloud" ? 4 : 0;
    await expect(total).toHaveText(String(count));
    await expect(rows).toHaveCount(count);
    await expect(list).not.toContainText("연동 요청 내용 복사");
    await expect(list).not.toContainText("관리자 승인 필요");
    await expect(list).not.toContainText("Google");
    await expect(list).not.toContainText("Figma");
    await expect(button("서버 추가")).toHaveCount(0);
    await snapshot(page, "mcp-catalog");
    await screens("catalog", ".catalog");
    if (expected === "cloud") {
      await expect(search).toBeFocused();
      assert.deepEqual(
        await rows.evaluateAll((nodes) => nodes.map((n) => n.dataset.service)),
        ["linear", "github", "learn", "cloudflare"],
      );
      const assets = await rows
        .locator(".glyph img")
        .evaluateAll(async (images) => {
          await Promise.all(images.map((img) => img.decode()));
          return images.map((img) => img.currentSrc);
        });
      assert.equal(new Set(assets).size, 4);
      assert(
        assets.every((url) => /^data:image\/(svg\+xml|png)[;,]/.test(url)),
      );
      await search.fill("구글");
      await expect(rows).toHaveCount(0);
      await button("전체 목록 보기").click();
      await expect(search).toBeFocused();
      await search.fill("피그마");
      await expect(rows).toHaveCount(0);
      await search.press("Escape");
      await button("업무·협업", list).click();
      await expect(rows).toHaveCount(1);
      await button("전체", list).click();
      await search.fill("github");
      await details("github");
      await screens("catalog-details", "#details-github");
      await testCopy("주소 복사", "https://api.githubcopilot.com/mcp/");
      await button("추가 양식에 입력").click();
      await expect(page.getByPlaceholder("서버 이름")).toHaveValue("GitHub");
      await expect(
        page.getByPlaceholder("https://example.com/mcp"),
      ).toHaveValue("https://api.githubcopilot.com/mcp/");
      await modalShot("server-add", "server-github");
      await button("취소", pluginDialog()).click();
      await expect(pluginDialog()).toHaveCount(0);
      await expect(search).toHaveValue("github");
      await expect(button("추가 양식에 입력")).toBeFocused();
      await search.press("Escape");
      await expect(rows).toHaveCount(4);
      await testId("my-servers").click();
    } else {
      await expect(search).toHaveCount(0);
      await expect(testId("catalog-access")).toContainText("일반 설정 열기");
      await expect(
        list.getByRole("group", { name: "서비스 분류" }),
      ).toHaveCount(0);
      await button("내 연결에서 생산 계산기 열기").click();
      await expect(button("연결하고 도구 조회")).toBeFocused();
    }
    await expect(page.locator(".server-list button")).toHaveCount(before);
    assert.deepEqual(traffic, []);
    console.log(
      "PASS approval-only catalog: eligible rows, counts, local tools separate, no discovery or automatic traffic",
    );
  } finally {
    page.off("request", record);
  }
}
// Change only the disposable test WebView's clock. Never set the host's time.
function setTaskDate([day, hour, minute]) {
  const Original = (window.factorTestDate ??= Date);
  const date = new Original();
  date.setDate(date.getDate() + day);
  const at = date.setHours(hour, minute, 0, 0);
  window.Date = class extends Original {
    constructor(...args) {
      super(...(args.length ? args : [at]));
    }
    static now() {
      return at;
    }
  };
  window.dispatchEvent(new Event("focus"));
}
async function taskClock(day, hour, minute) {
  await page.evaluate(setTaskDate, [day, hour, minute]);
}
async function dailyTests() {
  const panel = testId("today-tasks"),
    input = testId("new-todo"),
    time = testId("todo-time"),
    daily = testId("todo-daily"),
    rows = testId("todo-row"),
    alarm = testId("todo-reminder");
  const id = await page.evaluate(
    async () =>
      (await window.__TAURI_INTERNALS__.invoke("workspace")).identifier,
  );
  const local = path.join(dir, id, "daily-v1");
  const files = () => readdirSync(local).filter((f) => f.endsWith(".dat"));
  await expect(panel).toHaveAttribute("aria-busy", "false");
  await expect(testId("today-retry")).toHaveCount(0);
  await taskClock(0, 7, 50);
  const title = "주간 생산 실적 확인";
  await input.fill(title);
  await daily.check();
  await button("할 일 추가").click();
  await expect(panel.getByRole("alert")).toContainText(/시간/);
  await expect(time).toBeFocused();
  await time.fill("08:00");
  await expect(testId("today-scope")).toContainText("Windows");
  await input.press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(daily).not.toBeChecked();
  await expect(time).toHaveValue("");
  await expect(testId("today-saving")).toHaveCount(0);
  await expect(testId("today-retry")).toHaveCount(0);
  await expect.poll(() => files().length).toBe(1);
  assert(
    !readFileSync(path.join(local, files()[0])).includes(Buffer.from(title)),
  );
  await input.fill("지나간 반복 예약");
  await time.fill("07:45");
  await daily.check();
  await input.press("Enter");
  await expect(testId("today-count")).toHaveText("완료 0 / 1");
  await expect(rows.filter({ hasText: "지나간 반복 예약" })).toContainText(
    "내일",
  );
  await expect(alarm).toHaveCount(0);
  await button("지나간 반복 예약 삭제").click();
  await expect(panel.locator(".daily-warning")).toContainText("매일");
  await button("삭제", panel).click();
  await input.fill("출하 목록 검토");
  await time.fill("14:00");
  await input.press("Enter");
  await input.fill("교대 인수인계 정리");
  await time.fill("16:30");
  await daily.check();
  await input.press("Enter");
  await expect(rows.first()).toContainText(title);
  await expect(rows.first()).toContainText("10분 남음");
  await expect(rows.nth(1)).toContainText("14:00");
  await snapshot(page, "daily-schedule");
  await screens("daily-schedule", ".today-panel");
  await testId("toggle-right").click();
  await taskClock(0, 8, 0);
  await expect(alarm).toContainText(title);
  await expect(panel).toHaveCount(0);
  await testId("reminder-later").click();
  await expect(alarm).toHaveCount(0);
  await taskClock(0, 8, 9);
  await expect(alarm).toHaveCount(0);
  await taskClock(0, 8, 10);
  await expect(alarm).toContainText(title);
  await snapshot(page, "daily-hidden");
  await testId("reminder-open").click();
  await expect(
    panel.getByRole("checkbox", { name: title, exact: true }),
  ).toBeFocused();
  await expect(alarm).toHaveCount(0);
  await button(title + " 수정").click();
  await expect(testId("edit-todo-daily")).toBeChecked();
  await expect(testId("edit-todo-time")).toHaveValue("08:00");
  await testId("edit-todo-time").fill("08:30");
  await snapshot(page, "daily-edit");
  await button("저장", panel).click();
  await taskClock(0, 8, 30);
  await expect(alarm).toContainText("08:30");
  await snapshot(page, "daily-reminder");
  await screens("daily-reminder", ".today-reminder");
  await testId("reminder-done").click();
  await expect(testId("today-count")).toHaveText("완료 1 / 3");
  await expect(testId("today-saving")).toHaveCount(0);
  await expect(testId("today-retry")).toHaveCount(0);
  // A fresh WebView resets page globals. Keep the test on this PC's local
  // date so completion is read for the same day before restoring the clock.
  await page.reload();
  await page.waitForSelector(".shell[data-track]");
  await taskClock(0, 8, 31);
  // Reload forgets the explicit panel preference. Reopen explicitly so the
  // following compact 800px check keeps the panel on screen.
  if (await panel.count()) await testId("toggle-right").click();
  await testId("toggle-right").click();
  await expect(panel).toHaveAttribute("aria-busy", "false");
  await expect(rows).toHaveCount(2);
  await expect(testId("today-count")).toHaveText("완료 1 / 2");
  await expect(panel).not.toContainText("출하 목록 검토");
  await expect(alarm).toHaveCount(0);
  await taskClock(1, 0, 0);
  await expect(testId("today-count")).toHaveText("완료 0 / 2");
  await taskClock(1, 8, 35);
  await expect(alarm).toContainText(title);
  await testId("reminder-dismiss").click();
  await taskClock(1, 8, 36);
  await expect(alarm).toHaveCount(0);
  for (const name of [title, "교대 인수인계 정리"]) {
    await button(name + " 삭제").click();
    await button("삭제", panel).click();
  }
  await expect(rows).toHaveCount(0);
  await expect.poll(() => files()).toEqual([]);
  await expect(testId("today-retry")).toHaveCount(0);
  await page.evaluate(() => {
    window.Date = window.factorTestDate;
    delete window.factorTestDate;
    window.dispatchEvent(new Event("focus"));
  });
  console.log(
    "PASS scheduled one-off, encrypted daily storage, tomorrow, snooze, hidden panel, edit, reload, day reset, resume and removal",
  );
}

async function employeeTasks(action) {
  const panel = testId("today-tasks");
  await expect(page.locator(".shell")).toHaveAttribute(
    "data-signed-in",
    "true",
  );
  const opened = await panel.count();
  if (!opened) await testId("toggle-right").click();
  await expect(panel).toHaveAttribute("aria-busy", "false");
  await expect(testId("today-retry")).toHaveCount(0);
  const privateA = "검증 사용자 A 반복 일정",
    privateB = "검증 사용자 B 반복 일정";
  const title = action === "A" ? privateA : privateB;
  if (action !== "A") await expect(panel).not.toContainText(privateA);
  if (action === "restore") {
    await expect(panel).toContainText(privateB);
    await button(privateB + " 삭제").click();
    await button("삭제", panel).click();
    await expect(panel).not.toContainText(privateB);
  } else {
    await expect(panel).not.toContainText(title);
    const time = await page.evaluate(
      () => String((new Date().getHours() + 3) % 24).padStart(2, "0") + ":30",
    );
    await testId("new-todo").fill(title);
    await testId("todo-time").fill(time);
    await testId("todo-daily").check();
    await expect(testId("today-scope")).toContainText("로그인");
    await testId("new-todo").press("Enter");
    await expect(testId("todo-row").filter({ hasText: title })).toHaveCount(1);
  }
  await expect(testId("today-saving")).toHaveCount(0);
  await expect(testId("today-retry")).toHaveCount(0);
  if (!opened) await testId("toggle-right").click();
}

async function todayTests() {
  const panel = testId("today-tasks"),
    input = testId("new-todo"),
    rows = testId("todo-row");
  await expect(
    panel.getByRole("heading", { name: "오늘 할 일" }),
  ).toBeVisible();
  await expect(panel.getByText("작업 진행")).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  const sample = "오후 출하 계획 검토";
  await input.fill("  ");
  await expect(button("할 일 추가")).toBeDisabled();
  await input.fill(sample);
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(rows).toHaveCount(0);
  await input.press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(input).toHaveValue("");
  await input.fill("오후  출하  계획 검토");
  await button("할 일 추가").click();
  await expect(panel.getByRole("alert")).toContainText("이미");
  await expect(rows).toHaveCount(1);
  await input.fill("금일 업무 인수인계");
  await button("할 일 추가").click();
  await button(sample + " 수정").click();
  const editor = page.getByLabel("할 일 제목 수정");
  await expect(editor).toBeFocused();
  const renamed = "오후 출하 계획 확인";
  await editor.fill(renamed);
  await editor.press("Enter");
  const checkbox = panel.getByRole("checkbox", { name: renamed, exact: true });
  await checkbox.press("Space");
  await expect(checkbox).toBeChecked();
  await expect(testId("today-count")).toHaveText("완료 1 / 2");
  await snapshot(page, "today");
  await screens("today", ".today-panel");
  await button("완료 1개", panel).click();
  await expect(checkbox).not.toBeVisible();
  await button("완료 1개", panel).click();
  await checkbox.press("Space");
  await expect(testId("today-count")).toHaveText("완료 0 / 2");
  await button(renamed + " 삭제").click();
  await button("취소", panel).click();
  await expect(rows).toHaveCount(2);
  await button(renamed + " 삭제").click();
  await button("삭제", panel).click();
  await expect(rows).toHaveCount(1);
  await input.fill("미입력 할 일");
  await testId("composer-plugins").click();
  await expect(testId("settings-plugins")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await testId("settings-close").click();
  await newChat();
  await expect(rows).toHaveCount(1);
  await expect(input).toHaveValue("미입력 할 일");
  await input.fill("");
  await expect(testId("composer")).toHaveValue("");
  await expect(page.locator(".recent-list button")).toHaveCount(0);
  assert(
    !(await page.evaluate(() =>
      /금일 업무 인수인계|미입력 할 일/.test(
        JSON.stringify([localStorage, sessionStorage]),
      ),
    )),
  );
  await button("금일 업무 인수인계 삭제").click();
  await button("삭제", panel).click();
  await expect(rows).toHaveCount(0);
  await panel.locator(".add-suggestion").first().click();
  await expect(rows).toHaveCount(1);
  await expect(testId("composer")).toHaveValue("");
  console.log(
    "PASS Today tasks: IME, duplicate, add, edit, completion, reopen, delete, quick add, page and thread persistence, no chat or storage writes",
  );
}
async function railAndDraft() {
  const rail = testId("conversation-rail");
  const ticks = rail.locator(".tick");
  await expect(ticks).toHaveCount(2);
  // Exercise the real calculator, harness and WebView, including the compact
  // targets which appear when many rounds occupy one visible screen.
  for (let i = 0; i < 10; i++) {
    await ask(
      "목표 " + (900 + 50 * i) + "개, 생산 " + (850 + 43 * i) + "개 달성률",
    );
    await phase("approval");
    await button("확인하고 실행 승인").click();
    await phase("done");
  }
  await expect(ticks).toHaveCount(12);
  await expect(ticks.last()).toHaveAttribute("aria-current", "location");
  const list = page.locator(".transcript");
  const offset = () => list.evaluate((el) => el.scrollTop);
  const total = await offset();
  assert(total > 500, "Long conversation should scroll");
  await ticks.nth(4).hover();
  const preview = testId("rail-preview");
  await expect(preview).toContainText("목표 1000개, 생산 936개");
  await expect(preview).toContainText("93.6%");
  await button("북마크 추가").click();
  await expect(ticks.nth(4)).toHaveClass(/pin/);
  await expect(button("북마크 해제")).toHaveAttribute("aria-pressed", "true");
  await snapshot(page, "rail");
  await ticks.first().click();
  await expect.poll(offset).toBeLessThan(29);
  await expect(ticks.first()).toHaveAttribute("aria-current", "location");
  await ticks.first().focus();
  await ticks.first().press("ArrowDown");
  await expect(ticks.nth(1)).toBeFocused();
  await expect(preview).toContainText("125개");
  await page.keyboard.press("End");
  await expect(ticks.last()).toBeFocused();
  await page.keyboard.press("b");
  await expect(ticks.last()).toHaveClass(/pin/);
  await page.keyboard.press("Enter");
  await expect.poll(offset).toBeGreaterThan(total - 5);
  await testId("toggle-nav").click();
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await expect(rail).toBeVisible();
  await ticks.nth(4).hover();
  await expect(preview).toContainText("93.6%");
  await testId("toggle-right").click();
  await expect(testId("today-tasks")).toHaveCount(0);
  await ticks.nth(6).hover();
  await expect(preview).toContainText("목표 1100개");
  await snapshot(page, "focus-rail");
  const before = await offset();
  await page.mouse.wheel(0, -320);
  await expect.poll(offset).toBeLessThan(before - 60);
  await testId("toggle-nav").click();
  await testId("toggle-right").click();
  await expect(testId("todo-row")).toHaveCount(2);
  await clickTitle("대화 검색");
  const field = page.getByLabel("최근 대화 검색");
  await field.fill("생산 936개");
  await expect(page.locator(".recent-list button")).toHaveCount(1);
  await field.fill("아무 대화에도 없는 낱말");
  await expect(page.locator(".recent-list button")).toHaveCount(0);
  await field.press("Escape");
  console.log(
    "PASS 12-turn conversation rail, wheel, preview, bookmarks, click and keyboard jumps, collapsed side panels, search",
  );
  if (expected === "cloud") {
    await expect(testId("include-answer")).toHaveCount(0);
    return;
  }
  await testId("include-answer").first().click();
  const editor = testId("draft-editor");
  await expect(editor).toBeVisible();
  await expect(editor).toContainText("78.3%");
  await expect(testId("report-section")).toHaveCount(1);
  await testId("include-answer").first().click();
  await expect(testId("report-section")).toHaveCount(1);
  await page.locator(".paper .pick summary").click();
  await page.locator(".paper .pick button").first().click();
  await expect(testId("report-section")).toHaveCount(2);
  await expect(testId("draft-paper")).toContainText("125.0%");
  await page.getByLabel("보고서 제목").fill("교대조 생산 실적");
  await expect(page.locator(".report-attachment").first()).toContainText(
    "교대조 생산 실적",
  );
  await page
    .getByLabel("보고서 본문")
    .fill("잔여 물량을 확인하고 다음 교대조에 전달합니다.");
  await ticks.first().click();
  await expect.poll(offset).toBeLessThan(29);
  await page.locator(".paper-scroll").evaluate((el) => {
    el.scrollTop = 0;
  });
  await snapshot(page, "draft-report");
  await screens("draft", ".paper");
  await page.emulateMedia({ media: "print" });
  try {
    await expect(page.locator(".sidebar")).not.toBeVisible();
    await expect(testId("composer")).not.toBeVisible();
    await expect(page.locator(".paper h3.print-copy")).toHaveText(
      "교대조 생산 실적",
    );
    await expect(page.locator(".paper p.print-copy")).toBeVisible();
  } finally {
    await page.emulateMedia({ media: "screen" });
  }
  await button("초안 목록").click();
  await expect(testId("draft-history")).toBeVisible();
  await expect(page.locator(".draft-row")).toContainText("교대조 생산 실적");
  await snapshot(page, "draft-history");
  await page.locator(".draft-row").click();
  await expect(page.getByLabel("보고서 본문")).toHaveValue(/다음 교대조/);
  await expect(ticks.nth(4)).toHaveClass(/pin/);
  await button("2번째 답변 제외").click();
  await expect(testId("report-section")).toHaveCount(1);
  if (!(await page.locator(".sidebar").isVisible()))
    await testId("toggle-nav").click();
  await clickTitle("보고서 생성");
  await expect(page.getByLabel("보고서 제목")).toHaveValue("");
  await expect(testId("report-section")).toHaveCount(0);
  await expect(page.locator(".setup")).toHaveCount(0);
  assert(
    !(await page.evaluate(() =>
      /교대조 생산 실적|다음 교대조/.test(
        JSON.stringify([localStorage, sessionStorage]),
      ),
    )),
  );
  await clickTitle("오늘 할 일");
  await expect(testId("todo-row")).toHaveCount(2);
  console.log(
    "PASS direct report editor, two real answers, print isolation, private history, remove and new draft",
  );
}
async function windowTests() {
  let handle;
  const state = async () =>
    JSON.parse((await nativeWindow("WindowState", handle)).stdout);
  const size = testId("window-maximize");
  const drag = testId("window-drag");
  await expect(testId("window-controls")).toBeVisible();
  await expect(drag).toHaveAttribute("data-tauri-drag-region", "");
  const before = await state();
  handle = before.handle;
  assert(Number.isSafeInteger(handle) && handle > 0);
  assert(!before.minimized && !before.maximized);
  assert(
    before.topInset <= before.sideInset + 3,
    "Native title bar should be absent: " + JSON.stringify(before),
  );
  await testId("composer").fill("창 제어 중 유지할 초안");
  await size.click();
  await expect(size).toHaveAccessibleName("이전 크기로 복원");
  assert((await state()).maximized, "Maximize must resize the native frame");
  await snapshot(page, "maximized");
  await size.click();
  await expect(size).toHaveAccessibleName("최대화");
  const restored = await state();
  assert(!restored.maximized && Math.abs(restored.width - before.width) <= 2);
  await drag.dblclick();
  await expect(size).toHaveAttribute("data-maximized", "true");
  await page.locator(".top h1").dblclick();
  await expect(size).toHaveAttribute("data-maximized", "false");
  await testId("window-minimize").click();
  await expect.poll(async () => (await state()).minimized).toBe(true);
  await nativeWindow("RestoreWorkspace", handle);
  await expect.poll(async () => (await state()).minimized).toBe(false);
  await expect(testId("composer")).toHaveValue("창 제어 중 유지할 초안");
  await testId("composer").fill("");
  await testId("window-close").hover();
  await expect(testId("window-close")).toHaveCSS(
    "background-color",
    "rgb(196, 43, 28)",
  );
  await snapshot(page, "window-buttons");
  await page.mouse.move(70, 140);
  console.log(
    "PASS integrated caption, maximize and restore, title double click, minimize and restore, draft retained",
  );
}
async function closeWorkspace() {
  const close = testId("window-close");
  await expect(close).toBeVisible();
  await close.click({ noWaitAfter: true }).catch((e) => {
    if (!page.isClosed()) throw e;
  });
  await expect.poll(() => child.exitCode, { timeout: 8000 }).toBe(0);
  console.log(
    "PASS closing the integrated caption exits the native test process",
  );
}
async function checkShellPalette() {
  // Keep the navigation and task panel distinct from the white conversation.
  // The caption shares the task panel's edge only while the panel is open.
  if (await page.evaluate(() => matchMedia("(forced-colors: active)").matches))
    return;
  const bg = (node, rgb) => expect(node).toHaveCSS("background-color", rgb);
  const nav = page.locator(".sidebar");
  const white = "rgb(255, 255, 255)";
  await bg(page.locator(".workspace"), white);
  if (await nav.isVisible()) {
    await bg(nav, "rgb(245, 245, 245)");
    await expect(nav).toHaveCSS("border-right-color", "rgb(229, 229, 229)");
    const current = nav.locator("nav [aria-current=page]");
    await testId("window-drag").hover();
    await bg(current, "rgb(227, 227, 227)");
    await current.hover();
    await bg(current, "rgb(217, 217, 217)");
    const create = testId("new-chat");
    await create.hover();
    await bg(create, "rgb(234, 233, 234)");
    await testId("window-drag").hover();
    await bg(create, white);
  }
  await bg(testId("today-tasks"), "rgb(250, 250, 250)");
  await bg(testId("today-tasks").locator(".create"), white);
  await expect(page.locator(".side-panel")).toHaveCSS(
    "border-left-color",
    "rgb(212, 212, 216)",
  );
  await expect(page.locator(".top")).toHaveCSS(
    "box-shadow",
    /rgb\(245, 245, 245\).*rgb\(212, 212, 216\)/,
  );
  console.log("PASS panel backgrounds, borders, active and hover colors");
}
async function shellTests() {
  await snapshot(page, "home");
  await screens("home", "#question");
  const defaultRight = await page.evaluate(() => innerWidth >= 1060);
  await expect(testId("toggle-right")).toHaveAttribute(
    "aria-expanded",
    String(defaultRight),
  );
  if (!defaultRight) await testId("toggle-right").click();
  await expect(testId("today-tasks")).toBeVisible();
  await checkShellPalette();
  await testId("toggle-right").click();
  await expect(testId("today-tasks")).toHaveCount(0);
  await expect(page.locator(".top")).toHaveCSS("box-shadow", "none");
  await testId("toggle-right").click();
  await dailyTests();
  await todayTests();
  await testId("toggle-nav").click();
  await expect(testId("toggle-nav")).toHaveAttribute("aria-expanded", "false");
  await testId("toggle-nav").click();
  await testId("open-calculator").click();
  await expect(page.getByPlaceholder("목표 입력")).toBeFocused();
  await page.getByPlaceholder("목표 입력").fill("1000");
  await page.getByPlaceholder("실적 입력").fill("783");
  await button("달성률 계산").click();
  await page.getByText("78.3%", { exact: true }).first().waitFor();
  await page.getByText("잔여 217개").waitFor();
  await button("다시 계산").click();
  await expect(page.getByPlaceholder("목표 입력")).toBeFocused();
  await page.getByPlaceholder("목표 입력").fill("16");
  await page.getByPlaceholder("실적 입력").fill("1");
  await button("달성률 계산").click();
  await expect(page.locator(".calc .result")).toContainText("6.3%");
  await expect(page.locator(".calc .result")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(testId("open-calculator")).toBeFocused();
  await testId("starter-0").click();
  await phase("approval");
  await expect(testId("approval")).toContainText("783");
  await expect(testId("today-tasks")).toBeVisible();
  await expect(page.locator(".turn .approval")).toHaveCount(1);
  await snapshot(page, "approval");
  await screens("approval", '[data-testid="approval"]');
  await button("확인하고 실행 승인").click();
  await phase("done");
  await expect(answer()).toContainText("78.3%");
  await expect(answer()).toContainText("217");
  await expect(page.locator(".recent-list button")).toHaveCount(1);
  await snapshot(page, "result");
  await screens("result", ".result-summary");
  await testCopy("답변 복사", await answer().innerText());
  const firstPrompt = await page.locator(".question p").first().innerText();
  await testId("new-todo").fill("할 일 임시 제목");
  await button("할 일로 추가").click();
  await expect(testId("new-todo")).toHaveValue("할 일 임시 제목");
  await testId("new-todo").fill("");
  await button("할 일로 추가").click();
  await expect(testId("new-todo")).toHaveValue(firstPrompt);
  await expect(testId("todo-row")).toHaveCount(1);
  await testId("new-todo").press("Enter");
  await expect(testId("todo-row")).toHaveCount(2);
  await expect(page.locator(".turn")).toHaveCount(1);
  const draft = "초안은 전송하지 않음";
  await testId("composer").fill(draft);
  await button("질문 편집").click();
  await expect(testId("composer")).toHaveValue(draft);
  await newChat();
  await expect(testId("composer")).toHaveValue("");
  await page.locator(".recent-list button").filter({ hasText: "초안" }).click();
  await expect(testId("composer")).toHaveValue(draft);
  await testId("composer").fill("");
  await button("질문 편집").click();
  await expect(testId("composer")).toHaveValue(firstPrompt);
  await expect(page.locator(".turn")).toHaveCount(1);
  await ask("목표 100개, 생산 125개 달성률");
  await phase("approval");
  await button("확인하고 실행 승인").click();
  await phase("done");
  await expect(answer()).toContainText("목표 초과 25개");
  await expect(testId("result-summary")).toContainText("목표 초과");
  await expect(testId("result-summary")).toContainText("생산 125개");
  await expect(testId("result-summary")).toContainText("목표 100개");
  await expect(page.locator(".quantity-line i")).toHaveAttribute(
    "style",
    /80%/,
  );
  await expect(testId("result-summary")).toContainText("125.0%");
  await button("작업 보기").first().click();
  await expect(testId("result-summary")).toContainText("78.3%");
  await expect(testId("result-summary")).toContainText("잔여 수량 217개");
  await expect(page.locator(".quantity-line span")).toHaveAttribute(
    "style",
    /78\.3%/,
  );
  await button("최근 작업으로 돌아가기").click();
  await expect(testId("result-summary")).toContainText("125.0%");
  await snapshot(page, "conversation");
  await railAndDraft();
  console.log(
    "PASS per-thread drafts, answer copy, edit without sending, completed turn selection and excess output",
  );
  await newChat();
  await testId("starter-0").click();
  await button("승인 거부").click();
  await phase("cancelled");
  await expect(answer()).toContainText("실행하지 않았습니다");
  await ask("목표 1,000개 실적 800개 달성률");
  await phase("approval");
  await page.locator(".composer .stop-button").click();
  await phase("cancelled");
  await newChat();
  await testId("starter-2").click();
  await phase("done");
  await expect(answer()).toContainText("생산 달성률 계산");
  await openPlugins();
  await catalogTests();
  await button("연결하고 도구 조회").click();
  await page.getByLabel("목표 수량 (필수)").fill("100");
  await page.getByLabel("생산 수량 (필수)").fill("75");
  await button("고급 JSON 입력").click();
  const advanced = page.getByLabel("입력값 (JSON)");
  assert.deepEqual(JSON.parse(await advanced.inputValue()), {
    target: 100,
    actual: 75,
  });
  await advanced.fill("{bad json");
  await button("도구 실행").click();
  await page.getByRole("alert").filter({ hasText: /JSON/ }).first().waitFor();
  await advanced.fill('{"target":100,"actual":75}');
  await button("간편 입력으로 전환").click();
  await button("도구 실행").click();
  await expect(
    page.getByRole("region", { name: "도구 실행 결과" }),
  ).toContainText("75.0%");
  await snapshot(page, "mcp");
  await screens("mcp", ".mcp-layout");
  console.log(
    "PASS local stdio calculator, approval, rejection, cancel, recents, schema form and JSON recovery",
  );
}
async function cloudTests() {
  await expect(page.locator('button[title="보고서 이력"]')).toHaveCount(0);
  await button("서버 추가").click();
  await modalShot("server-add", "server-add");
  await expect(page.getByPlaceholder("서버 이름")).toBeFocused();
  await page.getByPlaceholder("서버 이름").fill("Fixture");
  await page
    .getByPlaceholder("https://example.com/mcp")
    .fill("http://example.invalid");
  await button("저장").click();
  await expect(pluginDialog().getByRole("alert")).toContainText("HTTPS");
  await expect(page.getByPlaceholder("https://example.com/mcp")).toBeFocused();
  await modalShot("server-add", "server-invalid");
  await page
    .getByPlaceholder("https://example.com/mcp")
    .fill("https://example.invalid/mcp");
  await button("저장").click();
  await modalShot("server-added", "server-added");
  await expect(page.locator(".server-list")).toContainText("Fixture");
  await button("확인", pluginDialog()).click();
  await expect(button("연결하고 도구 조회")).toBeFocused();
  await button("연결 삭제").click();
  await modalShot("server-delete", "server-delete");
  await page.keyboard.press("Escape");
  await expect(pluginDialog()).toHaveCount(0);
  await expect(page.locator(".server-list")).toContainText("Fixture");
  await page.getByPlaceholder("현재 화면에서만 사용").fill("test-memory-token");
  await testId("browse-catalog").click();
  await testId("my-servers").click();
  await expect(page.getByPlaceholder("현재 화면에서만 사용")).toHaveValue("");
  await page.getByPlaceholder("현재 화면에서만 사용").fill("test-memory-token");
  await page.reload();
  await openPlugins();
  await expect(page.locator(".server-list")).not.toContainText("Fixture");
  assert(
    !(await page.evaluate(() =>
      /test-memory-token|example\.invalid/.test(JSON.stringify(localStorage)),
    )),
  );
  console.log(
    "PASS cloud connections and tokens are ephemeral, no intranet report menu",
  );
  await button("서버 추가").click();
  await page.getByPlaceholder("서버 이름").fill("Local stdio fixture");
  await page.getByLabel("연결 방식").selectOption("stdio");
  await page.getByLabel("실행 파일 경로").fill(exe);
  await page.getByLabel("실행 인수 (JSON 배열)").fill("[false]");
  await button("저장").click();
  await expect(pluginDialog().getByRole("alert")).toContainText("문자열");
  await screens("server-stdio-validation", "dialog[open]");
  await page.getByLabel("실행 인수 (JSON 배열)").fill('["--production-mcp"]');
  await modalShot("server-add", "server-stdio");
  await screens("server-stdio", "dialog[open]");
  await button("저장").click();
  await button("확인", pluginDialog()).click();
  await button("연결하고 도구 조회").click();
  await nativeWindow("RejectLocal");
  await expect(page.getByRole("alert").first()).toContainText("취소");
  await button("연결하고 도구 조회").click();
  await nativeWindow("WaitLocal");
  await button("응답 대기 취소").click();
  await nativeWindow("ClosedLocal");
  await expect(page.getByRole("alert").first()).toContainText("호출 전에 취소");
  await expect(page.locator(".tool")).toHaveCount(0);
  await button("연결하고 도구 조회").click();
  await nativeWindow("AcceptLocal");
  await expect(page.locator(".tool")).toHaveCount(1);
  await page.locator(".tool").first().click();
  await page.getByLabel("목표 수량 (필수)").fill("100");
  await page.getByLabel("생산 수량 (필수)").fill("42");
  await button("도구 실행").click();
  await nativeWindow("AcceptLocal");
  await expect(
    page.getByRole("region", { name: "도구 실행 결과" }),
  ).toContainText("42.0%");
  await button("연결 삭제").click();
  await button("연결 삭제", pluginDialog()).click();
  await modalShot("server-deleted", "server-deleted");
  await button("확인", pluginDialog()).click();
  await expect(page.locator(".server-list")).not.toContainText(
    "Local stdio fixture",
  );
  await expect(page.locator(".mcp-result")).toHaveCount(0);
  console.log(
    "PASS Cloud form validation, add without connecting, delete confirmation, Escape, cleared tool data",
  );
  console.log(
    "PASS real Windows native rejection, cancel closes approval, approved stdio call to same local EXE",
  );
}
async function signedTests({ setProposal, count, claimed }) {
  const request = async (id, expectedPhase = "approval", overrides = {}) => {
    setProposal(signed.event(id, overrides));
    await ask("테스트 서명 읽기 " + id);
    await phase(expectedPhase);
  };
  await request("employee-rejected");
  await expect(testId("approval")).toContainText("서명 검증 계산기");
  await expect(testId("approval")).toContainText(
    '프로그램 인수 ["--production-mcp"]',
  );
  await expect(testId("approval")).toContainText("63");
  await expect(page.locator(".turn").last()).toContainText("검증 응답 완료");
  await snapshot(page, "signed-proposal");
  await button("승인 거부").click();
  await phase("cancelled");
  await request("native-rejected");
  const approve = async () => {
    await button("확인하고 실행 승인").click();
    await phase("confirming");
  };
  await approve();
  await nativeWindow("RejectLocal");
  await phase("cancelled");
  await request("cancel-pending-native");
  await page
    .locator(".turn .phase")
    .last()
    .evaluate((node) => {
      window.phaseHistory = [];
      window.trackPhase = new MutationObserver((changes) => {
        for (const change of changes)
          window.phaseHistory.push(change.oldValue, node.dataset.phase);
      });
      window.trackPhase.observe(node, {
        attributes: true,
        attributeFilter: ["data-phase"],
        attributeOldValue: true,
      });
    });
  await approve();
  await nativeWindow("WaitLocal");
  await page.locator(".composer .stop-button").click();
  await nativeWindow("ClosedLocal");
  await phase("cancelled");
  const states = await page.evaluate(() => {
    window.trackPhase.disconnect();
    return window.phaseHistory;
  });
  assert(
    states.includes("confirming") && !states.includes("running"),
    JSON.stringify(states),
  );
  console.log(
    "PASS cancellation during native confirmation never announces execution",
  );
  if (process.env.FACTOR_TEST_WAIT_FOR_MCP_EXPIRY === "1") {
    await request("native-timeout");
    await approve();
    await nativeWindow("WaitLocal");
    const startedAt = Date.now();
    await expect(answer()).toContainText("Windows 승인 시간 2분", {
      timeout: 132000,
    });
    assert(
      Date.now() - startedAt >= 110000,
      "native approval ended unexpectedly early",
    );
    await phase("cancelled");
    await nativeWindow("ClosedLocal");
    console.log(
      "PASS real 120-second Windows expiry closes the native dialog without execution",
    );
  }
  await request("revoked");
  await approve();
  await nativeWindow("WaitLocal");
  signed.setPolicy(false);
  await nativeWindow("AcceptLocal");
  await phase("failed");
  await expect(answer()).toContainText(/승인한|서명된/);
  signed.setPolicy(true, 1);
  await request("expired", "failed");
  await expect(testId("approval")).toHaveCount(0);
  signed.setPolicy(true);
  await request("wrong-schema", "approval", { schemaHash: "a".repeat(64) });
  await approve();
  await nativeWindow("AcceptLocal");
  await phase("failed");
  await expect(answer()).toContainText("입력 규격");
  await request("approved");
  const before = count();
  await approve();
  await nativeWindow("AcceptLocal");
  await phase("done");
  await expect(answer()).toContainText("63.0%");
  await expect(answer()).toContainText("보내지 않았습니다");
  await expect(page.locator(".turn").last()).toContainText("검증 응답 완료");
  assert.equal(
    count(),
    before,
    "A tool result must not be posted back to the model",
  );
  await snapshot(page, "signed-result");
  await request("approved", "failed");
  await expect(testId("approval")).toHaveCount(0);
  assert.deepEqual(
    claimed,
    ["wrong-schema", "approved"],
    "Only double-confirmed signed calls can claim a turn",
  );
  console.log(
    "PASS signed SSE proposal, retained text, app and Windows refusals, revocation during confirmation, expiry, schema mismatch, approved local process, no result upload, duplicate ID",
  );
  await openPlugins();
  const signedRow = page.locator('[data-service="direct-1"]');
  await expect(signedRow).toContainText("서명 검증 계산기");
  await expect(signedRow).not.toContainText("--production-mcp");
  await signedRow.locator(".service-row").click();
  await button("내 연결에서 열기").click();
  await expect(page.locator(".mcp-layout h3").first()).toHaveText(
    "서명 검증 계산기",
  );
  signed.setPolicy(false);
  await button("정책 새로고침").click();
  await expect(page.locator(".server-list")).not.toContainText(
    "서명 검증 계산기",
  );
  await testId("browse-catalog").click();
  await expect(signedRow).toHaveCount(0);
  signed.setPolicy(true, Math.floor(Date.now() / 1000) + 5);
  await testId("my-servers").click();
  await button("정책 새로고침").click();
  await testId("browse-catalog").click();
  await expect(signedRow).toBeVisible();
  await snapshot(page, "signed-catalog");
  await expect(signedRow).toHaveCount(0, { timeout: 8000 });
  await expect(page.locator(".server-list button")).toHaveCount(1);
  await expect(testId("browse-catalog").locator("span")).toHaveText("2");
  console.log(
    "PASS verified native policy lists the signed executable, hides it after revocation and expiry, keeps account grants",
  );
}
async function configureVerification() {
  await expect(button("서버 추가")).toHaveCount(0);
  await testId("settings-close").click();
  await clickTitle("보고서 이력");
  await expect(testId("draft-history")).toBeVisible();
  await expect(page.locator(".setup")).toHaveCount(0);
  await clickTitle("환경설정");
  await expect(page.locator("main h1").first()).toBeFocused();
  await snapshot(page, "settings");
  await screens("settings", ".setup");
  const scope = testId("data-scope");
  await expect(scope).not.toHaveAttribute("open", "");
  await scope.locator("summary").click();
  await expect(scope).toContainText("서한 사내");
  await expect(scope).toContainText("Supabase");
  await expect(scope).toContainText("실제 저장 위치");
  await scope.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await snapshot(page, "data-scope");
  await scope.locator("summary").click();
  const api = page.getByPlaceholder("https://report-api.example.com");
  await page.getByText("관리자 설정 붙여넣기", { exact: true }).click();
  const paste = page.getByLabel("서버 주소 설정 (JSON)");
  await paste.fill(
    '{"api":"https://report.invalid","chat":"https://chat.invalid/chat-api","unexpected":true}',
  );
  await button("주소 채우기").click();
  await expect(page.locator(".paste-addresses [role=alert]")).toBeVisible();
  await expect(paste).toHaveValue("");
  await paste.fill(
    '{"api":"https://report.invalid","chat":"https://chat.invalid/chat-api","storage":"https://files.invalid"}',
  );
  await button("주소 채우기").click();
  await expect(api).toHaveValue("https://report.invalid");
  await expect(testId("open-pending")).toHaveCount(0);
  await api.fill("http://api.invalid");
  await expect(
    page.getByPlaceholder("https://gateway.example.com/chat-api", {
      exact: true,
    }),
  ).toHaveValue("https://chat.invalid/chat-api");
  await button("주소 적용").click();
  await page.getByRole("alert").filter({ hasText: "HTTPS" }).waitFor();
  await expect(api).toBeFocused();
  await expect(api).toHaveAttribute("aria-invalid", "true");
  await api.fill("https://report.invalid");
  await button("주소 적용").click();
  await loginButton().waitFor();
  await expect(page.locator(".recent-list")).toHaveCount(0);
  await expect(testId("settings-general")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".shell")).toHaveAttribute(
    "data-signed-in",
    "false",
  );
  await snapshot(page, "configured");
  await button("연결 진단").click();
  await expect(page.locator('.diagnostics [data-failed="true"]')).toHaveCount(
    5,
    { timeout: 15000 },
  );
  await expect(page.locator("#diagnosis-title")).toBeFocused();
  await expect(testId("diagnostic-text")).not.toContainText(".invalid");
  await expect(testId("diagnostic-text")).toContainText("/auth/chat-token");
  await expect(testId("diagnostic-text")).toContainText("/runs");
  await snapshot(page, "diagnostics");
  await screens("diagnostics", ".diagnostics");
  await testCopy(
    "진단 요약 복사",
    await testId("diagnostic-text").textContent(),
  );
  await testId("edit-endpoints").click();
  await api.fill("https://new.invalid");
  await button("주소 적용").click();
  await expect(testId("replace-endpoints-confirm")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(testId("replace-endpoints-confirm")).toHaveCount(0);
  await button("변경 취소").click();
  await expect(testId("diagnostic-result")).toBeVisible();
  await expect(testId("pending-destination")).toHaveCount(0);
  console.log(
    "PASS HTTPS field focus, 5 offline checks, private summary, confirmed endpoint changes, direct report menu",
  );
}
async function verifyTests(ctx) {
  if (!signed) await configureVerification();
  let suggested;
  const sessionFor = (sabun) =>
    "dev." +
    Buffer.from(
      JSON.stringify({ sub: sabun, exp: Math.floor(Date.now() / 1000) + 600 }),
    ).toString("base64url") +
    ".fixture";
  let user = { sabun: "TEST123", name: "테스트", role: "USER" };
  let session = sessionFor(user.sabun),
    heldTicket;
  const ticket = () => "chat-fixture-" + user.sabun;
  const headers = { "Access-Control-Allow-Origin": "https://tauri.localhost" };
  let history = 0,
    tickets = 0,
    streams = 0,
    failTicket = 0,
    content = "normal",
    release;
  const docId = "b723165f-dc37-4d92-b677-72e61f84bfb3";
  const fixtureUrl = "https://files.invalid/fixture.pdf?fixture=1";
  const htmlUrl = "https://files.invalid/fixture.html?fixture=2";
  let pdfLookups = 0,
    htmlLookups = 0;
  const docRow = {
    id: docId,
    status: "succeeded",
    created_at: "2026-12-13T00:00:00Z",
    persona: "executive",
    request_text: "문서 열기 테스트",
    artifacts: { pdf: "fixture.pdf", html: "fixture.html" },
  };
  await ctx.route("https://files.invalid/**", async (r) => {
    if (r.request().headers().authorization)
      faults.push("Storage received report authorization");
    if (r.request().url() === htmlUrl) htmlLookups++;
    return r.fulfill({
      headers,
      contentType: "text/html",
      body: "<!doctype html><html><head><meta charset='utf-8'></head><body><h1>FACTOR DOCUMENT FIXTURE</h1><p>테스트 보고서입니다.</p></body></html>",
    });
  });
  await ctx.route("https://outside.invalid/**", async (r) => {
    faults.push("Unexpected external document request");
    return r.abort();
  });
  const expectHeader = (r, token) => {
    if (r.request().headers().authorization !== "Bearer " + token)
      faults.push(
        "Missing or wrong authorization on " +
          new URL(r.request().url()).pathname,
      );
  };
  const sse = (events) =>
    events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join("") +
    "data: [DONE]\n\n";
  const turnJournal = new Map(),
    claimed = [],
    queries = [];
  const sendFrames = (r, lines) =>
    r.fulfill({
      headers: { ...headers, "X-Factor-Harness": "3" },
      contentType: "text/event-stream",
      body: bytes(lines),
    });
  await ctx.route("https://chat.invalid/**", async (r) => {
    if (r.request().method() === "OPTIONS")
      return r.fulfill({
        headers: {
          ...headers,
          "Access-Control-Allow-Methods": "POST,GET",
          "Access-Control-Allow-Headers": "authorization,content-type",
        },
        status: 204,
      });
    expectHeader(r, ticket());
    const url = new URL(r.request().url());
    const path = url.pathname.match(
      /^\/chat-api\/api\/chat\/v3\/turns\/([0-9a-f-]+)\/(events|offer|claim|cancel)$/,
    );
    if (path) {
      const [, id, verb] = path;
      const entry = turnJournal.get(id);
      if (verb === "cancel")
        return r.fulfill({ headers, json: { status: "cancelled" } });
      if (!entry) return r.fulfill({ headers, status: 404 });
      if (verb === "events") {
        assert.equal(r.request().method(), "GET");
        const after = Number(url.searchParams.get("after"));
        queries.push(after);
        if (content === "reattach") {
          await new Promise((resolve) => {
            release = resolve;
          });
        }
        return sendFrames(r, entry.lines.slice(after));
      }
      assert.equal(r.request().method(), "POST");
      const { call_id, call_hash } = entry.read;
      assert.deepEqual(r.request().postDataJSON(), { call_id, call_hash });
      if (entry.state !== (verb === "offer" ? "ready" : "offered"))
        return r.fulfill({ headers, status: 409 });
      entry.state = verb === "offer" ? "offered" : "claimed";
      if (verb === "claim") claimed.push(call_id);
      return r.fulfill({
        headers,
        json: { turn_id: id, call_id, [entry.state]: true },
      });
    }
    if (
      new URL(r.request().url()).pathname === "/chat-api/api/chat/v2/stream"
    ) {
      streams++;
      if (content === "hold" || content === "defer") {
        const aborted = content === "hold";
        await new Promise((resolve) => {
          release = resolve;
        });
        if (aborted) return r.abort("aborted").catch(() => {});
      }
      const input = r.request().postDataJSON();
      assert.equal(input.harness_version, 3);
      assert(
        !turnJournal.has(input.client_turn_id),
        "A question must never be re-posted",
      );
      if (!input.message.includes("테스트")) faults.push("Unexpected message");
      const events = [
        { type: "trace", payload: { step: "생산 실적 확인" } },
        { type: "text", payload: { text: "검증 응답 " } },
        { type: "text", payload: { text: "완료" } },
      ];
      if (content === "proposal")
        events.push({
          type: "desktop_tool_call",
          payload: {
            version: 1,
            callId: "test",
            tool: "write",
            server: "invalid",
            schemaHash: "a".repeat(64),
            arguments: {},
          },
        });
      if (signed && suggested) events.push(suggested);
      if (content === "blocked") {
        events.push({ type: "done", payload: { status: "blocked_company" } });
        return r.fulfill({
          headers,
          contentType: "text/event-stream",
          body: sse(events),
        });
      }
      const lines = frames(
        input.client_turn_id,
        input.conversation_id || crypto.randomUUID(),
        events,
      );
      const read = lines
        .slice(0, -1)
        .map((line) => JSON.parse(line))
        .find((frame) => frame.type === "desktop_tool_call");
      turnJournal.set(input.client_turn_id, { lines, read, state: "ready" });
      if (content === "gap")
        return sendFrames(r, [lines[0], ...lines.slice(2)]);
      if (content === "cut" || content === "reattach")
        return sendFrames(r, lines.slice(0, 3));
      if (content === "repeat")
        return sendFrames(r, [...lines.slice(0, 3), ...lines.slice(2)]);
      return sendFrames(r, lines);
    }
    return r.fulfill({ headers, json: { conversations: [], more: false } });
  });
  const pluginCalls = [];
  let linked = true;
  await ctx.route("https://report.invalid/**", async (r) => {
    const u = new URL(r.request().url());
    let json = {};
    if (u.pathname.endsWith("/auth/methods"))
      json = { password: true, groupware: false };
    if (u.pathname.endsWith("/auth/login"))
      json = { access_token: session, user };
    if (u.pathname.endsWith("/auth/me")) json = user;
    if (u.pathname.endsWith("/coverage")) {
      json = {
        daily: Array.from({ length: 13 }, (_, i) => String(20261213 - i)),
        monthly: ["202612", "202611", "202610"],
      };
    }
    if (u.pathname.endsWith("/quality/lines"))
      json = {
        lines: [
          { code: "A01", name: "조립 1라인", ai: ["가공"] },
          { code: "A02", name: "조립 2라인", ai: ["열처리"] },
        ],
      };
    if (u.pathname.endsWith("/plugins") && r.request().method() === "POST") {
      expectHeader(r, session);
      const req = r.request().postDataJSON();
      pluginCalls.push(req);
      switch (req.action) {
        case "list":
          json = {
            links: [
              { service: "drive", state: "ready" },
              linked
                ? {
                    service: "figma",
                    state: "connected",
                    account: "design@example.invalid",
                  }
                : { service: "figma", state: "ready" },
            ],
          };
          break;
        case "tools":
          json = {
            tools: [
              {
                name: "figma_file",
                inputSchema: {
                  type: "object",
                  required: ["file"],
                  properties: {
                    file: { type: "string", title: "Figma 파일 링크 또는 키" },
                  },
                },
              },
            ],
          };
          break;
        case "call":
          json = {
            result: {
              파일: "FACTOR Desktop",
              페이지: ["업무 대화", "보고서", "플러그인"],
            },
          };
          break;
        case "disconnect":
          linked = false;
          json = { state: "ready" };
          break;
        case "start":
          json = { error: "unsupported_app" };
          break;
        default:
          json = { error: "disabled" };
      }
    }
    if (u.pathname.endsWith("/auth/chat-token")) {
      tickets++;
      expectHeader(r, session);
      if (failTicket) {
        allowedFailures.add(failTicket + " " + u.pathname);
        return r.fulfill({ headers, status: failTicket, json: {} });
      }
      json = { access_token: ticket(), expires_in: 600 };
      // Delay A's exchange until after a different employee signs in. A late
      // successful ticket must never satisfy B's chat or history requests.
      if (!signed && user.sabun === "TEST123") {
        await new Promise((resolve) => {
          heldTicket = resolve;
        });
        return r.fulfill({ headers, json }).catch(() => {});
      }
    }
    if (u.pathname.endsWith("/runs")) {
      history++;
      expectHeader(r, session);
      json = { runs: signed ? [] : [docRow] };
    }
    if (u.pathname.endsWith("/runs/" + docId)) {
      pdfLookups++;
      expectHeader(r, session);
      json = { run: docRow, download: { pdf: fixtureUrl, html: htmlUrl } };
    }
    return r.fulfill({ headers, json });
  });
  if (await testId("settings-close").count())
    await testId("settings-close").click();
  if (!signed) await expect(page.locator(".recent-list button")).toHaveCount(3);
  await clickTitle("보고서 이력");
  await expect(testId("report-viewport")).toBeVisible();
  await nextReport();
  await report.locator("input[autocomplete=username]").waitFor();
  // The report lives in the same native frame and has a separate ACL.
  const canAccessFrame = await report.evaluate(async () => {
    try {
      await window.__TAURI_INTERNALS__.invoke("plugin:window|is_maximized", {
        label: "workspace",
      });
      return true;
    } catch {
      return false;
    }
  });
  assert(!canAccessFrame, "Only the workspace webview may control the frame");
  assert(
    await report.evaluate(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke("plugin_request", {
          generation: 1,
          request: { action: "list" },
        });
        return false;
      } catch (e) {
        return /denied|not allowed|permission|forbidden/i.test(String(e));
      }
    }),
    "Report content cannot invoke workspace plugin commands",
  );
  const checkPanel = async () => {
    const rect = await testId("report-viewport").boundingBox();
    assert(rect && rect.y >= 42 && rect.height > 260);
    await expect
      .poll(async () => report.evaluate(() => Math.round(innerWidth)))
      .toBeCloseTo(Math.round(rect.width), -1);
    await expect
      .poll(async () => report.evaluate(() => Math.round(innerHeight)))
      .toBeCloseTo(Math.round(rect.height), -1);
    await expect(report.locator(".auth-brand")).not.toBeVisible();
  };
  await checkPanel();
  await testId("window-maximize").click();
  await expect(testId("window-maximize")).toHaveAttribute(
    "data-maximized",
    "true",
  );
  await checkPanel();
  await testId("window-maximize").click();
  await expect(testId("window-maximize")).toHaveAttribute(
    "data-maximized",
    "false",
  );
  await checkPanel();
  await testId("toggle-nav").click();
  await testId("toggle-right").click();
  await checkPanel();
  await testId("toggle-right").click();
  await testId("toggle-nav").click();
  await checkPanel();
  await report.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    );
  });
  await expect(report.locator("input[type=password]")).toBeInViewport();
  await snapshot(report, "login");
  console.log(
    "PASS isolated report view follows the workspace bounds across left and right panel changes",
  );
  await signin(user.sabun);
  await report.waitForURL("**/history");
  await expect.poll(() => history).toBeGreaterThan(0);
  if (!signed) {
    await employeeTasks("A");
    await checkPanel();
  }
  await clickTitle("보고서 생성");
  await report.waitForURL("**/generate");
  await expect(
    report.getByRole("heading", { name: "어떤 보고서를 만들까요?" }),
  ).toBeVisible();
  const kinds = report.getByRole("radio");
  const publish = report.getByRole("button", { name: "AI 보고서 생성" });
  await expect(kinds).toHaveCount(7);
  await expect(publish).toBeEnabled();
  await report.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    );
  });
  await snapshot(report, "generate");
  for (const i of [1, 2, 3, 4, 5, 6, 0]) {
    const item = kinds.nth(i);
    await item.focus();
    await item.press(i === 1 ? "Space" : "Enter");
    await expect(item).toHaveAttribute("aria-checked", "true");
    await expect(publish).toBeEnabled();
    if (i >= 3)
      await expect(report.locator(".gen .p-multiselect")).toBeVisible();
  }
  const options = report.locator(".gen .adv-toggle");
  await options.click();
  await expect(options).toHaveAttribute("aria-expanded", "true");
  await expect(report.locator("#req")).toBeVisible();
  await report.locator("#req").fill("설비별 이상 내역 확인");
  await options.click();
  await expect(options).toHaveAttribute("aria-expanded", "false");
  console.log(
    "PASS all seven generation types, coverage, line selector, keyboard and options without publishing",
  );
  await clickTitle("보고서 이력");
  await report.waitForURL("**/history");
  await expect(page.locator(".shell")).toHaveAttribute(
    "data-signed-in",
    "true",
  );
  console.log(
    "PASS report history to generation and back on the same login, no publishing",
  );
  if (!signed) {
    await openPlugins();
    const clickService = (id) =>
      page.locator('[data-service="' + id + '"] .service-row').click();
    await expect(
      page.locator('[data-service="figma"] .availability'),
    ).toHaveText("연결됨");
    const catalog = testId("mcp-catalog");
    await expect(testId("browse-catalog").locator("span")).toHaveText("2");
    await expect(catalog.locator("[data-service]")).toHaveCount(2);
    await expect(
      catalog.locator('[data-service="sheets"],[data-service="github"]'),
    ).toHaveCount(0);
    await expect(
      catalog.getByRole("button", { name: "Google", exact: true }),
    ).toContainText("1");
    await expect(
      catalog.getByRole("button", { name: "디자인", exact: true }),
    ).toContainText("1");
    await snapshot(page, "permitted-plugins");
    const searchPlugins = catalog.getByLabel("기본 MCP 검색");
    await searchPlugins.fill("구글");
    await expect(catalog.locator("[data-service]")).toHaveCount(1);
    await searchPlugins.press("Escape");
    await clickService("drive");
    await expect(testId("account-start")).toContainText("Google");
    await expect(testId("account-link")).not.toContainText("주소 복사");
    await snapshot(page, "account-google");
    await testId("account-start").click();
    await modalShot("consent", "account-google-consent");
    await testId("plugin-dialog-close").click();
    await expect(testId("account-start")).toBeFocused();
    assert.deepEqual(
      pluginCalls.map((q) => q.action),
      ["list"],
    );
    await clickService("figma");
    await expect(testId("account-link")).toContainText(
      "design@example.invalid",
    );
    await snapshot(page, "account-connected");
    await button("조회 도구 보기").click();
    await testId("account-link")
      .getByLabel(/Figma 파일 링크/)
      .fill("DesignExample");
    await button("조회하기").click();
    await expect(testId("account-result")).toContainText("업무 대화");
    await snapshot(page, "account-result");
    await testId("my-servers").click();
    await button("Figma · 연결됨").click();
    await button("연결 해제").click();
    await expect(pluginDialog()).toContainText("연결을 삭제할까요");
    await modalShot("unlink", "account-unlink");
    await page.keyboard.press("Escape");
    await expect(button("연결 해제")).toBeFocused();
    assert.equal(
      pluginCalls.filter((q) => q.action === "disconnect").length,
      0,
    );
    await button("연결 해제").click();
    await button("연결 해제 확인").click();
    await modalShot("disconnected", "account-disconnected");
    await button("확인", pluginDialog()).click();
    await expect(testId("account-start")).toContainText("Figma");
    await snapshot(page, "account-figma");
    assert.deepEqual(
      pluginCalls.map((q) => q.action),
      ["list", "tools", "call", "disconnect"],
    );
    assert.deepEqual(pluginCalls[2].arguments, { file: "DesignExample" });
    assert(!JSON.stringify(pluginCalls).includes(session));
    // Start is refused by the mock service, even though its latest list
    // still mentions Figma. Keep Drive and never launch an external login.
    await testId("account-start").click();
    await modalShot("consent", "account-figma-consent");
    await button("브라우저에서 로그인", pluginDialog()).click();
    await expect(testId("catalog-access")).toContainText("다시 확인");
    await expect(testId("browse-catalog").locator("span")).toHaveText("1");
    await expect(catalog.locator('[data-service="figma"]')).toHaveCount(0);
    await expect(catalog.locator('[data-service="drive"]')).toHaveCount(1);
    assert.deepEqual(
      pluginCalls.slice(-2).map((q) => q.action),
      ["start", "list"],
    );
    await modalShot("account-access", "account-unsupported");
    await expect(pluginDialog().locator("h2")).toHaveText(
      "Figma에 로그인하지 못함",
    );
    await expect(pluginDialog()).toContainText(
      "이 앱은 아직 지원되지 않습니다.",
    );
    await screens("account-unsupported", "dialog[open]");
    await button("닫기", pluginDialog()).click();
    await expect(pluginDialog()).toHaveCount(0);
    await snapshot(page, "permission-change");
    console.log(
      "PASS revoked service hidden despite stale list, unaffected account retained",
    );
    await testId("settings-close").click();
    console.log(
      "PASS report-only authentication, managed account list, Figma read and disconnect using mocked HTTPS",
    );
    await newChat();
    await ask("테스트 A 계정 통행증 대기");
    await phase("streaming");
    await expect.poll(() => typeof heldTicket).toBe("function");
    // WebView2 can replace the first DevTools target once an about:blank
    // opener is severed. Check targets on the new test process's own port.
    const pages = async () =>
      (
        await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()
      ).filter((t) => t.type === "page");
    const viewer = async (url) =>
      (await pages()).find(
        (p) =>
          p.url === url ||
          (url === "blob" && p.url.startsWith("blob:https://tauri.localhost/")),
      );
    const closeViewer = async (target) => {
      await fetch("http://127.0.0.1:" + port + "/json/close/" + target.id);
      await expect
        .poll(async () => (await pages()).some((p) => p.id === target.id))
        .toBe(false);
    };
    await clickTitle("보고서 이력");
    await report.waitForURL("**/history");
    await button("PDF", report).first().click();
    await expect.poll(() => pdfLookups).toBeGreaterThan(0);
    await expect
      .poll(async () => !!(await viewer(fixtureUrl)), {
        timeout: 8000,
        message: "Deferred about:blank should navigate to approved storage",
      })
      .toBe(true);
    await snapshot(report, "history");
    console.log(
      "PASS report PDF action produces a signed-URL request and a window with the exact mock storage address",
    );
    await closeViewer(await viewer(fixtureUrl));
    testingPreview = true;
    await button("열기", report).first().click();
    await report.waitForURL("**/runs/" + docId);
    await expect.poll(() => htmlLookups).toBeGreaterThan(0);
    await report
      .frameLocator("iframe")
      .first()
      .getByText("FACTOR DOCUMENT FIXTURE")
      .waitFor();
    await expect(
      report.locator('iframe[title="보고서 미리보기"]').first(),
    ).toHaveAttribute("sandbox", "allow-same-origin allow-modals");
    await snapshot(report, "preview");
    await button("HTML", report).first().click();
    await expect.poll(async () => !!(await viewer("blob"))).toBe(true);

    const denied = await report.evaluate(() => {
      const tab = window.open("https://outside.invalid/document", "_blank");
      return !tab || tab.closed;
    });
    assert(denied, "Unapproved document windows must be denied");
    await button("메뉴 열기", report).click();
    await button("사용 안내 및 계정 메뉴", report).click();
    await report.getByText("로그아웃", { exact: true }).first().click();
    await expect(page.locator(".shell")).toHaveAttribute(
      "data-signed-in",
      "false",
    );
    await expect.poll(async () => !!(await viewer("blob"))).toBe(false);
    await expect(page.locator(".recent-list button")).toHaveCount(0);
    user = { sabun: "TEST456", name: "테스트 2", role: "USER" };
    session = sessionFor(user.sabun);
    await signin(user.sabun);
    heldTicket();
    assert.equal(
      streams,
      0,
      "Employee A must not send a question under B's identity",
    );
    await clickTitle("보고서 이력");
    await report.waitForURL("**/history");
    testingPreview = false;
    console.log(
      "PASS storage HTML fetched without bearer, iframe rendering, blob viewer, external origin blocked, logout closes documents, employee A to B during a delayed ticket",
    );
  }
  await button("메뉴 열기", report).click();
  await button("업무 공간으로 돌아가기", report).click();
  await expect(testId("report-viewport")).toHaveCount(0);
  await newChat();
  await ask("테스트 생산 정보");
  await phase("done");
  await expect(answer()).toHaveText("검증 응답 완료");
  assert(tickets > 0 && streams === 1);
  if (signed)
    return signedTests({
      setProposal: (v) => {
        suggested = v;
      },
      count: () => streams,
      claimed,
    });
  await snapshot(page, "chat");
  if (!signed) {
    await employeeTasks("B");
    await clickTitle("환경설정");
    await expect(testId("diagnostic-result")).toBeVisible();
    await expect(page.locator(".connection-path")).toContainText(
      "사내 로그인 완료",
    );
    await clickTitle("업무 대화");
    console.log("PASS retained diagnosis after signing in and navigating back");
  }
  await clickTitle("보고서 이력");
  await report.waitForURL("**/history");
  await testId("back-chat").click();
  await expect(answer()).toHaveText("검증 응답 완료");
  await clickTitle("리포트 대화");
  await report.waitForURL("https://tauri.localhost/");
  const input = report.getByLabel("질문 입력", { exact: true });
  await input.fill("테스트 직접 질문");
  await input.press("Enter");
  await report.getByText("검증 응답 완료", { exact: true }).first().waitFor();
  await snapshot(report, "report-chat");
  assert.equal(streams, 2);
  await input.fill("테스트 직접 질문 두 번째");
  await input.press("Enter");
  await expect(report.locator('[data-chat-ai="done"]')).toHaveCount(2);
  const remoteRail = report.getByTestId("conversation-rail");
  await expect(remoteRail.locator(".tick")).toHaveCount(2);
  await remoteRail.locator(".tick").first().hover();
  await expect(report.getByTestId("rail-preview")).toContainText(
    "검증 응답 완료",
  );
  await button("북마크 추가", report).click();
  await expect(remoteRail.locator(".tick").first()).toHaveClass(/pin/);
  const drawer = await button("메뉴 열기", report).boundingBox();
  const title = await report.locator(".cv-title").boundingBox();
  assert(
    drawer && title && title.x >= drawer.x + drawer.width + 4,
    "The drawer button must leave the report conversation title readable",
  );
  await report.evaluate(async () => {
    const transitions = document
      .getAnimations()
      .filter((a) => a.effect?.getTiming().iterations !== Infinity);
    await Promise.allSettled(transitions.map((a) => a.finished));
  });
  await snapshot(report, "report-rail");
  assert.equal(streams, 3);
  console.log(
    "PASS same navigation rail and local bookmark in authenticated report chat",
  );
  console.log(
    "PASS report login to original history, return, desktop IPC streaming, direct report chat",
  );
  await testId("back-chat").click();
  await exerciseLatency({
    page,
    report,
    ask,
    phase,
    answer,
    snapshot,
    newChat,
    testCopy,
  });
  const beforeRecovery = streams;
  for (const mode of ["gap", "cut", "repeat"]) {
    content = mode;
    await ask("테스트 전송 복구 " + mode);
    await phase("done");
    await expect(answer()).toHaveText("검증 응답 완료");
  }
  assert.equal(streams, beforeRecovery + 3);
  assert.deepEqual(queries, [0, 3]);
  console.log(
    "PASS sealed native stream, gap repair, suffix replay, duplicate suppression with one model POST per turn",
  );
  content = "reattach";
  const previous = streams;
  await ask("테스트 접수된 답변 이어받기");
  await phase("streaming");
  await expect.poll(() => typeof release).toBe("function");
  await expect(answer()).toContainText("검증 응답");
  await page.reload();
  await expect(testId("harness-notice")).toContainText("답변을 이어 받습니다");
  release();
  release = undefined;
  await phase("done");
  await expect(answer()).toHaveText("검증 응답 완료");
  await expect(testId("approval")).toHaveCount(0);
  assert.equal(streams, previous + 1);
  console.log(
    "PASS authenticated workspace reload recovers the same sealed turn without sending another question",
  );
  content = "blocked";
  await ask("테스트 거부");
  await phase("failed");
  await expect(answer()).not.toContainText("검증 응답");
  content = "proposal";
  await ask("테스트 승인되지 않은 도구");
  await phase("failed");
  await expect(answer()).toContainText("실행하지 않았습니다");
  await expect(testId("approval")).toHaveCount(0);
  await newChat();
  content = "normal";
  for (let i = 0; i < 7; i++) {
    await ask("테스트 이전 생산 현황 " + (i + 1));
    await expect(page.locator(".turn")).toHaveCount(i + 1);
    await phase("done");
  }
  content = "defer";
  await ask("테스트 지연된 생산 현황");
  await phase("streaming");
  await expect.poll(() => typeof release).toBe("function");
  const scrollTop = () =>
    page.locator(".transcript").evaluate((el) => el.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(90);
  const firstTick = testId("conversation-rail").locator(".tick").first();
  await firstTick.click();
  release();
  release = undefined;
  await phase("done");
  await expect(answer()).toHaveText("검증 응답 완료");
  await expect(firstTick).toHaveAttribute("aria-current", "location");
  assert(
    (await scrollTop()) < 29,
    "Late reply must not pull the reader to the bottom",
  );
  console.log("PASS a late answer preserves the question selected on the rail");
  content = "hold";
  await ask("테스트 응답 대기 중 취소");
  await phase("streaming");
  await expect.poll(() => typeof release).toBe("function");
  await page.locator(".composer .stop-button").click();
  await phase("cancelled");
  release();
  release = undefined;
  await ask("테스트 강제 새로고침 전");
  await phase("streaming");
  await expect.poll(() => typeof release).toBe("function");
  await page.reload();
  await expect(page.locator(".shell")).toHaveAttribute(
    "data-signed-in",
    "true",
  );
  await expect(testId("harness-notice")).toContainText("응답 대기를 중단");
  content = "normal";
  await ask("테스트 새로고침 후 질문");
  await phase("done");
  await expect(testId("harness-notice")).toHaveCount(0);
  release();
  await expect(answer()).toHaveText("검증 응답 완료");
  console.log(
    "PASS a new workspace renderer cancels the old stream and submits a fresh turn",
  );
  await clickTitle("환경설정");
  await button("초기화").click();
  const confirm = page.getByTestId("reset-endpoints-confirm");
  if (await confirm.count()) await confirm.first().click();
  await page
    .getByRole("alert")
    .filter({ hasText: /세션을 종료한 뒤/ })
    .waitFor();
  console.log(
    "PASS blocked response clears partial answer, unknown proposal blocked, destination locked",
  );
  // A new renderer session must obtain its own ticket. Wait for terminal UI + observed rejection,
  // not an arbitrary delay or request count alone.
  await testId("settings-close").click();
  for (const code of [404, 401, 403]) {
    await newChat();
    await testId("composer").fill("이전 세션의 미전송 초안");
    if (code === 404) {
      const stale = await page.evaluate(async () => {
        try {
          await window.__TAURI_INTERNALS__.invoke("end_session", {
            generation: 0,
          });
          return "unexpected success";
        } catch (e) {
          return String(e);
        }
      });
      assert.match(stale, /로그인 상태가 변경/);
      const end = testId("end-session");
      await testId("new-todo").fill("이전 사용자 할 일");
      await testId("new-todo").press("Enter");
      await testId("new-todo").fill("이전 사용자의 초안");
      await end.click();
      await expect(testId("end-session-cancel")).toBeFocused();
      await snapshot(page, "end-session");
      await screens("session", ".end-prompt");
      await page.keyboard.press("Escape");
      await expect(page.locator(".end-prompt")).not.toBeVisible();
      await expect(testId("composer")).toHaveValue("이전 세션의 미전송 초안");
      await expect(testId("today-tasks")).toContainText("이전 사용자 할 일");
      await expect(end).toBeVisible();
      await end.click();
      await testId("end-session-confirm").click();
      await expect.poll(() => report.isClosed()).toBe(true);
      await expect(end).toHaveCount(0);
      await expect(testId("new-todo")).toHaveValue("");
      await expect(testId("todo-row")).toHaveCount(0);
    } else {
      await testId("end-session").click();
      await testId("end-session-confirm").click();
      await expect.poll(() => report.isClosed()).toBe(true);
    }
    await expect(page.locator(".shell")).toHaveAttribute(
      "data-signed-in",
      "false",
    );
    await expect(testId("composer")).toHaveValue("");
    await expect(page.locator(".recent-list button")).toHaveCount(0);
    await newChat();
    const before = streams,
      prior = tickets;
    failTicket = code;
    await ask("테스트 통행증 실패");
    await expect(testId("report-viewport")).toBeVisible();
    await nextReport();
    await report.locator("input[autocomplete=username]").waitFor();
    assert(
      await report.evaluate(() =>
        ["factor-report.session", "factor-report.user"].every(
          (key) => !sessionStorage.getItem(key) && !localStorage.getItem(key),
        ),
      ),
      "Credentials survived reopening the report",
    );
    await signin(user.sabun);
    await phase("approval");
    if (code === 404) {
      await employeeTasks("restore");
      console.log(
        "PASS employee schedule isolated on logout, A to B switch and same employee sign-in",
      );
    }
    assert.equal(
      streams,
      before,
      "Login on a shared PC must not send a pending prompt",
    );
    await button("질문 전송 확인").click();
    await phase("failed");
    await expect(answer()).toContainText(
      /받지 못했습니다|중단|로그인|사용할 수 없습니다/,
    );
    assert(tickets > prior, "Missing ticket request");
    assert.equal(streams, before, "Must not fall back to anonymous chat");
  }
  console.log(
    "PASS session invalidation, login resumes at confirmation, 401/403/404 tickets block all streams",
  );
  console.log(
    "PASS per-window login, cancelled exit keeps draft, explicit session exit clears drafts, login and user data",
  );
}
try {
  for (let i = 0; i < 100 && !browser; i++) {
    if (exitError) throw exitError;
    if (child.exitCode !== null)
      throw Error("Startup exited " + child.exitCode);
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
        timeout: 1200,
      });
    } catch {
      await wait(150);
    }
  }
  assert(browser, "WebView2 debugging session unavailable");
  const ctx = browser.contexts()[0];
  ctx.on("page", watch);
  page = ctx.pages()[0] || (await ctx.waitForEvent("page", { timeout: 6000 }));
  watch(page);
  await page.waitForSelector(".shell[data-track]");
  const shell = page.locator(".shell");
  const track = await shell.getAttribute("data-track"),
    verify = await shell.getAttribute("data-verification");
  assert.equal(
    track,
    expected === "cloud" ? "cloud" : "seohan",
    "Wrong product track",
  );
  assert.equal(
    verify,
    String(expected === "verify"),
    "Wrong verification environment",
  );
  console.log("Testing", track, verify, await page.title());
  if (!signed) await windowTests();
  if (!signed) await shellTests();
  if (expected === "cloud") await cloudTests();
  else await verifyTests(ctx);
  if (!signed) await closeWorkspace();
  assert.deepEqual(
    faults,
    [],
    "Unexpected renderer JS, HTTP or console errors",
  );
  console.log(
    "PASS " +
      expected +
      " native regression checks, no unexpected renderer errors",
  );
} catch (e) {
  console.error("Unexpected errors", faults);
  for (const [name, p] of [
    ["workspace", page],
    ["report", report],
  ])
    if (p && !p.isClosed()) {
      console.error(
        name,
        p.url(),
        (
          await p
            .locator("body")
            .innerText({ timeout: 1500 })
            .catch(() => "")
        ).slice(0, 650),
      );
      await snapshot(p, name + "-error").catch(() => {});
    }
  throw e;
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) child.kill();
  if (dir.startsWith(path.join(os.tmpdir(), "factor-test-"))) {
    for (let n = 0; n < 12; n++) {
      await wait(400);
      try {
        await rm(dir, { recursive: true, force: true });
        break;
      } catch {
        if (n === 11) {
          console.error("Test profile remains locked", dir);
          process.exitCode = 1;
        }
      }
    }
  }
  signed?.close();
}

// 메티스라이브 in Playwright: the settings page with the IPC boundary stubbed,
// and the real card page fed the way the Rust side feeds it. No screen is
// read, no program is watched and no request leaves the browser. Screens
// are written to .cache/research/advice.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const out = resolve(".cache/research/advice");
const harness = resolve(out, "harness");
const settingsRoot = resolve(out, "settings");
const cardRoot = resolve(out, "card");
mkdirSync(harness, { recursive: true });
const src = resolve("src").replaceAll(sep, "/");
writeFileSync(
  resolve(harness, "index.html"),
  `<!doctype html><html lang="ko"><head><meta charset="utf-8" /></head>
<body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>`,
);
writeFileSync(
  resolve(harness, "main.ts"),
  `import { createApp, h } from "vue";
import "${src}/style.css";
import "${src}/desktop.css";
import SettingsAdvice from "${src}/SettingsAdvice.vue";
createApp({
  render: () =>
    h("main", { style: "max-width:860px;margin:24px auto;padding:0 24px" }, [
      h(SettingsAdvice, { generation: 7, agents:true, onAgents: () => (window.qaAgents = true) }),
    ]),
}).mount("#app");
`,
);
const quiet = {
  configFile: false,
  envFile: false,
  plugins: [vue()],
  logLevel: "error",
};
await build({
  ...quiet,
  root: harness,
  cacheDir: resolve(out, "vite-settings"),
  build: { emptyOutDir: true, outDir: settingsRoot },
});
await build({
  ...quiet,
  cacheDir: resolve(out, "vite-card"),
  build: {
    emptyOutDir: true,
    outDir: cardRoot,
    rollupOptions: { input: "advice.html" },
  },
});

const browser = await chromium.launch({
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
  headless: true,
});
const problems = [];
const ctx = await browser.newContext({
  locale: "ko-KR",
  viewport: { width: 980, height: 900 },
  serviceWorkers: "block",
});
await ctx.route("**/*", async (r) => {
  const url = new URL(r.request().url());
  const base = {
    "https://settings.invalid": settingsRoot,
    "https://card.invalid": cardRoot,
  }[url.origin];
  const file = base && resolve(base, "." + decodeURIComponent(url.pathname));
  if (!file || !file.startsWith(base + sep)) {
    problems.push("unexpected request to " + url.origin);
    return r.abort();
  }
  if (!existsSync(file)) return r.fulfill({ status: 404 });
  return r.fulfill({ path: file });
});
const shot = (page, name) =>
  page.screenshot({ path: resolve(out, name + ".png"), fullPage: true });
const watch = (page) => {
  page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text().slice(0, 180));
  });
};

// Use the webview's measured content, not a constant CSS row height.
async function sizeOf(page, width = 392) {
  const [w, h, scale] = await page.evaluate(
    (width) => [
      ...window.__factorMeasure(width, Math.ceil(width * devicePixelRatio)),
      devicePixelRatio,
    ],
    width,
  );
  assert.ok(w > 0 && h > 0 && h < 3200);
  await page.setViewportSize({
    width: Math.ceil(w / scale),
    height: Math.ceil(h / scale),
  });
  const overflow = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        ".review,.findings,.none,.opinion,.detail,.line,.foot",
      ),
    ]
      .filter(
        (node) =>
          node.scrollHeight > node.clientHeight + 1 ||
          node.scrollWidth > node.clientWidth + 1,
      )
      .map((node) => node.className),
  );
  assert.deepEqual(overflow, [], "visible content at " + width + "px");
  return Math.ceil(h / scale);
}
{
  const page = await ctx.newPage();
  watch(page);
  const finding = (i, level) => ({
    rule: "rule_" + i,
    level,
    title: [
      "계좌 변경 요청",
      "실행 파일 첨부",
      "급한 송금 · 결제 요청",
      "금액",
    ][i],
    detail:
      i === 1
        ? "아주 긴 파일 이름의 견적서_2026년_12월_최종_수정본_확인필요.pdf.exe · 열기 전 보낸 사람에게 확인"
        : "기존 연락처로 전화해 확인 · 메일 회신으로 확인 금지",
  });
  await page.addInitScript(() => {
    window.__factorPending = {
      app: "Outlook",
      review: { level: null, verdict: "특이 사항 미발견", findings: [] },
    };
  });
  for (const n of [0, 1, 2, 3, 4]) {
    if (n === 0) await page.goto("https://card.invalid/advice.html");
    const levels = ["risk", "risk", "caution", "note"];
    await page.evaluate((card) => window.__factorAdvice(card), {
      app: "Microsoft Outlook",
      review: {
        level: n ? levels[0] : null,
        verdict: n ? "진행 보류 권장" : "특이 사항 미발견",
        findings: Array.from({ length: n }, (_, i) => finding(i, levels[i])),
      },
    });
    await expect(page.getByTestId("advice-finding")).toHaveCount(n);
    const height = await sizeOf(page, 340);
    const fit = await page.evaluate(() => {
      const foot = document.querySelector(".foot").getBoundingClientRect();
      return {
        scroll: document.documentElement.scrollHeight,
        wide: document.documentElement.scrollWidth,
        foot: foot.bottom,
      };
    });
    assert.ok(fit.scroll <= height, `n=${n} scroll ${fit.scroll} > ${height}`);
    assert.ok(fit.wide <= 340, `n=${n} width ${fit.wide}`);
    assert.ok(
      Math.abs(fit.foot - height) <= 1,
      `n=${n} footer ends at ${fit.foot}`,
    );
    if (n === 0)
      await expect(page.getByTestId("advice-none")).toHaveText(
        "이 PC의 기준에서 특이 사항을 찾지 못했습니다.",
      );
    if (n === 0 || n === 3) await shot(page, "card-" + n);
  }
  // Verify hit testing against wrapped content, including the full explanation.
  const review = {
    level: "caution",
    verdict: "확인 후 진행",
    findings: [finding(2, "caution")],
  };
  const long =
    "판단: 진행 보류 권장 · 거래처가 바뀐 계좌로 급히 송금을 요구하고 기존 연락처 확인을 피하도록 유도하는 문장이 함께 있음";
  for (const [name, opinion, extra, foot] of [
    ["ask", { state: "ask" }, 42, "PC 검토 결과"],
    ["asking", { state: "asking" }, 42, "PC 검토 결과"],
    [
      "answer",
      {
        state: "answer",
        lines: [
          { text: long.slice(0, 91), rows: 2 },
          { text: "확인: 기존 번호로 담당자에게 전화", rows: 1 },
          { text: "다음: 회신 · 송금 보류", rows: 1 },
        ],
      },
      30 + 40 + 22 + 22,
      "모델 의견은 참고용",
    ],
    [
      "failed",
      { state: "failed", why: "Claude 로그인 만료 · 설정 › AI 공급자 계정" },
      42,
      "PC 검토 결과",
    ],
    // The longest lines card.rs counts as one row, by kind of letter.
    [
      "rows",
      {
        state: "answer",
        lines: ["가".repeat(26), "W".repeat(26), "4".repeat(38)].map(
          (text) => ({ text, rows: 1 }),
        ),
      },
      30 + 22 * 3,
      "모델 의견은 참고용",
    ],
  ]) {
    await page.evaluate((card) => window.__factorAdvice(card), {
      app: "Microsoft Outlook",
      review,
      opinion,
      provider: name === "ask" ? "FACTOR" : "Claude Code",
    });
    await expect(page.getByTestId("advice-opinion")).toHaveAttribute(
      "data-state",
      opinion.state,
    );
    // The verdict of the rules stays as it was.
    await expect(page.getByTestId("advice-verdict")).toHaveText("확인 후 진행");
    await expect(page.locator(".foot")).toContainText(foot);
    for (const width of [270, 340, 392]) {
      const height = await sizeOf(page, width);
      const at = await page.evaluate(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const cut = [...document.querySelectorAll(".ask b, .ask span")].some(
          (e) =>
            e.scrollWidth > e.clientWidth + 1 &&
            getComputedStyle(e).display !== "inline",
        );
        const clipped = [...document.querySelectorAll('.line[data-rows="1"]')]
          .filter((e) => e.scrollHeight > e.clientHeight + 1)
          .map((e) => e.textContent.trim().slice(0, 8));
        const row = box(".opinion");
        const hit = (y) =>
          window.__factorHit(
            (row.x + row.width / 2) * devicePixelRatio,
            y * devicePixelRatio,
          );
        return {
          hit: hit(row.top + row.height / 2),
          above: hit(row.top - 1),
          below: hit(row.bottom + 1),
          clipped,
          row: box(".opinion").top,
          end: box(".opinion").bottom,
          foot: box(".foot").bottom,
          scroll: document.documentElement.scrollHeight,
          cut,
        };
      });
      assert.equal(at.hit, ["ask", "asking"].includes(name));
      assert.ok(!at.above && !at.below);
      assert.ok(
        at.end > at.row && at.end < at.foot && at.foot <= height + 1,
        name + " row not visible",
      );
      assert.ok(Math.abs(at.foot - height) <= 1, name + " footer " + at.foot);
      assert.ok(at.scroll <= height && !at.cut, name + JSON.stringify(at));
      assert.deepEqual(at.clipped, [], name);
    }
    await shot(page, "card-opinion-" + name);
  }
  console.log("PASS opinion row, waiting, answer and failure keep the sizes");
  for (const n of [4]) {
    const height = 12 + 40 + 52 * n + 30;
    await page.setViewportSize({ width: 340, height });
    await page.evaluate((card) => window.__factorAdvice(card), {
      app: "Microsoft Outlook",
      review: {
        level: "risk",
        verdict: "진행 보류 권장",
        findings: ["risk", "risk", "caution", "note"].map((level, i) =>
          finding(i, level),
        ),
      },
    });
    await expect(page.getByTestId("advice-opinion")).toHaveCount(0);
  }
  // A malformed review is ignored; the last good one stays.
  await page.evaluate(() =>
    window.__factorAdvice({ app: "x", review: { level: "loud" } }),
  );
  await expect(page.getByTestId("advice-finding")).toHaveCount(4);
  await expect(page.getByTestId("advice-verdict")).toHaveText("진행 보류 권장");
  await page.setViewportSize({ width: 285, height: 185 });
  assert.ok(
    await page.evaluate(
      () =>
        document.querySelector(".foot").getBoundingClientRect().bottom <=
          innerHeight &&
        document.querySelector(".findings").scrollHeight >
          document.querySelector(".findings").clientHeight,
    ),
  );
  await page.evaluate(() => window.__factorAdvice(null));
  await expect(page.getByTestId("advice-review")).toHaveCount(0);
  console.log("PASS card heights match the window for 0-4 findings");
  await page.close();
}

// The settings page.
{
  const page = await ctx.newPage();
  watch(page);
  await page.addInitScript(() => {
    window.qa = { requests: [], watching: true, claude: false };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace" },
        currentWebview: { label: "workspace", windowLabel: "workspace" },
      },
      transformCallback: () => 1,
      unregisterCallback() {},
      async invoke(cmd, args) {
        if (cmd !== "advice_watch") throw "unexpected " + cmd;
        const request = args.request;
        qa.requests.push(request);
        if (request.kind === "status") return { settingsKey: "a".repeat(64) };
        if (request.kind === "apps")
          return {
            watching: false,
            claude: qa.claude,
            apps: [
              { file: "OUTLOOK.EXE", name: "Microsoft Outlook" },
              { file: "chrome.exe", name: "Google Chrome" },
            ],
          };
        if (request.kind === "check" && qa.pause)
          await new Promise((resolve) => {
            qa.resume = resolve;
          });
        if (request.kind === "check")
          return {
            claude: qa.claude,
            opinion: request.model
              ? {
                  state: "answer",
                  lines: [
                    {
                      text: "기존 연락처로 계좌 변경 사실을 확인하세요.",
                      rows: 1,
                    },
                  ],
                }
              : undefined,
            watching: true,
            review: {
              level: "risk",
              verdict: "진행 보류 권장",
              findings: [
                {
                  rule: "account_change",
                  level: "risk",
                  title: "계좌 변경 요청",
                  detail: "기존 연락처로 전화해 확인 · 메일 회신으로 확인 금지",
                },
                {
                  rule: "urgent_payment",
                  level: "caution",
                  title: "급한 송금 · 결제 요청",
                  detail: "요청자 · 결재 절차 확인 후 진행",
                },
              ],
            },
          };
        if (request.kind === "start")
          return { watching: qa.watching, claude: qa.claude };
        return { watching: false, claude: qa.claude };
      },
    };
  });
  await page.goto("https://settings.invalid/index.html");
  const id = (k) => page.getByTestId(k);
  const last = () => page.evaluate(() => qa.requests.at(-1));
  await expect(id("advice-state")).toHaveText("꺼짐");
  assert.deepEqual(await page.evaluate(() => qa.requests.map((r) => r.kind)), [
    "status",
    "apps",
  ]);
  await expect(id("advice-on")).toBeDisabled();
  await expect(id("advice-applied-empty")).toBeVisible();
  await expect(id("advice-candidate")).toHaveCount(2);
  await shot(page, "settings-empty");
  await id("advice-candidate")
    .filter({ hasText: "Microsoft Outlook" })
    .getByTestId("advice-add")
    .click();
  await expect(id("advice-app")).toHaveCount(1);
  await expect(id("advice-candidate")).toHaveCount(1);
  assert.deepEqual(await last(), { kind: "stop" });
  await id("advice-on").click();
  await expect(id("advice-consent")).toContainText("이 PC에서만 검토");
  await expect(id("advice-consent")).toContainText("같은 계정");
  await expect(id("advice-settings")).toContainText(
    "저장하거나 전송하지 않습니다",
  );
  await expect(id("advice-consent-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(id("advice-consent")).toHaveCount(0);
  await expect(id("advice-on")).toBeFocused();
  await id("advice-on").click();
  await id("advice-consent-ok").click();
  await expect(id("advice-state")).toHaveText("켜짐");
  await expect(id("advice-app")).toContainText("검토 중");
  assert.deepEqual(await last(), {
    kind: "start",
    apps: ["OUTLOOK.EXE"],
    domains: [],
    always: false,
  });
  await expect(id("advice-off")).toBeFocused();
  await id("advice-domains-edit").click();
  await id("advice-domains-input").fill("example.com, 서한");
  await id("advice-domains-save").click();
  await expect(id("advice-domains")).toContainText("도메인 형식 확인");
  await id("advice-domains-input").fill("example.com, www.example.co.kr");
  await id("advice-domains-save").click();
  await expect(id("advice-domains-summary")).toHaveText(
    "example.com · example.co.kr",
  );
  await expect(id("advice-domains-edit")).toBeFocused();
  await id("advice-always-toggle").click();
  await expect(id("advice-always-toggle")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  assert.deepEqual(await last(), {
    kind: "start",
    apps: ["OUTLOOK.EXE"],
    domains: ["example.com", "example.co.kr"],
    always: true,
  });
  await id("advice-trial-input").fill(
    "거래처 결제 계좌가 변경되었습니다. 오늘 중 새 계좌로 송금 부탁드립니다.",
  );
  await id("advice-check").click();
  await expect(id("advice-settings").getByTestId("advice-verdict")).toHaveText(
    "진행 보류 권장",
  );
  await expect(id("advice-settings").getByTestId("advice-finding")).toHaveCount(
    2,
  );
  assert.equal((await last()).kind, "check");
  assert.deepEqual((await last()).domains, ["example.com", "example.co.kr"]);
  await shot(page, "settings-on");
  const stored = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("factor.advice." + "a".repeat(64))),
    );
  const saved = {
    on: true,
    apps: [{ file: "OUTLOOK.EXE", name: "Microsoft Outlook" }],
    domains: ["example.com", "example.co.kr"],
    always: true,
    opinion: false,
    model: "factor",
  };
  assert.deepEqual(await stored(), saved);
  await expect(id("advice-model")).toHaveValue("factor");
  await expect(id("advice-model").locator("option")).toHaveCount(1);
  await expect(id("advice-opinion-state")).toHaveText("꺼짐");
  await expect(id("advice-check-model")).toHaveCount(0);
  await id("advice-trial-input").fill("새 계좌로 오늘 중에 송금 부탁드립니다.");
  await expect(id("advice-review")).toHaveCount(0);
  await id("advice-opinion-toggle").click();
  await expect(id("advice-opinion-consent")).toContainText(
    "FACTOR 공통 Claude API",
  );
  await expect(id("advice-opinion-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(id("advice-opinion-toggle")).toBeFocused();
  assert.equal((await stored()).opinion, false);
  await id("advice-opinion-toggle").click();
  await shot(page, "settings-opinion-consent");
  await id("advice-opinion-ok").click();
  await expect(id("advice-opinion-state")).toHaveText("켜짐");
  await expect(id("advice-lead")).toContainText("선택한 글만");
  assert.equal((await last()).model, "factor");
  await id("advice-check").click();
  assert.ok(!("model" in (await last())));
  await id("advice-check-model").click();
  await expect(id("advice-opinion")).toContainText("FACTOR 의견");
  assert.equal((await last()).model, "factor");
  await shot(page, "settings-opinion");
  await page.evaluate(() => (qa.pause = true));
  await id("advice-check-model").click();
  await expect(id("advice-check-model")).toBeDisabled();
  await id("advice-trial-input").dispatchEvent("compositionstart");
  await expect(id("advice-check")).toBeDisabled();
  await page.evaluate(() => {
    qa.resume();
    qa.pause = false;
  });
  await id("advice-trial-input").dispatchEvent("compositionend");
  await id("advice-trial-input").fill("바뀐 문구");
  await expect(id("advice-review")).toHaveCount(0);
  await id("advice-opinion-connect").click();
  assert.equal(await page.evaluate(() => window.qaAgents), true);
  await page.evaluate(() => (qa.claude = true));
  await id("advice-rescan").click();
  await expect(id("advice-model").locator("option")).toHaveCount(7);
  await id("advice-model").selectOption("claude-opus-5-5");
  await expect(id("advice-opinion-state")).toHaveText("꺼짐");
  await expect(id("advice-check-model")).toHaveCount(0);
  await id("advice-opinion-toggle").click();
  await expect(id("advice-opinion-consent")).toContainText(
    "본인 Claude Code의 Opus 5.5",
  );
  await id("advice-opinion-ok").click();
  await id("advice-check-model").click();
  assert.equal((await last()).model, "claude-opus-5-5");
  await expect(id("advice-opinion")).toContainText("Claude Code 의견");
  await page.evaluate(() => (qa.claude = false));
  await id("advice-rescan").click();
  await expect(id("advice-opinion-state")).toHaveText("연결 필요");
  await expect(id("advice-check-model")).toHaveCount(0);
  await id("advice-opinion-toggle").click();
  assert.ok(!("opinion" in (await last())));
  await id("advice-model").selectOption("factor");
  assert.deepEqual(await stored(), saved);
  await expect(id("advice-opinion-state")).toHaveText("꺼짐");
  // A start the Rust side refuses shows as a failure with a retry.
  await page.evaluate(() => (qa.watching = false));
  await id("advice-always-toggle").click();
  await expect(id("advice-state")).toHaveText("시작 실패");
  await expect(id("advice-error")).toHaveText(
    "메티스라이브를 시작하지 못했습니다. 다시 켜 주세요.",
  );
  await page.evaluate(() => (qa.watching = true));
  await id("advice-retry").click();
  await expect(id("advice-state")).toHaveText("켜짐");
  // Taking the last program off ends the mode.
  await id("advice-app-menu").click();
  await id("advice-remove").click();
  await expect(id("advice-applied-empty")).toBeVisible();
  await expect(id("advice-state")).toHaveText("꺼짐");
  assert.deepEqual(await last(), { kind: "stop" });
  await expect(id("advice-candidate")).toHaveCount(2);
  // Narrow: each row's button goes under its name, nothing scrolls sideways.
  await page.setViewportSize({ width: 420, height: 900 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(wide <= 420, "no sideways scroll: " + wide);
  await shot(page, "settings-narrow");
  console.log(
    "PASS settings: add, consent, start, domains, always, trial, failure, removal",
  );
  await page.close();
}

await browser.close();
assert.deepEqual(problems, []);
console.log("PASS no page errors or outside requests");

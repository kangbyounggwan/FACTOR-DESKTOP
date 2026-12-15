import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { fieldGuide } from "../scripts/field-guide.mjs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const manifest = {
  track: "seohan",
  verification: true,
  version,
  buildId: randomUUID(),
  other: "never-export.invalid",
};
const source = readFileSync("docs/서한-내부검증.md", "utf8").replaceAll(
  "\r\n",
  "\n",
);
const count = source.split("| ☐ |").length - 1;
const html = fieldGuide(manifest);

test("offline field guide matches this verification release and every test in the manual", () => {
  assert.ok(count >= 19);
  for (const term of [
    "기본 MCP 목록",
    "도구 호출 요약과 상세 확인",
    "보고서 이력",
    "서한 1단계",
    "업무 답변 확인",
    "조회 결과의 임시 사본",
  ])
    assert.ok(html.includes(term), term);
  assert.equal(html.split("<td>☐</td>").length, count + 1);
  assert.ok(html.includes(manifest.buildId));
  assert.ok(
    html.includes('href="#answers"') && html.includes('<section id="answers">'),
  );
  assert.doesNotMatch(
    html,
    /eis_report_data|query_cache|sources\.json\.gz|report_runs|응답 시간만 복사/,
  );
  assert.ok(!html.includes(manifest.other));
  assert.doesNotMatch(
    html,
    /\{\{\w+\}\}|<(?:script|img|link|form) [^>]*(?:src|href|action)=/i,
  );
  const inline = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const hash = createHash("sha256").update(inline).digest("base64");
  assert.ok(html.includes("script-src 'sha256-" + hash + "'"));
  for (const changes of [
    { version: "0.0.0" },
    { buildId: "untrusted" },
    { track: "cloud" },
    { verification: false },
  ])
    assert.throws(() => fieldGuide({ ...manifest, ...changes }), /mismatch/);
  assert.throws(
    () => fieldGuide(manifest, source.replace("☐", "anything")),
    /checklist/,
  );
  assert.throws(
    () => fieldGuide(manifest, source.replace("## 현장 검증표", "## 변경")),
    /guide section/,
  );
});

test("field checks run offline, print clearly and export only the selected test outcomes", async (t) => {
  let browser;
  for (const channel of [undefined, "msedge"]) {
    try {
      browser = await chromium.launch({ channel, headless: true });
      break;
    } catch (e) {
      if (!/executable doesn't exist|is not found at/i.test(String(e))) throw e;
    }
  }
  if (!browser) return t.skip("No browser available");
  t.after(() => browser.close());
  const folder = mkdtempSync(".cache/field-guide-");
  const file = join(folder, "현장 검증.html");
  writeFileSync(file, html);
  t.after(() => {
    unlinkSync(file);
    rmdirSync(folder);
  });
  const page = await browser.newPage({ offline: true, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) errors.push("network request");
  });
  page.on("console", (e) => {
    if (e.type() === "error") errors.push(e.text());
  });
  await page.goto(pathToFileURL(file).href);
  const picks = page.locator("#field select");
  assert.equal(await picks.count(), count, JSON.stringify(errors));
  await page.locator('nav a[href="#field"]').click();
  assert.equal(
    await page.locator("#totals").textContent(),
    "통과 0 · 확인 필요 0 · 미확인 " + count,
  );
  await picks.nth(0).selectOption("pass");
  await picks.nth(1).selectOption("issue");
  assert.equal(await page.locator("#progress").getAttribute("value"), "2");
  for (const width of [1280, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    );
    assert(
      overflow <= 1,
      "Horizontal overflow at " + width + "px by " + overflow + "px",
    );
  }
  await page.emulateMedia({ media: "print" });
  assert.ok(await page.locator("#field .print-only").nth(0).isVisible());
  assert.equal(
    await page.locator("#field .print-only").nth(1).textContent(),
    "확인 필요",
  );
  assert.ok(!(await page.locator("#save").isVisible()));
  await page.emulateMedia({ media: "screen" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#save").click(),
  ]);
  assert.ok(download.suggestedFilename().startsWith("Seohan-" + version + "-"));
  const data = readFileSync(await download.path(), "utf8");
  assert.ok(data.includes(manifest.buildId));
  assert.ok(data.includes("통과 1 · 확인 필요 1 · 미확인 " + (count - 2)));
  assert.match(data, /1\. \[통과\] 로컬 생산 계산/);
  assert.equal(data.split(/\r?\n/).length, 5 + count);
  assert.doesNotMatch(
    data,
    /https?:|example\.com|never-export|Authorization|Bearer|USERPROFILE/i,
  );
  await page.locator("#reset").click();
  await page.keyboard.press("Escape");
  assert.equal(await picks.nth(0).inputValue(), "pass");
  await page.locator("#reset").click();
  await page.locator("#clear").click();
  assert.equal(await picks.nth(0).inputValue(), "pending");
  await picks.nth(2).selectOption("pass");
  assert.equal(
    await page.evaluate(() => localStorage.length + sessionStorage.length),
    0,
  );
  await page.reload();
  assert.equal(await picks.nth(2).inputValue(), "pending");
  assert.deepEqual(errors, []);
});

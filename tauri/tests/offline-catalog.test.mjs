import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { approvalCatalog } from "../src/mcp-catalog.mjs";
const catalog = approvalCatalog([], false).map((row) => row.item);
import { catalogCSV, offlineCatalog, dataGuide } from "../scripts/catalog.mjs";

test("static guides never advertise company grants or unsupported OAuth services", () => {
  assert.deepEqual(
    catalog.map((item) => item.id),
    ["linear", "github", "learn", "cloudflare"],
  );
  for (const doc of [catalogCSV(), offlineCatalog()]) {
    assert.match(doc, /Cloud 개발판/);
    assert.doesNotMatch(
      doc,
      /Google|Figma|관리자 승인 필요|승인 요청|Slack|Notion|Canva|mcp.supabase/,
    );
  }
});

test("standalone directory and Excel CSV include only the Cloud native connection presets", () => {
  const csv = catalogCSV(),
    page = offlineCatalog();
  assert.ok(csv.startsWith("\ufeff"));
  assert.equal(csv.trimEnd().split("\r\n").length, 1 + catalog.length);
  for (const item of catalog) {
    assert.ok(page.includes('id="mcp-' + item.id + '"'));
    assert.ok(csv.includes('"' + item.name + '"'));
    for (const url of [item.endpoint, item.reference].filter(Boolean)) {
      assert.ok(page.includes(url));
      assert.ok(csv.includes(url));
    }
  }
  assert.ok(!page.includes("{{"));
  assert.doesNotMatch(page, /<(?:link|iframe)\b|<script src=/i);
  assert.equal((page.match(/<img\b/g) || []).length, catalog.length);
  assert.equal(
    (
      page.match(
        /<img alt="" src="data:image\/(?:png|svg\+xml);base64,[\w+/=]+">/g,
      ) || []
    ).length,
    catalog.length,
  );
  assert.ok(page.includes("img-src data:"));
  assert.ok(page.includes("connect-src 'none'"));
  const data = dataGuide();
  assert.doesNotMatch(data, /<script\b|\{\{/i);
  for (const value of [
    "bff708e3a2445cb9ca85cb019372dc1d34f4d870",
    "19805f7c28aa11f54a7ea136d43163cb83c0c21f",
    "SSE",
    "발행 기록",
    "조회 캐시",
    "자료 묶음",
    "업무 조회 사본",
    "오늘 할 일",
  ])
    assert.ok(data.includes(value), value);
});

test("offline guide filtering, source links, printing and mobile layout make no network calls", async (t) => {
  let browser;
  for (const channel of [undefined, "msedge"]) {
    try {
      browser = await chromium.launch({ channel, headless: true });
      break;
    } catch {}
  }
  if (!browser)
    return t.skip(
      "Install Chromium or Microsoft Edge for manual catalogue tests.",
    );
  const folder = mkdtempSync(".cache/guide-check-");
  try {
    const errors = [],
      traffic = [];
    const page = await browser.newPage({
      viewport: { width: 1120, height: 815 },
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (e) => {
      if (e.type() === "error") errors.push(e.text());
    });
    await page.route(/^https?:/, (r) => {
      traffic.push(r.request().url());
      return r.abort();
    });
    for (const [name, content] of [
      ["directory", offlineCatalog()],
      ["guide", dataGuide()],
    ]) {
      const filename = join(folder, name + ".html");
      writeFileSync(filename, content);
      await page.goto(pathToFileURL(filename).href);
      if (name === "directory") {
        const search = page.getByLabel("서비스 검색"),
          list = page.locator("details:visible");
        assert.ok(await search.isVisible());
        assert.equal(await list.count(), catalog.length);
        await page
          .locator("summary img")
          .evaluateAll((images) =>
            Promise.all(images.map((img) => img.decode())),
          );
        await search.fill("구글");
        assert.equal(await list.count(), 0);
        await search.fill("깃허브");
        assert.equal(await list.count(), 1);
        await page.locator('[data-category="업무·협업"]').click();
        assert.equal(await list.count(), 0);
        await page.locator("#reset").click();
        assert.equal(await list.count(), catalog.length);
        await search.fill("깃허브");
        assert.equal(await list.count(), 1);
        await page.locator("#expand").click();
        assert.ok(await page.locator("#mcp-github code").isVisible());
        await search.fill("");
        await page.evaluate(() =>
          window.dispatchEvent(new Event("beforeprint")),
        );
        assert.equal(
          await page.locator("details[open]").count(),
          catalog.length,
        );
        await page.evaluate(() =>
          window.dispatchEvent(new Event("afterprint")),
        );
        assert.equal(await page.locator("details[open]").count(), 1);
        await page.locator("#expand").click();
        assert.equal(
          await page.locator("details[open]").count(),
          catalog.length,
        );
      } else {
        assert.equal(await page.locator("table").count(), 3);
        assert.ok(
          (await page
            .locator('a[href^="https://github.com/kangbyounggwan/"]')
            .count()) >= 12,
        );
        assert.equal(await page.locator("script").count(), 0);
      }
      for (const width of [1120, 720, 390, 320]) {
        await page.setViewportSize({ width, height: 825 });
        const diff = await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        );
        assert.ok(
          diff <= 1,
          name + " at " + width + "px overflowed by " + diff,
        );
        if (
          process.env.FACTOR_CATALOG_SHOTS === "1" &&
          (width === 1120 || width === 390)
        ) {
          if (name === "directory") {
            await page
              .locator("details")
              .evaluateAll((details) =>
                details.forEach((el) => (el.open = el.id === "mcp-figma")),
              );
            await page.evaluate(() => window.scrollTo(0, 0));
          }
          await page.screenshot({
            path: ".cache/" + name + "05-" + width + ".png",
          });
        }
      }
    }
    assert.deepEqual(traffic, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    const actual = realpathSync(folder);
    assert.equal(dirname(actual), realpathSync(".cache"));
    assert.match(basename(actual), /^guide-check-[a-zA-Z0-9]{6}$/);
    rmSync(actual, { recursive: true, force: true });
  }
});

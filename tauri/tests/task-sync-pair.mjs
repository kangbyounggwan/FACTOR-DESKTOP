// Real Windows desktop <-> HTTPS schedule service <-> Report router <-> Edge.
// Only the identities, HR lookup and unrelated APIs are synthetic. No model.
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const timeout = 26000;
const button = (page, name) => page.getByTestId(name);
const row = (page, title) =>
  button(page, "todo-row").filter({ hasText: title });
const found = (page, title) =>
  expect(row(page, title)).toHaveCount(1, { timeout });
const absent = (page, title) =>
  expect(row(page, title)).toHaveCount(0, { timeout });
const linked = (page) =>
  expect(button(page, "task-sync")).toHaveText("자동 동기화 중", { timeout });

async function rename(page, title, value) {
  const item = row(page, title);
  await item.hover();
  await item.getByTitle("수정", { exact: true }).click();
  const field = page.getByLabel("할 일 제목 수정");
  await field.fill(value);
  await field.press("Enter");
  await found(page, value);
}

async function pair(desktop, web, capture) {
  const d = (key) => button(desktop, "sync-" + key);
  const w = (key) => button(web, "sync-" + key);
  await button(desktop, "task-sync").click();
  if (capture) await capture(desktop, "start");
  await d("start").click();
  const code = (await d("code").innerText()).replace(/\s/g, "");
  assert.ok(/^[A-Z0-9]{12}$/.test(code));
  await button(web, "task-sync").click();
  await w("code-input").fill(code.toLowerCase());
  await w("claim").click();
  const pin = (await w("pin").innerText()).replace(/\s/g, "");
  assert.ok(/^\d{6}$/.test(pin));
  if (capture) {
    const incorrect = (pin[0] === "0" ? "1" : "0") + pin.slice(1);
    await d("pin-input").fill(incorrect);
    await d("confirm").click();
    await expect(
      button(desktop, "task-sync-dialog").getByRole("alert"),
    ).toHaveText(/확인번호/);
    await expect(d("pin-input")).toHaveValue("");
    await absent(web, "보고서 확인");
  }
  await d("pin-input").fill(pin);
  await d("confirm").click();
  await expect(d("unlink")).toBeVisible({ timeout });
  await expect(w("unlink")).toBeVisible({ timeout });
  await d("close").click();
  await w("close").click();
  await Promise.all([linked(desktop), linked(web)]);
}

export async function runTaskPair({
  page: desktop,
  signIn,
  signOut,
  submit,
  siteKey,
  out,
}) {
  const cfg = process.env;
  const env = { FACTOR_FIXTURE_SITE_KEY: siteKey };
  for (const k of [
    "SystemRoot",
    "PATH",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "LOCALAPPDATA",
  ])
    if (cfg[k]) env[k] = cfg[k];
  const server = spawn(
    cfg.FACTOR_TEST_REPORT_PYTHON || "python",
    [
      "-I",
      "-B",
      "-X",
      "utf8",
      resolve(
        cfg.FACTOR_TEST_REPORT_ROOT,
        "report-web/scripts/serve-task-fixture.py",
      ),
      resolve(cfg.FACTOR_TEST_REPORT_DIST),
      resolve(cfg.FACTOR_TEST_TLS, "ca.der"),
    ],
    { env, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] },
  );
  let browser,
    web,
    output = "",
    release,
    serverError;
  const problems = [];
  server.stdout.on("data", (c) => (output += c.toString()));
  server.on("error", (e) => (serverError = e));
  const showDesktop = async (name) => {
    await signIn(name);
    if (!(await button(desktop, "new-todo").isVisible()))
      await button(desktop, "toggle-right").click();
    await expect(button(desktop, "task-sync")).toBeVisible();
  };
  const shot = (page, n) =>
    page.screenshot({
      path: join(out, "sync-" + n + ".png"),
      animations: "disabled",
    });
  try {
    for (let i = 0; i < 240 && !/PORT=\d+\r?\n/.test(output); i++) {
      if (serverError || server.exitCode !== null)
        throw serverError || new Error("Report fixture startup failed");
      await wait(100);
    }
    const port = /PORT=(\d+)\r?\n/.exec(output)?.[1];
    assert.ok(port);
    const origin = "http://127.0.0.1:" + port,
      base = origin + "/report/";
    browser = await chromium.launch({ channel: "msedge", headless: true });
    web = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      locale: "ko-KR",
      serviceWorkers: "block",
    });
    web.setDefaultTimeout(11000);
    await web.route("**/*", (r) => {
      if (new URL(r.request().url()).origin === origin) return r.continue();
      problems.push("external web request");
      return r.abort();
    });
    web.on("pageerror", (e) => problems.push(e.name));
    web.on("response", (res) => {
      if (res.url().endsWith("/tasks/sync") && res.status() !== 200)
        problems.push("task status " + res.status());
    });
    await web.goto(base);
    await web.locator("[autocomplete=username]").fill("9000002");
    await web.locator("[autocomplete=current-password]").fill("synthetic-pass");
    await web.locator("[autocomplete=current-password]").press("Enter");
    await web.waitForURL(base);
    await button(web, "new-todo").fill("출하 문서 검토");
    await button(web, "new-todo").press("Enter");
    await found(web, "출하 문서 검토");
    await showDesktop("alpha");
    await submit("내일 오전 9시에 보고서 확인 추가해 줘");
    await found(desktop, "보고서 확인");
    await submit("내일 오후 3시에 고객 미팅 추가해 줘");
    await found(desktop, "고객 미팅");
    await expect(button(desktop, "today-saving")).toHaveCount(0);
    await absent(web, "보고서 확인");
    await absent(desktop, "출하 문서 검토");
    console.log("PASS separate native and Report sessions, isolated lists");
    await pair(desktop, web, shot);
    for (const p of [desktop, web])
      await expect(button(p, "todo-row")).toHaveCount(3);
    console.log("PASS one-time invitation, PIN and merged list");
    await submit("내일 오전 11시에 공정 점검 추가해 줘");
    await found(web, "공정 점검");
    await rename(web, "공정 점검", "품질 점검");
    await found(desktop, "품질 점검");
    await row(desktop, "출하 문서 검토").getByRole("checkbox").check();
    await expect(row(web, "출하 문서 검토").getByRole("checkbox")).toBeChecked({
      timeout,
    });
    await linked(desktop);
    await linked(web);
    // Scroll back to the start of each list to verify the indicator is
    // reachable without traversing all rows on a short display.
    for (const surface of [desktop, web]) {
      await button(surface, "today-tasks").evaluate((el) => (el.scrollTop = 0));
      await expect(button(surface, "task-sync")).toBeInViewport();
      const status = await button(surface, "task-sync").boundingBox();
      const input = await button(surface, "new-todo").boundingBox();
      assert.ok(status.y + status.height <= input.y);
    }
    await expect(desktop.locator("body")).toContainText(
      "할 일은 리포트 웹과 동기화합니다",
    );
    await shot(desktop, "native");
    await shot(web, "web");
    console.log("PASS automatic NL add, rename, completion in both directions");
    // Drop a response after the server commits. The client must retry
    // without losing the edit or writing a duplicate on a stale revision.
    let lostAck = false;
    const interruptOnce = async (route) => {
      if (!lostAck && route.request().postDataJSON().op === "sync") {
        lostAck = true;
        const response = await route.fetch();
        assert.equal((await response.json()).state, "linked");
        await response.dispose();
        return route.abort("connectionfailed");
      }
      return route.fallback();
    };
    await web.route("**/tasks/sync", interruptOnce);
    await button(web, "todo-time").fill("09:10");
    await button(web, "todo-daily").click();
    await button(web, "new-todo").fill("아침 회의");
    await button(web, "new-todo").press("Enter");
    await expect(button(web, "task-sync")).toHaveText("동기화 재시도 필요");
    await linked(web);
    await web.unroute("**/tasks/sync", interruptOnce);
    await found(desktop, "아침 회의");
    await expect(row(desktop, "아침 회의")).toContainText("매일");
    await expect(row(desktop, "아침 회의")).toContainText("09:10");
    await found(web, "아침 회의");
    await linked(desktop);
    console.log(
      "PASS lost acknowledgement, automatic retry and one daily schedule",
    );
    await row(web, "고객 미팅").hover();
    await row(web, "고객 미팅").getByTitle("삭제", { exact: true }).click();
    await row(web, "고객 미팅")
      .getByRole("button", { name: "삭제", exact: true })
      .click();
    await absent(web, "고객 미팅");
    await absent(desktop, "고객 미팅");
    await linked(web);
    // Hold exactly one real web write until another client modifies the same row.
    let reached;
    const blocked = new Promise((resolve) => (reached = resolve));
    const hold = new Promise((resolve) => (release = resolve));
    let paused = false;
    await web.route("**/tasks/sync", async (route) => {
      if (!paused && route.request().postDataJSON().op === "sync") {
        paused = true;
        reached();
        await hold;
      }
      await route.fallback();
    });
    await rename(web, "품질 점검", "수입검사 점검");
    await Promise.race([
      blocked,
      wait(8000, null, { ref: false }).then(() => {
        throw Error("Web edit didn't reach sync");
      }),
    ]);
    await rename(desktop, "품질 점검", "출하검사 점검");
    await linked(desktop);
    release();
    await expect(button(web, "task-sync")).toHaveText("일정 변경 확인", {
      timeout,
    });
    await button(web, "task-sync").click();
    await expect(button(web, "sync-difference")).toContainText("수입검사 점검");
    await expect(button(web, "sync-difference")).toContainText("출하검사 점검");
    await shot(web, "conflict");
    await button(web, "sync-local").click();
    await linked(web);
    await button(web, "sync-close").click();
    await found(desktop, "수입검사 점검");
    await absent(desktop, "출하검사 점검");
    console.log(
      "PASS delete and simultaneous rename conflict with explicit selection",
    );
    await signOut();
    await showDesktop("beta");
    await expect(button(desktop, "todo-row")).toHaveCount(0);
    await expect(button(desktop, "task-sync")).toHaveText("리포트 웹 연결");
    await signOut();
    await showDesktop("alpha");
    await linked(desktop);
    await found(desktop, "수입검사 점검");
    await web.reload();
    await linked(web);
    await found(web, "수입검사 점검");
    await found(web, "아침 회의");
    await button(web, "task-sync").click();
    await shot(web, "linked");
    await button(web, "sync-unlink").click();
    await button(web, "sync-unlink-confirm").click();
    await expect(button(web, "sync-code-input")).toBeVisible();
    await button(web, "sync-close").click();
    await expect(button(desktop, "task-sync")).toHaveText("리포트 웹 연결", {
      timeout,
    });
    await expect(button(desktop, "todo-row")).toHaveCount(2);
    await found(desktop, "고객 미팅");
    await absent(desktop, "수입검사 점검");
    await absent(web, "보고서 확인");
    await pair(desktop, web);
    await found(web, "수입검사 점검");
    await absent(web, "고객 미팅");
    await found(desktop, "수입검사 점검");
    await absent(desktop, "고객 미팅");
    // This action can cross the schedule boundary only with its fixed label.
    await submit("/발주 가상공급처에 검증자재 350개 단가 1,500원");
    await button(desktop, "open-result-purchase").click();
    await expect(button(desktop, "draft-total")).toHaveText("525,000원");
    await expect(button(desktop, "draft-vendor-input")).toHaveValue(
      "가상공급처",
    );
    await button(desktop, "draft-task").click();
    await found(web, "발주서 초안 검토");
    await expect(web.locator("body")).not.toContainText(
      /가상공급처|검증자재|525,000/,
    );
    await linked(web);
    await shot(web, "order-check");
    console.log(
      "PASS order review reaches Report as a task without vendor, product or amount",
    );
    await signOut();
    assert.deepEqual(problems, []);
    console.log(
      "PASS logout isolation, re-login, web reload, unlink, private restoration and same-pair recovery",
    );
  } catch (e) {
    if (web) {
      console.log(
        "Report status",
        await button(web, "task-sync")
          .textContent({ timeout: 500 })
          .catch(() => "hidden"),
        problems,
      );
      await shot(web, "failure").catch(() => {});
    }
    throw e;
  } finally {
    release?.();
    await browser?.close();
    if (server.pid && server.exitCode === null) {
      const done = once(server, "exit");
      server.kill();
      await Promise.race([done, wait(3500, null, { ref: false })]);
    }
  }
}

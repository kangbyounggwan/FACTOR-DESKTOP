// The account profile card in the compiled desktop with Playwright. The only
// simulated boundary is Tauri IPC. No account, name or request leaves the
// browser. Screens are written to .cache/research/account-profile.
import { chromium, expect } from "@playwright/test";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";

const out = resolve(".cache/research/account-profile");
const root = resolve(out, "shell");
mkdirSync(out, { recursive: true });
await build({
  configFile: false,
  envFile: false,
  plugins: [vue()],
  logLevel: "error",
  cacheDir: resolve(out, "vite"),
  build: {
    emptyOutDir: true,
    outDir: root,
    rollupOptions: { input: "desktop.html" },
  },
});
const browser = await chromium.launch({
  channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
  headless: true,
});
const problems = [];
try {
  const ctx = await browser.newContext({
    timezoneId: "Asia/Seoul",
    locale: "ko-KR",
    viewport: { width: 1280, height: 800 },
    serviceWorkers: "block",
  });
  await ctx.route("**/*", async (r) => {
    const url = new URL(r.request().url());
    const file = resolve(root, "." + decodeURIComponent(url.pathname));
    if (
      url.origin !== "https://workspace.invalid" ||
      !file.startsWith(root + sep)
    ) {
      problems.push("unexpected request to " + url.origin);
      return r.abort();
    }
    if (!existsSync(file)) {
      if (!url.pathname.startsWith("/favicon."))
        problems.push("missing " + url.pathname);
      return r.fulfill({ status: 404 });
    }
    return r.fulfill({ path: file });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => problems.push(e.message.slice(0, 180)));
  await page.addInitScript(() => {
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    let seq = 0,
      generation = 0,
      user = null;
    // rows: accounts with a work profile. names: Auth metadata of the others.
    const qa = (window.qa = {
      calls: [],
      saves: [],
      errors: [],
      rows: new Map(),
      names: new Map(),
      fail: "",
      refuse: "",
      hold: false,
      holdRead: false,
      // Moves the clock past the age at which a shown profile is read again.
      later() {
        const now = Date.now;
        Date.now = () => now() + 6 * 60_000;
      },
    });
    const stored = (email) =>
      qa.rows.has(email)
        ? { ...qa.rows.get(email), source: "profile" }
        : {
            name: qa.names.get(email) || "",
            phone: "",
            jobTitle: "",
            source: "account",
          };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace" },
        currentWebview: { label: "workspace", windowLabel: "workspace" },
      },
      transformCallback: () => ++seq,
      unregisterCallback() {},
      async invoke(cmd, a) {
        qa.calls.push(cmd);
        if (cmd === "factor_boot")
          return {
            account: user,
            options: {
              emailEnabled: true,
              signupEnabled: false,
              providers: ["google"],
            },
          };
        if (cmd === "factor_login")
          return (user = {
            generation: ++generation,
            email: a.request.email,
            provider: "email",
          });
        if (!user) {
          if (!cmd.startsWith("plugin:"))
            qa.errors.push("before login: " + cmd);
          return;
        }
        if (cmd === "factor_pulse") {
          if (a.generation !== user.generation) throw "FACTOR_SESSION_EXPIRED";
          return;
        }
        if (cmd === "factor_logout") {
          user = null;
          return;
        }
        if (cmd === "factor_profile" || cmd === "factor_profile_save") {
          if (a.generation !== user.generation) throw "FACTOR_SESSION_EXPIRED";
          if (cmd === "factor_profile") {
            if (qa.holdRead)
              await new Promise((done) => (qa.releaseRead = done));
            if (qa.fail) throw qa.fail;
            return stored(user.email);
          }
          // The kind the form showed, and only the fields that changed.
          const { expect, ...fields } = a.update;
          const sent = Object.keys(fields);
          if (
            !["profile", "account"].includes(expect) ||
            !sent.length ||
            sent.some((k) => !["name", "phone", "jobTitle"].includes(k))
          )
            qa.errors.push("unexpected update fields");
          qa.saves.push(structuredClone(a.update));
          if (qa.hold) await new Promise((done) => (qa.release = done));
          if (qa.refuse) throw qa.refuse;
          const row = qa.rows.get(user.email);
          if (expect !== (row ? "profile" : "account"))
            throw "프로필 항목 변경됨 · 확인 후 다시 저장";
          if (row) qa.rows.set(user.email, { ...row, ...fields });
          else qa.names.set(user.email, fields.name);
          return stored(user.email);
        }
        if (cmd === "workspace")
          return {
            name: "FACTOR",
            track: "cloud",
            identifier: "fixture",
            product: "FACTOR Desktop",
            verification: true,
            site: false,
            approved: [],
            policyKey: "a".repeat(64),
            policyExpiresAt: Math.floor(Date.now() / 1000) + 3600,
            policyStatus: "missing",
            api: null,
            chat: null,
            storage: null,
          };
        if (cmd === "company_connection") return null;
        if (cmd === "plugin_request") return { links: [] };
        if (cmd === "skill_store")
          return {
            revision: "",
            data: { v: 1, skills: [], drafts: [], plans: [] },
          };
        if (cmd === "today_sync") return { state: "off" };
        if (cmd === "today_store") return { revision: "0", items: [] };
        if (cmd === "plugin:window|is_maximized") return false;
      },
    };
  });
  const id = (k) => page.getByTestId(k);
  const shot = async (name) => {
    await page.screenshot({
      path: resolve(out, name + ".png"),
      animations: "disabled",
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      name + " overflow",
    );
  };
  const saves = () => page.evaluate(() => qa.saves);
  const reads = () =>
    page.evaluate(() => qa.calls.filter((c) => c === "factor_profile").length);
  async function login(email) {
    await id("factor-email").fill(email);
    await id("factor-password").fill("test-password");
    await id("factor-submit").click();
    await expect(id("composer")).toBeVisible();
  }
  async function logout() {
    await id("open-factor-account").click();
    await id("factor-logout").click();
    await id("factor-logout-confirm").click();
    await expect(id("factor-signin")).toBeVisible();
  }
  const sidebar = id("open-factor-account");
  const railName = id("settings-rail").locator(".identity strong");
  const field = (key) => id("factor-profile-" + key);

  await page.goto("https://workspace.invalid/desktop.html");
  await expect(id("factor-submit")).toBeVisible();
  assert.equal(await reads(), 0);

  // An account that signed up on the desktop: no work profile, no name yet.
  await login("desktop@example.invalid");
  await expect(sidebar.locator("b")).toHaveText("desktop@example.invalid");
  await expect.poll(reads).toBe(1);
  await sidebar.click();
  await expect(id("factor-name")).toHaveText("이름 미입력");
  await expect(id("factor-email-address")).toHaveText(
    "desktop@example.invalid",
  );
  await expect(id("factor-account")).toContainText("로그인 방법 · 이메일");
  await expect(field("name-value")).toHaveText("미입력");
  await expect(field("phone-value")).toHaveCount(0);
  await expect(field("jobTitle-value")).toHaveCount(0);
  await expect(field("hint")).toHaveText(
    "연락처 · 직무는 소속 연결 후 설정 가능",
  );
  await expect(id("factor-account").getByRole("alert")).toHaveCount(0);
  // The sidebar already read it, so opening the screen asks nothing new.
  assert.equal(await reads(), 1);
  await shot("01-account-unnamed-1280");

  await field("edit").click();
  await expect(field("name")).toBeFocused();
  await expect(field("phone")).toHaveCount(0);
  await expect(field("jobTitle")).toHaveCount(0);
  await field("name").fill("<b>");
  await expect(field("name-problem")).toContainText("쓸 수 없는 문자");
  await expect(field("name")).toHaveAttribute("aria-invalid", "true");
  await field("save").click();
  await expect(field("name")).toBeFocused();
  assert.deepEqual(await saves(), []);
  await shot("02-account-edit-problem-1280");
  // Escape leaves the form, not the settings screen.
  await page.keyboard.press("Escape");
  await expect(field("form")).toHaveCount(0);
  await expect(field("edit")).toBeFocused();
  await expect(id("factor-account")).toBeVisible();

  await field("edit").click();
  await expect(field("name")).toHaveValue("");
  await field("name").fill("  김하나 ");
  await page.evaluate(() => (qa.hold = true));
  await field("name").press("Enter");
  await expect(field("save")).toHaveText("저장 중");
  await expect(field("save")).toBeDisabled();
  await expect(field("cancel")).toBeDisabled();
  await expect(field("name")).toBeDisabled();
  await page.evaluate(() => {
    qa.hold = false;
    qa.release();
  });
  await expect(field("saved")).toHaveText("저장됨");
  await expect(field("form")).toHaveCount(0);
  await expect(id("factor-name")).toHaveText("김하나");
  await expect(field("name-value")).toHaveText("김하나");
  await expect(railName).toHaveText("김하나");
  assert.deepEqual(await saves(), [{ expect: "account", name: "김하나" }]);
  await shot("03-account-saved-1280");
  // Saving without a change closes the form and asks nothing.
  await field("edit").click();
  await field("save").click();
  await expect(field("form")).toHaveCount(0);
  // A name that is there cannot be emptied.
  await field("edit").click();
  await field("name").fill(" ");
  await field("save").click();
  await expect(field("name-problem")).toHaveText("이름 1~40자 입력");
  await expect(field("name")).toBeFocused();
  await field("cancel").click();
  assert.equal((await saves()).length, 1);
  await id("settings-close").click();
  await expect(sidebar.locator("b")).toHaveText("김하나");
  await expect(sidebar).toHaveAttribute("title", "desktop@example.invalid");
  await shot("03-sidebar-name-1280");
  console.log(
    "PASS account without a work profile: name only, inline rules, saving state and sidebar name",
  );

  // The account gets a work profile while its name-only form is open. The
  // save is refused, the form shows what is stored now and keeps the draft.
  await sidebar.click();
  await field("edit").click();
  await field("name").fill("김두리");
  await page.evaluate(() =>
    qa.rows.set("desktop@example.invalid", {
      name: "김하나",
      phone: "010-5555-0000",
      jobTitle: "구매",
    }),
  );
  await field("save").click();
  await expect(field("save-error")).toHaveText(
    "프로필 항목 변경됨 · 확인 후 다시 저장",
  );
  await expect(field("name")).toHaveValue("김두리");
  await expect(field("phone")).toHaveValue("010-5555-0000");
  await expect(field("jobTitle")).toHaveValue("구매");
  await expect(field("hint")).toHaveCount(0);
  await expect(id("factor-name")).toHaveText("김하나");
  assert.deepEqual((await saves()).at(-1), {
    expect: "account",
    name: "김두리",
  });
  await shot("03-account-linked-1280");
  await field("save").click();
  await expect(field("saved")).toBeVisible();
  await expect(field("save-error")).toHaveCount(0);
  assert.deepEqual((await saves()).at(-1), {
    expect: "profile",
    name: "김두리",
  });
  await expect(field("name-value")).toHaveText("김두리");
  await expect(field("phone-value")).toHaveText("010-5555-0000");
  await expect(field("jobTitle-value")).toHaveText("구매");
  await id("settings-close").click();
  console.log(
    "PASS work profile linked during an edit: refused save, fresh fields, kept draft and untouched columns",
  );

  // Another login with a work profile never sees the previous name.
  await logout();
  await page.evaluate(() =>
    qa.rows.set("member@example.invalid", {
      name: "홍길동",
      phone: "010-1234-5678",
      jobTitle: "",
    }),
  );
  await login("member@example.invalid");
  await expect(sidebar.locator("b")).toHaveText("홍길동");
  await expect(page.locator("body")).not.toContainText(/김하나|김두리/);
  await sidebar.click();
  await expect(id("factor-name")).toHaveText("홍길동");
  await expect(field("name-value")).toHaveText("홍길동");
  await expect(field("phone-value")).toHaveText("010-1234-5678");
  await expect(field("jobTitle-value")).toHaveText("미입력");
  await expect(field("hint")).toHaveCount(0);
  await shot("04-profile-view-1280");
  await field("edit").click();
  await expect(field("phone")).toHaveValue("010-1234-5678");
  await field("phone").fill("010.1234");
  await field("jobTitle").fill("생산/품질");
  await expect(field("phone-problem")).toContainText("숫자 7자리 이상");
  await expect(field("jobTitle-problem")).toContainText("64자 이내");
  const asked = (await saves()).length;
  await field("save").click();
  await expect(field("phone")).toBeFocused();
  assert.equal((await saves()).length, asked);
  await shot("05-profile-edit-problems-1280");
  await field("name").fill("홍길순");
  await field("phone").fill("010-9876-5432");
  await field("jobTitle").fill("생산관리");
  await expect(field("phone-problem")).toHaveCount(0);
  await page.evaluate(
    () => (qa.refuse = "프로필 저장 실패 · 잠시 후 다시 시도"),
  );
  await field("save").click();
  await expect(field("save-error")).toHaveText(
    "프로필 저장 실패 · 잠시 후 다시 시도",
  );
  await expect(field("name")).toHaveValue("홍길순");
  await expect(id("factor-name")).toHaveText("홍길동");
  await shot("06-profile-save-error-1280");
  // Diagnostics from IPC are replaced, and the same button retries.
  await page.evaluate(() => (qa.refuse = "invalid args <update> sb_secret_x"));
  await field("save").click();
  await expect(field("save-error")).toHaveText(
    "프로필 저장 실패 · 잠시 후 다시 시도",
  );
  await expect(page.locator("body")).not.toContainText("sb_secret");
  await page.evaluate(() => (qa.refuse = ""));
  await field("save").click();
  await expect(field("saved")).toBeVisible();
  await expect(id("factor-name")).toHaveText("홍길순");
  await expect(field("phone-value")).toHaveText("010-9876-5432");
  await expect(field("jobTitle-value")).toHaveText("생산관리");
  await expect(railName).toHaveText("홍길순");
  assert.deepEqual((await saves()).at(-1), {
    expect: "profile",
    name: "홍길순",
    phone: "010-9876-5432",
    jobTitle: "생산관리",
  });
  await shot("07-profile-saved-1280");
  // The logout question still opens next to an open form and closes alone.
  await field("edit").click();
  await id("factor-logout").click();
  await expect(id("factor-logout-confirm")).toBeVisible();
  await shot("08-logout-question-1280");
  await page.keyboard.press("Escape");
  await expect(id("factor-logout-confirm")).toHaveCount(0);
  await expect(id("factor-logout")).toBeFocused();
  await expect(field("form")).toBeVisible();
  await field("cancel").click();
  console.log(
    "PASS work profile: three fields, refused save with retry, no previous name and logout question",
  );

  // The smallest window, and a pane narrow enough to stack the fields.
  await page.setViewportSize({ width: 800, height: 600 });
  await shot("09-profile-view-800");
  await field("edit").click();
  await field("jobTitle").fill("a@b");
  await shot("10-profile-edit-800");
  await page.setViewportSize({ width: 440, height: 700 });
  await shot("11-profile-edit-440");
  const [label, input] = await Promise.all([
    page.locator("label[for$='-jobTitle']").boundingBox(),
    field("jobTitle").boundingBox(),
  ]);
  assert.ok(label.y + label.height <= input.y + 1, "stacked label");
  await field("cancel").click();
  await shot("12-profile-view-440");
  await page.setViewportSize({ width: 1280, height: 800 });
  await id("settings-close").click();

  // The shown value is old when the screen opens again, and the row was
  // changed elsewhere. 수정 waits for the read and starts from its result.
  const change = (fields) =>
    page.evaluate((fields) => {
      const row = qa.rows.get("member@example.invalid");
      qa.rows.set("member@example.invalid", { ...row, ...fields });
      qa.later();
      qa.holdRead = true;
    }, fields);
  const release = () =>
    page.evaluate(() => {
      qa.holdRead = false;
      qa.releaseRead();
    });
  let read = await reads();
  await change({ phone: "010-2222-2222", jobTitle: "생산/품질" });
  await sidebar.click();
  await expect(field("phone-value")).toHaveText("010-9876-5432");
  await expect(field("edit")).toBeDisabled();
  await expect.poll(reads).toBe(++read);
  await shot("14-profile-refresh-1280");
  await release();
  await expect(field("phone-value")).toHaveText("010-2222-2222");
  await field("edit").click();
  await expect(field("phone")).toHaveValue("010-2222-2222");
  // A stored job title that today's rule refuses is shown as it is and does
  // not stop a save of another field.
  await expect(field("jobTitle")).toHaveValue("생산/품질");
  await field("phone").fill("010-4444-4444");
  await expect(field("jobTitle-problem")).toHaveCount(0);
  await shot("15-profile-edit-fresh-1280");
  await field("save").click();
  await expect(field("saved")).toBeVisible();
  assert.deepEqual((await saves()).at(-1), {
    expect: "profile",
    phone: "010-4444-4444",
  });
  await expect(field("jobTitle-value")).toHaveText("생산/품질");
  assert.equal(await reads(), read);
  // A card that stayed open reads again before its form opens.
  await change({ phone: "010-3333-3333", jobTitle: "생산관리" });
  await field("edit").click();
  await expect(field("edit")).toBeDisabled();
  await expect(field("form")).toHaveCount(0);
  await expect.poll(reads).toBe(++read);
  await release();
  await expect(field("name")).toBeFocused();
  await expect(field("phone")).toHaveValue("010-3333-3333");
  await expect(field("jobTitle")).toHaveValue("생산관리");
  await field("cancel").click();
  await expect(field("phone-value")).toHaveText("010-3333-3333");
  // Whoever goes on to another control during that read keeps the focus
  // there. The form does not open under the typing and nothing is saved.
  const kept = (await saves()).length;
  await change({ phone: "010-6666-6666" });
  await field("edit").click();
  await expect(field("edit")).toBeDisabled();
  await expect.poll(reads).toBe(++read);
  await id("settings-search").click();
  await page.keyboard.type("ab");
  await release();
  await expect(field("phone-value")).toHaveText("010-6666-6666");
  await page.keyboard.type("cd");
  await page.keyboard.press("Enter");
  await expect(id("settings-search")).toBeFocused();
  await expect(id("settings-search")).toHaveValue("abcd");
  await expect(field("form")).toHaveCount(0);
  assert.equal((await saves()).length, kept);
  await id("settings-search").fill("");
  // The same when the logout question was opened in the meantime.
  await change({ phone: "010-7777-7777" });
  await field("edit").click();
  await expect.poll(reads).toBe(++read);
  await id("factor-logout").click();
  const stay = id("factor-account").getByRole("button", { name: "취소" });
  await expect(stay).toBeFocused();
  await release();
  await expect(field("phone-value")).toHaveText("010-7777-7777");
  await expect(field("form")).toHaveCount(0);
  await expect(stay).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(id("factor-logout-confirm")).toHaveCount(0);
  // Pressed again, the value is current and the form opens at once.
  await field("edit").click();
  await expect(field("name")).toBeFocused();
  await expect(field("phone")).toHaveValue("010-7777-7777");
  await field("cancel").click();
  await id("settings-close").click();
  console.log(
    "PASS old value: 수정 waits for the read, the form starts fresh, a stored legacy value does not block a save and the form stays closed for a user who moved on",
  );

  // A failed read keeps the email, stays read-only and can be retried.
  await logout();
  await page.evaluate(
    () =>
      (qa.fail =
        "FACTOR 계정 서버에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도해 주세요."),
  );
  await login("member@example.invalid");
  await expect(sidebar.locator("b")).toHaveText("member@example.invalid");
  await sidebar.click();
  await expect(id("factor-name")).toHaveText("FACTOR 계정");
  await expect(field("error")).toContainText(
    "FACTOR 계정 서버에 연결할 수 없습니다.",
  );
  await expect(field("edit")).toHaveCount(0);
  await expect(field("form")).toHaveCount(0);
  await expect(id("factor-logout")).toBeEnabled();
  await shot("13-load-error-1280");
  await page.evaluate(() => (qa.fail = ""));
  await field("retry").click();
  await expect(id("factor-name")).toHaveText("홍길순");
  await expect(field("error")).toHaveCount(0);
  await expect(railName).toHaveText("홍길순");
  await id("settings-close").click();
  await logout();
  assert.deepEqual(await page.evaluate(() => qa.errors), []);
  assert.deepEqual(problems, []);
  console.log(
    "PASS narrow panes, failed read with retry, logout and zero external requests",
  );
} catch (error) {
  console.error(problems);
  throw error;
} finally {
  await browser.close();
}

// Real WebView2 + Tauri IPC. A cargo test binary may use a local test issuer.
// A release binary may only read its own public provider configuration here.
import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  createHash,
  randomBytes,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { connect } from "node:tls";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, basename } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { once } from "node:events";
import assert from "node:assert/strict";

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const [
  ,
  ,
  mode = "--release",
  executable = process.argv.length === 2
    ? join("artifacts", "factor-local-" + version, "FACTOR Desktop.exe")
    : undefined,
] = process.argv;
assert.ok(
  ["--release", "--fixture"].includes(mode) && executable,
  "Usage: node tests/native-access.mjs --release|--fixture path-to-exe",
);
const fixture = mode === "--fixture";
const liveOK =
  process.argv[4] === "--live-ok-file" ? process.argv[5] : undefined;
if (process.argv.length > 4) {
  assert.ok(
    process.argv.length === 6 &&
      fixture &&
      liveOK &&
      process.env.FACTOR_TEST_TLS,
    "A one-request live check needs a test binary, TLS, and --live-ok-file path",
  );
}
const exe = resolve(executable);
assert.ok(existsSync(exe));
if (fixture) {
  assert.match(basename(exe), /^factor_workspace-[a-f0-9]+\.exe$/i);
} else {
  assert.match(basename(exe), /^FACTOR [^/\\]+\.exe$/);
  assert.ok(
    !readFileSync(exe).includes("FACTOR_TEST_AUTH_PORT") &&
      !readFileSync(exe).includes("FACTOR_TEST_CHAT_PORT") &&
      !readFileSync(exe).includes("gemini-fixture-") &&
      !readFileSync(exe).includes("FACTOR_TEST_LIVE") &&
      !readFileSync(exe).includes("FACTOR_TEST_BUILTIN_EXE"),
    "Release binary contains an issuer fixture",
  );
}
const out = resolve(
  ".cache/login-qa",
  liveOK ? "native-live-ok" : fixture && process.env.FACTOR_TEST_LIVE === "full" ?
    "native-gemini-full" : "native-" + mode.slice(2),
);
mkdirSync(out, { recursive: true });
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
const reserve = createServer();
const port = await listen(reserve);
const users = new Map(
  ["alpha", "beta"].map((k) => [k + "@example.invalid", randomUUID()]),
);
const grants = new Map(),
  requests = [],
  problems = [];
const fakePassword = randomUUID();
let personalOnly = false;
const methods = {
  google: "Google",
  azure: "Microsoft",
  apple: "Apple",
  kakao: "카카오",
  github: "GitHub",
};
const redirects = [];
const challenges = new Map();
const seenPaths = new Set();
const issuer = createServer(async (req, res) => {
  function reply(body, code = 200) {
    res.writeHead(code, {
      "Content-Type": "application/json",
      Connection: "close",
    });
    res.end(JSON.stringify(body));
  }
  const isOAuth =
    req.method === "GET" && req.url.startsWith("/auth/v1/authorize?");
  const key = isOAuth ? "GET /auth/v1/authorize" : req.method + " " + req.url;
  requests.push(key);
  function issue(email) {
    const token = randomUUID();
    grants.set("Bearer " + token, email);
    return reply({
      token_type: "bearer",
      access_token: token,
      refresh_token: randomUUID(),
      expires_in: 3600,
    });
  }
  try {
    if (isOAuth) {
      assert.ok(fixture && !req.headers.apikey && !req.headers.authorization);
      const q = new URL(req.url, "http://127.0.0.1").searchParams;
      const callback = new URL(q.get("redirect_to"));
      const provider = q.get("provider");
      assert.ok(Object.hasOwn(methods, provider));
      assert.equal(callback.origin, "http://127.0.0.1:41792");
      assert.match(callback.pathname, /^\/factor\/desktop\/[\w-]{43}$/);
      assert.equal(
        callback.search + callback.hash + callback.username + callback.password,
        "",
      );
      assert.ok(!seenPaths.has(callback.pathname));
      seenPaths.add(callback.pathname);
      assert.equal(q.get("code_challenge_method"), "s256");
      assert.match(q.get("code_challenge"), /^[\w-]{43}$/);
      assert.equal(q.get("scopes"), provider === "azure" ? "email" : null);
      assert.deepEqual(
        [...q.keys()].sort(),
        [
          "provider",
          "redirect_to",
          "code_challenge",
          "code_challenge_method",
          ...(provider === "azure" ? ["scopes"] : []),
        ].sort(),
      );
      redirects.push({
        callback,
        provider,
        challenge: q.get("code_challenge"),
      });
      return reply({});
    }
    if (key === "POST /api/reports/v1/auth/desktop/policy") {
      assert.equal(req.headers.apikey, undefined);
      assert.ok(fixture && grants.has(req.headers.authorization));
      return reply({}, 403);
    }
    assert.equal(req.headers.apikey, "native-test-only");
    if (key === "GET /auth/v1/settings")
      return reply({
        external: {
          email: true,
          google: true,
          apple: true,
          kakao: true,
          github: true,
          azure: true,
        },
        disable_signup: false,
      });
    if (key === "POST /auth/v1/token?grant_type=password") {
      let text = "";
      for await (const chunk of req) text += chunk.toString("utf8");
      const { email, password } = JSON.parse(text);
      if (!users.has(email) || password !== fakePassword)
        return reply({ message: "raw-test-message" }, 400);
      return issue(email);
    }
    if (key === "POST /auth/v1/signup") {
      let text = "";
      for await (const chunk of req) text += chunk.toString("utf8");
      assert.deepEqual(JSON.parse(text), {
        email: "signup@example.invalid",
        password: fakePassword,
      });
      return reply({ id: randomUUID() });
    }
    if (key === "POST /auth/v1/token?grant_type=pkce") {
      let text = "";
      for await (const chunk of req) text += chunk.toString("utf8");
      const { auth_code, code_verifier } = JSON.parse(text);
      const expected = challenges.get(auth_code);
      assert.ok(expected && challenges.delete(auth_code));
      assert.equal(
        createHash("sha256").update(code_verifier).digest("base64url"),
        expected,
      );
      return issue("beta@example.invalid");
    }
    const email = grants.get(req.headers.authorization);
    assert.ok(email);
    if (key.startsWith("GET /rest/v1/profiles?")) {
      const q = new URL(req.url, "http://127.0.0.1").searchParams;
      if (q.get("select") === "id,full_name,phone,job_title,is_active") {
        assert.deepEqual([...q.keys()], ["select", "id", "limit"]);
        assert.equal(q.get("id"), "eq." + users.get(email));
        assert.equal(q.get("limit"), "1");
        return reply([
          {
            id: users.get(email),
            full_name: "시험 계정",
            phone: null,
            job_title: "",
            is_active: true,
          },
        ]);
      }
      assert.deepEqual([...q.keys()], ["select", "id", "is_active", "limit"]);
      assert.equal(q.get("id"), "eq." + users.get(email));
      assert.equal(q.get("is_active"), "is.true");
      assert.equal(q.get("limit"), "1");
      assert.equal(
        q.get("select"),
        "id,is_active,company_id,factory_id,department_id,job_title,department:departments!department_id(name,company_id,factory_id,is_active)",
      );
      if (liveOK || (personalOnly && email === "beta@example.invalid"))
        return reply([]);
      return reply([
        {
          id: users.get(email),
          is_active: true,
          company_id: "test-company",
          factory_id: null,
          department_id: "test-department",
          job_title: "조달 담당",
          department: {
            name: "구매운영팀",
            company_id: "test-company",
            factory_id: null,
            is_active: true,
          },
        },
      ]);
    }
    if (key === "GET /auth/v1/user")
      return reply({
        id: users.get(email),
        email,
        role: "authenticated",
        is_anonymous: false,
        factors: null,
      });
    if (key === "POST /auth/v1/logout?scope=local") {
      grants.delete(req.headers.authorization);
      return reply({});
    }
    throw Error("unknown endpoint");
  } catch {
    problems.push("unexpected test Auth request " + key);
    reply({}, 400);
  }
});
const dir = mkdtempSync(join(tmpdir(), "factor-native-access-"));
const env = {
  ...process.env,
  WEBVIEW2_USER_DATA_FOLDER: dir,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
    "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1",
};
for (const key of Object.keys(env)) {
  if (
    /^(SUPABASE|FACTOR|ANTHROPIC|CLAUDE|LANGCHAIN|LANGSMITH|OPENAI|OTEL|AWS|VITE|GOOGLE|GEMINI)_/i.test(
      key,
    )
  )
    delete env[key];
}
if (fixture) {
  env.FACTOR_TEST_AUTH_PORT = String(await listen(issuer));
  if (["short", "full"].includes(process.env.FACTOR_TEST_LIVE))
    env.FACTOR_TEST_LIVE = process.env.FACTOR_TEST_LIVE;
  if (process.env.FACTOR_TEST_BUILTIN_EXE)
    env.FACTOR_TEST_BUILTIN_EXE = process.env.FACTOR_TEST_BUILTIN_EXE;
}
reserve.close();
await once(reserve, "close");
const useChat = fixture && !!process.env.FACTOR_TEST_TLS;
const pair = useChat && !liveOK && !!process.env.FACTOR_TEST_REPORT_DIST;
const siteKey = pair ? randomBytes(32).toString("base64url") : "";
const chatReserve = useChat ? createServer() : null;
const chatPort = useChat ? await listen(chatReserve) : null;
if (useChat) env.FACTOR_TEST_CHAT_PORT = String(chatPort);
let chatService;
async function openChat() {
  const tls = resolve(process.env.FACTOR_TEST_TLS);
  const ca = new X509Certificate(readFileSync(join(tls, "ca.der"))).toString();
  const python = process.env.FACTOR_TEST_PYTHON || "python";
  const host = "127.0.0.1";
  // Reserve an ephemeral loopback port before the native fixture starts.
  await new Promise((done) => chatReserve.close(done));
  const isolated = { ...process.env };
  for (const key of Object.keys(isolated))
    if (
      /^(SUPABASE|FACTOR|ANTHROPIC|CLAUDE|LANGCHAIN|LANGSMITH|OPENAI|OTEL)_/i.test(
        key,
      )
    )
      delete isolated[key];
  if (pair) {
    isolated.FACTOR_FIXTURE_SITE_KEY = siteKey;
    if (process.env.FACTOR_TEST_PGLITE) {
      isolated.FACTOR_FIXTURE_PGLITE = resolve(process.env.FACTOR_TEST_PGLITE);
      console.log("Using isolated PostgreSQL and Supabase adapter");
    } else {
      isolated.FACTOR_FIXTURE_DB = join(dir, "schedules.sqlite3");
    }
  }
  isolated.FACTOR_TEST_CHAT_PORT = String(chatPort);
  chatService = spawn(
    python,
    [
      "-I",
      "-B",
      "-X",
      "utf8",
      "integrations/factor-mes/check_common_chat.py",
      "--fixture-tls",
      tls,
      "--fixture-issuer",
      env.FACTOR_TEST_AUTH_PORT,
      ...(!liveOK && process.env.FACTOR_TEST_UNIFIED_BACKEND
        ? [
            "--fixture-unified",
            resolve(process.env.FACTOR_TEST_UNIFIED_BACKEND),
          ]
        : []),
      ...(liveOK ? ["--native-ok-file", resolve(liveOK)] : []),
    ],
    { env: isolated, windowsHide: true },
  );
  let failure;
  chatService.on("error", (e) => {
    failure = e;
  });
  chatService.stdout.resume();
  chatService.stderr.on("data", (d) => {
    if (d.toString().includes("Traceback"))
      problems.push("Local test server error");
  });
  for (let i = 0; i < 150; i++) {
    if (failure || chatService.exitCode !== null)
      throw failure || Error("Chat fixture exited");
    const ready = await new Promise((res) => {
      const socket = connect(
        { host, port: chatPort, ca, rejectUnauthorized: true },
        () => {
          socket.end();
          res(true);
        },
      );
      socket.setTimeout(500, () => socket.destroy());
      socket.on("error", () => res(false));
      socket.on("close", () => res(false));
    });
    if (ready) return;
    await wait(100);
  }
  throw Error("Chat fixture unavailable");
}
const child = spawn(
  exe,
  fixture
    ? ["--exact", "tests::native_desktop", "--ignored", "--nocapture"]
    : [],
  { env, windowsHide: true },
);
let browser, page, childError;
child.on("error", (e) => {
  childError = e;
});
child.stdout.resume();
child.stderr.on("data", (d) => {
  if (d.toString().includes("panicked")) problems.push("Rust panic");
});
try {
  for (let i = 0; i < 100 && !browser; i++) {
    if (childError) throw childError;
    if (child.exitCode !== null)
      throw Error(
        "Startup exited " + child.exitCode + " " + problems.join(" "),
      );
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, {
        timeout: 1200,
      });
    } catch {
      await wait(140);
    }
  }
  assert.ok(browser, "WebView2 did not start");
  const ctx = browser.contexts()[0];
  page = ctx.pages()[0] || (await ctx.waitForEvent("page", { timeout: 6000 }));
  page.setDefaultTimeout(9500);
  page.on("pageerror", (e) => problems.push(e.name));
  page.on("request", (r) => {
    if (
      /^https?:/.test(r.url()) &&
      !["tauri.localhost", "ipc.localhost"].includes(new URL(r.url()).hostname)
    )
      problems.push("renderer made an external request");
  });
  const id = (name) => page.getByTestId(name);
  const shot = (name) =>
    page.screenshot({ path: join(out, name + ".png"), animations: "disabled" });
  const denied = async (command, params = {}) =>
    page.evaluate(
      async ([command, params]) => {
        try {
          await window.__TAURI_INTERNALS__.invoke(command, params);
          return "allowed";
        } catch (e) {
          return String(e);
        }
      },
      [command, params],
    );
  const area = { left: 0, top: 48, width: 500, height: 360 };
  async function gate() {
    await expect(id("factor-signin")).toBeVisible();
    await expect(id("factor-email")).toBeVisible({ timeout: 19500 });
    await expect(id("factor-password")).toHaveValue("");
    await expect(id("composer")).toHaveCount(0);
    await expect(id("report-viewport")).toHaveCount(0);
    assert.equal(ctx.pages().length, 1);
    for (const [cmd, args] of [
      ["workspace", {}],
      ["today_store", {}],
      ["skill_store", { generation: 1, update: null }],
      ["advice_watch", { generation: 1, request: { kind: "status" } }],
      ["gemini_account", { generation: 1, request: { kind: "status" } }],
      ["context_store", { generation: 1, update: null }],
      ["work_profile", { generation: 1 }],
      ["open_report", { area, route: "register" }],
    ])
      assert.equal(await denied(cmd, args), "FACTOR_SESSION_EXPIRED");
  }
  await gate();
  await shot("01-sign-in");
  console.log(
    "PASS FACTOR start, no embedded report or workspace access before login, public email method and",
    await page.locator('[data-testid^="factor-social-"]').count(),
    "visible social buttons",
  );
  verify: if (fixture) {
    if (useChat) await openChat();
    const priorRequests = requests.length;
    await id("factor-email").fill("admin");
    await id("factor-password").fill("tour-placeholder");
    await id("factor-submit").click();
    await expect(id("factor-email-error")).toContainText("리포트 아이디");
    await id("factor-explore").click();
    await expect(id("composer")).toHaveCount(0);
    await id("task-add").click();
    await id("tour-task").click();
    await expect(id("tour-count")).toHaveText("1 / 1 완료");
    await id("tour-login").click();
    await expect(id("factor-password")).toHaveValue("");
    await expect(id("factor-email")).toBeFocused();
    assert.equal(requests.length, priorRequests);
    await gate();
    console.log(
      "PASS native preview with no auth traffic or unlocked workspace",
    );
    await id("factor-more").click();
    await expect(id("factor-social-github")).toBeVisible();
    await shot("02-providers");
    await id("factor-more").click();
    const rows = id("todo-row"),
      composer = id("composer"),
      card = id("task-action").last();
    async function signIn(name) {
      await id("factor-email").fill(name + "@example.invalid");
      await id("factor-password").fill(fakePassword);
      await id("factor-submit").click();
      await expect(composer).toBeVisible();
      await expect(id("report-viewport")).toHaveCount(0);
      assert.equal(ctx.pages().length, 1);
      assert.equal(
        await page.evaluate(() =>
          JSON.stringify([localStorage, sessionStorage]).includes(
            "@example.invalid",
          ),
        ),
        false,
      );
    }
    async function signOut() {
      await id("open-factor-account").click();
      await id("factor-logout").click();
      if (env.FACTOR_TEST_LIVE) await id("factor-logout-confirm").press("Enter");
      else await id("factor-logout-confirm").click();
      await gate();
      await expect.poll(() => grants.size).toBe(0);
    }
    async function submit(text) {
      await composer.fill(text);
      await composer.press("Enter");
    }
    if (!liveOK && !pair && (env.FACTOR_TEST_LIVE || process.env.FACTOR_TEST_ADVICE === "1")) {
      // Use the real Rust review path, without enabling a global mouse hook.
      async function openAdvice(name) {
        await signIn(name);
        await id("open-factor-account").click();
        await expect(id("settings-advice")).toHaveText("메티스라이브");
        await id("settings-advice").click();
        await expect(id("advice-mode")).toHaveAttribute("data-state", "off");
        await expect(id("advice-on")).toBeDisabled();
        await expect(id("advice-trial-input")).toHaveValue("");
      }
      async function leaveAdvice() {
        await id("settings-close").click();
        await signOut();
      }
      if (env.FACTOR_TEST_LIVE) {
        const { checkLive } = await import("./gemini-native.mjs");
        await checkLive({ page, ctx, wait, problems, shot, id, out, openAdvice, leaveAdvice, long: env.FACTOR_TEST_LIVE === "full" });
        break verify;
      }
      const summary = id("advice-domains-summary");
      await openAdvice("alpha");
      await expect(id("advice-model")).toHaveValue("factor");
      await expect(id("advice-check-model")).toHaveCount(0);
      await id("advice-domains-edit").click();
      await id("advice-domains-input").fill("alpha.example");
      await id("advice-domains-save").click();
      await expect(summary).toHaveText("alpha.example");
      const input =
        "거래처 결제 계좌가 이번 달부터 변경되었습니다. 새 계좌로 입금 부탁드립니다.";
      await id("advice-trial-input").fill(input);
      await id("advice-check").click();
      await expect(id("advice-verdict")).toHaveText("진행 보류 권장");
      await expect(id("advice-trial")).toContainText("계좌 변경 요청");
      await id("advice-trial-input").fill("계좌 변경 사기 주의. 송금 전 거래처에 확인하세요.");
      await expect(id("advice-review")).toHaveCount(0);
      await id("advice-check").click();
      await expect(id("advice-verdict")).toBeVisible();
      await expect(id("advice-finding")).toHaveCount(0);
      if (useChat) {
        await id("advice-opinion-toggle").click();
        await expect(id("advice-opinion-consent")).toContainText("FACTOR 공통 Claude API");
        await id("advice-opinion-ok").click();
        await id("advice-trial-input").fill("변경된 계좌를 요구하는 메일에 주의하세요.");
        await id("advice-check-model").click();
        await expect(id("advice-opinion")).toHaveAttribute("data-state", "answer");
        await expect(id("advice-opinion-line")).toHaveCount(3);
        await expect(id("advice-opinion")).toContainText("예방 목적의 안내");
        await expect(id("advice-finding")).toContainText("예방 안내");
        await shot("metis-notice");
        await id("advice-trial-input").fill("password: synthetic-only");
        await id("advice-check-model").click();
        await expect(id("advice-opinion")).toContainText("PC에서만 검토");
        console.log("PASS Metis WebView2, Rust, pinned TLS, issuer, review graph, synthetic Claude and sensitive text refusal");
      }
      await expect(id("advice-mode")).toHaveAttribute("data-state", "off");
      assert.equal(
        await page.evaluate(
          (text) =>
            JSON.stringify([localStorage, sessionStorage]).includes(text),
          input,
        ),
        false,
      );
      await leaveAdvice();
      await openAdvice("beta");
      await expect(summary).toContainText("없음");
      await expect(id("advice-check-model")).toHaveCount(0);
      await leaveAdvice();
      await openAdvice("alpha");
      await expect(summary).toHaveText("alpha.example");
      if (useChat) await expect(id("advice-check-model")).toBeVisible();
      await leaveAdvice();
      console.log(
        "PASS native screen advice, trial privacy and account separation",
      );
      break verify;
    }
    if (useChat && !liveOK && !pair && process.env.FACTOR_TEST_SKILLS === "1") {
      const { runSkills } = await import("./skills-workspace.mjs");
      await runSkills({
        page,
        signIn,
        signOut,
        submit,
        shot,
        id,
        out,
        denied,
        dir,
      });
      break verify;
    }
    if (pair) {
      const { runTaskPair } = await import("./task-sync-pair.mjs");
      await runTaskPair({ page, signIn, signOut, submit, siteKey, out });
      break verify;
    }
    // Run the actual WebView2 -> native account -> issuer -> callback ->
    // session and logout path. Only consent and the issuer use synthetic data.
    async function oauth(provider) {
      const button = id("factor-social-" + provider);
      if (!(await button.isVisible())) await id("factor-more").click();
      await button.click();
      await expect(id("factor-cancel")).toBeVisible();
      await expect.poll(() => redirects.length).toBe(1);
      const request = redirects.shift();
      assert.equal(request.provider, provider);
      return request;
    }
    async function returnToApp(callback, suffix, status) {
      const res = await fetch(new URL(suffix, callback), {
        redirect: "error",
        signal: AbortSignal.timeout(4500),
      });
      assert.equal(res.status, status);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.doesNotMatch(
        await res.text(),
        /auth_code|error_description|raw-test-message/,
      );
    }
    await id("factor-mode").click();
    await id("factor-email").fill("signup@example.invalid");
    await id("factor-password").fill(fakePassword);
    await id("factor-submit").click();
    await expect(page.getByRole("status")).toContainText("이메일 인증");
    await gate();
    assert.equal(grants.size, 0);
    await oauth("google");
    await shot("02-consent");
    await id("factor-cancel").click();
    await expect(page.getByRole("status")).toContainText("취소");
    await gate();
    const refused = await oauth("github");
    await returnToApp(
      refused.callback,
      "?error=access_denied&error_description=raw-test-message",
      400,
    );
    await expect(page.getByRole("alert")).toContainText("취소");
    await gate();
    assert.equal(grants.size, 0);
    for (const [provider, label] of Object.entries(methods)) {
      const { callback, challenge } = await oauth(provider);
      if (provider === "google") {
        await returnToApp(
          callback,
          "/factor/desktop/unrelated?code=unrelated",
          404,
        );
        await expect(id("factor-cancel")).toBeVisible();
      }
      const code = randomUUID();
      challenges.set(code, challenge);
      await returnToApp(callback, "?code=" + code, 200);
      await expect(composer).toBeVisible();
      await expect(id("chat-source")).toHaveText("FACTOR");
      assert.equal(challenges.size, 0);
      await id("open-factor-account").click();
      await expect(id("factor-account")).toContainText(
        "로그인 방법 · " + label,
      );
      await expect(id("factor-email-address")).toHaveText(
        "beta@example.invalid",
      );
      if (provider === "google") await shot("02-social-account");
      await id("factor-logout").click();
      await id("factor-logout-confirm").click();
      await gate();
      await expect.poll(() => grants.size).toBe(0);
    }
    const socialChecks = Object.keys(methods).length;
    assert.equal(
      requests.filter((k) => k === "POST /auth/v1/token?grant_type=pkce")
        .length,
      socialChecks,
    );
    console.log(
      "PASS native simulated signup confirmation and OAuth callbacks, cancellation, denial, wrong path, S256 and logout",
      Object.keys(methods),
    );
    await id("factor-email").fill("alpha@example.invalid");
    await id("factor-password").fill("wrong");
    await id("factor-submit").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(id("factor-password")).toHaveValue("");
    await expect(page.locator("body")).not.toContainText("raw-test-message");
    await signIn("alpha");
    const profile = await page.evaluate(async () => {
      const p = await window.__TAURI_INTERNALS__.invoke("workspace");
      return {
        identifier: p.identifier,
        site: p.site,
        managed: p.managedCompanies,
      };
    });
    if (profile.site) {
      assert.match(
        await denied("open_report", { area, route: "history" }),
        /먼저 등록/,
      );
    }
    let chatUsers = 0;
    await expect(id("chat-source")).toHaveText("FACTOR");
    await expect(page.getByTitle("보고서 생성", { exact: true })).toHaveCount(
      0,
    );
    await shot("02-factor-home");
    if (liveOK) {
      const last = page.locator("[data-turn]").last();
      const started = performance.now();
      await submit("다른 말 없이 OK 두 글자만 답하세요.");
      await expect(last.locator('.answer [data-phase="done"]')).toHaveCount(1, {
        timeout: 50000,
      });
      await expect(
        last.locator(".answer").getByText("OK", { exact: true }),
      ).toBeVisible();
      console.log(
        "PASS native Desktop -> TLS -> FACTOR LangGraph -> Claude -> OK, synthetic account, ms",
        Math.round(performance.now() - started),
      );
      await shot("02-live-ok");
      chatUsers = 1;
      await id("new-chat").click();
    } else if (useChat) {
      const last = () => page.locator("[data-turn]").last();
      const usersSeen = () =>
        requests.filter((k) => k === "GET /auth/v1/user").length;
      const initial = usersSeen();
      await submit("안녕하세요");
      await expect(last()).toContainText("회사 계정 없이 답변합니다.");
      await submit("조금 더 짧게");
      await expect(last()).toContainText("회사 계정 없이 이어진 답변입니다.");
      await expect(page.locator('[data-typing="true"]')).toHaveCount(0);
      await shot("02-factor-chat");
      await submit("회의 준비를 계획해줘");
      await expect(card).toContainText("회의 자료 검토");
      await expect(card).toHaveAttribute("data-status", "proposed");
      await card.getByTestId("task-dismiss").click();
      await expect(rows).toHaveCount(0);
      await submit("오래 기다리는 요청");
      await expect(last().getByTestId("turn-progress")).toBeVisible();
      await expect.poll(usersSeen).toBe(initial + 4);
      await shot("02-wait");
      await page.getByRole("button", { name: "현재 요청 취소" }).click();
      await expect(last()).toContainText("생성을 중단");
      await submit("긴 답변 표시를 확인해 줘");
      await expect(last()).toContainText("시험 문단 160입니다.", {
        timeout: 15000,
      });
      await expect(page.locator('[data-typing="true"]')).toHaveCount(0);
      const response = await last().locator(".answer").innerText();
      assert.deepEqual(
        [...response.matchAll(/시험 문단 (\d+)입니다\./gu)].map((m) =>
          Number(m[1]),
        ),
        Array.from({ length: 160 }, (_, i) => i + 1),
      );
      await expect(last().locator('.answer [data-phase="done"]')).toHaveCount(
        1,
      );
      await shot("02-long-output");
      console.log(
        "PASS 4096-token request after cancellation, all 160 synthetic paragraphs in order",
      );
      await submit("이번 달 공장별 생산 실적을 보여줘");
      await expect(last()).toContainText("기업 MCP");
      await expect(last()).toContainText("전송하지 않았습니다");
      await id("new-chat").click();
      await submit("작업");
      await expect(last()).toContainText("어떤 작업인지 조금 더 알려 주세요.");
      await expect(
        last().getByTestId("clarification").getByRole("button"),
      ).toHaveCount(0);
      await expect(composer).toBeFocused();
      await shot("02-open-detail");
      await submit("신입 사원 교육자료를 준비할 거야");
      await expect(last()).toContainText("회사 계정 없이 답변합니다.");
      await id("new-chat").click();
      await submit("출장은 현장 방문과 정기 교육 중 하나야. 일정부터 잡아 줘");
      await expect(last()).toContainText("어떤 출장 일정을 먼저 잡을까요?");
      await expect(id("clarify-option-0")).toContainText("현장 방문");
      await shot("02-grounded-trip");
      await id("clarify-option-1").click();
      await expect(composer).toHaveValue("정기 교육");
      await composer.press("Enter");
      await expect(last()).toContainText("정기 교육을 위한 출장 계획입니다.");
      await submit("구매 검토에서 납기와 단가 중 어느 쪽부터 살펴볼지 맞춰 줘");
      await expect(last()).toContainText("납기를 먼저 검토해 볼까요?");
      await expect(id("clarify-option-1")).toContainText("검토 순서 조정");
      await shot("02-confirm-direction");
      await id("clarify-write").click();
      await submit("긴급 발주면 납기를 먼저 보고 같은 날이면 단가를 비교해");
      await expect(id("rule-content")).toContainText(
        "같은 날이면 단가를 비교해",
      );
      await shot("02-confirm-rule");
      await id("rule-save").click();
      await id("rule-manage").click();
      await expect(id("context-affiliation")).toContainText("구매운영팀");
      await expect(id("context-rule")).toHaveCount(1);
      await shot("02-account-rules");
      await id("settings-close").click();
      await id("new-chat").click();
      await submit("긴급 발주 기준으로 견적을 검토해 줘");
      await expect(last()).toContainText("납기를 먼저 확인합니다.");
      await shot("02-use-rule");
      await expect(rows).toHaveCount(0);
      chatUsers = usersSeen() - initial;
      assert.equal(chatUsers, 12);
      assert.equal(ctx.pages().length, 1);
      await id("new-chat").click();
      console.log(
        "PASS WebView2 -> Rust -> local TLS -> FACTOR API + real LangGraph and simulated Claude -> clarification and resume, streamed text, history, suggestion, cancellation, enterprise data guard",
      );
    }
    if (await id("new-todo").isVisible()) await id("toggle-right").click();
    await submit("내일 오전 9시에 보고서 확인 추가해 줘");
    await expect(card).toHaveAttribute("data-status", "added");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("09:00");
    await expect(id("today-saving")).toHaveCount(0);
    await submit("내일 09:00 보고서 확인을 일정에 추가해줘");
    await expect(card).toHaveAttribute("data-status", "duplicate");
    await expect(rows).toHaveCount(1);
    await submit("내일 오후 3시 고객 미팅이 있어");
    await expect(card).toHaveAttribute("data-status", "proposed");
    await expect(rows).toHaveCount(1);
    await shot("03-suggestion");
    await card.getByTestId("task-add").click();
    await expect(rows).toHaveCount(2);
    await expect(id("today-saving")).toHaveCount(0);
    await shot("04-in-list");
    const store = join(dir, profile.identifier, "daily-v1");
    const files = readdirSync(store).filter((file) => file.endsWith(".dat"));
    assert.equal(files.length, 1);
    const bytes = readFileSync(join(store, files[0]));
    for (const value of [
      "보고서 확인",
      "고객 미팅",
      "alpha@example.invalid",
      fakePassword,
    ])
      assert.ok(!bytes.includes(value));
    if (profile.managed) {
      await id("chat-source").click();
      await id("chat-source-manage").click();
      await expect(id("tool-row-rate")).toBeVisible();
      await expect(id("company-policy-help")).toBeVisible();
      assert.ok(requests.includes("POST /api/reports/v1/auth/desktop/policy"));
      await expect(page.locator("body")).not.toContainText("서한");
      await expect(id("company-token")).toHaveCount(0);
      await shot("05-mcp");
      await id("example-rate").click();
      await expect(composer).toHaveValue(/목표 1,000개/);
      await composer.press("Enter");
      await id("approval")
        .getByRole("button", { name: "확인하고 실행 승인" })
        .click();
      await expect(page.locator("[data-turn]").last()).toContainText("78.3%");
      await expect(page.locator("[data-turn]").last()).toContainText("217");
      await shot("05-calculation");
    }
    if (profile.site) {
      await submit("어제 생산 실적을 정리해줘");
      await page
        .getByRole("button", { name: "플러그인 설정 열기" })
        .last()
        .click();
      await expect(id("register-report")).toBeVisible();
      await shot("05-mcp");
      await id("settings-close").click();
    }
    await signOut();
    await signIn("beta");
    if (!(await id("new-todo").isVisible())) await id("toggle-right").click();
    await expect(rows).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("보고서 확인");
    let additionalLogins = 0;
    if (useChat && !liveOK) {
      const subject = "내 부서와 직무를 알려 줘";
      const last = page.locator("[data-turn]").last();
      await id("open-factor-account").click();
      await expect(id("context-affiliation")).toContainText(
        "구매운영팀 · 조달 담당",
      );
      await expect(id("context-rule")).toHaveCount(0);
      await id("settings-close").click();
      await submit("예를 들어 가상의 목록에 이름을 붙여 줘");
      await expect(last.locator(".answer")).toContainText("답변합니다.");
      await expect(last.getByTestId("task-action")).toHaveCount(0);
      await submit(subject);
      await expect(last.locator(".answer")).toContainText(
        "부서 구매운영팀 · 직무 조달 담당",
      );
      await expect(page.locator('[data-typing="true"]')).toHaveCount(0);
      await shot("06-profile-after-example");
      await last.getByTestId("remember-question").click();
      await expect(last.getByTestId("remember-question")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const vault = join(dir, profile.identifier, "work-context-v1");
      const saved = readdirSync(vault).filter((file) => file.endsWith(".dat"));
      assert.equal(saved.length, 2);
      for (const file of saved) {
        const bytes = readFileSync(join(vault, file));
        for (const value of [
          subject,
          "조달 담당",
          "beta@example.invalid",
          fakePassword,
        ]) {
          assert.ok(!bytes.includes(value));
        }
      }
      await signOut();
      await signIn("beta");
      additionalLogins++;
      await expect(id("starter-0")).toHaveText(subject);
      await submit("직무에 관해 지난번에 뭘 물어봤지?");
      await expect(last.locator(".answer")).toContainText(
        "이전에 하신 질문은 “" + subject + "”입니다.",
      );
      await shot("06-personal-recall");
      personalOnly = true;
      await id("open-factor-account").click();
      await id("context-refresh").click();
      await expect(id("context-affiliation")).toContainText("개인 계정");
      await expect(id("context-skills")).toBeDisabled();
      await expect(id("context-question")).toHaveCount(0);
      await id("settings-close").click();
      await id("new-chat").click();
      await expect(id("starter-0")).toHaveCount(0);
      await submit("자료함 별칭은 솔바람-832로 정할게.");
      await expect(last.locator(".answer")).toContainText("회사 계정 없이");
      await id("new-chat").click();
      await submit("자료함 별칭을 이전 대화에서 뭐라고 정했지?");
      await expect(last.locator(".answer")).toContainText("솔바람-832");
      await shot("06-private-recall");
      personalOnly = false;
      chatUsers += 5;
      console.log(
        "PASS real WebView2 profile, local TLS, LangGraph, opt-in DPAPI question and cross-login recall with synthetic identities",
      );
    }
    await signOut();
    await signIn("alpha");
    if (!(await id("new-todo").isVisible())) await id("toggle-right").click();
    await expect(rows).toHaveCount(2);
    await expect(rows).toContainText(["보고서 확인", "고객 미팅"]);
    if (useChat && !liveOK) {
      await id("open-factor-account").click();
      await expect(id("context-rule")).toHaveCount(1);
      await expect(id("context-questions")).toHaveCount(0);
      await id("settings-close").click();
      await expect(id("starter-0")).toHaveCount(0);
    }
    await expect(card).toHaveCount(0);
    await shot("06-restored");
    await signOut();
    // Each login checks /user once for the grant and once independently
    // for Own::current before it can read the account's editable fields.
    const signIns = 3 + socialChecks + additionalLogins;
    const profiles = requests.filter(
      (r) =>
        r.startsWith("GET /rest/v1/profiles?") &&
        new URL(r.slice(4), "http://127.0.0.1").searchParams.get("select") ===
          "id,full_name,phone,job_title,is_active",
    ).length;
    assert.equal(profiles, signIns);
    assert.equal(
      requests.filter((k) => k === "GET /auth/v1/user").length,
      signIns + profiles + chatUsers,
    );
    console.log(
      "PASS Rust Auth IPC, wrong password, verified issuer fixture, real LangGraph, task proposal, encrypted storage, logout, isolation and recovery",
    );
  }
  assert.deepEqual(problems, []);
} catch (error) {
  if (page && !page.isClosed())
    await page.screenshot({ path: join(out, "failure.png") }).catch(() => {});
  throw error;
} finally {
  if (chatReserve?.listening) chatReserve.close();
  await browser?.close().catch(() => {});
  if (child.exitCode === null && child.pid) {
    const stopped = once(child, "exit").catch(() => {});
    child.kill();
    await Promise.race([stopped, wait(4000, null, { ref: false })]);
  }
  if (chatService?.pid && chatService.exitCode === null) {
    const stopped = once(chatService, "exit").catch(() => {});
    chatService.kill();
    await Promise.race([stopped, wait(4000, null, { ref: false })]);
  }
  if (issuer.listening) {
    issuer.closeAllConnections();
    issuer.close();
  }
  await rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 12,
    retryDelay: 200,
  });
}

// Local interop: actual Vue workspace -> cargo test adapter -> actual Rust OAuth/rmcp
// -> unmodified Seohan MCP release. Simulated Tauri IPC, Win32 approval and issuer.
// No user profile, real token, OS certificate change, external site or internal network.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import { policy } from "../scripts/mcp-admin.mjs";

if (!process.env.FACTOR_SEOHAN_MCP_ROOT)
  throw Error("Set FACTOR_SEOHAN_MCP_ROOT to the extracted fb46f7d pilot");
const managed = process.argv.includes("--common");
const track = managed ? "cloud" : "seohan";
const out = resolve(
  managed ? ".cache/verify090/seohan-common" : ".cache/seohan070/interop",
);
const packed = process.argv.includes("--dist");
const web = packed ? resolve("dist") : resolve(out, "workspace");
mkdirSync(out, { recursive: true });
if (!packed)
  await build({
    plugins: [vue()],
    configFile: false,
    envFile: false,
    logLevel: "error",
    build: {
      outDir: web,
      emptyOutDir: true,
      rollupOptions: { input: "desktop.html" },
    },
  });
const artifacts = execFileSync(
  "cargo",
  [
    "test",
    ...(process.argv.includes("--release") ? ["--release"] : []),
    "--offline",
    "--locked",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--no-run",
    "--message-format=json",
  ],
  { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
);
const exe = artifacts
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line))
  .find(
    (r) =>
      r.executable && r.target.name === "factor-workspace" && r.profile.test,
  )?.executable;
assert.ok(exe, "cargo test executable not found");
const children = [];
function bridge(cmd, args, prefix = "") {
  const child = spawn(cmd, args, {
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      PYTHONDONTWRITEBYTECODE: "1",
      FASTMCP_CHECK_FOR_UPDATES: "off",
    },
  });
  children.push(child);
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  async function read() {
    for (;;) {
      const { done, value } = await lines.next();
      if (done) throw Error("QA process stopped before replying");
      if (value.startsWith(prefix))
        return JSON.parse(value.slice(prefix.length));
    }
  }
  return async function request(input) {
    if (input !== undefined)
      child.stdin.write(
        (typeof input === "string" ? input : JSON.stringify(input)) + "\n",
      );
    let timer;
    try {
      return await Promise.race([
        read(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error("QA service timed out")),
            32000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}
let browser;
const errors = [];
try {
  const py = bridge(process.env.FACTOR_SEOHAN_PYTHON || "python", [
    "-B",
    "-u",
    "tests/seohan-server.py",
  ]);
  const config = await py();
  assert.equal(config.files, 18);
  const rust = bridge(
    exe,
    [
      "--exact",
      "seohan::tests::https_chat_adapter",
      "--nocapture",
      "--ignored",
      "--test-threads=1",
    ],
    "FACTOR_QA ",
  );
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const entry = {
    name: "서한 MCP · 합성 집계 시험",
    server: { type: "http", url: config.endpoint },
    seohanOAuth: {
      issuer: config.issuer,
      clientId: "qa_client",
      port: config.port,
    },
    readOnlyTools: ["seohan_catalog", "seohan_query", "seohan_detail"],
  };
  const signed = policy(
    [entry],
    privateKey,
    Math.floor(Date.now() / 1000) + 600,
    track,
  );
  const { profile } = await rust({
    policy: signed,
    track,
    key: publicKey
      .export({ type: "spki", format: "der" })
      .subarray(-32)
      .toString("hex"),
    ca: config.ca,
  });
  assert.equal(profile.policyStatus, "valid");
  assert.equal(profile.track, track);
  assert.equal(profile.managedCompanies, managed);
  if (managed) {
    assert.equal(profile.api, null);
    assert.equal(profile.chat, null);
  }
  console.log(
    "Verified signed fixture, " +
      config.files +
      " upstream files, loopback HTTPS",
  );
  browser = await chromium.launch({
    headless: true,
    channel: process.env.MCP_TEST_BROWSER_CHANNEL || "msedge",
  });
  const page = await browser.newPage({
    viewport: { width: 1360, height: 880 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(18000);
  const root = "https://qa.invalid";
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    const asset = resolve(web, "." + u.pathname);
    if (u.origin !== root || !asset.startsWith(web + sep)) {
      errors.push("Unexpected network request");
      return route.abort();
    }
    await route.fulfill({
      path: asset,
      contentType: {
        ".js": "application/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".png": "image/png",
        ".woff2": "font/woff2",
      }[extname(asset)],
    });
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  const reads = [];
  let denyReadScope = true;
  let registrations = 0;
  const queries = [];
  await page.exposeFunction("qaGateway", async (a) => {
    assert.deepEqual(a, { server: entry.server, login: entry.seohanOAuth });
    const result = await rust({ gateway: true, ...a });
    assert.equal(result.checked, true);
    return result.checked;
  });
  await page.exposeFunction("qaConnect", async (a) => {
    assert.equal(a.token, undefined);
    assert.deepEqual(a.server, entry.server);
    assert.ok(["register", "status", "disconnect"].includes(a.action));
    if (a.action === "register") {
      registrations++;
      return await rust({ ...a, denyReadScope });
    }
    return await rust(a);
  });
  await page.exposeFunction("qaRead", async (a) => {
    assert.equal(a.token, undefined);
    assert.equal(a.server.url, config.endpoint);
    assert.equal(a.login.issuer, config.issuer);
    reads.push(a.call.name);
    if (a.call.name === "seohan_query") queries.push(a.call.arguments);
    if (a.call.name === "seohan_detail")
      assert.deepEqual(Object.keys(a.call.arguments), ["result_id"]);
    return await rust(a);
  });
  await page.addInitScript((p) => {
    let seq = 0;
    window.unexpected = [];
    window.__TAURI_INTERNALS__ = {
      transformCallback() {
        return ++seq;
      },
      unregisterCallback() {},
      async invoke(name, a) {
        if (name === "factor_boot")
          return {
            options: { providers: [], emailEnabled: true, signupEnabled: true },
            account: {
              email: "tester@example.invalid",
              provider: "email",
              generation: 1,
            },
          };
        if (name === "factor_pulse") return;
        if (name === "workspace")
          return window.policyReady
            ? p
            : {
                ...p,
                approved: [],
                policyStatus: "missing",
                policyExpiresAt: null,
              };
        if (
          [
            "subscribe_report",
            "today_clock",
            "report_bounds",
            "focus_workspace",
          ].includes(name)
        )
          return;
        // A signed-in Desktop reads its own local state on startup. These
        // checks must not admit a write, a linked list or a personal question.
        if (a?.generation === 1 && Object.keys(a).length === 1) {
          if (name === "factor_profile")
            return { name: "", phone: "", jobTitle: "", source: "account" };
          if (name === "work_profile")
            return {
              scope: "a".repeat(64),
              department: "",
              jobTitle: "",
              personal: true,
            };
        }
        if (a?.generation === 1 && Object.keys(a).length === 2) {
          if (
            name === "run_sessions" &&
            a.request?.kind === "list" &&
            Object.keys(a.request).length === 1
          )
            return { sessions: [] };
          if (
            name === "skill_run" &&
            ((a.request?.kind === "poll" &&
              Object.keys(a.request).length === 1) ||
              (a.request?.kind === "dock" &&
                a.request.area === null &&
                Object.keys(a.request).length === 2))
          )
            return {
              state: "idle",
              index: 0,
              total: 0,
              log: [],
              shown: false,
              docked: false,
              page: null,
            };
          if (a.update === null) {
            if (name === "today_store") return { revision: "", items: [] };
            if (name === "context_store")
              return {
                revision: "",
                data: {
                  v: 1,
                  enabled: false,
                  profile: false,
                  history: false,
                  skills: false,
                  bookmarks: [],
                  rules: [],
                },
              };
            if (name === "skill_store")
              return {
                revision: "",
                data: { v: 1, skills: [], drafts: [], plans: [] },
              };
          }
          if (
            name === "today_sync" &&
            a.input?.op === "status" &&
            Object.keys(a.input).length === 1
          )
            return { state: "off" };
        }
        if (name === "seohan_connection") {
          const r = await window.qaConnect(a);
          if (r.error) throw r.error;
          return r.connected;
        }
        if (name === "seohan_gateway") {
          if (!(await window.qaGateway(a))) throw Error("gateway failed");
          return;
        }
        if (name === "seohan_read") {
          const { started, ...req } = a;
          const r = await window.qaRead(req);
          if (r.error) throw r.error;
          started.onmessage("started");
          return r.reply;
        }
        window.unexpected.push(name);
        throw Error("Unexpected IPC " + name);
      },
    };
  }, profile);
  await page.goto(root + "/desktop.html");
  const locator = (id) => page.getByTestId(id);
  const composer = locator("composer");
  const last = page.locator("[data-turn]").last();
  async function send(q) {
    const before = await page.locator("[data-turn]").count();
    await composer.fill(q);
    await composer.press("Enter");
    await page.locator("[data-turn]").nth(before).waitFor();
  }
  async function expectPhase(phase, match, shot) {
    await last
      .locator('[data-phase="' + phase + '"]')
      .waitFor({ timeout: 24000 })
      .catch(async (e) => {
        throw Error(
          e.message.slice(0, 120) +
            " | " +
            (await last.innerText()).slice(-350),
        );
      });
    assert.equal(await locator("approval").count(), 0);
    const answer = await last.locator(".answer-text").last().innerText();
    assert.match(answer, match);
    if (shot) {
      await last.locator(".answer-text").last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(out, shot + ".png") });
    }
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    console.log(
      "PASS " +
        (shot || phase) +
        " · " +
        answer.split("\n").slice(0, 2).join(" "),
    );
    return answer;
  }
  await composer.fill("서한 MCP 지표 목록");
  await composer.press("Enter");
  await expectPhase("setup", /질문을 전송하지 않았습니다/);
  assert.equal(reads.length, 0);
  assert.equal(await locator("seohan-catalog").count(), 0);
  await page.getByRole("button", { name: "플러그인 설정 열기" }).click();
  if (managed) {
    await locator("company-policy-help").waitFor();
    assert.equal(await locator("register-report").count(), 0);
    assert.equal(await locator("register-gateway").count(), 0);
  } else {
    await locator("seohan-policy-help").waitFor();
    assert.equal(
      await locator("my-servers").getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(await locator("open-seohan-chat").count(), 0);
    assert.equal(
      await locator("reload-policy").evaluate(
        (el) => el === document.activeElement,
      ),
      true,
    );
  }
  await page.evaluate(() => {
    window.policyReady = true;
  });
  await locator("reload-policy").click();
  if (managed) {
    await locator("register-gateway").waitFor();
    assert.equal(await locator("company-policy-help").count(), 0);
    assert.equal(await locator("company-token").count(), 0);
    assert.equal(await locator("my-servers").count(), 0);
    assert.equal(await locator("register-report").count(), 0);
  } else {
    await locator("open-seohan-chat").waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: entry.name })
        .getAttribute("aria-current"),
      "true",
    );
    assert.equal(await page.locator("input[type=password]:visible").count(), 0);
    await locator("check-seohan-gateway").click();
    await locator("seohan-gateway-status")
      .filter({ hasText: "MCP 경로와 인증 서버를 확인했습니다." })
      .waitFor();
  }
  assert.deepEqual(await py("stats"), { pkce: 0, consent: 0, denied: 0 });
  assert.equal(reads.length, 0);
  await page.screenshot({ path: resolve(out, "00-plugin.png") });
  if (!managed)
    assert.equal(await locator("open-seohan-chat").isDisabled(), true);
  await locator("register-gateway").click();
  await locator("connector-gateway")
    .getByRole("alert")
    .filter({ hasText: "취소" })
    .waitFor();
  assert.deepEqual(await py("stats"), { pkce: 0, consent: 0, denied: 0 });
  assert.equal(await locator("connected-gateway").count(), 0);
  assert.equal(reads.length, 0);
  denyReadScope = false;
  await locator("register-gateway").click();
  await locator("connected-gateway").waitFor();
  assert.deepEqual(await py("stats"), { pkce: 1, consent: 1, denied: 0 });
  if (managed) {
    await locator("settings-close").click();
    await locator("chat-source").click();
    await locator("chat-source-gateway").click();
    await locator("seohan-catalog").click();
  } else await locator("open-seohan-chat").click();
  await expectPhase("done", /월별 지표 6건/, "01-catalog");
  const metricTable = last.getByTestId("graph-table");
  const bars = last.getByTestId("comparison-bars");
  assert.equal(await metricTable.locator("tbody tr").count(), 6);
  assert.equal(await bars.count(), 0);
  const history = last.getByTestId("tool-activity");
  assert.match(
    await history.getByTestId("tool-summary").innerText(),
    /완료 1건/,
  );
  await history.locator("summary").click();
  assert.match(
    await history.getByTestId("tool-call").innerText(),
    /서한 지표 목록/,
  );
  await page.screenshot({
    path: resolve(out, "01-activity.png"),
    animations: "disabled",
  });
  await history.locator("summary").click();
  await locator("seohan-followup").click();
  assert.match(await composer.inputValue(), /서한 MCP A 2025-11 공정불량/);
  const comparison = "2025년 11월 A라인 공정불량을 10월과 비교해 줘.";
  await send(comparison);
  const answer = await expectPhase("done", /\+300 PPM/, "03-compare");
  assert.deepEqual(queries[0], {
    scope_ref: "A",
    month: "2025-11",
    compare_month: "2025-10",
    metric: "process_defect_ppm",
  });
  assert.match(answer, /800 PPM/);
  assert.match(answer, /500 PPM/);
  assert.deepEqual(await bars.locator(".value").allTextContents(), [
    "800 PPM",
    "500 PPM",
  ]);
  assert.deepEqual(
    await metricTable.locator("tbody tr td:first-of-type").allTextContents(),
    ["800", "500"],
  );
  assert.doesNotMatch(await last.innerText(), /result_id|scope_ref|as_of/);
  if (managed) {
    await last.getByTestId("include-answer").click();
    const draft = locator("draft-paper");
    await draft.waitFor();
    assert.equal(await draft.getByTestId("graph-table").count(), 1);
    assert.deepEqual(
      await draft
        .getByTestId("comparison-bars")
        .locator(".value")
        .allTextContents(),
      ["800 PPM", "500 PPM"],
    );
    assert.match(await draft.innerText(), /[+]300 PPM/);
    await page.screenshot({ path: resolve(out, "03-draft.png") });
    await locator("draft-editor")
      .getByRole("button", { name: "이 초안 삭제" })
      .click();
    await locator("draft-editor")
      .getByRole("button", { name: "삭제", exact: true })
      .click();
    await draft.waitFor({ state: "hidden" });
  }
  await locator("seohan-followup").click();
  await composer.press("Enter");
  const detail = await expectPhase(
    "done",
    /불량 8개 \/ 투입 10,000개/,
    "04-evidence",
  );
  assert.match(detail, /불량 10개 \/ 투입 20,000개/);
  assert.equal(await bars.count(), 0);
  assert.match(await metricTable.innerText(), /20,000/);
  await page.setViewportSize({ width: 800, height: 600 });
  await send("서한 MCP A 2025-11 출하 실적 2025-10 비교");
  await expectPhase("done", /\+5.75 백만원/, "05-shipment-small");
  await send("서한 MCP A 2025-11 NCR 2025-10 비교");
  await expectPhase("done", /접수 -2건/, "06-ncr-small");
  assert.equal(await bars.getByTestId("comparison-row").count(), 4);
  assert.equal(await bars.locator(".value").count(), 8);
  assert.equal(await metricTable.locator("tbody tr").count(), 2);
  await page.setViewportSize({ width: 1360, height: 880 });
  await send("서한 MCP B 2025-11 공정불량");
  await expectPhase("failed", /권한/, "07-outside-scope");
  // The rejected registration reached no issuer. The successful one covered all six reads.
  assert.equal(registrations, 2);
  assert.equal(reads.length, 6);
  console.log(
    "PASS rejected read scope before login, then one grant for six gateway reads and zero per-question approvals",
  );
  assert.deepEqual(await py("stats"), { pkce: 1, consent: 1, denied: 0 });
  await locator("settings").click();
  await locator("settings-plugins").click();
  await locator("gateway-menu").click();
  await locator("disconnect-gateway").click();
  await locator("disconnect-gateway-confirm").click();
  await locator("register-gateway").waitFor();
  if (!managed) {
    await locator("my-servers").click();
    await page.getByRole("button", { name: entry.name }).click();
    assert.equal(await locator("open-seohan-chat").isDisabled(), true);
  } else {
    assert.equal(await locator("connected-gateway").count(), 0);
    assert.equal(await locator("register-report").count(), 0);
  }
  await py("deny");
  await locator("register-gateway").click();
  await locator("connector-gateway").getByRole("alert").waitFor();
  assert.equal(await locator("connected-gateway").count(), 0);
  await py("wrong_audience");
  await locator("register-gateway").click();
  await locator("connector-gateway")
    .getByRole("alert")
    .filter({ hasText: "연결하지 못했습니다" })
    .waitFor();
  assert.equal(await locator("connected-gateway").count(), 0);
  await py("normal");
  await locator("register-gateway").click();
  await locator("connected-gateway").waitFor();
  await locator("settings-close").click();
  await locator("chat-source").click();
  await locator("chat-source-gateway").click();
  await py("revoke");
  await send("서한 MCP 지표 목록");
  await expectPhase("failed", /조회 범위/, "08-revoked");
  const stats = await py("stats");
  assert.deepEqual(stats, { pkce: 3, consent: 3, denied: 1 });
  assert.deepEqual(await page.evaluate(() => window.unexpected), []);
  assert.deepEqual(errors, []);
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /result_id|eyJ[a-zA-Z0-9_-]{8}|access_token|code_verifier/,
  );
  const proof = {
    bundle: packed ? "dist" : "fixture",
    track,
    version: JSON.parse(readFileSync("package.json", "utf8")).version,
    upstream: "fb46f7d",
    gateway: managed
      ? "authenticated MCP via PKCE S256 at registration"
      : "401 challenge + resource metadata + issuer S256, wrong issuer rejected",
    result: "PASS",
    transport: "Rust rmcp over TLS loopback",
    data: "synthetic only",
    simulated: ["Tauri IPC", "Windows approval", "AuthKit issuer and browser"],
    tools: [...new Set(reads)],
    comparison: [800, 500, 300],
    ...stats,
    aiSubmissions: 0,
  };
  writeFileSync(resolve(out, "result.json"), JSON.stringify(proof, null, 2));
  console.log(proof);
} finally {
  if (browser) await browser.close();
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end();
      const stop = setTimeout(() => child.kill(), 6000);
      await new Promise((done) => child.once("exit", done));
      clearTimeout(stop);
    }),
  );
}

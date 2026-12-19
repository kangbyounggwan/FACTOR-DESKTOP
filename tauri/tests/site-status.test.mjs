import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
const { outputFiles } = buildSync({
  entryPoints: ["src/site-status.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
});
const mod = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  outputFiles[0].text,
)(mod, mod.exports, createRequire(import.meta.url));
const { siteStatus } = mod.exports;

const profile = {
  name: "서한",
  site: true,
  track: "seohan",
  verification: true,
  api: "https://unlisted.invalid/report/rapi",
  chat: "https://unlisted.invalid/report/chat-api",
  storage: null,
  approved: [],
  policyKey: null,
  policyStatus: "missing",
};
function check(code = "ok", status = 200) {
  return {
    ok: code === "ok",
    code,
    status,
    preflight: false,
    elapsedMs: status === null ? 8000 : 57,
    payload: "PRIVATE",
  };
}
function render(overrides = {}, options = {}) {
  const data = {
    site: true,
    login: check(),
    methods: check(),
    report: check(),
    ticket: check(),
    chat: check(),
    ...overrides,
  };
  return siteStatus(
    { ...profile, ...options.profile },
    {
      report: options.empty
        ? null
        : { results: data, date: "2026-12-14T08:00:00.000Z" },
      busy: !!options.busy,
      error: options.error || "",
    },
    options.signedIn ?? true,
    false,
    options.access ?? false,
  );
}

test("ERP gateway and APIs answering 200 can still mean missing authentication and model settings", () => {
  const s = render({
    ticket: check("ticketMissing"),
    chat: check("modelMissing"),
  });
  assert.deepEqual(
    s.rows.map((x) => x.key),
    ["login", "methods", "report", "ticket", "chat"],
  );
  assert.deepEqual(
    s.rows.map((x) => x.ms),
    [57, 57, 57, null, null],
  );
  assert.deepEqual(
    s.rows.map((x) => x.tone),
    ["ok", "ok", "ok", "warn", "warn"],
  );
  assert.equal(s.score, "5개 중 3개 통과");
  assert.equal(s.route, "history");
  assert.match(s.guidance, /채팅 인증과 AI 모델/);
  assert.equal((s.support.match(/HTTP 200/g) || []).length, 3);
  assert.match(s.support, /chat_token=false .*CHAT_SSO_SECRET/);
  assert.match(s.support, /model_key=false .*ANTHROPIC_API_KEY/);
  assert.doesNotMatch(s.support, /PRIVATE|unlisted\.invalid|Bearer/i);
  assert.doesNotMatch(JSON.stringify(s.rows), /PRIVATE|ANTHROPIC|CHAT_SSO/);
});
test("missing flag or unreachable service never declares a missing key", () => {
  for (const http of [
    check("timeout", null),
    check("network", null),
    check("http", 503),
    check("serviceUnavailable"),
    check("format"),
  ]) {
    const s = render({ report: http, ticket: http, chat: http });
    assert.equal(s.route, "history");
    assert.equal(s.rows[3].state, "미확인");
    assert.equal(s.rows[4].state, "미확인");
    assert.match(s.support, /model_key=unknown/);
    assert.doesNotMatch(s.support, /CHAT_SSO_SECRET|ANTHROPIC_API_KEY/);
  }
  const s = render({ chat: check("format") });
  assert.equal(s.rows[3].tone, "ok");
  assert.equal(s.rows[4].tone, "idle");
  assert.equal(s.score, "5개 중 4개 통과");
  assert.match(s.title, /확인할 수 없습니다/);
});
test("transport, sign-in and verified MCP approval are independent", () => {
  const ok = render({}, { signedIn: false });
  assert.equal(ok.tone, "ok");
  assert.equal(ok.authenticated, false);
  assert.equal(ok.route, "chat");
  assert.equal(render({ methods: check("groupware") }).route, undefined);
  assert.equal(ok.mcp.state, "승인 필요");
  assert.match(ok.support, /model_key=true/);
  assert.equal(render({ methods: check("groupware") }).tone, "warn");
  assert.match(render({ methods: check("groupware") }).title, /로그인/);
  const down = check("network", null);
  assert.match(
    render({
      login: down,
      methods: down,
      report: down,
      ticket: down,
      chat: down,
    }).title,
    /사내 서버 연결/,
  );
  assert.match(render({ login: down }).title, /게이트웨이/);
});
test("only a current verified policy with a unique matching entry is marked approved", () => {
  const entry = {
    name: "internal",
    server: {
      type: "http",
      url: "https://service.invalid/api/chat/seohan-mcp",
    },
    readOnlyTools: ["seohan_catalog"],
    seohanOAuth: {
      issuer: "https://issuer.invalid",
      clientId: "app",
      port: 41791,
    },
  };
  const p = {
    policyKey: "a".repeat(64),
    policyStatus: "valid",
    policyExpiresAt: Math.floor(Date.now() / 1000) + 60,
    approved: [entry],
  };
  const run = (changes = {}, access = true) =>
    render({}, { profile: { ...p, ...changes }, access }).mcp;
  assert.equal(run().state, "승인됨");
  assert.match(run().detail, /별도 로그인/);
  assert.equal(run({ policyExpiresAt: 1 }).state, "승인 만료");
  assert.equal(run({ policyStatus: "invalidSignature" }).state, "확인 필요");
  assert.equal(run({ approved: [entry, entry] }).state, "승인 필요");
  assert.equal(
    run({ approved: [{ ...entry, readOnlyTools: ["unknown"] }] }).state,
    "승인 필요",
  );
  assert.equal(run({}, false).state, "승인 필요");
});
test("first load and failed recheck have no score; stale results are not copyable", () => {
  for (const options of [{ busy: true }, { error: "실패" }, {}]) {
    const s = render({}, { empty: true, ...options });
    assert.equal(s.date, "");
    assert.equal(s.score, "");
    assert.equal(s.support, "");
  }
  const s = render({ chat: check("modelMissing") }, { busy: true });
  assert.equal(s.support, "");
  assert.equal(s.rows[4].tone, "warn");
  assert.equal(s.tone, "idle");
});
test("On-site diagnosis distinguishes the local report from HQ and does not assert a working model", () => {
  const local = {
    profile: {
      api: "http://127.0.0.1:8765/rapi",
      chat: "http://127.0.0.1:8765/chat-api",
    },
  };
  const healthy = render({}, local);
  assert.match(healthy.support, /현장 PC/);
  assert.doesNotMatch(healthy.support, /HTTPS|\/report\/|게이트웨이/);
  assert.match(healthy.support, /\/rapi\/api\/reports\/v1\/auth\/methods/);
  assert.equal(healthy.mcp.state, "현장 전용");
  const unavailable = render({ report: check("http", 404) }, local);
  assert.match(unavailable.guidance, /업무 대화/);
  assert.equal(unavailable.route, "chat");
  assert.equal(unavailable.rows[3].state, "미확인");
  assert.equal(render({ report: check("http", 503) }, local).route, "history");
});

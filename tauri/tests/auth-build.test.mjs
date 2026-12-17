import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { publicAuth, localChatCA } from "../scripts/auth-build.mjs";
import { policy } from "../scripts/mcp-admin.mjs";

test("employee sign-in is pinned to a dedicated signed Report MCP client", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const entry = {
    name: "서한 리포트",
    server: { type: "http", url: "https://report.example.com/report/mcp" },
    readOnlyTools: ["ask_factory"],
    reportLogin: { clientId: "factor-desktop", port: 41792 },
  };
  const sign = (change) =>
    policy([{ ...entry, ...change }], privateKey, 2100000000, "cloud");
  assert.deepEqual(JSON.parse(JSON.parse(sign({})).payload).approved, [entry]);
  assert.throws(() => policy([entry], privateKey, 2100000000));
  for (const change of [
    { reportLogin: null },
    { reportLogin: { ...entry.reportLogin, password: "forbidden" } },
    { reportLogin: { ...entry.reportLogin, port: 80 } },
    { reportLogin: { ...entry.reportLogin, clientId: "" } },
    {
      reportLogin: {
        ...entry.reportLogin,
        issuer: "https://other.example.com",
      },
    },
    { readOnlyTools: [] },
    { readOnlyTools: ["seohan_query"] },
    ...[
      "/report/",
      "/report/../mcp",
      "/mcp/",
      "//mcp",
      "/auth/login",
      "/mcp?next=other",
    ].map((path) => ({
      server: { type: "http", url: "https://report.example.com" + path },
    })),
  ])
    assert.throws(() => sign(change));
});

test("build only hands public client settings to the desktop", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "factor-build-auth-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const ref = "abcdefghijklmnopqrst";
  const url = "https://" + ref + ".supabase.co";
  const file = join(temp, "auth.env");
  const jwt = (role, project = ref) =>
    "header." +
    Buffer.from(
      JSON.stringify({ role, ref: project, iss: "supabase" }),
    ).toString("base64url") +
    ".sig";
  const setting = (key) => ({
    FACTOR_AUTH_URL: url,
    FACTOR_AUTH_PUBLISHABLE_KEY: key,
  });
  writeFileSync(
    file,
    [
      "VITE_SUPABASE_URL=" + url + "/",
      "VITE_SUPABASE_ANON_KEY=" + jwt("anon"),
      "ANTHROPIC_API_KEY=server-only",
      "LOCAL_ANTHROPIC_API_KEY=local-server-only",
      "SUPABASE_SERVICE_ROLE_KEY=never",
      "MY_OAUTH_CLIENT_SECRET=hidden",
    ].join("\n"),
  );
  const allowed = publicAuth({
    FACTOR_AUTH_ENV: file,
    FACTOR_AUTH_CUSTOM_PROVIDERS: "custom:naver,custom:corp_sso",
  });
  assert.deepEqual(allowed, {
    FACTOR_PUBLIC_AUTH_URL: url,
    FACTOR_PUBLIC_AUTH_KEY: jwt("anon"),
    FACTOR_PUBLIC_AUTH_CUSTOM: "custom:naver,custom:corp_sso",
  });
  assert.equal(
    publicAuth(setting("sb_publishable_" + "a".repeat(22)))
      .FACTOR_PUBLIC_AUTH_CUSTOM,
    "",
  );
  for (const value of [
    "sb_secret_not-a-public-key",
    jwt("service_role"),
    jwt("anon", "z".repeat(20)),
    "unexpected",
    "sb_publishable_",
  ]) {
    assert.throws(() => publicAuth(setting(value)), /matching public/);
  }
  for (const change of [
    { FACTOR_AUTH_ENV: file },
    { FACTOR_AUTH_URL: "http://localhost" },
    { FACTOR_AUTH_URL: url + "/x" },
    { FACTOR_AUTH_CUSTOM_PROVIDERS: "company" },
    { FACTOR_AUTH_CUSTOM_PROVIDERS: "custom:ab,custom:ab" },
  ])
    assert.throws(() => publicAuth({ ...setting(jwt("anon")), ...change }));
  assert.throws(() => localChatCA(file));
});

test("the common policy accepts dedicated HTTPS enterprise tools and the pinned OAuth connector only", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const a = {
    name: "예시 기업",
    server: { type: "http", url: "https://factory.example.com/mcp" },
    readOnlyTools: ["ask_factory"],
  };
  const sign = (entries) =>
    JSON.parse(policy(entries, privateKey, 2000000000, "cloud"));
  const { payload, signature } = sign([a]);
  assert.equal(
    verify(
      null,
      Buffer.from(payload),
      publicKey,
      Buffer.from(signature, "hex"),
    ),
    true,
  );
  assert.deepEqual(JSON.parse(payload), {
    track: "cloud",
    expires: 2000000000,
    approved: [a],
  });
  for (const change of [
    { readOnlyTools: [] },
    { readOnlyTools: ["ask_factory", "write_file"] },
    { readOnlyTools: ["other"] },
    { server: { type: "http", url: "http://factory.example.com/mcp" } },
    { token: "forbidden" },
    { seohanOAuth: {} },
    { server: { type: "stdio", command: "C:\\x.exe", sha256: "0".repeat(64) } },
  ]) {
    assert.throws(() => sign([{ ...a, ...change }]));
  }
  assert.throws(() => sign([a, { ...a, name: "다른 기업" }]));
  const gateway = {
    name: "서한 지표",
    server: {
      type: "http",
      url: "https://gateway.example.com/api/chat/seohan-mcp",
    },
    seohanOAuth: {
      issuer: "https://issuer.example.com",
      clientId: "client_desktop",
      port: 41791,
    },
    readOnlyTools: ["seohan_catalog", "seohan_query"],
  };
  assert.deepEqual(JSON.parse(sign([a, gateway]).payload).approved, [
    a,
    gateway,
  ]);
  for (const change of [
    { seohanOAuth: undefined },
    { readOnlyTools: ["write"] },
    { readOnlyTools: ["ask_factory"] },
    { server: a.server },
    { server: { type: "http", url: "https://gateway.example.com/api/other" } },
  ])
    assert.throws(() => sign([{ ...gateway, ...change }]));
});

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { policy, validateEntries } from "../scripts/mcp-admin.mjs";

test("Seohan browser login is unique, read-only and bound to canonical origins", () => {
  const auth = {
    issuer: "https://login.example",
    clientId: "client_1",
    port: 41791,
  };
  const entry = {
    name: "서한 지표",
    server: { type: "http", url: "https://example.org/api/chat/seohan-mcp" },
    readOnlyTools: ["seohan_catalog", "seohan_query", "seohan_detail"],
    seohanOAuth: auth,
  };
  validateEntries([entry]);
  assert.throws(() => validateEntries([entry, { ...entry, name: "more" }]));
  assert.throws(() =>
    validateEntries([entry, { name: "manual", server: entry.server }]),
  );
  for (const change of [
    { clientSecret: "secret" },
    { issuer: "http://login.example" },
    { issuer: "https://login.example/path" },
    { issuer: "https://foo@login.example" },
    { clientId: "" },
    { clientId: "abc/def" },
    { port: 1 },
    { port: 70000 },
    { port: 4000.1 },
  ]) {
    assert.throws(() =>
      validateEntries([{ ...entry, seohanOAuth: { ...auth, ...change } }]),
    );
  }
  for (const change of [
    { readOnlyTools: [] },
    { readOnlyTools: ["other"] },
    { server: { type: "http", url: "https://example.org/mcp" } },
  ]) {
    assert.throws(() => validateEntries([{ ...entry, ...change }]));
  }
});

test("Claude reads are named on a company's dedicated connection, as policy.rs checks", () => {
  const company = (claudeTools) => ({
    name: "회사",
    server: { type: "http", url: "https://org.example/mcp" },
    readOnlyTools: ["ask_factory"],
    claudeTools,
  });
  validateEntries([company(["metric_catalog", "query_metric"])]);
  validateEntries([company([])]);
  for (const bad of [
    ["ask_factory"],
    ["query_metric", "query_metric"],
    ["query.metric"],
    ["9metric"],
    ["x".repeat(49)],
    Array.from({ length: 9 }, (_, i) => "t" + i),
    "query_metric",
    [1],
  ])
    assert.throws(() => validateEntries([company(bad)]), String(bad));
  assert.throws(() =>
    validateEntries([
      {
        name: "ERP",
        server: { type: "http", url: "https://erp.example/mcp" },
        readOnlyTools: ["read"],
        claudeTools: ["read"],
      },
    ]),
  );
  // A cloud policy carries them with the company's own connection.
  const key = generateKeyPairSync("ed25519");
  const { payload } = JSON.parse(
    policy([company(["query_metric"])], key.privateKey, 123456, "cloud"),
  );
  assert.deepEqual(JSON.parse(payload).approved[0].claudeTools, [
    "query_metric",
  ]);
});

test("The administrator signs the approved list together with its expiry and deployment", () => {
  const key = generateKeyPairSync("ed25519");
  const entries = [
    {
      name: "검증",
      server: { type: "http", url: "https://gateway.example.org/mcp" },
    },
  ];
  const { payload, signature } = JSON.parse(
    policy(entries, key.privateKey, 123456),
  );
  assert.deepEqual(JSON.parse(payload), {
    track: "seohan",
    approved: entries,
    expires: 123456,
  });
  assert(
    verify(
      null,
      Buffer.from(payload),
      key.publicKey,
      Buffer.from(signature, "hex"),
    ),
  );
  assert(
    !verify(
      null,
      Buffer.from(payload.replace("seohan", "cloud")),
      key.publicKey,
      Buffer.from(signature, "hex"),
    ),
  );
  assert.throws(() =>
    policy(
      [{ name: "o", server: { type: "http", url: "http://a" } }],
      key.privateKey,
      1,
    ),
  );
  assert.throws(() =>
    policy(
      [
        {
          name: "o",
          server: { type: "stdio", command: "C:\\x.exe", args: [] },
        },
      ],
      key.privateKey,
      1,
    ),
  );
});

const http = () => ({
  name: "검증",
  server: { type: "http", url: "https://example.org/mcp" },
});
const stdio = () => ({
  name: "로컬",
  server: {
    type: "stdio",
    command: "C:\\mcp.exe",
    args: [],
    sha256: "a".repeat(64),
  },
});
test("Signer rejects unknown entry and transport fields and invalid read-only permissions", () => {
  for (const entry of [
    { ...http(), extra: true },
    { ...http(), readOnlyTools: ["x", "x"] },
    { ...http(), readOnlyTools: [4] },
    { ...http(), readOnlyTools: ["tool/name"] },
    { ...stdio(), server: { ...stdio().server, env: {} } },
  ])
    assert.throws(() => validateEntries([entry]));
  validateEntries([{ ...http(), readOnlyTools: ["get_metric", "query.v1"] }]);
  validateEntries([http()]);
});
test("Signer applies Rust argument, path, URL and hexadecimal hash constraints", () => {
  for (const patch of [
    { args: Array(49).fill("x") },
    { args: ["가".repeat(342)] },
    { args: ["x\n"] },
    { sha256: "g".repeat(64) },
    { command: "\\\\share\\mcp.exe" },
    { command: "C:\\a\0.exe" },
    { args: null },
    { args: Array(48).fill("x".repeat(39)) },
    { args: ["x".repeat(1025)] },
    { args: ["a\tb"] },
    { args: ["a\u202eb"] },
    { args: ["a\u200bb"] },
    { args: ["a\ud800b"] },
    { command: "C:\\a\u200f.exe" },
    { command: "C:\\a\u001b.exe" },
  ])
    assert.throws(() =>
      validateEntries([
        { ...stdio(), server: { ...stdio().server, ...patch } },
      ]),
    );
  validateEntries([
    {
      ...stdio(),
      server: {
        ...stdio().server,
        // 10 + 48 * 40 + 49 = 1979 characters in the approval window.
        args: Array(48).fill("x".repeat(38)),
        sha256: "F".repeat(64),
      },
    },
  ]);
  validateEntries([
    { ...stdio(), server: { ...stdio().server, args: ["x".repeat(1024)] } },
  ]);
  for (const url of [
    "https://example.org?",
    "https://example.org#",
    "HTTPS://example.org",
    "https://example.org/\\x",
    "https://example.org/ x",
    "https://example.org/@x",
    "https://example.org/" + "a".repeat(2048),
    "https://example.org/\u2066x",
    "https://example.org/\ufeffx",
  ])
    assert.throws(() =>
      validateEntries([{ ...http(), server: { type: "http", url } }]),
    );
});
test("Signer checks final envelope byte size and integer expiry before producing policy", () => {
  const key = generateKeyPairSync("ed25519").privateKey;
  for (const expires of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, "12"])
    assert.throws(() => policy([], key, expires));
  const entries = Array.from({ length: 128 }, (_, n) => ({
    ...stdio(),
    name: String(n),
    server: { ...stdio().server, args: Array(48).fill("x".repeat(38)) },
  }));
  assert.throws(() => policy(entries, key, 123456), /256 KiB/);
  assert.doesNotThrow(() => policy([], key, 123456));
});
test("Signer rejects invisible or malformed names that Rust would refuse", () => {
  for (const name of ["a\u202eb", "a\u200bb", "a\ud800", "\ufeff", "a\u0085b"])
    assert.throws(() => validateEntries([{ ...http(), name }]));
  validateEntries([{ ...http(), name: "서한 ERP 조회" }]);
});
test("Signer command works from another folder with an explicit key and fails loudly", () => {
  const dir = mkdtempSync(join(tmpdir(), "factor-mcp-admin-"));
  try {
    const script = resolve("scripts/mcp-admin.mjs");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(
      join(dir, "test-key.pem"),
      privateKey.export({ format: "pem", type: "pkcs8" }),
    );
    writeFileSync(
      join(dir, "approved.json"),
      "\uFEFF" + JSON.stringify([http()]),
    );
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, LOCALAPPDATA: dir, FACTOR_MCP_SIGNING_KEY: "" },
      });
    const signed = run("approved.json", "policy.json", "3", "test-key.pem");
    assert.equal(signed.status, 0, signed.stderr);
    assert.match(signed.stdout, /Signed .*policy\.json/);
    const { payload, signature } = JSON.parse(
      readFileSync(join(dir, "policy.json"), "utf8"),
    );
    assert(
      verify(
        null,
        Buffer.from(payload),
        publicKey,
        Buffer.from(signature, "hex"),
      ),
    );
    const body = JSON.parse(payload);
    assert.deepEqual(body.approved, [http()]);
    const days = (body.expires - Date.now() / 1000) / 86400;
    assert(days > 2.99 && days <= 3);
    for (const args of [
      [],
      ["approved.json"],
      ["approved.json", "none.json", "0", "test-key.pem"],
      ["approved.json", "none.json", "91", "test-key.pem"],
      ["approved.json", "none.json", "1.5", "test-key.pem"],
    ]) {
      const usage = run(...args);
      assert.equal(usage.status, 2);
      assert.match(usage.stderr, /mcp-admin\.mjs approved\.json/);
    }
    // No key at the default location and none given: a failure, not a silent success.
    assert.notEqual(run("approved.json", "none.json", "3").status, 0);
    writeFileSync(
      join(dir, "bad.json"),
      JSON.stringify([{ ...http(), extra: 1 }]),
    );
    assert.notEqual(
      run("bad.json", "none.json", "3", "test-key.pem").status,
      0,
    );
    assert.throws(() => readFileSync(join(dir, "none.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync } from "node:fs";
const source = readFileSync(
  new URL("../src/mcp-input.ts", import.meta.url),
  "utf8",
);
const js = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
  },
}).outputText;
const { simpleFields, fieldArguments, toolTitle, policyMessage, checkServer } =
  await import(
    `data:text/javascript;base64,${Buffer.from(js).toString("base64")}`
  );
test("Simple tool schema yields Korean labels and typed, validated input", () => {
  const fields = simpleFields({
    type: "object",
    properties: {
      target: { type: "integer", minimum: 1 },
      enabled: { type: "boolean" },
    },
    required: ["target"],
  });
  assert.equal(fields[0].label, "목표 수량");
  assert.deepEqual(
    { ...fieldArguments(fields, { target: "12", enabled: "false" }) },
    { target: 12, enabled: false },
  );
  for (const target of ["", "0", "1.5", "NaN", "Infinity", " "])
    assert.throws(() => fieldArguments(fields, { target }));
  assert.equal(toolTitle({ name: "production_rate" }), "생산 달성률 계산");
});
test("Complex and malformed schemas use JSON fallback without dropping constraints", () => {
  for (const schema of [
    { type: "object", properties: { nested: { type: "object" } } },
    { type: "object", properties: { x: { type: "string", pattern: "^x" } } },
    { type: "object", properties: {}, required: ["missing"] },
    { type: "object", properties: {}, oneOf: [] },
  ])
    assert.equal(simpleFields(schema), null);
  const fields = simpleFields(
    JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string"}}}',
    ),
  );
  const result = fieldArguments(fields, JSON.parse('{"__proto__":"safe"}'));
  assert.equal(Object.getPrototypeOf(result), null);
  assert.equal(result.__proto__, "safe");
});
test("Policy diagnostics distinguish empty, expired and bad signatures", () => {
  assert.match(policyMessage("validEmpty"), /유효/);
  assert.match(policyMessage("expired"), /만료/);
  assert.match(policyMessage("invalidSignature"), /서명/);
  assert.notEqual(policyMessage("missing"), policyMessage("validEmpty"));
});

test("The Cloud dialog validates the displayed address before keeping a connection", () => {
  const draft = {
    name: " 신규 ",
    type: "http",
    path: "https://docs.example.invalid",
    args: "[]",
  };
  const check = (input) => checkServer({ ...draft, ...input }, ["생산 계산기"]);
  assert.deepEqual(check({}), {
    entry: {
      name: "신규",
      server: { type: "http", url: "https://docs.example.invalid/" },
    },
  });
  for (const name of [" ", "생산 계산기", "x".repeat(49), "테스트\u2066"])
    assert.equal(check({ name }).field, "name");
  for (const path of [
    "ftp://example.invalid",
    "http://localhost",
    "https://",
    "https:///server",
    "https://user@example.invalid",
    "https://example.invalid/a?",
    "https://example.invalid/#",
    "https://example.invalid/foo\\bar",
    "https://example.invalid/a b",
    "https://example.invalid/\u200f",
    "https://example.invalid/" + "x".repeat(2048),
  ])
    assert.equal(check({ path }).field, "path");
});

test("The stdio dialog checks argument count, UTF-8 bytes and Windows display length", () => {
  const check = (args, path = "C:\\Work\\client.exe") =>
    checkServer({ name: "PC", type: "stdio", path, args }, []);
  for (const path of [
    "tool.exe",
    "C:tool.exe",
    "C:\\Work\\test.bat",
    "C:\\Work\u202E\\app.exe",
  ])
    assert.equal(check("[]", path).field, "path");
  const valid = ["옵션", "--read"];
  assert.deepEqual(check(JSON.stringify(valid)).entry.server.args, valid);
  for (const args of [
    '{"data":"value"}',
    "[true]",
    "{",
    '["\\ud800"]',
    '["a\\u200b"]',
    JSON.stringify(Array(49).fill("")),
    JSON.stringify(["가".repeat(342)]),
    JSON.stringify(["x".repeat(1000), "y".repeat(1000)]),
  ])
    assert.equal(check(args).field, "args");
  assert.ok(check(JSON.stringify(["x".repeat(1024)])).entry);
});

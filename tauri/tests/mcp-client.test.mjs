// MCP client surface without Tauri: request tracking, panel wording and the browser fixture.
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const load = (file, replace = (s) => s) => {
  const js = ts.transpileModule(
    readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
      },
    },
  ).outputText;
  return import(
    `data:text/javascript;base64,${Buffer.from(replace(js)).toString("base64")}`
  );
};

test("Every MCP request carries a request ID so it can be cancelled", async () => {
  globalThis.mcpCalls = [];
  const api = await load("api.ts", (js) =>
    js.replace(
      /import \{ invoke \} from ["']@tauri-apps\/api\/core["'];/,
      "const invoke = async (command, args) => (globalThis.mcpCalls.push({ command, args }), {});",
    ),
  );
  const server = { type: "builtin" };
  const program = {
    type: "stdio",
    command: "C:\\MCP\\sample.exe",
    args: ["--name", "검증 1"],
  };
  assert.equal(
    api.destination(program),
    'C:\\MCP\\sample.exe · 프로그램 인수 ["--name","검증 1"]',
  );
  assert.match(
    api.destination({ ...program, args: [] }),
    /프로그램 인수 없음$/,
  );
  await api.request(server);
  await api.request(server, { name: "read", arguments: {} }, "", "");
  await api.request(server, undefined, "secret", "fixed-id");
  await api.cancelRequest("fixed-id");
  const [first, second, third, cancel] = globalThis.mcpCalls;
  for (const call of [first, second])
    assert.match(
      call.args.requestId,
      /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,
    );
  assert.notEqual(first.args.requestId, second.args.requestId);
  assert.deepEqual(first.args, {
    server,
    call: null,
    token: null,
    requestId: first.args.requestId,
  });
  assert.equal(second.args.token, null);
  assert.deepEqual(third.args, {
    server,
    call: null,
    token: "secret",
    requestId: "fixed-id",
  });
  assert.deepEqual(cancel, {
    command: "cancel_mcp",
    args: { requestId: "fixed-id" },
  });
});

test("People see sentences, not native outcome prefixes, and selection is not called execution", async () => {
  const { errorText, outcomeUnknown, cancellationText, toolTitle } =
    await load("mcp-input.ts");
  for (const [raw, shown] of [
    ["MCP_OUTCOME_UNKNOWN: 응답을 받지 못했습니다.", "응답을 받지 못했습니다."],
    [
      "MCP_SERVER_ERROR: 서버가 요청을 거부하거나 오류를 반환했습니다 (코드 -32602). bad",
      "서버가 요청을 거부하거나 오류를 반환했습니다 (코드 -32602). bad",
    ],
    ["MCP_TIMEOUT: 시간 초과", "시간 초과"],
    [
      "Error: MCP_CANCELLED: 도구 호출 전에 취소했습니다.",
      "도구 호출 전에 취소했습니다.",
    ],
    ["실행을 취소했습니다.", "실행을 취소했습니다."],
    ["본문의 MCP_TIMEOUT: 표기는 유지", "본문의 MCP_TIMEOUT: 표기는 유지"],
  ])
    assert.equal(errorText(raw), shown);
  assert.equal(outcomeUnknown("MCP_OUTCOME_UNKNOWN: x"), true);
  for (const definite of [
    "MCP_SERVER_ERROR: x",
    "MCP_CANCELLED: x",
    "MCP_TIMEOUT: x",
    "x",
  ])
    assert.equal(outcomeUnknown(definite), false);
  assert.match(cancellationText(true), /자동으로 닫힙니다/);
  assert.match(cancellationText(true), /예를 선택해도 실행되지 않습니다/);
  assert.notEqual(cancellationText(true), cancellationText(false));
  assert.equal(toolTitle({ name: "get_metric" }), "get_metric");
  assert.equal(
    toolTitle({ name: "get_metric", title: "지표 조회" }),
    "지표 조회",
  );
  assert.doesNotMatch(toolTitle({ name: "get_metric" }), /실행/);
});

test("Panel fixture passes in a browser, including the uncertain lock after reselection", (t) => {
  const run = (channel) =>
    spawnSync(process.execPath, ["tests/mcp-panel.mjs"], {
      encoding: "utf8",
      timeout: 120000,
      env: {
        ...process.env,
        ...(channel ? { MCP_TEST_BROWSER_CHANNEL: channel } : {}),
      },
    });
  const missing = (r) =>
    /Executable doesn't exist|is not found at|Failed to launch|Cannot find package/.test(
      r.stderr,
    );
  // Use the configured or bundled browser first, then the Edge that ships with Windows.
  let result = run(process.env.MCP_TEST_BROWSER_CHANNEL);
  if (
    result.status !== 0 &&
    missing(result) &&
    !process.env.MCP_TEST_BROWSER_CHANNEL
  )
    result = run("msedge");
  if (result.status !== 0 && missing(result))
    return t.skip("No browser is available for the panel fixture");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /uncertain lock after reselect/);
});

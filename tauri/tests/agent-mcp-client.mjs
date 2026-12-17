// `FACTOR.exe --agent-mcp` seen from an MCP client: line framing, answers
// outside a session FACTOR opened, and no trust in a pipe that is not
// FACTOR's. Usage: node tests/agent-mcp-client.mjs [path to the app binary]
// Without a path the debug app binary is built with cargo (-j 6).
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

function build() {
  const out = execFileSync(
    "cargo",
    [
      "build",
      "-j",
      "6",
      "--offline",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--message-format=json-render-diagnostics",
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const exe = out
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
    .find(
      (r) => r.executable && r.target?.name === "factor-workspace",
    )?.executable;
  assert.ok(exe, "app binary");
  return exe;
}
const exe = resolve(
  process.argv[2] || process.env.FACTOR_AGENT_MCP_EXE || build(),
);
assert.ok(existsSync(exe), exe);

// The stub reads two variables; nothing of FACTOR's own reaches it here.
const base = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !/^(FACTOR|TAURI|WEBVIEW2)_/i.test(k),
  ),
);
/** Runs the stub with `lines` on its input, then closes the input. */
function talk(lines, env = {}, { close = true, timeout = 8000 } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(exe, ["--agent-mcp"], {
      env: { ...base, ...env },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      child.kill();
      fail(Error("stub did not end: " + out.slice(0, 200)));
    }, timeout);
    child.on("exit", (code) => {
      clearTimeout(timer);
      done({ code, out, err });
    });
    for (const line of lines) child.stdin.write(line + "\n");
    if (close) child.stdin.end();
  });
}
const request = (id, method, params) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
const conversation = [
  "not json at all",
  request(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  }),
  JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  request(2, "tools/list"),
  request("call", "tools/call", { name: "read_shared_item", arguments: {} }),
  request(4, "ping"),
  request(5, "resources/list"),
];
function checkOutside({ code, out, err }, label) {
  assert.equal(code, 0, label);
  assert.equal(err, "", label + ": nothing on stderr");
  assert.ok(out.endsWith("\n"), label);
  const lines = out.trimEnd().split("\n");
  // One JSON message per line, one per request, none for the rest.
  const replies = lines.map((line) => JSON.parse(line));
  assert.deepEqual(
    replies.map((r) => r.id),
    [1, 2, "call", 4, 5],
    label,
  );
  for (const r of replies) assert.equal(r.jsonrpc, "2.0");
  assert.deepEqual(replies[0].result.capabilities, { tools: {} }, label);
  assert.equal(replies[0].result.serverInfo.name, "factor");
  assert.equal(replies[0].result.protocolVersion, "2025-06-18");
  assert.deepEqual(replies[1].result, { tools: [] }, label);
  assert.equal(replies[2].result.isError, true, label);
  assert.match(replies[2].result.content[0].text, /FACTOR에서 연 세션 아님/);
  assert.deepEqual(replies[3].result, {}, label);
  assert.equal(replies[4].error.code, -32601, label);
}

// Started by hand, by another program or after FACTOR closed: no tools.
checkOutside(await talk(conversation), "no session");
checkOutside(
  await talk(conversation, {
    FACTOR_AGENT_PIPE: "\\\\.\\pipe\\factor-agent-00000000-1-00000000000000aa",
    FACTOR_AGENT_HOST: String(process.pid),
  }),
  "a pipe that is gone",
);
checkOutside(
  await talk(conversation, {
    FACTOR_AGENT_PIPE: "\\\\.\\pipe\\something-else",
    FACTOR_AGENT_HOST: "1",
  }),
  "a pipe name FACTOR never makes",
);
console.log(
  "PASS outside a session: line framing, an empty tool list, refused calls and no stray output",
);

// A pipe served by another program, named the way FACTOR names its own:
// the stub sends it nothing and answers by itself.
const name =
  "\\\\.\\pipe\\factor-agent-12345678-" + process.pid + "-00000000000000bb";
let received = 0;
let connected = 0;
const impostor = createServer((socket) => {
  connected += 1;
  // The stub may hang up before this greeting lands.
  socket.on("error", () => {});
  socket.on("data", (d) => (received += d.length));
  socket.write('{"factor":"ready"}\n');
});
await new Promise((ok) => impostor.listen(name, ok));
try {
  checkOutside(
    await talk(conversation, {
      FACTOR_AGENT_PIPE: name,
      FACTOR_AGENT_HOST: String(process.pid),
    }),
    "a pipe that is not FACTOR's",
  );
  assert.equal(connected, 1);
  assert.equal(received, 0, "nothing goes to a pipe that is not FACTOR's");
} finally {
  impostor.close();
}
console.log(
  "PASS a pipe that is not FACTOR's executable: nothing relayed, answered as outside",
);

// A line over the stub's cap ends its input; it answers what came before.
const long = await talk([
  request(1, "ping"),
  "x".repeat(256 * 1024 + 10),
  request(2, "ping"),
]);
assert.deepEqual(
  long.out
    .trimEnd()
    .split("\n")
    .map((l) => JSON.parse(l).id),
  [1],
);
// The stub ends when its input ends, so it never holds FACTOR's executable.
const started = Date.now();
const quiet = await talk([], {}, { close: true });
assert.equal(quiet.code, 0);
assert.equal(quiet.out, "");
assert.ok(Date.now() - started < 5000);
console.log("PASS line cap and exit at the end of input");

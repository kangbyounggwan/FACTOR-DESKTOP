// Exercise the real Windows desktop and a local identity fixture. Production
// credentials, company policy and the user's WebView2 profile are not required.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { localChatCA } from "../scripts/auth-build.mjs";

const args = process.argv.slice(2);
assert.ok(
  !args.length ||
    (args.length === 1 && ["--gemini", "--gemini-full"].includes(args[0])) ||
    (args.length === 2 && args[0] === "--live-ok-file" && existsSync(args[1])),
  "Optional single paid request requires --live-ok-file and a server-side env file path",
);
const read = (name) => JSON.parse(readFileSync(name, "utf8"));
const config = read(".cache/track.json");
const profile = read("dist/profile.json");
assert.ok(
  profile.managedCompanies &&
    profile.track === "cloud" &&
    !profile.api &&
    !profile.chat &&
    !profile.approved.length &&
    config.identifier === profile.identifier,
  "Build the common app first",
);
const ca = resolve(
  process.env.FACTOR_CHAT_LOCAL_CA || ".cache/desktop-tls/ca.der",
);
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (
    /^(SUPABASE|FACTOR|ANTHROPIC|CLAUDE|LANGCHAIN|LANGSMITH|OPENAI|OTEL|AWS|VITE|WEBVIEW2|GEMINI|GOOGLE)_/i.test(
      name,
    )
  )
    delete env[name];
}
function compile(test) {
  const artifacts = execFileSync(
    "cargo",
    [
      test ? "test" : "build",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--locked",
      "--offline",
      "--features",
      "custom-protocol",
      ...(test ? ["--no-run"] : []),
      "--message-format=json-render-diagnostics",
    ],
    {
      env: {
        ...env,
        TAURI_CONFIG: JSON.stringify(config),
        FACTOR_PUBLIC_CHAT_CA: localChatCA(ca),
      },
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  const binaries = artifacts
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((s) => JSON.parse(s))
    .filter(
      (r) =>
        r.executable &&
        r.target.name === "factor-workspace" &&
        r.profile.test === test,
    );
  assert.equal(binaries.length, 1);
  return binaries[0].executable;
}
if (["--gemini", "--gemini-full"].includes(args[0])) {
  const desktop = compile(true);
  execFileSync(
    process.execPath,
    ["tests/native-access.mjs", "--fixture", desktop],
    {
      env: {
        ...env,
        FACTOR_TEST_LIVE: args[0] === "--gemini-full" ? "full" : "short",
      },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  process.exit(0);
}
const builtin = compile(false);
execFileSync(builtin, ["--check-mcp"], {
  env,
  windowsHide: true,
  timeout: 30000,
});
const desktop = compile(true);
execFileSync(
  process.execPath,
  ["tests/native-access.mjs", "--fixture", desktop, ...args],
  {
    env: {
      ...env,
      ...(process.env.FACTOR_TEST_REPORT_DIST && !args.length
        ? {
            FACTOR_TEST_REPORT_DIST: process.env.FACTOR_TEST_REPORT_DIST,
            FACTOR_TEST_PGLITE: process.env.FACTOR_TEST_PGLITE || "",
            FACTOR_TEST_REPORT_ROOT: process.env.FACTOR_TEST_REPORT_ROOT,
            FACTOR_TEST_REPORT_PYTHON: process.env.FACTOR_TEST_REPORT_PYTHON,
          }
        : {}),
      FACTOR_TEST_SKILLS: process.env.FACTOR_TEST_SKILLS === "1" ? "1" : "",
      FACTOR_TEST_TLS: dirname(ca),
      FACTOR_TEST_UNIFIED_BACKEND: !args.length
        ? process.env.FACTOR_TEST_UNIFIED_BACKEND || ""
        : "",
      FACTOR_TEST_BUILTIN_EXE: builtin,
      FACTOR_TEST_PYTHON: process.env.FACTOR_TEST_PYTHON || "python",
    },
    stdio: "inherit",
    windowsHide: true,
  },
);

// Compile the production sources unchanged with a disposable app identifier,
// test-only Ed25519 public key, and two intercepted .invalid origins.
// Never touch the verification policy or the signing key of a real deployment.
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { resolve, dirname, basename } from "node:path";
import assert from "node:assert/strict";
import { policy } from "../scripts/mcp-admin.mjs";
import { config } from "../scripts/profile.mjs";
import { buildEnvironment } from "../scripts/report.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, canonical(value[k])]),
  );
}

export function prepareSigned() {
  const original = JSON.parse(readFileSync("dist/profile.json", "utf8"));
  assert(
    original.track === "seohan" &&
      original.verification &&
      existsSync("dist/index.html"),
    "First run npm run build -- --verify or npm run desktop:verify",
  );
  const id =
    "kr.io.factor.workspace.fixture." + randomUUID().replaceAll("-", "");
  const roaming = resolve(process.env.APPDATA, id),
    local = resolve(process.env.LOCALAPPDATA, id);
  assert(!existsSync(roaming) && !existsSync(local));
  const workspace = mkdtempSync(resolve(".cache", "signed-test-"));
  const exe = resolve(workspace, "SignedFixture.exe");
  const policyPath = resolve(roaming, "mcp-policy.json");
  // Remove only these fresh, unique fixture directories, after the child exits.
  function close() {
    const folder = resolve(".cache");
    assert.equal(dirname(workspace), folder);
    assert(/^signed-test-[A-Za-z0-9]+$/.test(basename(workspace)));
    assert(/^kr\.io\.factor\.workspace\.fixture\.[0-9a-f]{32}$/.test(id));
    for (const [base, dir] of [
      [process.env.APPDATA, roaming],
      [process.env.LOCALAPPDATA, local],
    ]) {
      assert.equal(dirname(dir), resolve(base));
      assert.equal(basename(dir), id);
      rmSync(dir, {
        force: true,
        recursive: true,
        maxRetries: 12,
        retryDelay: 125,
      });
    }
    rmSync(workspace, {
      force: true,
      recursive: true,
      maxRetries: 12,
      retryDelay: 125,
    });
  }
  try {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const p = {
      ...original,
      identifier: id,
      product: "FACTOR Signed Fixture",
      verification: false,
      api: "https://report.invalid",
      chat: "https://chat.invalid/chat-api",
      storage: null,
      anomaly: null,
      policyKey: publicKey
        .export({ format: "der", type: "spki" })
        .subarray(-32)
        .toString("hex"),
      approved: [],
    };
    cpSync("dist", resolve(workspace, "dist"), { recursive: true });
    writeFileSync(resolve(workspace, "dist/profile.json"), JSON.stringify(p));
    const tauri = resolve(workspace, "src-tauri");
    mkdirSync(tauri);
    for (const name of [
      "src",
      "build.rs",
      "Cargo.lock",
      "Cargo.toml",
      "tauri.conf.json",
      "icons",
      "capabilities",
      "permissions",
    ]) {
      cpSync(resolve("src-tauri", name), resolve(tauri, name), {
        recursive: true,
      });
    }
    const target = resolve(process.env.CARGO_TARGET_DIR || "src-tauri/target");
    execFileSync(
      "cargo",
      [
        "build",
        "--features",
        "custom-protocol",
        "--locked",
        "--offline",
        "--quiet",
      ],
      {
        cwd: tauri,
        stdio: "inherit",
        windowsHide: true,
        env: {
          ...buildEnvironment().env,
          CARGO_TARGET_DIR: target,
          TAURI_CONFIG: JSON.stringify(config(p)),
        },
      },
    );
    cpSync(resolve(target, "debug/factor-workspace.exe"), exe);
    const input =
      JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }) + "\n";
    const tools = JSON.parse(
      execFileSync(exe, ["--production-mcp"], {
        input,
        encoding: "utf8",
        windowsHide: true,
        timeout: 8000,
      }),
    ).result.tools;
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "production_rate");
    const schemaHash = digest(JSON.stringify(canonical(tools[0].inputSchema)));
    const entry = {
      name: "서명 검증 계산기",
      server: {
        type: "stdio",
        command: exe,
        args: ["--production-mcp"],
        sha256: digest(readFileSync(exe)),
      },
      readOnlyTools: ["production_rate"],
    };
    mkdirSync(roaming);
    function setPolicy(allow, expires = Math.floor(Date.now() / 1000) + 600) {
      writeFileSync(
        policyPath,
        policy(allow ? [entry] : [], privateKey, expires),
      );
    }
    setPolicy(true);
    const event = (callId, overrides = {}) => ({
      type: "desktop_tool_call",
      payload: {
        version: 1,
        callId,
        server: entry.name,
        tool: "production_rate",
        arguments: { target: 100, actual: 63 },
        schemaHash,
        ...overrides,
      },
    });
    return { exe, setPolicy, event, close };
  } catch (error) {
    close();
    throw error;
  }
}

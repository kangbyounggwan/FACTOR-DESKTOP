// Keep this script and the private key on the administrator's PC.
import { generateKeyPairSync, createPublicKey, sign } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function verificationKey(directory, { initialize = false } = {}) {
  const file = resolve(directory, "verify-admin.pem");
  if (!existsSync(file)) {
    if (!initialize)
      throw Error(
        "Verification key is missing. Restore the existing key or intentionally initialize a new verification environment.",
      );
    mkdirSync(directory, { recursive: true });
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }), {
      flag: "wx",
      mode: 0o600,
    });
  }
  const pub = createPublicKey(readFileSync(file));
  if (pub.asymmetricKeyType !== "ed25519")
    throw Error("Expected an Ed25519 verification key");
  return pub
    .export({ type: "spki", format: "der" })
    .subarray(-32)
    .toString("hex");
}

const bytes = (s) => Buffer.byteLength(s, "utf8");
// Keep in step with policy.rs: DISPLAY_LIMIT, hidden() and unclear().
const DISPLAY_LIMIT = 2000;
const hidden = /[\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u;
const unclear = (s) => /[\x00-\x1f\x7f-\x9f]/u.test(s) || hidden.test(s);
// Rust rejects the escape JSON.stringify writes for a lone surrogate and would drop the whole policy.
const text = (v) => typeof v === "string" && v.isWellFormed();
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const only = (v, keys) =>
  object(v) && Object.keys(v).every((k) => keys.includes(k));
export function validateEntries(entries) {
  if (!Array.isArray(entries) || entries.length > 128)
    throw Error("Expected at most 128 servers");
  const names = new Set();
  let hasSeohan = false;
  for (const entry of entries) {
    if (
      !only(entry, [
        "name",
        "server",
        "readOnlyTools",
        "claudeTools",
        "seohanOAuth",
        "reportLogin",
      ])
    )
      throw Error("Unknown entry field");
    const { name, server, readOnlyTools = [] } = entry;
    if (
      !text(name) ||
      !name.trim() ||
      bytes(name) > 192 ||
      unclear(name) ||
      names.has(name)
    )
      throw Error("Invalid or duplicate server name");
    names.add(name);
    if (
      !Array.isArray(readOnlyTools) ||
      readOnlyTools.length > 128 ||
      new Set(readOnlyTools).size !== readOnlyTools.length ||
      readOnlyTools.some(
        (t) => typeof t !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(t),
      )
    )
      throw Error("Invalid readOnlyTools");
    if (readOnlyTools.includes("ask_factory") && (
      readOnlyTools.length!==1 || server?.type!=="http" || entry.seohanOAuth!==undefined ||
      entries.some(other=>other!==entry && other?.server?.url===server.url)
    )) throw Error("Company chat requires a dedicated HTTPS ask_factory entry");
    if (entry.reportLogin !== undefined) {
      const login = entry.reportLogin;
      if (
        !only(login, ["clientId", "port"]) ||
        !text(login.clientId) ||
        !/^[A-Za-z0-9_.-]{1,128}$/.test(login.clientId) ||
        !Number.isInteger(login.port) ||
        login.port < 1024 ||
        login.port > 65535 ||
        readOnlyTools[0] !== "ask_factory" ||
        !text(server?.url) ||
        new URL(server.url).href !== server.url ||
        !/^(?:\/[A-Za-z0-9_-]+)*\/mcp$/.test(new URL(server.url).pathname)
      )
        throw Error("Expected the registered Report client and a dedicated /mcp endpoint");
    }
    // Keep in step with policy.rs: CLAUDE_TOOLS and claude_tool_name(). Reads
    // the user's own Claude may call, on a company's dedicated connection only.
    if (entry.claudeTools !== undefined) {
      const tools = entry.claudeTools;
      if (
        !Array.isArray(tools) ||
        tools.length > 8 ||
        new Set(tools).size !== tools.length ||
        tools.some(
          (t) =>
            typeof t !== "string" ||
            !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(t) ||
            t === "ask_factory",
        ) ||
        (tools.length &&
          (readOnlyTools.length !== 1 || readOnlyTools[0] !== "ask_factory"))
      )
        throw Error("Claude tools need names on a dedicated ask_factory entry");
    }
    if (entry.seohanOAuth !== undefined) {
      const auth = entry.seohanOAuth;
      if (
        hasSeohan ||
        server?.type !== "http" ||
        entries.some(
          (other) => other !== entry && other?.server?.url === server.url,
        ) ||
        !text(server.url) ||
        server.url !== new URL(server.url).origin + "/api/chat/seohan-mcp" ||
        !readOnlyTools.length ||
        !readOnlyTools.every((t) =>
          ["seohan_catalog", "seohan_query", "seohan_detail"].includes(t),
        ) ||
        !only(auth, ["issuer", "clientId", "port"]) ||
        !text(auth.issuer) ||
        !auth.issuer.startsWith("https://") ||
        auth.issuer !== new URL(auth.issuer).origin ||
        auth.issuer.length > 256 ||
        !text(auth.clientId) ||
        !/^[A-Za-z0-9_.-]{1,128}$/.test(auth.clientId) ||
        !Number.isInteger(auth.port) ||
        auth.port < 1024 ||
        auth.port > 65535
      )
        throw Error("Invalid or duplicate Seohan OAuth configuration");
      hasSeohan = true;
    }
    if (server?.type === "http") {
      if (!only(server, ["type", "url"]) || !text(server.url))
        throw Error("Unknown HTTP field");
      const u = new URL(server.url);
      if (
        bytes(server.url) > 2048 ||
        !server.url.startsWith("https://") ||
        u.protocol !== "https:" ||
        !u.hostname ||
        u.username ||
        u.password ||
        server.url.includes("?") ||
        server.url.includes("#") ||
        /[\\@\s]/u.test(server.url) ||
        unclear(server.url)
      )
        throw Error("HTTPS URL without credentials required");
    } else if (server?.type === "stdio") {
      const args = server.args ?? [];
      if (
        !only(server, ["type", "command", "args", "sha256"]) ||
        !text(server.command) ||
        !/^[a-z]:[\\/].*\.exe$/i.test(server.command) ||
        bytes(server.command) > 2048 ||
        unclear(server.command) ||
        typeof server.sha256 !== "string" ||
        !/^[0-9a-f]{64}$/i.test(server.sha256) ||
        !Array.isArray(args) ||
        args.length > 48 ||
        args.some((v) => !text(v) || bytes(v) > 1024 || unclear(v)) ||
        server.args === null
      )
        throw Error(
          "Expected executable path, at most 48 visible args and hexadecimal SHA-256",
        );
      // Claude Code or Codex as a server would let FACTOR chat drive a
      // signed-in vendor program. policy.rs refuses the same entries.
      const file = (s) => s.split(/[\\/]/).pop().toLowerCase();
      const named = ["claude.exe", "claude.cmd", "claude.ps1", "codex.exe", "codex.cmd", "codex.ps1", "codex.js"];
      const shell = ["cmd.exe", "cmd", "powershell.exe", "powershell", "pwsh.exe", "pwsh", "node.exe", "node"];
      // The npm packages, whatever file inside them is started, and their
      // bare names as npx or npm exec take them, with a version or without.
      const pkg = (s) => {
        const p = s.toLowerCase().replaceAll("\\", "/");
        const bare = (name) => p.startsWith(name) && (p.length === name.length || p[name.length] === "@");
        return (
          p.includes("/@anthropic-ai/claude-code/") ||
          p.includes("/@openai/codex/") ||
          bare("@anthropic-ai/claude-code") ||
          bare("@openai/codex")
        );
      };
      // A shell takes a whole command line in one argument: each of its
      // words counts, its quotes aside.
      const words = args
        .flatMap((a) => a.split(/[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u))
        .filter(Boolean)
        .map((w) => w.replace(/^["'`]+|["'`]+$/g, ""));
      const wrapped = shell.includes(file(server.command)) || words.some((w) => shell.includes(file(w)));
      if (
        named.includes(file(server.command)) ||
        pkg(server.command) ||
        words.some((w) => named.includes(file(w)) || pkg(w)) ||
        (wrapped && words.some((w) => ["claude", "codex"].includes(file(w))))
      )
        throw Error("Claude Code and Codex cannot be signed as MCP servers");
      // String lengths are UTF-16 units, as counted by the native confirmation.
      if (server.command.length + JSON.stringify(args).length > DISPLAY_LIMIT)
        throw Error(
          `Program path and arguments exceed the ${DISPLAY_LIMIT} characters the approval window can show`,
        );
    } else throw Error("Unsupported server type");
  }
}
export function policy(entries, privateKey, expires, track="seohan") {
  validateEntries(entries);
  if (track !== "cloud" && entries.some((e) => e.reportLogin))
    throw Error("Report employee login requires a --company policy");
  if (track !== "seohan" && (track !== "cloud" || !entries.every(
    (e) => e.seohanOAuth || e.readOnlyTools?.includes("ask_factory"),
  )))
    throw Error("Cloud policies may only register dedicated company data connectors");
  if (!Number.isSafeInteger(expires) || expires < 0)
    throw Error("Expected nonnegative safe integer expiry");
  const payload = JSON.stringify({
    track,
    expires,
    approved: entries,
  });
  const envelope = JSON.stringify({
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString("hex"),
  });
  if (bytes(envelope) > 262144) throw Error("Signed policy exceeds 256 KiB");
  return envelope;
}

// Runs from any working directory. The key stays outside the repository; pass its path
// as the fourth argument or FACTOR_MCP_SIGNING_KEY to sign with a key other than the verification key.
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const company=process.argv[2]==="--company";
  const [source, output, days = "7", keyFile] = process.argv.slice(company?3:2);
  if (source === "--init-verify" && process.argv.length === 3) {
    const directory = resolve(process.env.LOCALAPPDATA, "FactorDev", "signing");
    console.log(
      "Verification public key",
      verificationKey(directory, { initialize: true }),
    );
    process.exit(0);
  }
  if (!source || !output || process.argv.length > (company ? 7 : 6) || !/^[1-9]\d?$/.test(days) || Number(days) > 90) {
    console.error(
      "node scripts/mcp-admin.mjs approved.json mcp-policy.json [1..90 days] [private-key.pem]\nnode scripts/mcp-admin.mjs --company approved.json mcp-policy.json [1..90 days] [private-key.pem]",
    );
    process.exit(2);
  }
  const key = readFileSync(
    keyFile ||
      process.env.FACTOR_MCP_SIGNING_KEY ||
      resolve(
        process.env.LOCALAPPDATA,
        "FactorDev",
        "signing",
        "verify-admin.pem",
      ),
  );
  const expires = Math.floor(Date.now() / 1000) + Number(days) * 86400;
  writeFileSync(
    output,
    policy(
      JSON.parse(readFileSync(source, "utf8").replace(/^\uFEFF/, "")),
      key,
      expires,
      company?"cloud":"seohan",
    ),
  );
  console.log(
    `Signed ${resolve(output)} · expires ${new Date(expires * 1000).toISOString()}`,
  );
}

// Only public Supabase client settings may cross the Tauri build boundary.
// Never pass the full environment file or an OAuth client secret to Vite/Cargo.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { X509Certificate } from "node:crypto";

export function publicAuth(input) {
  if (
    input.FACTOR_AUTH_ENV &&
    (input.FACTOR_AUTH_URL || input.FACTOR_AUTH_PUBLISHABLE_KEY)
  )
    throw Error("Use one FACTOR Auth configuration source");
  const file = input.FACTOR_AUTH_ENV
    ? parseEnv(
        readFileSync(input.FACTOR_AUTH_ENV, "utf8").replace(/^\uFEFF/, ""),
      )
    : {};
  const url = (input.FACTOR_AUTH_URL ?? file.VITE_SUPABASE_URL ?? "")
    .trim()
    .replace(/\/$/, "");
  const key = (
    input.FACTOR_AUTH_PUBLISHABLE_KEY ??
    file.VITE_SUPABASE_PUBLISHABLE_KEY ??
    file.VITE_SUPABASE_ANON_KEY ??
    ""
  ).trim();
  const project = /^https:\/\/([0-9a-z]{20})\.supabase\.co$/.exec(url)?.[1];
  if (!project)
    throw Error(
      "Set FACTOR_AUTH_URL and FACTOR_AUTH_PUBLISHABLE_KEY or FACTOR_AUTH_ENV to the approved Supabase public client configuration",
    );
  let accepted = /^sb_publishable_[\w-]{16,128}$/.test(key);
  if (!accepted && key.length < 2048 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) {
    try {
      const payload = JSON.parse(
        Buffer.from(key.split(".")[1], "base64url").toString("utf8"),
      );
      accepted =
        payload.role === "anon" &&
        payload.ref === project &&
        payload.iss === "supabase";
    } catch {
      /* don't include a key in errors */
    }
  }
  if (!accepted)
    throw Error("Only a matching public anon or publishable key is allowed");
  // Custom providers may not be advertised by GoTrue /settings. An admin
  // explicitly opts into their registered identifiers at compile time.
  const custom = (input.FACTOR_AUTH_CUSTOM_PROVIDERS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (
    custom.length > 30 ||
    new Set(custom).size !== custom.length ||
    custom.some((id) => !/^custom:[a-z0-9][a-z0-9_-]{1,49}$/.test(id))
  )
    throw Error("Invalid FACTOR_AUTH_CUSTOM_PROVIDERS");
  return {
    FACTOR_PUBLIC_AUTH_URL: url,
    FACTOR_PUBLIC_AUTH_KEY: key,
    FACTOR_PUBLIC_AUTH_CUSTOM: custom.join(","),
  };
}

// Only a separate development executable may replace the fixed production
// chat route. Its only trust root is a temporary CA for 127.0.0.1:41793.
export function localChatCA(file) {
  if (!file)
    throw Error("Set FACTOR_CHAT_LOCAL_CA to the development server's ca.der");
  const der = readFileSync(file);
  if (der.length > 4096) throw Error("Invalid local chat certificate");
  const root = new X509Certificate(der);
  if (
    !der.equals(root.raw) ||
    !root.ca ||
    root.subject !== "CN=FACTOR temporary local test root" ||
    !root.verify(root.publicKey) ||
    Date.parse(root.validTo) <= Date.now() ||
    Date.parse(root.validFrom) > Date.now()
  )
    throw Error("Expected the current public ca.der from common_local.py");
  return der.toString("base64");
}

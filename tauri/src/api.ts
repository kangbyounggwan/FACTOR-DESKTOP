import { invoke } from "@tauri-apps/api/core";
export type Server =
  | { type: "builtin" }
  | { type: "http"; url: string }
  | { type: "stdio"; command: string; args: string[]; sha256: string };
export type SeohanOAuth = { issuer: string; clientId: string; port: number };
export type Entry = {
  name: string;
  server: Server;
  readOnlyTools?: string[];
  // Reads of this company connection that the user's own Claude may call.
  claudeTools?: string[];
  seohanOAuth?: SeohanOAuth;
  reportLogin?: { clientId: string; port: number };
};
export type Profile = {
  track: "seohan" | "cloud";
  name: string;
  product: string;
  identifier: string;
  api: string | null;
  chat: string | null;
  storage: string | null;
  verification: boolean;
  managedCompanies?: boolean;
  site?: boolean;
  approved: Entry[];
  policyKey: string | null;
  policyStatus?: string;
  policyExpiresAt?: number | null;
  agentLink?: { claude: boolean; codex: boolean };
};
export type Endpoints = { api: string; chat: string; storage: string | null };
export type DiagnosticKey = "methods" | "login" | "report" | "ticket" | "chat";
export type Finding =
  | "ok"
  | "modelMissing"
  | "ticketMissing"
  | "serviceUnavailable"
  | "timeout"
  | "network"
  | "http"
  | "redirect"
  | "origin"
  | "wildcard"
  | "method"
  | "headers"
  | "transfer"
  | "size"
  | "format"
  | "groupware"
  | "disabled";
export type Check = {
  ok: boolean;
  code: Finding;
  status: number | null;
  elapsedMs: number;
  preflight: boolean;
};
export type Diagnostics = Record<DiagnosticKey, Check> & { site?: boolean };
export const configure = (endpoints: Endpoints | null) =>
  invoke<Profile>("configure", { endpoints });
export const diagnose = () => invoke<Diagnostics>("diagnose");
export const checkSeohanGateway = (server: Server, login: SeohanOAuth) =>
  invoke<void>("seohan_gateway", { server, login });
export type Tool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: unknown;
};
export type Reply = {
  tools?: Tool[];
  content?: { type?: string; text?: string; [key: string]: unknown }[];
  isError?: boolean;
  structuredContent?: unknown;
};
export const local: Entry = {
  name: "생산 계산기",
  server: { type: "builtin" },
};
export const load = (discoverFor?: number) =>
  invoke<Profile>("workspace", discoverFor == null ? {} : { discoverFor });
export type Viewport = {
  left: number;
  top: number;
  width: number;
  height: number;
};
export type ReportLink = { id: string; generation: number };
export const launch = (route: string, area: Viewport, document?: ReportLink) =>
  invoke<void>("open_report", {
    route,
    area,
    ...(document ? { document } : {}),
  });
export const fitReport = (area: Viewport | null) =>
  invoke<void>("report_bounds", { area });
export function request(
  server: Server,
  call?: { name: string; arguments: Record<string, unknown> },
  token?: string,
  requestId?: string,
) {
  // Every request is tracked natively so it can be cancelled and counted.
  return invoke<Reply>("mcp_request", {
    server,
    call: call ?? null,
    token: token || null,
    requestId: requestId || crypto.randomUUID(),
  });
}
export function destination(s: Server) {
  return s.type === "builtin"
    ? "이 PC에서만 실행"
    : s.type === "http"
      ? s.url
      : `${s.command} · 프로그램 인수 ${s.args.length ? JSON.stringify(s.args) : "없음"}`;
}

export const cancelRequest = (requestId: string) =>
  invoke<boolean>("cancel_mcp", { requestId });

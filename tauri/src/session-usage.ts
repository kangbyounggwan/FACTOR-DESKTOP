// The shell owns one counter set. No persistence, identifiers or turn payloads.
import type { ChatTiming } from "./chat-timing";

export const usageLabels = {
  factor: "FACTOR 일반 대화",
  report: "리포트 업무 대화",
  field: "서한 현장 조회",
  mcp: "연결한 MCP 도구",
  account: "플러그인 계정 조회",
  builtin: "내장 계산기",
  schedule: "오늘 할 일 추가",
  claude: "Claude 직접 요청",
} as const;
export type UsageKind = keyof typeof usageLabels;
export type CountUse = (kind: UsageKind, timing?: ChatTiming) => void;
export function emptyUsage() {
  return {
    counts: {
      factor: 0,
      report: 0,
      field: 0,
      mcp: 0,
      account: 0,
      builtin: 0,
      schedule: 0,
      claude: 0,
    },
    first: { n: 0, total: 0 },
    complete: { n: 0, total: 0 },
  };
}
export type SessionUsage = ReturnType<typeof emptyUsage>;
export function recordUse(
  usage: SessionUsage,
  kind: UsageKind,
  time?: ChatTiming,
) {
  usage.counts[kind]++;
  if (kind !== "report" || !time) return;
  for (const [key, value] of [
    ["first", time.text],
    ["complete", time.end],
  ] as const) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      usage[key].n++;
      usage[key].total += value;
    }
  }
}
export const averageMs = ({ n, total }: SessionUsage["first"]) =>
  n ? Math.round(total / n) : undefined;

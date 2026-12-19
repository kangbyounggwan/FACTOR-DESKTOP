import type { Turn } from "./harness-contract";

// Relative times are read in the workspace, using one monotonic clock. They
// include the bridge transit and cannot be mistaken for database query spans.
export const phases = {
  prepare: "질문 전송 준비 중",
  request: "서버 응답 대기",
  headers: "채팅 서버 연결됨",
  bytes: "응답 수신 시작",
  retry: "같은 질문의 답변 복구 중",
  interpret: "질문 분석",
  lookup: "자료 조회",
  results: "조회 결과 확인",
  card: "자료 카드 수신",
  compose: "답변 정리",
  text: "답변 수신 중",
} as const;
export type Stage = keyof typeof phases;
export interface ChatTiming {
  start: number;
  stage: Stage;
  detail?: string;
  attempts: number;
  recoveries?: number;
  repaired?: boolean;
  sent?: number;
  opening?: number;
  connected?: number;
  bytes?: number;
  event?: number;
  text?: number;
  previousText?: number;
  end?: number;
  signals?: Partial<
    Record<"interpret" | "lookup" | "results" | "compose" | "card", number>
  >;
}
export function liveServerReply(t: Turn) {
  return (
    (t.source === "server" ||
      t.source === "factor" ||
      t.source === "account") &&
    t.phase === "streaming" &&
    !!t.timing
  );
}

// Only project the readable text. Keep the original stream intact so card
// placement, receipts and final verification use the server's exact response.
export function streamingProse(raw: string) {
  return raw
    .replace(/\[\[\s*카드\s*\d+\s*\]\]/g, "")
    .replace(/\[(?:\[\s*(?:카(?:드\s*(?:\d+\s*\]?)?)?)?)?$/u, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function waitingForAnswer(t: Turn) {
  return liveServerReply(t) && t.timing?.text === undefined;
}

// A tool call or a replay can retract all text. Do not report the arrival
// time of that provisional text as the start of the replacement answer.
export function retractText(t: ChatTiming) {
  if (t.text !== undefined) t.previousText ??= t.text;
  t.text = undefined;
  t.stage = "prepare";
  t.detail = t.previousText === undefined ? undefined : "답변 다시 확인 중";
}

export const started = (): ChatTiming => ({
  start: performance.now(),
  stage: "prepare",
  attempts: 0,
});
export const elapsed = (timing: ChatTiming) =>
  Math.max(0, Math.round(performance.now() - timing.start));
export const duration = (ms: number) =>
  ms < 1000
    ? ms + "ms"
    : (ms / 1000).toLocaleString("ko-KR", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 2,
      }) + "초";
const priority: Record<Stage, number> = {
  prepare: 0,
  request: 1,
  retry: 1,
  headers: 2,
  bytes: 3,
  interpret: 4,
  lookup: 5,
  results: 6,
  card: 7,
  compose: 8,
  text: 9,
};

export function mark(t: ChatTiming, raw: string) {
  if (t.end !== undefined || !Object.hasOwn(phases, raw)) return;
  const stage = raw as Stage;
  const at = elapsed(t);
  if (stage === "request") {
    t.sent ??= at;
    t.attempts++;
  } else if (stage === "retry") t.recoveries = (t.recoveries ?? 0) + 1;
  else if (stage === "headers") t.connected ??= at;
  else if (stage === "bytes") t.bytes ??= at;
  else if (stage !== "prepare") t.event ??= at;
  if (
    stage === "interpret" ||
    stage === "lookup" ||
    stage === "results" ||
    stage === "compose" ||
    stage === "card"
  ) {
    t.signals ??= {};
    t.signals[stage] ??= at;
  }
  if (stage === "text") t.text ??= at;
  if (t.stage === stage || priority[stage] < priority[t.stage]) return;
  t.stage = stage;
  t.detail = undefined;
  return phases[stage];
}

export function measurements(t: ChatTiming) {
  const entries: [string, number | undefined][] = [
    ["조회 안내 표시", t.opening],
    ["요청 전송", t.sent],
    ["서버 연결", t.connected],
    ["첫 바이트", t.bytes],
    ["첫 처리 신호", t.event],
    ["교체 전 첫 본문", t.previousText],
    ["첫 답변", t.text],
    ["응답 종료", t.end],
  ];
  for (const stage of [
    "interpret",
    "lookup",
    "results",
    "card",
    "compose",
  ] as const) {
    entries.push([phases[stage], t.signals?.[stage]]);
  }
  const rows = entries
    .flatMap(([label, time]) => (time === undefined ? [] : [{ label, time }]))
    .sort((a, b) => a.time - b.time)
    .map(({ label, time }) => ({ label, value: duration(time) }));
  if (t.attempts > 1)
    rows.push({ label: "전송 시도", value: t.attempts + "회" });
  if (t.recoveries)
    rows.push({ label: "답변 재조회", value: t.recoveries + "회" });
  if (t.repaired) rows.push({ label: "전달 확인", value: "원본 복구" });
  return rows;
}

// A fixed vocabulary and numeric observations only. Never copy arbitrary
// server labels, questions, answers, addresses or conversation identifiers.
export function timingSummary(t: ChatTiming) {
  return [
    "응답 시간 (전송 준비부터 누적)",
    ...measurements(t).map((row) => row.label + " " + row.value),
  ].join("\n");
}

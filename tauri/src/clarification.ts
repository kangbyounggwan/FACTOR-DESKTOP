import type { Turn } from "./harness-contract";
import { choiceText } from "./legacy-schema.mjs";

export type Choice = { label: string; hint: string };
export interface Clarification {
  kind: "choice" | "confirm" | "detail";
  prompt: string;
  options: Choice[];
}
export interface Clarifying {
  spec: Clarification;
  status: "waiting" | "answered" | "skipped";
}

function fields(
  value: unknown,
  keys: string,
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join() === keys
  );
}
function safe(value: unknown, max: number): value is string {
  return (
    choiceText(value, max) &&
    !/passcode|비밀키|개인키|주민\s*등록\s*번호|카드\s*번호|신용카드\s*정보/iu.test(
      value,
    )
  );
}
// The visible label IS the reply. There is no second value, URL or command
// hidden behind a button. Confirmation only concerns the proposed direction.
export function readQuestion(raw: unknown): Clarification | undefined {
  if (!fields(raw, "kind,options,prompt")) return;
  const { kind, prompt, options } = raw;
  if (!safe(prompt, 200) || !Array.isArray(options)) return;
  if (kind === "detail") {
    if (!options.length) return { kind, prompt, options: [] };
    return;
  }
  if (kind !== "choice" && kind !== "confirm") return;
  if (options.length < 2 || options.length > (kind === "confirm" ? 2 : 4))
    return;
  const seen = new Set<string>();
  const clean: Choice[] = [];
  for (const item of options) {
    if (
      !fields(item, "hint,label") ||
      !safe(item.label, 56) ||
      (item.hint !== "" && !safe(item.hint, 110))
    )
      return;
    const key = item.label
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/gu, " ");
    if (seen.has(key)) return;
    seen.add(key);
    clean.push({ label: item.label, hint: item.hint });
  }
  return { kind, prompt, options: clean };
}

export function asReply(spec: Clarification, text: string) {
  const list = spec.options;
  const match = /^([1-4])(?:번)?[.)]?$/u.exec(text);
  return (match && list[Number(match[1]) - 1]?.label) || text;
}

export function pendingQuestion(turns: Turn[], scope?: string) {
  const last = turns.at(-1);
  if (!last) return;
  const candidate =
    last.clarifiedBy && (last.phase === "failed" || last.phase === "cancelled")
      ? turns.find((t) => t.id === last.clarifiedBy)
      : last;
  if (
    candidate?.phase === "done" &&
    (!candidate.workScope || candidate.workScope === scope) &&
    candidate.clarification &&
    !candidate.enterprise &&
    !candidate.seohan &&
    candidate.source === "factor" &&
    candidate.clarification.status !== "answered"
  )
    return candidate;
}

export function promptContext(spec: Clarification, answer: string) {
  const intro = answer.includes(spec.prompt)
    ? answer
    : [answer.trim(), spec.prompt].filter(Boolean).join("\n");
  return [
    intro,
    ...spec.options.map(
      (o, i) => i + 1 + ". " + o.label + (o.hint ? " — " + o.hint : ""),
    ),
  ].join("\n");
}

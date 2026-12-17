// What a run looks for beside its recorded steps, and how the words of a
// message in the conversation of an automation become a request to it: run
// it, stop it, answer its question, or look again by other days and other
// entries of the lists its pages offered. Pure: no DOM, and no clock but
// the one handed in. The native side checks every condition again
// (skill_run.rs `Condition`) and puts it only into the search bar of a
// page, right before its search is pressed.
import { z } from "zod";
import { dayOf, validDate } from "../today";
import { dayRules, privateValue, savedConditionSchema, shift } from "./model";

// ── Conditions ──
const name = z
  .string()
  .max(40)
  .refine((s) => !!s.trim() && !/[\r\n\t]/u.test(s) && !privateValue(s));
const value = z
  .string()
  .max(80)
  .refine((s) => !!s.trim() && !/[\r\n\t]/u.test(s) && !privateValue(s));
const day = z.string().refine(validDate);
/** As a run carries it: the days, which go into every date field of a
 * search bar, or the entry of one field by its name. */
export const conditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("days"), from: day, to: day }),
  z.strictObject({ kind: z.literal("field"), name, value }),
]);
export type Condition = z.infer<typeof conditionSchema>;
export { dayRules };
export type DayRule = (typeof dayRules)[number];
export const dayNames: Record<DayRule, string> = {
  today: "오늘",
  yesterday: "어제",
  "this-week": "이번 주",
  "last-week": "지난주",
  "this-month": "이번 달",
  "last-month": "지난달",
};
/** As an automation keeps it for each of its runs: days by their rule. */
export const savedSchema = savedConditionSchema;
export type Saved = z.infer<typeof savedSchema>;
export const conditionsMost = 6;
/** A condition as a run's record tells it, with whether a page took it. */
export type Kept = Condition & { met: boolean };

const monday = (d: string) => {
  const at = new Date(d + "T00:00:00");
  return shift(d, -((at.getDay() + 6) % 7));
};
const monthStart = (d: string) => d.slice(0, 8) + "01";
const monthEnd = (d: string) =>
  shift(shift(monthStart(d), 32).slice(0, 8) + "01", -1);
/** The days of a rule, on the day `now` falls on. A span that has not
 * ended stops at today. */
export function daysOf(rule: DayRule, now: Date) {
  const today = dayOf(now);
  switch (rule) {
    case "today":
      return { from: today, to: today };
    case "yesterday":
      return { from: shift(today, -1), to: shift(today, -1) };
    case "this-week":
      return { from: monday(today), to: today };
    case "last-week": {
      const from = shift(monday(today), -7);
      return { from, to: shift(from, 6) };
    }
    case "this-month":
      return { from: monthStart(today), to: today };
    case "last-month": {
      const last = shift(monthStart(today), -1);
      return { from: monthStart(last), to: last };
    }
  }
}
/** The rule that gives these days on the day a run started, if any: what an
 * automation keeps when the user pins the conditions of a run. */
export function ruleOf(from: string, to: string, started: Date) {
  return dayRules.find((rule) => {
    const days = daysOf(rule, started);
    return days.from === from && days.to === to;
  });
}
/** The conditions of a run that starts now. */
export function resolve(saved: readonly Saved[], now: Date): Condition[] {
  return saved.map((c) =>
    c.kind === "days" ? { kind: "days", ...daysOf(c.rule, now) } : { ...c },
  );
}
/** The days as a person reads them. */
export function daysText(from: string, to: string) {
  if (from === to) return from;
  if (from === monthStart(from) && to === monthEnd(from))
    return from.slice(0, 7);
  return from + " ~ " + to;
}
export function conditionText(c: Condition | Saved) {
  if (c.kind === "field") return c.name + " " + c.value;
  return "기간 " + ("rule" in c ? dayNames[c.rule] : daysText(c.from, c.to));
}
/** A run's conditions in a line; one no page took is marked. */
export function keptText(kept: readonly Kept[]) {
  return kept
    .map((c) => conditionText(c) + (c.met ? "" : " (화면에 없음)"))
    .join(" · ");
}
/** The same request: what a run looked for and what a message asks for. */
export function sameConditions(
  a: readonly Condition[],
  b: readonly Condition[],
) {
  const key = (c: Condition) =>
    c.kind === "days"
      ? "days " + c.from + " " + c.to
      : "field " + flat(c.name) + " " + flat(c.value);
  const one = a.map(key).sort().join("\n");
  return one === b.map(key).sort().join("\n");
}

// ── The fields a page offered ──
/** A field of a page's search bar, as the native side read it. */
export const fieldSchema = z.object({
  name: z.string(),
  kind: z.enum(["days", "list", "text"]),
  value: z.string().optional(),
  options: z.array(z.string()).optional(),
});
export type Field = z.infer<typeof fieldSchema>;
/** The fields of several pages, one per name: the first that came. */
export function fieldsOf(pages: readonly { fields?: Field[] }[]) {
  const all = new Map<string, Field>();
  for (const page of pages)
    for (const field of page.fields ?? [])
      if (!all.has(flat(field.name))) all.set(flat(field.name), field);
  return [...all.values()];
}

// ── Reading a message ──
const flat = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const two = (n: number) => String(n).padStart(2, "0");
// An entry of a list that stands for all of them, or for none yet.
const any = /^(?:전체|모두|선택|all|--?|=+|\*)$/iu;
/** The days a message names, if it names any: 오늘 · 금일 · 어제 · 전일 ·
 * 그저께 · 이번 주 · 지난주 · 이번 달 · 지난달 · 12월 · 12월 17일 · 12/17 ·
 * 2026-12-17, and two dates with 부터 · 까지 · ~ between them. */
export function daysIn(text: string, now: Date) {
  const q = text.normalize("NFKC");
  const today = dayOf(now);
  const date = (y: string | undefined, m: string, d: string) => {
    const year = y ?? today.slice(0, 4);
    const at = year + "-" + two(+m) + "-" + two(+d);
    return validDate(at) ? at : undefined;
  };
  const one =
    /(?:(20\d\d)\s*[-./년]\s*)?(\d{1,2})\s*(?:[-./]|월\s*)(\d{1,2})\s*일?/gu;
  const found = [...q.matchAll(one)]
    .map((m) => date(m[1], m[2], m[3]))
    .filter((d): d is string => !!d);
  if (found.length >= 2 && /부터|까지|[~∼〜]|에서/u.test(q)) {
    const [from, to] = [found[0], found[1]].sort();
    return { from, to };
  }
  if (found.length === 1) return { from: found[0], to: found[0] };
  const said = (words: RegExp) => words.test(q);
  if (said(/그저께|그제/u)) {
    const d = shift(today, -2);
    return { from: d, to: d };
  }
  if (said(/어제|전일|전날|작일/u)) return daysOf("yesterday", now);
  if (said(/오늘|금일|당일/u)) return daysOf("today", now);
  if (said(/지난\s*주|전주|저번\s*주/u)) return daysOf("last-week", now);
  if (said(/이번\s*주|금주/u)) return daysOf("this-week", now);
  if (said(/지난\s*달|전월|저번\s*달/u)) return daysOf("last-month", now);
  if (said(/이번\s*달|금월|당월|이달/u)) return daysOf("this-month", now);
  const month = /(?:(20\d\d)\s*년\s*)?(\d{1,2})\s*월(?!\s*\d)/u.exec(q);
  if (month && +month[2] >= 1 && +month[2] <= 12) {
    const from = (month[1] ?? today.slice(0, 4)) + "-" + two(+month[2]) + "-01";
    const end = monthEnd(from);
    return { from, to: end < today || from > today ? end : today };
  }
}
/** The entries of list fields a message names: per field the longest of
 * its entries that the message holds, none when two of one length do. A
 * field named with 전체 goes back to all. A text field takes the word right
 * after its name. */
export function entriesIn(text: string, fields: readonly Field[]) {
  const q = flat(text);
  const found: { name: string; value: string }[] = [];
  const unclear: string[] = [];
  for (const field of fields) {
    const named = flat(field.name);
    if (field.kind === "list") {
      const options = (field.options ?? []).filter(
        (o) => !any.test(flat(o)) && flat(o).length >= 2,
      );
      const hits = options.filter((o) => q.includes(flat(o)));
      const longest = Math.max(0, ...hits.map((o) => flat(o).length));
      const best = [...new Set(hits.filter((o) => flat(o).length === longest))];
      if (best.length === 1) found.push({ name: field.name, value: best[0] });
      else if (best.length > 1) unclear.push(field.name);
      else if (
        named.length > 1 &&
        new RegExp(
          "(?:" + escape(named) + "전체|전체" + escape(named) + ")",
          "u",
        ).test(q)
      ) {
        const all = (field.options ?? []).find((o) => any.test(flat(o)));
        if (all) found.push({ name: field.name, value: all });
      }
    } else if (field.kind === "text" && named.length > 1) {
      const at = text
        .normalize("NFKC")
        .search(new RegExp(escape(field.name.trim()), "u"));
      if (at < 0) continue;
      const after = text
        .normalize("NFKC")
        .slice(at + field.name.trim().length)
        .replace(/^\s*(?:은|는|이|가|을|를|:|=)?\s*/u, "");
      const word = /^[^\s,·]+/u.exec(after)?.[0] ?? "";
      const bare = word.replace(
        /(?:으로|로|의|만|님|씨|이|가|을|를|은|는|에|에서)$/u,
        "",
      );
      if (bare && !/^(?:실적|현황|불량|내용|생산|별|기준)/u.test(bare))
        found.push({ name: field.name, value: bare.slice(0, 80) });
    }
  }
  return { found, unclear };
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// ── Requests ──
export type Choice =
  "go" | "sign" | "retry" | "skip" | "accept" | "dismiss" | "stop";
// The words that answer a question of the run, by its choices.
const answers: [Choice, RegExp][] = [
  ["sign", /^자동\s*로그인/u],
  ["retry", /^(?:다시\s*(?:찾기|찾아|열기|열어)|재시도)/u],
  ["skip", /^건너\s*뛰/u],
  ["accept", /^(?:확인|예|네)(?:\s|$)/u],
  ["dismiss", /^(?:취소|아니(?:요|오))(?:\s|$)/u],
  ["go", /^(?:계속|진행|직접\s*(?:했|처리|로그인)\S*\s*계속?)/u],
];
const stopWords =
  /^(?:(?:실행|자동화)\s*)?(?:중지|멈춰|멈추|정지|그만)(?:해|해줘|해 줘|하세요|시켜)?[.!]?$/u;
// The forms of a verb that ask for a run, not about one.
const runWords =
  /(?:(?:재?실행|재조회)(?:해|하고|해서|시켜|하자|해봐|해 봐|해주|해 주|$)|돌려(?:줘|봐|서|$|\s)|다시\s*(?:조회|검색|확인|불러|가져|뽑|읽|돌려|실행)|(?:업데이트|갱신)(?:해|하고|$)|새로\s*(?:조회|고침|불러))/u;
const scheduleWords =
  /매일|평일|매주|마다|예약|일정|\d{1,2}\s*시\s*(?:\d{1,2}\s*분\s*)?에\s*(?:실행|돌려)/u;
const lookWords =
  /확인|조회|보여|알려|정리|찾아|가져|뽑아|현황|실적|내용|얼마|몇|불량|생산/u;
export type Intent =
  | {
      kind: "run";
      conditions: Condition[];
      // The rest of the message, for the AI once the run is over; empty when
      // the message asked for the run alone.
      rest: string;
    }
  | { kind: "stop" }
  | { kind: "answer"; choice: Choice }
  | { kind: "unclear"; fields: string[] }
  | { kind: "schedule" };
export type Context = {
  // The fields the pages of the automation's runs offered.
  fields: readonly Field[];
  // What the last run looked for and when it started; none before a run.
  last?: { conditions: readonly Condition[]; started: number };
  // The choices of the question its run asks now.
  asking?: readonly Choice[];
  running: boolean;
};
/** What a message in the conversation of an automation asks of it, or
 * nothing for a question about what it read. A request to change the
 * schedule is told apart from one to run now. A question that names other
 * days or other entries than the last run looked for, or comes ten minutes
 * after it, runs it again by them first. */
export function intentOf(
  text: string,
  context: Context,
  now: Date,
): Intent | undefined {
  const q = text.normalize("NFKC").trim();
  if (!q) return;
  if (context.asking?.length) {
    const said = answers.find(
      ([choice, words]) => context.asking!.includes(choice) && words.test(q),
    );
    if (said && q.length <= 20) return { kind: "answer", choice: said[0] };
  }
  if (stopWords.test(q)) return context.running ? { kind: "stop" } : undefined;
  const asked = runWords.test(q);
  if (asked && scheduleWords.test(q)) return { kind: "schedule" };
  const days = daysIn(q, now);
  const { found, unclear } = entriesIn(q, context.fields);
  if (unclear.length && (asked || lookWords.test(q)))
    return { kind: "unclear", fields: unclear };
  const conditions: Condition[] = [
    ...(days ? [{ kind: "days" as const, ...days }] : []),
    ...found.map((f) => ({ kind: "field" as const, ...f })),
  ].slice(0, conditionsMost);
  const rest = asked
    ? q
        .replace(runWords, " ")
        .replace(/^[\s,.!?·]*(?:하고|해서|고|그리고|후에?|뒤에?)?\s*/u, "")
        .trim()
    : q;
  // What is left of 실행해 줘 or 박가상으로 다시 조회해 줘 is no question:
  // one asks for something to be looked at or told.
  const question = lookWords.test(rest) || /[?？]/u.test(rest) ? rest : "";
  if (asked) return { kind: "run", conditions, rest: question };
  if (!conditions.length || !lookWords.test(q)) return;
  const last = context.last;
  const stale = !last || now.getTime() - last.started > 10 * 60_000;
  if (!stale && last && sameConditions(conditions, [...last.conditions]))
    return;
  return { kind: "run", conditions, rest: q };
}

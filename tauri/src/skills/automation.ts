import { reactive } from "vue";
import { z } from "zod";
import { dayOf, validDate } from "../today";
import {
  addressOk,
  automationSchema,
  clock,
  copy,
  due,
  nextAt,
  scheduleText,
  shift,
  uid,
  type Automation,
  type Library,
  type Plan,
  type Skill,
  type Step,
  type StepEvent,
  type Target,
} from "./model";
import { eventOf, sameProgram, shown } from "./clicks";
import {
  conditionSchema,
  fieldSchema,
  resolve,
  type Condition,
} from "./conditions";

// A saved skill is replayed click by click, in the FACTOR browser or in a
// program on this PC. Only a press on a named button, link, menu, tab, check
// or radio is ever carried out here. A press whose name could change data,
// the yes of a dialog that asks a question, and everything that is not such
// a press, is handed back to the user. The native side keeps the same words
// in the same order and decides each press as it comes (skill_run.rs).
//
// A name that holds one of these could change data: on a button it asks.
export const riskyWords = [
  "저장",
  "삭제",
  "등록",
  "수정",
  "승인",
  "결재",
  "반려",
  "전송",
  "발송",
  "제출",
  "상신",
  "발주",
  "주문",
  "결제",
  "확정",
  "적용",
  "취소",
  "마감",
  "업로드",
  "초기화",
  "로그아웃",
  "save",
  "delete",
  "remove",
  "submit",
  "send",
  "approve",
  "reject",
  "pay",
  "order",
  "confirm",
  "apply",
  "update",
  "upload",
  "cancel",
  "reset",
  "signout",
  "logout",
];
// These ask on any control a run presses: a menu, a tab, a link as well.
// The English ones are stems, found inside a word as Approval, Deleting and
// Removal hold them.
export const alwaysWords = [
  "결재",
  "승인",
  "반려",
  "삭제",
  "결제",
  "전송",
  "발송",
  "approv",
  "reject",
  "delet",
  "remov",
  "pay",
  "send",
];
// Words that do the same as a whole word only: Mark as paid, not Prepaid;
// Sent, not Present.
export const alwaysWholeWords = ["paid", "sent"];
// A name whose last word ends so reads as a lookup, such as 발주 현황 or
// 결재함, and is pressed whatever other words it holds. An always-ask word
// only counts as looked up right before the ending: 결재 현황 and 결재함.
export const lookupEnds = [
  "현황",
  "조회",
  "내역",
  "목록",
  "이력",
  "검색",
  "함",
];
// The last word of a button or link that runs a search bar. Right before it
// is pressed, a run puts its conditions into the bar.
export const seekWords = ["검색", "조회", "찾기", "search", "find"];
// English words that read as a lookup as the whole last word of a name,
// such as Payment history. English puts a verb first: a name with a risky
// word that is no part of a longer word, such as Submit report or Order
// history, gives an order and reads as no lookup.
export const lookupWords = [
  "history",
  "list",
  "status",
  "search",
  "inbox",
  "log",
  "logs",
  "report",
  "reports",
  "view",
];
// A mark a list shows after a caption, left out before the last word is
// read, as a count is: 3, (3), [12] or 99+.
export const badgeWords = ["n", "new"];
// What makes a dialog's words a question: a question mark, or a Korean
// ending that asks, as in 보내시겠습니까, 삭제합니까, 지울까요 and
// 하시겠어요. Then the captions of its buttons that say yes or no to it,
// each compared whole and without a key letter or hint such as the (Y) of
// 예(Y).
export const questionWords = [
  "?",
  "습니까",
  "합니까",
  "까요",
  "겠어요",
  "areyousure",
  "doyouwant",
];
export const yesCaptions = [
  "확인",
  "예",
  "네",
  "계속",
  "진행",
  "계속하기",
  "진행하기",
  "계속진행",
  "ok",
  "okay",
  "yes",
  "continue",
  "proceed",
];
export const noCaptions = [
  "취소",
  "아니오",
  "아니요",
  "닫기",
  "cancel",
  "no",
  "close",
];
// Characters nobody sees that could split a word unseen: the zero-width and
// direction marks of policy::hidden, every format character (Unicode Cf: the
// soft hyphen, joiners, tag characters), the grapheme joiner and variation
// selectors. The native side drops the same (skill_run.rs `unseen`).
const unseen =
  /[\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\p{Cf}\u034f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;
// Unicode white space, as the native side splits a name into words; a name
// without any is one word.
const space =
  /[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;
const blank = new RegExp(space.source + "|" + unseen.source, "gu");
// Text is read the way it shows: what nobody sees goes first, so that Hangul
// it split still composes, then full-width letters and decomposed Hangul in
// their plain form, in lower case, and without white space.
const plain = (text: string) =>
  text.replace(unseen, "").normalize("NFKC").toLowerCase().replace(blank, "");
// Whether text already in plain form holds one of the words.
const has = (read: string, words: readonly string[]) =>
  words.some((word) => read.includes(word));
const holds = (text: string, words: readonly string[]) =>
  has(plain(text), words);
export const risky = (name: string) => holds(name, riskyWords);
// Whether text holds a word of `alwaysWholeWords` whole: read as `plain`
// reads it, but split wherever a letter or a digit ends.
function whole(text: string) {
  return text
    .replace(unseen, "")
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{Alphabetic}\p{N}]+/u)
    .some((word) => alwaysWholeWords.includes(word));
}
// Whether a name holds a word that sends any control to the user.
const always = (name: string) => holds(name, alwaysWords) || whole(name);
// A count or a mark after a caption: 3, (3), [12], 99+, N or new.
export function badge(word: string) {
  const read = plain(word);
  return (
    /^(?:\d+|\(\d+\)|\[\d+\]|\d+\+)$/.test(read) || badgeWords.includes(read)
  );
}
// A word in plain form without the count or the mark glued to its end:
// \uacb0\uc7ac\ud568(3), \uacb0\uc7ac\ud568[12], \uacb0\uc7ac\ud56899+, \uacb0\uc7ac\ud568N or \uacb0\uc7ac\ud568new. N and new count
// only after a letter that is no Latin one, so that Login and Renew keep
// their ends, and the word never goes whole.
function unglued(word: string) {
  const digits = (text: string) => /^\d+$/.test(text);
  const counted = (open: string, close: string) => {
    if (!word.endsWith(close)) return;
    const inner = word.slice(0, -close.length),
      at = inner.lastIndexOf(open);
    if (at >= 0 && digits(inner.slice(at + open.length)))
      return inner.slice(0, at);
  };
  const plus = () => {
    if (!word.endsWith("+")) return;
    const head = word.slice(0, -1).replace(/\d+$/, "");
    return head.length + 1 < word.length ? head : undefined;
  };
  const marked = () => {
    for (const mark of badgeWords) {
      if (!word.endsWith(mark)) continue;
      const head = word.slice(0, -mark.length);
      if (head && !/[A-Za-z]$/.test(head)) return head;
    }
  };
  const head = counted("(", ")") ?? counted("[", "]") ?? plus() ?? marked();
  return head || word;
}
// Where each match of a word in text begins, one after another.
function places(text: string, word: string) {
  const at: number[] = [];
  let i = text.indexOf(word);
  while (i >= 0) {
    at.push(i);
    i = text.indexOf(word, i + word.length);
  }
  return at;
}
// Whether a name reads as a lookup, by its last word as the name is split
// on white space, one count or mark after it left out, set apart or glued
// to it: one that ends like \ud604\ud669 or \uacb0\uc7ac\ud568, or is a whole English word such
// as history. Before a Korean ending an always-ask word counts only right
// before it, white space aside: \uacb0\uc7ac \ud604\ud669 reads as a lookup, \uacb0\uc7ac \uc9c4\ud589 \ud604\ud669
// does not. Before an English word every risky word must be part of a
// longer word, the always-ask ones of the word right before it: Payment
// history reads as a lookup, Send report and Order history do not. A whole
// word of `alwaysWholeWords` counts only as the word right before the last.
// As the native side reads it.
export function lookup(name: string) {
  const words = name.split(space).filter(Boolean);
  const marked = words.length > 1 && badge(words.at(-1)!);
  if (marked) words.pop();
  const read = plain(words.pop() ?? "");
  const last = marked ? read : unglued(read);
  if (!last) return false;
  if (words.slice(0, -1).some(whole)) return false;
  // What comes before the last word, plain, and where each word of it begins.
  let before = "";
  const starts: number[] = [];
  for (const word of words) {
    starts.push(before.length);
    before += plain(word);
  }
  if (lookupWords.includes(last)) {
    // A word goes on where a letter of the same word follows.
    const longer = (end: number) =>
      /^[a-z]$/.test(before[end] ?? "") && !starts.includes(end);
    const order = riskyWords.some((word) =>
      places(before, word).some((at) => !longer(at + word.length)),
    );
    const near = starts.at(-1) ?? 0;
    const far = alwaysWords.some((word) =>
      places(before, word).some((at) => at < near),
    );
    return !order && !far;
  }
  const end = lookupEnds.find((end) => last.endsWith(end));
  if (end === undefined) return false;
  before += last.slice(0, last.length - end.length);
  return (
    !has(before, alwaysWords) ||
    alwaysWords.some(
      (word) =>
        before.endsWith(word) &&
        !has(before.slice(0, before.length - word.length), alwaysWords),
    )
  );
}
// A caption of a dialog's button as it is compared: plain, and without the
// key letter or hint it may end in, as the (Y) of 예(Y), the (&N) of
// 아니요(&N) or the (Enter) of 확인(Enter).
const keyed = /^(.+)\(&?[a-z0-9]+\)$/u;
const caption = (name: string) => {
  const read = plain(name);
  return keyed.exec(read)?.[1] ?? read;
};
const pressed = ["button", "link", "menu", "tab", "check", "radio"];
// What a run does with a step by its role and name, as the native side
// decides it: presses it, presses it only as the no of a dialog that asks a
// question (a button such as 취소 holds a risky word), or asks. The name is
// read as the engine reads it, an icon at either end left out.
export function pressPlan(
  event: StepEvent,
): "press" | "dismiss" | "risky" | "manual" {
  const name = shown(event.name);
  if (!pressed.includes(event.role) || !name) return "manual";
  if (lookup(name)) return "press";
  if (always(name)) return "risky";
  if (event.role !== "button" || !risky(name)) return "press";
  return noCaptions.includes(caption(name)) ? "dismiss" : "risky";
}
// Whether a dialog asks the user something: its words ask a question, or it
// holds a button that says yes beside one that says no, as a dialog does
// whose words cannot be read (labels a program draws itself, a message in a
// read-only field).
export function asking(said: string, buttons: readonly string[]) {
  const with_ = (captions: readonly string[]) =>
    buttons.some((button) => captions.includes(caption(button)));
  return (
    holds(said, questionWords) || (with_(yesCaptions) && with_(noCaptions))
  );
}
// A press in a dialog, as the native drivers decide it when they press:
// whether it waits for the user, by what the dialog says and the captions
// of its buttons (empty outside one). A dialog that asks is where the user
// commits: every press in it waits but one that says no to it or closes it.
// A press planned as such a no waits anywhere else.
export function held(
  said: string,
  buttons: readonly string[],
  name: string,
  dismiss = false,
) {
  return asking(said, buttons) ? !noCaptions.includes(caption(name)) : dismiss;
}
// The marks of the automation dialog come from the name alone. A dialog
// that asks a question changes them at run time, as `dialogNote` says.
export type StepKind = "auto" | "risky" | "manual" | "note";
export function classify(step: Step): StepKind {
  const event = eventOf(step);
  if (!event) return "note";
  const plan = pressPlan(event);
  return plan === "press" ? "auto" : plan === "dismiss" ? "risky" : plan;
}
export function dialogNote(step: Step) {
  const event = eventOf(step);
  if (!event) return "";
  const plan = pressPlan(event);
  if (plan === "dismiss") return "질문형 대화상자에서는 자동";
  if (plan === "press" && yesCaptions.includes(caption(shown(event.name))))
    return "질문형 대화상자에서는 확인 요청";
  return "";
}
export const marks: Record<StepKind, string> = {
  auto: "자동",
  risky: "확인 요청",
  manual: "확인 요청",
  note: "기록 없음",
};
export const markNotes: Record<StepKind, string> = {
  auto: "기록한 항목을 찾아 클릭",
  risky: "데이터 변경 가능 · 직접 누른 뒤 계속",
  manual: "입력 · 목록 선택 · 직접 처리한 뒤 계속",
  note: "클릭 기록 없음 · 실행 안 함",
};
export function tally(steps: Step[]) {
  const count = { auto: 0, ask: 0, note: 0 };
  for (const step of steps) {
    const kind = classify(step);
    count[kind === "auto" || kind === "note" ? kind : "ask"]++;
  }
  return count;
}
export const tallyText = (count: ReturnType<typeof tally>) =>
  count.auto
    ? ""
    : count.ask
      ? "자동 실행 단계 없음 · 단계마다 확인 요청"
      : "클릭 기록 없음 · 자동 실행 단계 없음";

export const automationLimit = 20;
export const repeats = {
  manual: "수동",
  once: "한 번",
  daily: "매일",
  weekdays: "평일",
  weekly: "매주",
} as const;
export type Form = {
  name: string;
  where: Target["kind"];
  address: string;
  signIn: boolean;
  repeat: Automation["repeat"];
  start: string;
  time: string;
};
export function formOf(skill: Skill, now: Date): Form {
  const address =
    skill.target?.address ??
    skill.steps.map((step) => eventOf(step)?.address).find(Boolean) ??
    "";
  const programs = programsOf(skill);
  // A recording of the whole PC that kept to the pages of one browser runs
  // like one of that window.
  const pages =
    programs.length === 1 &&
    !!address &&
    skill.steps.some((step) => eventOf(step)?.program);
  return {
    name: skill.name,
    where:
      skill.target?.kind === "program" && programs.length && !pages
        ? "program"
        : "browser",
    address,
    signIn: false,
    repeat: "manual",
    start: shift(dayOf(now), 1),
    time: "09:00",
  };
}
// What the dialog's values would run on, valid or not yet.
export function targetOf(skill: Skill, form: Form): Target {
  return form.where === "browser"
    ? { kind: "browser", address: form.address.trim() }
    : { kind: "program", program: programsOf(skill)[0] };
}
/** The programs a skill works in, each once. A recording of the whole PC
 * names them by step, so a step the reviewer left out takes its program
 * along; one of a window names the program of that window. */
export function programsOf(skill: Pick<Skill, "target" | "steps">) {
  const named = skill.steps.flatMap((step) => eventOf(step)?.program ?? []);
  const all = named.length ? named : [skill.target?.program ?? []].flat();
  return all.filter(
    (program, i) => all.findIndex((one) => sameProgram(one, program)) === i,
  );
}
const hostOf = (address = "") =>
  URL.canParse(address) ? new URL(address).host : "";
export function whereText(target: Target, detail = false) {
  const place =
    target.kind === "browser"
      ? detail
        ? target.address
        : hostOf(target.address)
      : target.program?.name;
  return [target.kind === "browser" ? "FACTOR 브라우저" : "PC 프로그램", place]
    .filter(Boolean)
    .join(" · ");
}
export function buildAutomation(
  src: Library,
  skill: Skill,
  form: Form,
  now: Date,
): { error: string; library?: Library } {
  const saved = src.skills.find((s) => s.id === skill.id);
  if (!saved) return { error: "저장한 스킬만 자동화 가능" };
  const all = src.automations ?? [];
  if (all.length >= automationLimit)
    return {
      error:
        "자동화는 " +
        automationLimit +
        "개까지 저장 · 사용하지 않는 자동화 삭제 후 추가",
    };
  const name = form.name.trim();
  if (!name) return { error: "이름 입력 필요" };
  const target = targetOf(saved, form);
  if (target.kind === "program" && !target.program)
    return { error: "프로그램 정보가 없는 녹화 · 다시 녹화하면 선택 가능" };
  if (target.kind === "browser" && !target.address)
    return { error: "시작 주소 입력 필요" };
  if (target.kind === "browser" && !addressOk(target.address ?? ""))
    return {
      error:
        "시작 주소 형식 확인 · http(s) 주소 300자 이내 · 로그인 정보가 든 주소 불가",
    };
  const timed = form.repeat !== "manual";
  if (
    timed &&
    (!validDate(form.start) ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(form.time) ||
      form.start < dayOf(now) ||
      (form.start === dayOf(now) && form.time <= clock(now)))
  )
    return { error: "시작 시각은 현재 시각 이후로 지정" };
  const automation: Automation = {
    id: uid(),
    skillId: saved.id,
    name,
    target: copy(target),
    start: timed ? form.start : dayOf(now),
    time: timed ? form.time : "00:00",
    repeat: form.repeat,
    lastDay: "",
    enabled: true,
    ...(form.signIn ? { signIn: true } : {}),
  };
  const twin = (a: Automation) =>
    a.skillId === automation.skillId &&
    JSON.stringify(a.target) === JSON.stringify(automation.target) &&
    a.repeat === automation.repeat &&
    (!timed || (a.start === automation.start && a.time === automation.time));
  if (all.some(twin))
    return { error: "같은 실행 위치와 일정의 자동화가 이미 있음" };
  if (!automationSchema.safeParse(automation).success)
    return { error: "이름과 시작 주소 확인 · 인증 정보는 저장 불가" };
  const library = copy(src);
  library.automations = [automation, ...all.map(copy)];
  return { error: "", library };
}

// What the native side is asked to carry out. It checks every field again.
export type Run = {
  id: string;
  // For the journal record of the run.
  skillId: string;
  name: string;
  scheduled: boolean;
  signIn: boolean;
  target: Target;
  steps: { label: string; event?: StepEvent }[];
  // What the search bars on the way are set to: the automation's own, or
  // what a message in its conversation asked for.
  conditions?: Condition[];
};
export function runOf(
  a: Automation,
  skill: Skill,
  scheduled: boolean,
  conditions: Condition[] = resolve(a.conditions ?? [], new Date()),
): Run {
  return {
    id: a.id,
    skillId: a.skillId,
    name: a.name,
    scheduled,
    signIn: a.signIn === true,
    ...(conditions.length ? { conditions: copy(conditions) } : {}),
    target: copy(a.target),
    steps: skill.steps.map((step) => {
      const event = eventOf(step);
      return event
        ? { label: step.action, event: copy(event) }
        : { label: step.action };
    }),
  };
}

// The schedule follows the plan rules of model.ts: this PC's wall clock and
// only the latest occurrence. An automation acts on a live screen, so an
// occurrence of an earlier day is passed over, never run late.
type Timing = Pick<Automation, "start" | "time" | "repeat"> &
  Partial<Pick<Automation, "id" | "skillId" | "lastDay" | "enabled">>;
const planOf = (a: Timing): Plan | undefined =>
  a.repeat === "manual"
    ? undefined
    : {
        id: a.id ?? "s-new",
        skillId: a.skillId ?? "s-new",
        values: {},
        start: a.start,
        time: a.time,
        repeat: a.repeat,
        lastDay: a.lastDay ?? "",
        enabled: a.enabled ?? true,
      };
export function dueRuns(src: Library, now: Date) {
  const library = copy(src),
    ready: Automation[] = [];
  let passed = 0;
  for (const a of library.automations ?? []) {
    const plan = planOf(a),
      day = plan ? due(plan, now) : "";
    if (!day) continue;
    a.lastDay = day;
    if (a.repeat === "once") a.enabled = false;
    if (day === dayOf(now)) ready.push(a);
    else passed++;
  }
  return { library, ready, passed };
}
// Turning a schedule back on starts from today: the days it was off are not
// reported as passed over.
export function toggled(src: Library, id: string, now: Date) {
  const library = copy(src),
    a = library.automations?.find((a) => a.id === id);
  if (!a || a.repeat === "manual" || (a.repeat === "once" && a.lastDay)) return;
  a.enabled = !a.enabled;
  const before = shift(dayOf(now), -1);
  if (a.enabled && a.repeat !== "once" && a.lastDay < before)
    a.lastDay = before;
  return { library, enabled: a.enabled };
}
export const passedText = (count: number) =>
  "지난 자동화 일정 " + count + "건 미실행";
export function scheduleOf(a: Timing) {
  const plan = planOf(a);
  return plan ? scheduleText(plan) + " " + a.time : repeats.manual;
}
export function nextRun(a: Automation, now: Date) {
  const plan = planOf(a);
  if (!plan) return "";
  if (!a.enabled)
    return a.repeat === "once" && a.lastDay ? "일정 종료" : "일정 꺼짐";
  const next = nextAt(plan, now);
  return /^\d{4}-/.test(next) ? "다음 실행 " + next : "곧 실행";
}

export const choices = [
  "go",
  "sign",
  "retry",
  "skip",
  "accept",
  "dismiss",
  "stop",
] as const;
export type Choice = (typeof choices)[number];
export const choiceNames: Record<Choice, string> = {
  go: "계속",
  sign: "자동 로그인",
  retry: "다시 찾기",
  skip: "건너뛰기",
  accept: "확인",
  dismiss: "취소",
  stop: "중지",
};
// The words of the native side, the same as its own lists in skill_run.rs.
export const kinds = [
  "login",
  "missing",
  "several",
  "risky",
  "manual",
  "dialog",
  "program",
  "hidden",
  "unsure",
  "away",
  "start",
] as const;
export const statuses = [
  "done",
  "skipped",
  "note",
  "asked",
  "failed",
  "info",
  "unsure",
] as const;
export const reasons = [
  "finished",
  "stopped",
  "closed",
  "refused",
  "unanswered",
  "lost",
  "account",
  "failed",
  // A journal record of a run the app was closed in the middle of.
  "interrupted",
] as const;
export const states = [
  "idle",
  "approval",
  "running",
  "asking",
  "done",
  "stopped",
  "failed",
] as const;
const step = z.number().int().min(0).nullable();
const questionSchema = z.object({
  id: z.number(),
  kind: z.enum(kinds),
  step,
  role: z.string(),
  name: z.string(),
  count: z.number(),
  text: z.string(),
  choices: z.array(z.enum(choices)),
  tried: z.boolean(),
});
export type Question = z.infer<typeof questionSchema>;
const lineSchema = z.object({
  step,
  status: z.enum(statuses),
  detail: z.string(),
});
export type Line = z.infer<typeof lineSchema>;
const pageSchema = z.object({
  step,
  title: z.string(),
  address: z.string(),
  headings: z.array(z.string()),
  // The page's search bar, by the names of its fields.
  fields: z.array(fieldSchema).optional(),
  tables: z.array(
    z.object({
      caption: z.string(),
      head: z.array(z.string()),
      rows: z.array(z.array(z.string())),
      more: z.number().int().min(0),
    }),
  ),
  text: z.string(),
  // Read before the page came to rest.
  changing: z.boolean(),
});
export type Page = z.infer<typeof pageSchema>;
const resultSchema = z.object({
  reason: z.enum(reasons),
  started: z.number(),
  ended: z.number(),
  pages: z.array(pageSchema),
  sent: z.number().int().min(0),
  // Steps whose press went out without a sign of what it did.
  unsure: z.array(z.number().int().min(0)),
  // For each condition of the run, whether a search bar took it.
  met: z.array(z.boolean()).optional(),
});
export type Result = z.infer<typeof resultSchema>;
// How the sign-in information file on this PC stands. Names and places
// only: an id or a password never comes this far.
const loginsSchema = z.object({
  state: z.enum(["missing", "empty", "ready", "refused"]),
  line: z.number().int().min(0),
  entries: z.array(
    z.object({ name: z.string(), origin: z.string(), program: z.string() }),
  ),
});
export type Logins = z.infer<typeof loginsSchema>;
const kindSchema = z.enum(["browser", "program"]);
type Kind = z.infer<typeof kindSchema>;
const replySchema = z.object({
  state: z.enum(states),
  run: z
    .object({
      id: z.string(),
      name: z.string(),
      kind: kindSchema,
    })
    .nullish(),
  index: z.number().int().min(0),
  total: z.number().int().min(0),
  log: z.array(lineSchema),
  question: questionSchema.nullish(),
  result: resultSchema.nullish(),
  shown: z.boolean(),
  logins: loginsSchema.nullish(),
  // The FACTOR browser drawn over the pane's slot, and the page it shows,
  // for the pane's header.
  docked: z.boolean(),
  page: z.object({ title: z.string(), address: z.string() }).nullable(),
  // The journal record of the run going on.
  session: z.string().min(1).nullish(),
});
export type Reply = z.infer<typeof replySchema>;
export const runReply = (raw: unknown) => replySchema.safeParse(raw).data;
// The slot of the docked pane in physical pixels of the FACTOR window,
// measured the way the report pane's area is (report-pane.ts).
export type Area = { left: number; top: number; width: number; height: number };
export function areaOf(
  box: Pick<DOMRect, "left" | "top" | "width" | "height"> | undefined,
  ratio: number,
): Area | null {
  if (!box || box.width < 80 || box.height < 60) return null;
  const px = (v: number) => Math.max(0, Math.round(v * ratio));
  return {
    left: px(box.left),
    top: px(box.top),
    width: px(box.width),
    height: px(box.height),
  };
}
// What the pane sends for its slot: the area, or null to put the browser
// out of sight. Nothing while the window is minimised or hidden: it has no
// slot then, the native side keeps the browser waiting by itself, and the
// area is sent again when the window comes back.
export function dockOf(
  box: Pick<DOMRect, "left" | "top" | "width" | "height"> | undefined,
  ratio: number,
  hidden: boolean,
): Area | null | undefined {
  const area = areaOf(box, ratio);
  return area ?? (hidden ? undefined : null);
}
export type RunRequest =
  | { kind: "start"; run: Run }
  | {
      kind: "poll" | "stop" | "clear" | "forget" | "logins" | "logins_open";
    }
  | { kind: "answer"; question: number; choice: Choice }
  | { kind: "open"; address: string; area: Area }
  | { kind: "dock"; area: Area | null };
export type RunIO = (request: RunRequest) => Promise<unknown>;

// The entry of the file that applies to a place: a page of the same origin,
// or a program of the same file name.
const originOf = (text = "") => {
  if (!URL.canParse(text)) return "";
  const url = new URL(text);
  return /^https?:$/.test(url.protocol) ? url.origin : "";
};
export function loginFor(logins: Logins | undefined, target: Target) {
  if (logins?.state !== "ready") return undefined;
  const origin = originOf(target.address),
    file = target.program?.file.toLowerCase();
  return logins.entries.find((entry) =>
    target.kind === "browser"
      ? !!origin && originOf(entry.origin) === origin
      : !!file && entry.program.toLowerCase() === file,
  );
}
export function loginsText(logins: Logins | undefined, target: Target) {
  if (!logins) return "로그인 정보 확인 실패";
  if (logins.state === "refused")
    return "로그인 정보 파일 형식 오류 · " + logins.line + "번째 줄";
  const entry = loginFor(logins, target);
  return entry ? "로그인 정보 설정됨 · " + entry.name : "로그인 정보 없음";
}

// A run that ended, as its result is shown and copied.
export type Ended = {
  run: NonNullable<Reply["run"]>;
  where: string;
  labels: string[];
  log: Line[];
  result: Result;
  // Kept by the journal, so they hold also for a log cut at its start.
  counts?: Counts;
};
export type Outcome = Ended & {
  key: number;
  // Its journal record, when the native side named one.
  session: string;
  seen: boolean;
};
// 미리 로그인: the start address the docked pane opens, and whether it did.
export type Preview = { address: string; opened?: boolean };
const idle = (): Reply => ({
  state: "idle",
  index: 0,
  total: 0,
  log: [],
  shown: false,
  docked: false,
  page: null,
});
export const live = (reply: Reply) =>
  reply.state === "approval" ||
  reply.state === "running" ||
  reply.state === "asking";
// Owns the one run of this window. The native side ends a run nobody asks
// about, so the state is polled for as long as a run is active. Requests go
// out one at a time, in the order asked. The next poll is always armed from
// a reply, never from a timer, so a hidden window is not slowed to one poll
// a minute. The state is asked for once at the start: a run goes on while
// the page reloads, and is followed again from there. A start refused while
// the run before is still closing is tried again every two pauses, for
// twenty pauses at most.
export function useRuns(io: RunIO, notify = () => {}, pause = 500) {
  const state = reactive({
    live: idle(),
    // The run this window started: its step names, for the bar and the result.
    run: undefined as Run | undefined,
    queue: [] as Run[],
    // PC program runs whose allow prompt nobody answered.
    waiting: [] as Run[],
    results: [] as Outcome[],
    answered: 0,
    problem: "",
    preview: undefined as Preview | undefined,
    // The journal record of the last browser run. Its browser stays docked
    // after the run while the pane shows it.
    browser: "",
  });
  let alive = true,
    timer: ReturnType<typeof setTimeout> | undefined,
    order: Promise<unknown> = Promise.resolve(),
    misses = 0,
    // When the native side first refused the start waiting in front.
    busySince = 0,
    same = 0,
    asked = 0,
    key = 0,
    begun = false,
    closing = false,
    // The journal record of the run on show, for its result.
    journal = { run: "", session: "" };
  function send(request: RunRequest) {
    const next = order.then(async (): Promise<Reply | string> => {
      try {
        return runReply(await io(request)) ?? "RUN_REPLY";
      } catch (e) {
        return String(e);
      }
    });
    order = next;
    return next;
  }
  function wait() {
    clearTimeout(timer);
    if (alive) timer = setTimeout(poll, pause);
  }
  function lose(text: string) {
    if (state.run) state.problem = "‘" + state.run.name + "’ " + text;
    state.run = undefined;
    state.answered = 0;
    state.live = idle();
    pump();
  }
  function poll() {
    void send({ kind: "poll" }).then((reply) => {
      if (!alive || closing) return;
      if (typeof reply !== "string")
        return reply.state === "idle" && state.run
          ? lose("실행 중단 · 다시 실행 필요")
          : take(reply);
      if (++misses < 6) return wait();
      misses = 0;
      lose("실행 상태 확인 실패 · 자동화 중지");
    });
  }
  function take(reply: Reply) {
    if (!alive || closing) return;
    misses = 0;
    // A run followed now: a later refusal starts a wait of its own.
    if (live(reply)) busySince = 0;
    if (reply.state === "idle") {
      if (!state.run) state.live = reply;
      // A browser in the pane, of 미리 로그인 or of a run that ended, is
      // followed for its page.
      if (reply.docked) wait();
      return pump();
    }
    state.live = reply;
    if (reply.run && reply.session) {
      journal = { run: reply.run.id, session: reply.session };
      if (reply.run.kind === "browser") state.browser = reply.session;
    }
    if (!live(reply)) return finish(reply);
    if (reply.state !== "approval") begun = true;
    const id = reply.question?.id ?? 0;
    // An answer that changes nothing within three seconds may be given again.
    same = id && id === state.answered ? same + 1 : 0;
    if (same >= 6) state.answered = same = 0;
    if (id && id !== asked) notify();
    asked = id;
    wait();
  }
  function finish(reply: Reply) {
    closing = true;
    clearTimeout(timer);
    const run = state.run?.id === reply.run?.id ? state.run : undefined;
    if (reply.run && reply.result) {
      if (
        run?.target.kind === "program" &&
        !begun &&
        reply.result.reason === "unanswered"
      ) {
        if (!state.waiting.some((w) => w.id === run.id))
          state.waiting.push(run);
      } else {
        state.results.unshift({
          key: ++key,
          run: reply.run,
          where: whereText(run?.target ?? { kind: reply.run.kind }, true),
          labels: run?.steps.map((s) => s.label) ?? [],
          log: reply.log,
          result: reply.result,
          session:
            reply.session ??
            (journal.run === reply.run.id ? journal.session : ""),
          seen: false,
        });
        state.results.splice(10);
      }
      notify();
    }
    state.run = undefined;
    state.answered = asked = 0;
    // The result is kept here, so the native side can take the next run.
    void send({ kind: "clear" }).then((reply) => {
      closing = false;
      if (!alive) return;
      // What it answers tells also whether the run's browser stays docked.
      if (typeof reply !== "string" && (reply.state === "idle" || live(reply)))
        return take(reply);
      state.live = idle();
      pump();
    });
  }
  function pump() {
    if (!alive || state.run || live(state.live) || !state.queue.length) return;
    const run = state.queue.shift()!;
    state.run = run;
    begun = false;
    // The run takes the FACTOR browser: the 미리 로그인 pane closes.
    state.preview = undefined;
    // A plain copy: what is kept in the state above is a reactive proxy.
    void send({ kind: "start", run: copy(run) }).then((reply) => {
      if (!alive) return;
      if (typeof reply !== "string") {
        busySince = 0;
        return take(reply);
      }
      state.run = undefined;
      // Another run is still held natively: follow it, then start this one.
      // A run that is closing refuses for a moment yet: asked again later.
      const now = Date.now();
      if (reply === "RUN_BUSY" && (busySince ||= now) + pause * 20 > now) {
        state.queue.unshift(run);
        clearTimeout(timer);
        timer = setTimeout(poll, pause * 2);
        return;
      }
      busySince = 0;
      state.problem =
        "‘" +
        run.name +
        "’ 시작 실패 · " +
        (reply === "RUN_FORMAT"
          ? "단계 또는 실행 위치 형식 오류"
          : reply === "RUN_BUSY"
            ? "다른 자동화 실행 중"
            : "FACTOR 로그인 확인 후 다시 실행");
      pump();
    });
  }
  void send({ kind: "poll" }).then((reply) => {
    if (typeof reply !== "string") take(reply);
  });
  const active = (id: string) =>
    state.run?.id === id || (live(state.live) && state.live.run?.id === id);
  const pending = (id: string) =>
    active(id) || state.queue.some((q) => q.id === id);
  function start(run: Run) {
    if (pending(run.id)) return false;
    drop(run.id);
    state.problem = "";
    state.queue.push(run);
    pump();
    return true;
  }
  // Out of the queue and out of the list of runs that wait for an allow.
  function drop(id: string) {
    state.queue = state.queue.filter((q) => q.id !== id);
    state.waiting = state.waiting.filter((w) => w.id !== id);
  }
  function answer(id: number, choice: Choice) {
    const q = state.live.question;
    if (
      state.live.state !== "asking" ||
      q?.id !== id ||
      state.answered === id ||
      !q.choices.includes(choice)
    )
      return;
    state.answered = id;
    same = 0;
    void send({ kind: "answer", question: id, choice }).then((reply) => {
      if (typeof reply === "string") state.answered = 0;
      else take(reply);
    });
  }
  function stop() {
    void send({ kind: "stop" }).then((reply) => {
      if (typeof reply !== "string") take(reply);
    });
  }
  // Only between runs.
  async function between(request: RunRequest) {
    if (state.run || live(state.live)) return false;
    const reply = await send(request);
    if (typeof reply === "string") return false;
    take(reply);
    return true;
  }
  // The pane's slot. One dock request is out at a time and only the latest
  // area waits behind it. An area the browser is already drawn over is not
  // sent again; one it is not drawn over yet is, with the next resize or
  // reply.
  let docking: Area | null | undefined,
    flushing = false,
    drawn = "";
  function dock(area: Area | null) {
    docking = area;
    if (!flushing) void flush();
  }
  async function flush() {
    flushing = true;
    while (docking !== undefined && alive) {
      const area = docking,
        key = JSON.stringify(area);
      docking = undefined;
      if (key === drawn) continue;
      const reply = await send({ kind: "dock", area });
      if (typeof reply === "string") {
        drawn = "";
        continue;
      }
      drawn = reply.docked || !area ? key : "";
      // The pane's header; the poll brings the rest.
      state.live.docked = reply.docked;
      state.live.page = reply.page;
    }
    flushing = false;
  }
  // 미리 로그인 asks for the pane; the pane opens the address in its slot.
  function preview(address: string) {
    if (state.run || live(state.live)) return false;
    state.preview = { address };
    return true;
  }
  let opening: Preview | undefined;
  async function open(area: Area | null) {
    const wanted = state.preview;
    if (!wanted || wanted.opened !== undefined || opening === wanted) return;
    opening = wanted;
    const opened =
      !!area &&
      (await between({ kind: "open", address: wanted.address, area }));
    opening = undefined;
    wanted.opened = opened;
    if (opened) drawn = JSON.stringify(area);
  }
  return {
    state,
    start,
    answer,
    active,
    pending,
    drop,
    stop,
    dock,
    preview,
    open,
    closePreview() {
      state.preview = undefined;
    },
    forget: () => between({ kind: "forget" }),
    // `open` also creates the file from its template and shows it in Notepad.
    async logins(open = false) {
      const reply = await send({ kind: open ? "logins_open" : "logins" });
      return typeof reply === "string"
        ? undefined
        : (reply.logins ?? undefined);
    },
    allow(id: string) {
      const run = state.waiting.find((w) => w.id === id);
      if (run) start(run);
    },
    seen(key?: number) {
      for (const r of state.results) if (!key || r.key === key) r.seen = true;
    },
    dispose() {
      alive = false;
      clearTimeout(timer);
    },
  };
}
export type Runs = ReturnType<typeof useRuns>;

const quote = (s: string) => "‘" + s + "’";
const roleNames: Record<string, string> = {
  button: "버튼",
  link: "링크",
  menu: "메뉴",
  tab: "탭",
  check: "체크박스",
  radio: "라디오 버튼",
  combo: "목록",
  edit: "입력란",
  tree: "항목",
  header: "열 제목",
  password: "비밀번호 입력란",
};
// 은 follows a final consonant, 는 a vowel.
const topic = (word: string) =>
  word + ((word.charCodeAt(word.length - 1) - 0xac00) % 28 ? "은" : "는");
const control = (q: Question) =>
  q.name ? quote(q.name) + " " + (roleNames[q.role] ?? "항목") : "대상";
export function questionText(
  q: Question,
  run?: Pick<Run, "target" | "steps">,
): string {
  const place = run?.target.kind === "program" ? "프로그램" : "FACTOR 브라우저";
  switch (q.kind) {
    case "login":
      return q.tried
        ? "자동 로그인 실패 · " + place + "에서 직접 로그인한 뒤 계속"
        : q.choices.includes("sign")
          ? "로그인 필요 · 자동 로그인 또는 직접 로그인한 뒤 계속"
          : "로그인 필요 · " + place + "에서 로그인한 뒤 계속";
    case "missing":
      return control(q) + " 찾지 못함 · 녹화한 화면으로 이동한 뒤 다시 찾기";
    case "several":
      return control(q) + " " + q.count + "개 · 직접 누른 뒤 건너뛰기";
    // With a text, the control is the yes of a dialog that asks a question,
    // whose words come along.
    case "risky":
      return (
        topic(control(q)) +
        " 자동 실행 제외 · " +
        (q.text ? "질문형 대화상자" : "데이터 변경 가능") +
        " · 필요하면 직접 누른 뒤 계속"
      );
    case "manual":
      return (
        ((q.step !== null && run?.steps[q.step]?.label) || control(q)) +
        " · 직접 처리한 뒤 계속"
      );
    case "dialog":
      return "페이지 확인 창 · " + q.text;
    case "program":
      return (
        // A step of a recording of the whole PC names its own program.
        quote(
          (q.step !== null && q.name) ||
            run?.target.program?.name ||
            q.name ||
            "PC 프로그램",
        ) + " 창 찾지 못함 · 프로그램을 연 뒤 다시 찾기"
      );
    case "hidden":
      return "대상이 다른 창 · 팝업에 가려짐 · 가린 창을 닫은 뒤 다시 찾기";
    case "unsure":
      return (
        control(q) +
        " 클릭 결과 확인 불가 · " +
        (run?.target.kind === "program" ? "대상 창" : "FACTOR 브라우저") +
        "에서 확인 뒤 계속 · 다시 누르지 않음"
      );
    case "away":
      return "기록한 사이트와 다른 화면 · FACTOR 브라우저에서 기록한 사이트로 이동한 뒤 다시 찾기";
    case "start":
      return "시작 주소 연결 실패 · 사내망 또는 VPN 확인 뒤 다시 열기";
  }
}
// The start address is opened again, not looked for.
export const choiceText = (q: Pick<Question, "kind">, choice: Choice) =>
  q.kind === "start" && choice === "retry" ? "다시 열기" : choiceNames[choice];
export const asks: Record<Question["kind"], string> = {
  login: "로그인 필요",
  missing: "대상 찾지 못함",
  several: "같은 대상 여러 개",
  risky: "데이터 변경 가능",
  manual: "직접 처리",
  dialog: "페이지 확인 창",
  program: "프로그램 창 찾지 못함",
  hidden: "대상 가려짐",
  unsure: "클릭 결과 확인",
  away: "기록한 사이트와 다른 화면",
  start: "시작 주소 연결 실패",
};
// What happened, and for what ends a run, what to do next.
type Said = readonly [cause: string, next?: string];
const said = ([cause, next]: Said) => (next ? cause + " · " + next : cause);
export const details: Record<string, Said> = {
  timeout: ["시간 초과"],
  gone: ["대상 사라짐"],
  opened: ["실행 위치 열림"],
  switched: ["프로그램 창 전환"],
  "signed-in": ["자동 로그인 완료"],
  dialog: ["페이지 알림 자동 닫음"],
  download: ["파일 다운로드 받지 않음"],
  window: ["FACTOR 브라우저 창 생성 불가", "앱 재시작 후 다시 실행"],
  protocol: ["FACTOR 브라우저 제어 연결 끊김", "다시 실행"],
  uia: ["PC 프로그램 제어 시작 불가", "앱 재시작 후 다시 실행"],
  elevated: [
    "관리자 권한 프로그램 제어 불가",
    "프로그램을 일반 권한으로 연 뒤 다시 실행",
  ],
  alerts: ["페이지 알림 반복", "사이트에서 알림 확인 뒤 다시 실행"],
  internal: ["실행 오류", "앱 재시작 후 다시 실행"],
  // A page the run went to read and could not.
  unread: ["화면 읽지 못함"],
  // Search conditions: put into a search bar, searched by them on a page
  // whose recording only opened it, or taken by no page.
  filled: ["검색 조건 입력"],
  searched: ["검색 조건으로 다시 조회"],
  unmet: ["화면에 없는 검색 조건", "조건 확인 뒤 다시 실행"],
};
const detailOf = (code: string) =>
  Object.hasOwn(details, code) ? details[code] : undefined;
const detailText = (code: string) => said(detailOf(code) ?? [code]);
const askText = (kind: string) =>
  Object.hasOwn(asks, kind) ? asks[kind as Question["kind"]] : kind;
export function lineText(line: Line): string {
  switch (line.status) {
    case "done":
      return "자동 실행";
    case "skipped":
      return "건너뜀";
    case "note":
      return "기록 없음";
    case "asked":
      return "확인 요청 · " + askText(line.detail);
    case "failed":
      return "실패 · " + detailText(line.detail);
    case "info":
      return detailText(line.detail);
    case "unsure":
      return "확인 필요 · 클릭 결과 확인 불가";
  }
}
type Stop = {
  reason: Result["reason"];
  kind: Kind;
  log: Line[];
};
const stopIn = (o: Pick<Ended, "run" | "result" | "log">): Stop => ({
  reason: o.result.reason,
  kind: o.run.kind,
  log: o.log,
});
function stopOf({ reason, kind, log }: Stop): Said {
  switch (reason) {
    case "finished":
      return ["완료"];
    case "stopped":
      return ["사용자 요청"];
    case "closed":
      return kind === "browser"
        ? ["FACTOR 브라우저 닫힘", "다시 실행"]
        : ["대상 프로그램 닫힘", "프로그램을 연 뒤 다시 실행"];
    case "refused":
      return ["허용 거부", "필요하면 다시 실행 후 허용"];
    case "unanswered":
      return ["응답 시간 초과", "다시 실행 후 확인 요청에 응답"];
    case "lost":
      return ["앱 응답 중단", "다시 실행"];
    case "account":
      return ["로그인 계정 변경", "다시 실행"];
    case "interrupted":
      return ["실행 중단", "처리 여부 확인 뒤 다시 실행"];
    // Named on the line the run wrote last, when it is a failure with a
    // next step.
    case "failed": {
      const last = log.at(-1);
      const known = last?.status === "failed" && detailOf(last.detail);
      return known && known[1] ? known : details.internal;
    }
  }
}
export const reasonText = (o: Pick<Ended, "run" | "result" | "log">) =>
  said(stopOf(stopIn(o)));
function endedWith(stop: Stop, unsure: number) {
  const head =
    stop.reason === "finished"
      ? "자동화 완료"
      : "자동화 중지 · " + stopOf(stop)[0];
  return unsure ? head + " · 확인 필요 " + unsure + "건" : head;
}
export const endedText = (o: Pick<Ended, "run" | "result" | "log">) =>
  endedWith(stopIn(o), o.result.unsure.length);
export const progress = (reply: Pick<Reply, "index" | "total">) =>
  "단계 " + Math.min(reply.index + 1, reply.total) + " / " + reply.total;
const two = (n: number) => String(n).padStart(2, "0");
export function stamp(ms: number) {
  const d = new Date(ms);
  return dayOf(d) + " " + clock(d) + ":" + two(d.getSeconds());
}
// The steps a run went through, by what became of them.
export function stepsText(o: Pick<Ended, "log" | "counts">) {
  const count = (status: Line["status"]) =>
    o.log.filter((l) => l.status === status).length;
  const { done, skipped, asked } = o.counts ?? {
    done: count("done"),
    skipped: count("skipped"),
    asked: count("asked"),
  };
  return "자동 실행 " + done + " · 건너뜀 " + skipped + " · 확인 요청 " + asked;
}
// The head of a result, as rows of a caption and its value.
export function summary(o: Ended) {
  const rows = [
    ["자동화", o.run.name],
    ["실행 위치", o.where],
    ["시작", stamp(o.result.started)],
  ];
  // A run cut off by the app closing has no end of its own.
  if (o.result.ended) rows.push(["종료", stamp(o.result.ended)]);
  rows.push(["단계", stepsText(o)]);
  if (o.result.sent) rows.push(["데이터 전송 요청", o.result.sent + "건"]);
  if (o.result.reason !== "finished") rows.push(["중지 사유", reasonText(o)]);
  return rows;
}
// A line without a step is from before the first one: the place opening,
// a sign-in form in the way.
export const stepName = (o: Pick<Ended, "labels">, at: number | null) =>
  at === null ? "준비" : at + 1 + ". " + (o.labels[at] ?? "단계");
// The presses that went out without a sign of what they did, each with the
// screen read right after it, when there is one.
export const checks = (o: Pick<Ended, "result">) =>
  o.result.unsure.map((step) => ({
    step,
    page: o.result.pages.find((page) => page.step === step),
  }));
export const checkNote =
  "클릭 결과 확인 불가 · 다시 누르지 않음 · 처리 여부 직접 확인";
// A page's address as a result shows and copies it: origin and path, with
// no user, query or fragment, and nothing for an address that is not http
// or https. The native side keeps it so; a record kept before it did is
// told the same way.
export function addressText(address: string) {
  if (!URL.canParse(address)) return "";
  const url = new URL(address);
  return /^https?:$/u.test(url.protocol) ? url.origin + url.pathname : "";
}
export const changingText =
  "화면 변경 중에 읽음 · 표 일부 누락 가능 · 사이트에서 직접 확인";
// The whole result as plain text, for the clipboard.
export function resultText(o: Ended) {
  const lines = ["실행 결과", ...summary(o).map((row) => row.join("  "))];
  if (o.result.unsure.length)
    lines.push("", "확인 필요 " + o.result.unsure.length + "건 · " + checkNote);
  for (const { step, page } of checks(o))
    lines.push(
      stepName(o, step) +
        "  " +
        (page
          ? "클릭 뒤 화면 · " + (page.title || "제목 없는 화면")
          : "클릭 뒤 화면 없음"),
    );
  if (o.log.length) lines.push("", "단계 기록");
  for (const line of o.log)
    lines.push(stepName(o, line.step) + "  " + lineText(line));
  for (const [i, page] of o.result.pages.entries()) {
    lines.push("", "읽은 화면 " + (i + 1) + " · " + page.title);
    if (addressText(page.address)) lines.push(addressText(page.address));
    if (page.changing) lines.push(changingText);
    lines.push(...page.headings);
    for (const table of page.tables) {
      lines.push("");
      if (table.caption) lines.push(table.caption);
      if (table.head.length) lines.push(table.head.join("\t"));
      for (const row of table.rows) lines.push(row.join("\t"));
      if (table.more) lines.push("외 " + table.more + "행");
    }
    if (page.text) lines.push("", page.text);
  }
  return lines.join("\n");
}

// The journal: one record per run, kept on this PC by the native side and
// listed newest first. Each record shows among the recent conversations and
// opens as a conversation of its own.
const counted = z.number().int().min(0);
const countsSchema = z.object({
  done: counted,
  skipped: counted,
  asked: counted,
  failed: counted,
  unsure: counted,
});
export type Counts = z.infer<typeof countsSchema>;
const headSchema = z.object({
  id: z.string().min(1),
  automationId: z.string(),
  skillId: z.string(),
  name: z.string(),
  kind: kindSchema,
  scheduled: z.boolean(),
  started: z.number(),
  ended: z.number().nullable(),
  reason: z.enum(reasons).nullable(),
  counts: countsSchema,
  // The app closed while it ran: what its last step did is unknown.
  interrupted: z.boolean(),
  // What it looked for, each with whether a search bar took it.
  conditions: z
    .array(z.intersection(conditionSchema, z.object({ met: z.boolean() })))
    .optional(),
  // Questions and answers kept under it.
  talk: z.number().int().min(0).optional(),
});
export type Head = z.infer<typeof headSchema>;
const askedSchema = z.object({
  id: z.number(),
  kind: z.enum(kinds),
  step,
  text: z.string(),
  choices: z.array(z.enum(choices)),
  answer: z.enum(choices).nullable(),
  askedAt: z.number(),
  answeredAt: z.number().nullable(),
});
export type Asked = z.infer<typeof askedSchema>;
const sessionSchema = headSchema.extend({
  labels: z.array(z.string()),
  log: z.array(lineSchema),
  questions: z.array(askedSchema),
  pages: z.array(pageSchema),
  result: resultSchema.nullable(),
});
export type Session = z.infer<typeof sessionSchema>;
// The journal keeps the latest records of a login, at most this many.
export const sessionsMost = 60;
const listSchema = z.object({
  sessions: z.array(headSchema).max(sessionsMost),
});
const readSchema = z.object({ session: sessionSchema });
export const sessionList = (raw: unknown) => listSchema.safeParse(raw).data;
export const sessionRead = (raw: unknown) => readSchema.safeParse(raw).data;
// A question and its answer in the conversation of an automation, kept
// under the run it followed.
export const talkSchema = z.strictObject({
  id: z.string(),
  at: z.number(),
  question: z.string(),
  answer: z.string(),
  by: z.string(),
});
export type Talk = z.infer<typeof talkSchema>;
const talksSchema = z.object({
  talk: z.record(z.string(), z.array(talkSchema)),
});
export type SessionRequest =
  | { kind: "list" }
  | { kind: "read" | "remove"; id: string }
  | { kind: "talk" | "erase"; automation: string }
  | { kind: "say"; id: string; said: Talk };
export type SessionIO = (request: SessionRequest) => Promise<unknown>;

// The list for the recent conversations and the record on show. Requests
// go out one at a time, in the order asked; a reply of another shape
// changes nothing.
export function useSessions(io: SessionIO) {
  const state = reactive({
    list: [] as Head[],
    open: undefined as Session | undefined,
  });
  let alive = true,
    order: Promise<unknown> = Promise.resolve();
  function send<T>(request: SessionRequest, parse: (raw: unknown) => T) {
    const next = order.then(async () => {
      try {
        return parse(await io(request));
      } catch {
        return undefined;
      }
    });
    order = next;
    return next;
  }
  async function list() {
    const reply = await send({ kind: "list" }, sessionList);
    if (alive && reply) state.list = reply.sessions;
    return !!reply;
  }
  async function read(id: string) {
    const reply = await send({ kind: "read", id }, sessionRead);
    if (!alive || reply?.session.id !== id) return false;
    state.open = reply.session;
    // The list follows the record read last.
    const at = state.list.findIndex((s) => s.id === id);
    if (at >= 0) state.list[at] = headSchema.parse(reply.session);
    return true;
  }
  async function remove(id: string) {
    const reply = await send({ kind: "remove", id }, sessionList);
    if (!alive || !reply) return false;
    state.list = reply.sessions;
    if (state.open?.id === id) state.open = undefined;
    return true;
  }
  // A record for a conversation, which may show several at once: the one
  // on show stays as it is.
  async function load(id: string) {
    const reply = await send({ kind: "read", id }, sessionRead);
    return alive && reply?.session.id === id ? reply.session : undefined;
  }
  // What was said under each run of an automation, by run.
  async function talk(automation: string) {
    const reply = await send(
      { kind: "talk", automation },
      (raw) => talksSchema.safeParse(raw).data,
    );
    return alive ? reply?.talk : undefined;
  }
  async function say(id: string, said: Talk) {
    const reply = await send({ kind: "say", id, said }, (raw) =>
      raw && typeof raw === "object" ? true : undefined,
    );
    return alive && !!reply;
  }
  // Every run of an automation that is over, with what was said under it.
  async function erase(automation: string) {
    const reply = await send({ kind: "erase", automation }, sessionList);
    if (!alive || !reply) return false;
    state.list = reply.sessions;
    if (state.open?.automationId === automation) state.open = undefined;
    return true;
  }
  return {
    state,
    list,
    read,
    remove,
    load,
    talk,
    say,
    erase,
    dispose() {
      alive = false;
    },
  };
}
export type Sessions = ReturnType<typeof useSessions>;

export const sessionStates = {
  running: "실행 중",
  // The run going on, while it waits for the user: the allow prompt of a
  // PC program, or a question.
  approval: "허용 대기",
  asking: "응답 대기",
  done: "완료",
  check: "확인 필요",
  stopped: "중지",
  interrupted: "중단됨",
} as const;
export type SessionState = keyof typeof sessionStates;
// The state of the run going on, by its reply.
export const liveState = (reply: Pick<Reply, "state">): SessionState =>
  reply.state === "approval" || reply.state === "asking"
    ? reply.state
    : "running";
// When a run of the list started, as short as tells it from the others: the
// time on the day it ran, the date on another.
export function shortWhen(ms: number, now = Date.now()) {
  const d = new Date(ms);
  return dayOf(d) === dayOf(new Date(now))
    ? clock(d)
    : d.getMonth() + 1 + "." + d.getDate();
}
export function sessionState(
  head: Pick<Head, "reason" | "counts" | "interrupted">,
): SessionState {
  if (head.interrupted || head.reason === "interrupted") return "interrupted";
  if (!head.reason) return "running";
  if (head.counts.unsure) return "check";
  return head.reason === "finished" ? "done" : "stopped";
}
export const interruptedText = "중단됨 · 처리 여부 확인";
export const interruptedNote =
  "실행 중 앱 종료 · 마지막 단계 처리 여부 직접 확인";
// How a record ended, in a line. A failure is named by the log, which a
// record of the list has not.
export function headText(head: Head) {
  const state = sessionState(head);
  if (state === "interrupted") return interruptedText;
  if (!head.reason) return sessionStates.running;
  return endedWith(
    { reason: head.reason, kind: head.kind, log: [] },
    head.counts.unsure,
  );
}
// A record as a result. A run the app closed in the middle of ends where
// its log does, with the presses it left unconfirmed.
export function endedOf(s: Session, where: string): Ended {
  const unsure = [
    ...new Set(
      s.log.flatMap((l) =>
        l.status === "unsure" && l.step !== null ? [l.step] : [],
      ),
    ),
  ];
  const result: Result = s.result ?? {
    reason: "interrupted",
    started: s.started,
    ended: 0,
    pages: [],
    sent: 0,
    unsure,
  };
  return {
    run: { id: s.automationId, name: s.name, kind: s.kind },
    where,
    labels: s.labels,
    log: s.log,
    counts: s.counts,
    // The pages as the record shows them.
    result: { ...result, pages: s.pages },
  };
}
export function timeOf(ms: number) {
  const d = new Date(ms);
  return clock(d) + ":" + two(d.getSeconds());
}
export const answerText = (q: Asked) =>
  q.answer === null ? "응답 없음" : choiceText(q, q.answer) + " 선택";

// A card of the session. Another kind of card (a proposed step, say) takes
// its place in the same list.
export type Entry =
  | { type: "lines"; lines: Line[] }
  | { type: "question"; question: Asked }
  | { type: "page"; page: Page }
  | { type: "unread"; line: Line };
// A record told in order, as a conversation: runs of step lines, each
// question where it was asked and each page after the last line of the step
// it was read at. The log keeps its latest lines only, so questions are
// paired with their lines from the end, by kind and step; those older than
// the log open the record.
export function timeline(log: Line[], questions: Asked[], pages: Page[]) {
  const paired = new Map<number, Asked>();
  let from = questions.length;
  for (let i = log.length - 1; i >= 0; i--) {
    const line = log[i];
    if (line.status !== "asked") continue;
    for (let k = from - 1; k >= 0; k--)
      if (
        questions[k].kind === line.detail &&
        questions[k].step === line.step
      ) {
        paired.set(i, questions[k]);
        from = k;
        break;
      }
  }
  const used = new Set(paired.values());
  const entries: Entry[] = questions
    .filter((question) => !used.has(question))
    .map((question) => ({ type: "question", question }));
  const last = new Map<number | null, number>();
  log.forEach((line, i) => last.set(line.step, i));
  const placed = new Set<Page>();
  let lines: Line[] | undefined;
  const put = (entry: Entry) => {
    lines = undefined;
    entries.push(entry);
  };
  log.forEach((line, i) => {
    const question = paired.get(i);
    if (question) put({ type: "question", question });
    else if (line.detail === "unread") put({ type: "unread", line });
    else if (lines) lines.push(line);
    else entries.push({ type: "lines", lines: (lines = [line]) });
    if (last.get(line.step) !== i) return;
    for (const page of pages)
      if (page.step === line.step && !placed.has(page)) {
        placed.add(page);
        put({ type: "page", page });
      }
  });
  for (const page of pages)
    if (!placed.has(page)) entries.push({ type: "page", page });
  return entries;
}
// The record of the run going on: what the journal had when last read,
// with the question on show now, which it may not have yet.
export function withLive(questions: Asked[], q?: Question | null) {
  if (!q || questions.some((asked) => asked.id === q.id)) return questions;
  return [
    ...questions,
    {
      id: q.id,
      kind: q.kind,
      step: q.step,
      text: q.text,
      choices: q.choices,
      answer: null,
      askedAt: 0,
      answeredAt: null,
    },
  ];
}

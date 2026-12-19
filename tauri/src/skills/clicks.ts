import { z } from "zod";
import {
  addressOk,
  privateValue,
  programSchema,
  roles,
  stepEventSchema,
  stepLimit,
  type Role,
  type Step,
  type StepEvent,
  type Target,
} from "./model";

// Click labels from the native watcher of a recorded window. `name` is the
// caption of a control and may become a step. `hint` is row or plain text,
// often a vendor or a person, so it is only offered in review. Typed values
// and keystrokes never arrive here. A step made from a left click keeps the
// role, caption, automation id and page address of that press, and the skill
// keeps where it was recorded. Hints, positions and titles are never stored.
export { roles, type Role };
const text = (n: number) =>
  z
    .string()
    .max(n)
    .refine((s) => !privateValue(s) && !/[\r\n\t]/u.test(s));
const age = z.number().min(0).max(900_000);
const part = z.number().min(0).max(1).nullable();
// The watcher sends the origin and path of a page, never a query or fragment.
const pageOk = (s: string) => addressOk(s) && !/[?#]/u.test(s);
const eventSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("click"),
    ageMs: age,
    role: z.enum(roles),
    name: text(40),
    hint: text(24),
    x: part,
    y: part,
    button: z.enum(["left", "right"]),
    // One of these outside its rule is left out. The press itself is kept.
    id: stepEventSchema.shape.id.catch(undefined),
    address: z.string().refine(pageOk).optional().catch(undefined),
    // The program pressed in, when the whole PC is recorded.
    program: programSchema.optional().catch(undefined),
  }),
  z.strictObject({ kind: z.literal("screen"), ageMs: age, name: text(80) }),
]);
export type WatchEvent = z.infer<typeof eventSchema>;
export type Program = z.infer<typeof programSchema>;
// `program` owns the recorded window. It comes with the first reply of a watch.
export type Drained = {
  watching: boolean;
  events: WatchEvent[];
  program?: Program;
};
export function parseReply(raw: unknown): Drained {
  const reply = raw as {
    watching?: unknown;
    events?: unknown;
    program?: unknown;
  } | null;
  if (
    !reply ||
    typeof reply !== "object" ||
    typeof reply.watching !== "boolean" ||
    !Array.isArray(reply.events)
  )
    return { watching: false, events: [] };
  const program = programSchema.safeParse(reply.program);
  return {
    watching: reply.watching,
    events: reply.events.slice(0, 200).flatMap((event) => {
      const parsed = eventSchema.safeParse(event);
      return parsed.success ? [parsed.data] : [];
    }),
    ...(program.success && { program: program.data }),
  };
}

export type WatchRequest =
  | { kind: "start"; source: string }
  | { kind: "drain" | "pause" | "resume" | "stop" };
export type Watcher = {
  start(source: string): Promise<boolean>;
  drain(): Promise<Drained>;
  pause(): Promise<boolean>;
  resume(): Promise<boolean>;
  stop(): Promise<void>;
};
// A watch over every window of the PC but FACTOR's and the shell's.
export const desktopSource = "desktop";
// Chromium labels a captured window track `window:<HWND>:<n>`.
export const watchable = (label: string) =>
  /^window:\d{1,20}:\d{1,20}$/.test(label);
// A browser build, a lost session or a refused window all read as "not
// watching". The recording then continues with scene changes alone.
export function nativeWatcher(
  send: (request: WatchRequest) => unknown,
): Watcher {
  const ask = async (request: WatchRequest) => {
    try {
      return parseReply(await send(request));
    } catch {
      return { watching: false, events: [] };
    }
  };
  return {
    start: async (source) => (await ask({ kind: "start", source })).watching,
    drain: () => ask({ kind: "drain" }),
    pause: async () => (await ask({ kind: "pause" })).watching,
    resume: async () => (await ask({ kind: "resume" })).watching,
    stop: async () => void (await ask({ kind: "stop" })),
  };
}

export type Click = {
  at: number;
  role: Role;
  name: string;
  hint: string;
  x: number | null;
  y: number | null;
  button: "left" | "right";
  id?: string;
  address?: string;
  program?: Program;
};
export type Screen = { at: number; name: string };
const quote = (s: string) => "‘" + s + "’";
const wording: Partial<Record<Role, [left: string, right: string]>> = {
  button: [" 버튼 클릭", " 버튼 우클릭"],
  link: [" 링크 클릭", " 링크 우클릭"],
  menu: [" 메뉴 선택", " 메뉴 우클릭"],
  tab: [" 탭 선택", " 탭 우클릭"],
  check: [" 체크", " 우클릭"],
  radio: [" 선택", " 우클릭"],
  combo: [" 목록 선택", " 목록 우클릭"],
  edit: [" 입력", " 입력란 우클릭"],
  tree: [" 항목 선택", " 항목 우클릭"],
  header: [" 열 제목 클릭", " 열 제목 우클릭"],
};
// An empty result stays an unnamed step. No filler is invented for it.
export function describe(click: Pick<Click, "role" | "name" | "button">) {
  const right = click.button === "right";
  if (click.role === "password") return right ? "" : "비밀번호 입력";
  const name = click.name.trim(),
    words = wording[click.role];
  return name && words ? quote(name) + words[right ? 1 : 0] : "";
}
// A caption as the watcher reads it now: white space joined, an icon in
// front of or behind it left out. The ranges are those of the native `icon`;
// the run engine reads a caption the same way before it decides a press
// (click_watch::shown).
const icons =
  "\\s\\u2190-\\u21ff\\u2261\\u22ee-\\u22f1\\u2300-\\u23ff\\u25a0-\\u25ff\\u2600-\\u2775\\u2794-\\u27bf\\u2900-\\u297f\\u2b00-\\u2bff\\ue000-\\uf8ff\\ufe00-\\ufe0f\\u{1f000}-\\u{1f0ff}\\u{1f200}-\\u{1faff}\\u{f0000}-\\u{10ffff}";
const edges = new RegExp("^[" + icons + "]+|[" + icons + "]+$", "gu");
export const shown = (raw: string) =>
  raw.replace(/\s+/gu, " ").replace(edges, "");
// What an automation looks for when it carries out a step: the control that
// was pressed. A step saved before presses were kept says it only in its
// name, so that is read back through the table that worded it. A left click
// on one of these six is all an automation presses by itself.
const pressed = ["button", "link", "menu", "tab", "check", "radio"] as const;
export function eventOf(step: Step): StepEvent | undefined {
  if (step.event || step.from !== "click") return step.event;
  const end = step.action.lastIndexOf("’");
  const role = pressed.find(
    (role) => wording[role]?.[0] === step.action.slice(end + 1),
  );
  if (!role || !step.action.startsWith("‘")) return;
  const event = stepEventSchema.safeParse({
    role,
    name: shown(step.action.slice(1, end)),
  });
  return event.success && event.data.name ? event.data : undefined;
}
export function suggest(mark: Pick<Click, "role" | "hint" | "button">) {
  const hint = mark.hint.trim();
  if (!hint || (mark.role !== "item" && mark.role !== "text")) return "";
  return (
    quote(hint) +
    (mark.button === "right"
      ? " 우클릭"
      : mark.role === "item"
        ? " 항목 선택"
        : " 클릭")
  );
}

const browser =
  /\s[-–—|]\s(?:Google Chrome|Chrome|Chromium|Microsoft\s?Edge|Mozilla Firefox|Firefox|Naver Whale|Whale|네이버 웨일|Brave|Opera|Vivaldi)(?:\s(?:Beta|Dev|Canary|Nightly))?$/iu;
const profile =
  /\s[-–—]\s(?:개인|회사|직장|업무|학교|게스트|Personal|Work|School|Guest|(?:프로필|Profile)\s?\d{1,3})$/iu;
const tabs = /\s(?:외 페이지 \d+개|and \d+ more pages?)$/iu;
export function screenName(title: string) {
  const full = title.replace(/\s+/gu, " ").trim();
  const page = full.replace(browser, "");
  if (page === full) return full;
  return /Edge/iu.test(full.slice(page.length))
    ? page.replace(profile, "").replace(tabs, "").trim()
    : page.trim();
}

export type Mark = {
  screen: string;
  role: Role | "";
  hint: string;
  x: number | null;
  y: number | null;
  button: "left" | "right";
};
// Review-only and never stored. Keyed by the step time.
export type Trace = { marks: Record<string, Mark>; screens: Screen[] };
export type Summary = {
  clicks: number;
  scenes: number;
  steps: number;
  left: number;
};
export type Raw = {
  clicks: Click[];
  screens: Screen[];
  scenes: number[];
  steps: Step[];
};
// Seconds, and `spot` as a share of the window size. Windows reads two
// presses within 0.5 s and a few pixels as one double click, so a repeat is
// the same control pressed again within 0.6 s and 2% of the window. Anything
// slower or elsewhere is a new press, even under the same caption. A screen
// change within `settle` belongs to the press before it.
export const limits = { steps: stepLimit, repeat: 0.6, spot: 0.02, settle: 3 };
export const markKey = (at: number) => String(at);
export function screenAt(screens: Screen[], at: number) {
  let name = screens[0]?.name ?? "";
  for (const screen of screens) {
    if (screen.at > at) break;
    name = screen.name;
  }
  return name;
}
const round = (at: number) => Math.round(at * 1000) / 1000;
// An unknown position does not tell two presses apart.
const apart = (a: number | null, b: number | null) =>
  a === null || b === null ? 0 : Math.abs(a - b);
type Row = { step: Step; click?: Click };
const time = (row: Row) => row.step.at ?? Number.MAX_VALUE;
// Where a recording took place: the page of its first press on one, or else
// the program. A recording in a browser names both. One of the whole PC
// starts in the program of its first press; each step then names its own.
export function recorded(
  clicks: Click[],
  program?: Program,
): Target | undefined {
  const ordered = [...clicks].sort((a, b) => a.at - b.at);
  const first = ordered.find((click) => click.program)?.program;
  if (first) return { kind: "program", program: first };
  const address = ordered.find((click) => click.address)?.address;
  if (address) return { kind: "browser", ...(program && { program }), address };
  return program && { kind: "program", program };
}
// The control of a left click, for an automation to press again. A run
// never right-clicks, so a right click keeps none.
function eventFor({ role, name, button, id, address, program }: Click) {
  if (button === "left")
    return {
      role,
      name,
      ...(id && { id }),
      ...(address && { address }),
      ...(program && { program }),
    };
}
export const sameProgram = (a?: Program, b?: Program) =>
  a?.file.toLowerCase() === b?.file.toLowerCase();
// Over the whole PC the words of a step name its program where it changes.
export function placed(words: string, program?: Program, before?: Program) {
  return words && program && !sameProgram(program, before)
    ? quote(program.name) + "에서 " + words
    : words;
}
// Tidies one recording. A double click is one press, a screen change belongs
// to the press just before it, and a press that names nothing and changes
// nothing is left out. Marked and FACTOR steps were asked for, so they are
// all kept. Presses and scene changes fill the remaining room in time order.
export function organise(raw: Raw, limit = limits) {
  const presses: (Click & { moved: boolean })[] = [];
  let prev: Click | undefined;
  for (const click of [...raw.clicks].sort((a, b) => a.at - b.at)) {
    const repeated =
      !!prev &&
      prev.role === click.role &&
      prev.name === click.name &&
      prev.hint === click.hint &&
      prev.button === click.button &&
      click.at - prev.at <= limit.repeat &&
      apart(prev.x, click.x) <= limit.spot &&
      apart(prev.y, click.y) <= limit.spot;
    prev = click;
    if (!repeated) presses.push({ ...click, moved: false });
  }
  const worded = (c: Click) => !!describe(c) || !!suggest(c);
  // Over the whole PC the taskbar and Alt+Tab are not recorded. The screen
  // they change is told by the next press, which is in another program.
  const turned = (at: number) => {
    const next = presses.find((c) => c.at > at)?.program;
    const last = presses.filter((c) => c.at <= at).at(-1)?.program;
    return !!next && !sameProgram(next, last);
  };
  const found: Row[] = [];
  for (const at of [...raw.scenes].sort((a, b) => a - b)) {
    // Without a caption the press stays a blank step for the reviewer to name.
    const cause = presses
      .filter((c) => c.at <= at && at - c.at <= limit.settle)
      .at(-1);
    if (cause) cause.moved = true;
    else if (!turned(at))
      found.push({ step: { action: "", reason: "", from: "scene", at } });
  }
  let at: Program | undefined;
  for (const click of presses)
    if (worded(click) || click.moved) {
      const event = eventFor(click);
      const action = placed(describe(click), click.program, at);
      at = click.program ?? at;
      found.push({
        step: {
          action,
          reason: "",
          from: "click",
          at: round(click.at),
          ...(event && { event }),
        },
        click,
      });
    }
  found.sort((a, b) => time(a) - time(b));
  const asked: Row[] = raw.steps.map((step) => ({ step: { ...step } }));
  const kept = [
    ...asked.slice(0, limit.steps),
    ...found.slice(0, Math.max(0, limit.steps - asked.length)),
  ].sort((a, b) => time(a) - time(b));
  const screens: Screen[] = [];
  for (const screen of [...raw.screens].sort((a, b) => a.at - b.at)) {
    const name = screenName(screen.name);
    if (screens.at(-1)?.name !== name) screens.push({ at: screen.at, name });
  }
  const marks: Trace["marks"] = {};
  for (const { step, click } of kept) {
    if (step.at === null) continue;
    while (markKey(step.at) in marks) step.at = round(step.at + 0.001);
    marks[markKey(step.at)] = {
      screen: screenAt(screens, step.at),
      role: click?.role ?? "",
      hint: click?.hint ?? "",
      x: click?.x ?? null,
      y: click?.y ?? null,
      button: click?.button ?? "left",
    };
  }
  return {
    steps: kept.map((row) => row.step),
    trace: { marks, screens } as Trace,
    summary: {
      clicks: raw.clicks.length,
      scenes: raw.scenes.length,
      steps: kept.length,
      left: asked.length + found.length - kept.length,
    } as Summary,
  };
}
export function summaryLine(summary?: Summary) {
  if (!summary || (!summary.clicks && !summary.left)) return "";
  return (
    "클릭 " +
    summary.clicks +
    "건 · 화면 전환 " +
    summary.scenes +
    "건 → " +
    summary.steps +
    "단계로 정리" +
    (summary.left ? " · 한도 초과 " + summary.left + "단계 제외" : "")
  );
}
// Screen names worth offering as a tool. Nothing here is added on its own.
// The tool field splits on commas and middle dots, so a name is offered
// without them: one press adds one tool.
export function screenNames(trace?: Trace) {
  const names: string[] = [];
  for (const { name: title } of trace?.screens ?? []) {
    const name = title.replace(/\s*[,，·]+\s*/gu, "/").replace(/^\/|\/$/gu, "");
    if (
      name &&
      name.length <= 32 &&
      !privateValue(title) &&
      !/[@＠]|:\/\/|\p{Nd}{4}/u.test(title) &&
      !names.includes(name) &&
      names.length < 6
    )
      names.push(name);
  }
  return names;
}

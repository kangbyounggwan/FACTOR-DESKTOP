import { z } from "zod";
import { hasCredential } from "../chat-safety";
import { dayOf, validDate } from "../today";

// Only data survives review. A workflow never contains an executable action,
// a credential, the original video or an arbitrary network destination.
export function privateValue(s: string) {
  return (
    hasCredential(s) ||
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]|^data:/iu.test(
      s,
    )
  );
}
const plain = (n: number) =>
  z
    .string()
    .max(n)
    .refine((s) => !privateValue(s));
const label = (n: number) =>
  plain(n).refine((s) => !!s.trim() && !/[\r\n\t]/u.test(s));
const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const key = z
  .string()
  .regex(
    /^(?:vendor|item|quantity|unit|price|delivery|place|memo|arg[0-9]{1,2})$/,
  );
// A click step may keep which control was pressed and on which page, and a
// skill where it was recorded, so that an automation can find them again.
// A typed value, a credential and the video are still never stored.
export const roles = [
  "button",
  "link",
  "menu",
  "tab",
  "check",
  "radio",
  "combo",
  "edit",
  "tree",
  "header",
  "password",
  "item",
  "text",
  "other",
] as const;
export type Role = (typeof roles)[number];
// The native store repeats this rule: lower-case scheme, a host without
// user info, and nothing a URL parser would read differently from the text.
export function addressOk(text: string) {
  return (
    text.length <= 300 &&
    /^https?:\/\/[^/?#@]+(?:[/?#]|$)/.test(text) &&
    !/[\s\\]/u.test(text) &&
    !privateValue(text) &&
    URL.canParse(text)
  );
}
const address = z.string().refine(addressOk);
// A program by its executable's file name and the name it shows.
export const programSchema = z.strictObject({
  file: label(64).refine((s) => !/[\\/:]/.test(s)),
  name: label(60),
});
export const stepEventSchema = z.strictObject({
  role: z.enum(roles),
  name: plain(40).refine((s) => !/[\r\n\t]/u.test(s)),
  id: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/)
    .refine((s) => !/\d{4}/.test(s))
    .optional(),
  address: address.optional(),
  // The program pressed in, in a recording of the whole PC. An automation
  // goes to its window before the press.
  program: programSchema.optional(),
});
export type StepEvent = z.infer<typeof stepEventSchema>;
export const targetSchema = z.strictObject({
  kind: z.enum(["browser", "program"]),
  program: programSchema.optional(),
  address: address.optional(),
});
export type Target = z.infer<typeof targetSchema>;
const fieldSchema = z.strictObject({
  key,
  label: label(32),
  required: z.boolean(),
});
const stepSchema = z.strictObject({
  action: label(140),
  reason: plain(300),
  from: z.enum(["manual", "scene", "factor", "template", "click"]),
  at: z.number().min(0).max(14400).nullable(),
  event: stepEventSchema.optional(),
});
export type Step = z.infer<typeof stepSchema>;
export type Field = z.infer<typeof fieldSchema>;
export type Values = Record<string, string>;
const field = (key: string, caption: string, required = true): Field => ({
  key,
  label: caption,
  required,
});
export const orderFields: Field[] = [
  field("vendor", "업체명"),
  field("item", "품목·규격"),
  field("quantity", "수량"),
  field("unit", "단위"),
  field("price", "단가(원)", false),
  field("delivery", "납기일", false),
  field("place", "납품 장소", false),
  field("memo", "요청 사항", false),
];
function unique(rows: string[]) {
  return new Set(rows.map(normalize)).size === rows.length;
}
export function normalize(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}
const threshold = z.number().int().positive().max(999_999_999_999);
export const orderRuleSchema = z
  .strictObject({
    unit: label(12),
    minimum: threshold.optional(),
    pack: threshold.optional(),
    reviewAt: threshold.optional(),
  })
  .refine((r) => !!(r.minimum || r.pack || r.reviewAt));
export type OrderRules = z.infer<typeof orderRuleSchema>;
export const stepLimit = 50;
export const skillSchema = z
  .strictObject({
    id,
    name: label(60),
    dept: label(32),
    purpose: label(180),
    kind: z.enum(["purchase", "document"]),
    systems: z.array(label(32)).max(12),
    terms: z.array(label(32)).max(20),
    fields: z.array(fieldSchema).min(1).max(16),
    steps: z.array(stepSchema).min(1).max(stepLimit),
    orderRules: orderRuleSchema.optional(),
    target: targetSchema.optional(),
  })
  .refine(
    (s) =>
      unique(s.fields.map((f) => f.key)) &&
      unique(s.fields.map((f) => f.label)) &&
      unique(s.terms) &&
      unique(s.systems) &&
      (s.kind === "purchase"
        ? s.fields.length === orderFields.length &&
          s.fields.every(
            (f, i) =>
              f.key === orderFields[i].key &&
              f.label === orderFields[i].label &&
              f.required === orderFields[i].required,
          )
        : !s.orderRules && s.fields.every((f) => f.key.startsWith("arg"))),
  );
export type Skill = z.infer<typeof skillSchema>;
const date = z.string().refine(validDate);
const data = z.record(key, plain(640));
const planSchema = z.strictObject({
  id,
  skillId: id,
  values: data,
  start: date,
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  repeat: z.enum(["once", "daily", "weekdays", "weekly"]),
  lastDay: z.union([date, z.literal("")]),
  enabled: z.boolean(),
});
export type Plan = z.infer<typeof planSchema>;
// What an automation looks for in each of its runs beside its steps: days
// by a rule of the day it runs, or the entry of one field of a search bar.
export const dayRules = [
  "today",
  "yesterday",
  "this-week",
  "last-week",
  "this-month",
  "last-month",
] as const;
const conditionName = (n: number) =>
  plain(n).refine((s) => !!s.trim() && !/[\r\n\t]/u.test(s));
export const savedConditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("days"), rule: z.enum(dayRules) }),
  z.strictObject({
    kind: z.literal("field"),
    name: conditionName(40),
    value: conditionName(80),
  }),
]);
export const automationSchema = z.strictObject({
  id,
  skillId: id,
  name: label(60),
  target: targetSchema.refine((t) =>
    t.kind === "browser" ? !!t.address : !!t.program,
  ),
  start: date,
  time: planSchema.shape.time,
  repeat: z.enum(["manual", "once", "daily", "weekdays", "weekly"]),
  lastDay: planSchema.shape.lastDay,
  enabled: z.boolean(),
  signIn: z.boolean().optional(),
  conditions: z.array(savedConditionSchema).min(1).max(6).optional(),
});
export type Automation = z.infer<typeof automationSchema>;
// What leaves the review as a document or a draft: the procedure alone,
// without the place it was recorded or the controls that were pressed.
export function plainSkill(skill: Skill): Skill {
  const plain = copy(skill);
  delete plain.target;
  for (const step of plain.steps) delete step.event;
  return plain;
}
const carried = (s: Skill) => !!s.target || s.steps.some((step) => step.event);
const draftSchema = z.strictObject({
  id,
  skill: skillSchema.refine((s) => !carried(s)),
  values: data,
  created: z.number().int().nonnegative(),
  day: date,
  planId: z.union([id, z.literal("")]),
});
export type Draft = z.infer<typeof draftSchema>;
export const librarySchema = z
  .strictObject({
    v: z.literal(1),
    skills: z.array(skillSchema).max(80),
    plans: z.array(planSchema).max(40),
    drafts: z.array(draftSchema).max(100),
    automations: z.array(automationSchema).max(20).optional(),
  })
  .refine((db) => {
    const all = [...templates, ...db.skills];
    return (
      unique(all.map((s) => s.id)) &&
      unique(db.skills.map((s) => s.dept + "·" + s.name)) &&
      unique(db.plans.map((p) => p.id)) &&
      unique(db.drafts.map((d) => d.id)) &&
      unique((db.automations ?? []).map((a) => a.id)) &&
      (db.automations ?? []).every((a) =>
        db.skills.some((s) => s.id === a.skillId),
      ) &&
      db.plans.every((p) => {
        const s = all.find((s) => s.id === p.skillId);
        return !!s && !inputError(s, p.values, p.start);
      }) &&
      db.drafts.every((d) => !inputError(d.skill, d.values, d.day))
    );
  });
export type Library = z.infer<typeof librarySchema>;
export const emptyLibrary = (): Library => ({
  v: 1,
  skills: [],
  plans: [],
  drafts: [],
});
export const uid = () => "s-" + crypto.randomUUID();
const templateSteps = (pairs: string[][]): Step[] =>
  pairs.map(([action, reason]) => ({
    action,
    reason,
    from: "template",
    at: null,
  }));
export const templates: Skill[] = [
  {
    id: "purchase",
    name: "자재 발주서",
    kind: "purchase",
    dept: "구매팀",
    purpose: "업체와 수량을 바꿔 발주 초안을 준비합니다.",
    systems: ["ERP", "견적서"],
    terms: ["발주", "구매", "납기", "거래처", "발주서"],
    fields: orderFields,
    steps: templateSteps([
      [
        "거래처와 품목 확인",
        "견적서의 업체명, 품번과 규격이 구매 요청과 일치하는지 확인합니다.",
      ],
      [
        "수량과 단가 검토",
        "포장 단위와 최소 주문량을 확인합니다. 업체나 품목이 달라지면 단가를 다시 확인합니다.",
      ],
      [
        "납기와 입고 장소 확인",
        "생산 투입일 전에 입고할 수 있는지 확인합니다.",
      ],
      [
        "발주서 검토 요청",
        "최신 견적과 발주 금액을 대조하고 담당자가 검토한 다음 발주합니다.",
      ],
    ]),
  },
  {
    id: "quality",
    name: "불량 조치 요청서",
    dept: "품질팀",
    purpose: "발생 현상과 검사 근거를 정리해 조치를 요청합니다.",
    kind: "document",
    systems: ["SPC", "검사 기록"],
    terms: ["품질", "부적합", "불량", "원인 분석"],
    fields: ["품목", "발생 현상", "검사 근거", "요청 조치", "회신 기한"].map(
      (s, i) => field("arg" + i, s, i < 2),
    ),
    steps: templateSteps([
      ["발생 범위 특정", "검사 일자와 LOT를 먼저 대조합니다."],
      ["검사 근거 첨부", "확인된 측정값과 추정 원인을 구분합니다."],
      ["요청 조치 작성", "임시 조치와 회신 기한을 담당자와 확인합니다."],
    ]),
  },
  {
    id: "handover",
    name: "교대 인수인계서",
    dept: "생산팀",
    purpose: "교대마다 바뀌는 실적과 미결 사항을 인계합니다.",
    kind: "document",
    systems: ["LMS", "작업 일지"],
    terms: ["생산", "교대", "실적", "인계"],
    fields: [
      "라인·공정",
      "근무 조",
      "작업 실적",
      "미결 사항",
      "다음 조 확인 사항",
    ].map((s, i) => field("arg" + i, s, i < 2)),
    steps: templateSteps([
      ["근무 조와 실적 확인", "교대 시작·종료 시각을 기준으로 집계합니다."],
      ["미결 사항 정리", "다음 조가 인수할 내용과 담당자를 짝지어 기록합니다."],
      ["인계 전 확인", "직전 교대의 미결 사항을 빠뜨리지 않았는지 대조합니다."],
    ]),
  },
];
export const copy = <T>(obj: T): T => JSON.parse(JSON.stringify(obj));
export function newSkill(kind: Skill["kind"]): Skill {
  return {
    id: uid(),
    name: "",
    dept: "",
    purpose: "",
    kind,
    systems: [],
    terms: [],
    steps: [],
    fields:
      kind === "purchase" ? copy(orderFields) : [field("arg0", "업무 내용")],
  };
}
export function splitTags(text: string) {
  const tags: string[] = [];
  for (const t of text
    .split(/[,，·\n]+/u)
    .map((s) => s.trim())
    .filter(Boolean))
    if (!tags.some((k) => normalize(k) === normalize(t))) tags.push(t);
  return tags;
}
export const blankValues = (s: Skill): Values =>
  s.kind === "purchase" ? { unit: s.orderRules?.unit || "개" } : {};
export const won = (n: number) => n.toLocaleString("ko-KR") + "원";
export function integer(value = "") {
  if (!/^(?:0|[1-9]\d{0,11}|[1-9]\d{0,2}(?:,\d{3}){1,3})$/u.test(value.trim()))
    return;
  const n = Number(value.replace(/,/g, ""));
  return Number.isSafeInteger(n) ? n : undefined;
}
export function amount(v: Values) {
  const q = integer(v.quantity),
    p = integer(v.price);
  if (!q || p === undefined || !Number.isSafeInteger(q * p)) return undefined;
  return q * p;
}
export function ruleLabels(skill: Skill) {
  const r = skill.orderRules;
  if (!r) return [];
  return [
    r.minimum && "최소 주문량 " + r.minimum.toLocaleString("ko-KR") + r.unit,
    r.pack && "포장 단위 " + r.pack.toLocaleString("ko-KR") + r.unit,
    r.reviewAt && won(r.reviewAt) + " 이상 별도 검토",
  ].filter((t): t is string => typeof t === "string");
}
// These checks are advisory. They never change the quantity, infer a
// currency conversion, grant approval or place an order.
export function checkOrder(skill: Skill, values: Values) {
  const r = skill.orderRules;
  const findings: string[] = [];
  if (!r) return findings;
  const n = integer(values.quantity),
    total = amount(values);
  if (n && (r.minimum || r.pack)) {
    if (normalize(values.unit || "") !== normalize(r.unit)) {
      findings.push(
        "기준 단위는 ‘" +
          r.unit +
          "’입니다. 현재 단위의 최소 주문량과 포장 단위를 다시 확인하세요.",
      );
    } else {
      if (r.minimum && n < r.minimum)
        findings.push(
          "최소 주문량 " +
            r.minimum.toLocaleString("ko-KR") +
            r.unit +
            "보다 " +
            (r.minimum - n).toLocaleString("ko-KR") +
            r.unit +
            " 적습니다.",
        );
      if (r.pack && n % r.pack)
        findings.push(
          "포장 단위 " +
            r.pack.toLocaleString("ko-KR") +
            r.unit +
            "의 배수가 아닙니다. " +
            (n % r.pack).toLocaleString("ko-KR") +
            r.unit +
            "의 낱개 공급 여부를 확인하세요.",
        );
    }
  }
  if (r.reviewAt && total !== undefined && total >= r.reviewAt)
    findings.push(
      "발주 금액이 " +
        won(r.reviewAt) +
        " 이상입니다. 담당자에게 별도 검토를 요청하세요.",
    );
  return findings;
}
export function inputError(s: Skill, v: Values, day: string): string {
  if (!validDate(day)) return "작성일을 확인해 주세요.";
  if (Object.keys(v).some((k) => !s.fields.some((f) => f.key === k)))
    return "입력 항목이 변경됐습니다. 다시 작성해 주세요.";
  for (const f of s.fields) {
    const text = (v[f.key] ?? "").trim();
    if (f.required && !text) return f.label + " 항목을 입력해 주세요.";
    if (privateValue(text)) return "비밀번호와 인증 정보는 저장할 수 없습니다.";
    if (
      text.length > fieldLimit(f.key) ||
      (!multiline(f.key) && /[\r\n]/.test(text))
    )
      return f.label + " 값을 확인해 주세요.";
  }
  if (s.kind === "purchase") {
    if (!integer(v.quantity)) return "수량은 1 이상의 정수로 입력해 주세요.";
    if (v.price?.trim() && amount(v) === undefined)
      return "원 단위 정수로 단가를 입력하고 금액 범위를 확인해 주세요.";
    if (v.delivery && (!validDate(v.delivery) || v.delivery < day))
      return "납기일은 작성일과 같거나 이후여야 합니다.";
  }
  return "";
}
export const multiline = (k: string) => k === "memo" || k.startsWith("arg");
export const fieldLimit = (k: string) =>
  multiline(k) ? 640 : k === "unit" ? 12 : 90;
export function draftText(s: Skill, v: Values, day: string) {
  const lines = [
    (s.kind === "purchase" ? "발주서" : s.name) + " 초안",
    s.dept + " · 작성일 " + day,
    "",
  ];
  for (const f of s.fields) {
    if (f.key === "unit") continue;
    const value = (v[f.key] ?? "").trim();
    let result = value || "미입력";
    if (f.key === "quantity" && integer(value))
      result = integer(value)!.toLocaleString("ko-KR") + (v.unit || "");
    if (f.key === "price" && integer(value) !== undefined)
      result = won(integer(value)!);
    lines.push(f.label.replace("(원)", "") + "  " + result);
    if (f.key === "price")
      lines.push(
        "금액  " +
          (amount(v) !== undefined ? won(amount(v)!) : "단가·수량 확인 필요"),
      );
  }
  if (s.kind === "purchase")
    lines.push(
      "",
      "입력한 단가 기준입니다. 세액과 운송비를 별도로 더하지 않았습니다.",
    );
  return lines.join("\n");
}
export function timestr(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds) % 60]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
export const repeatNames = {
  once: "한 번",
  daily: "매일",
  weekdays: "평일",
  weekly: "매주",
} as const;
export function clock(d: Date) {
  return [d.getHours(), d.getMinutes()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export function shift(day: string, n: number) {
  const d = new Date(day + "T12:00:00");
  d.setDate(d.getDate() + n);
  return dayOf(d);
}
function matches(p: Plan, day: string) {
  const weekday = (s: string) => new Date(s + "T12:00:00").getDay();
  return (
    day >= p.start &&
    (p.repeat === "daily" ||
      (p.repeat === "once"
        ? p.start === day
        : p.repeat === "weekdays"
          ? ![0, 6].includes(weekday(day))
          : weekday(day) === weekday(p.start)))
  );
}
// Respect the machine's wall clock and only prepare the latest missed occurrence.
// Revisiting the same minute after sleep or a DST change cannot duplicate a draft.
export function due(p: Plan, now: Date) {
  if (!p.enabled) return "";
  const end = clock(now) >= p.time ? dayOf(now) : shift(dayOf(now), -1);
  if (p.repeat === "once") return !p.lastDay && p.start <= end ? p.start : "";
  for (let i = 0; i < 7; i++) {
    const day = shift(end, -i);
    if (day <= p.lastDay || day < p.start) break;
    if (matches(p, day)) return day;
  }
  return "";
}
export function nextAt(p: Plan, now: Date) {
  if (!p.enabled)
    return p.repeat === "once" && p.lastDay ? "완료" : "일시 중지";
  let d = p.start > dayOf(now) ? p.start : dayOf(now);
  for (let i = 0; i <= 7; i++, d = shift(d, 1)) {
    if (
      d > p.lastDay &&
      matches(p, d) &&
      (d > dayOf(now) || p.time > clock(now))
    )
      return d + " " + p.time;
  }
  return "준비 중";
}
export function scheduleText(p: Plan) {
  return p.repeat === "weekly"
    ? "매주 " +
        "일월화수목금토"[new Date(p.start + "T12:00:00").getDay()] +
        "요일"
    : repeatNames[p.repeat];
}
export function planDraft(
  src: Library,
  skill: Skill,
  values: Values,
  when: Pick<Plan, "start" | "repeat" | "time">,
  now: Date,
  editId = "",
): { error: string; library?: Library } {
  // A saved draft keeps the procedure alone, without where the skill was
  // recorded or what was pressed: the procedures are compared.
  const active = [...src.skills, ...templates].find((s) => s.id === skill.id);
  if (
    !active ||
    JSON.stringify(skillSchema.parse(plainSkill(active))) !==
      JSON.stringify(skillSchema.parse(plainSkill(skill)))
  )
    return {
      error: "이전 버전의 스킬입니다. 목록에서 최신 스킬을 열어 예약하세요.",
    };
  const previous = editId ? src.plans.find((p) => p.id === editId) : undefined;
  if (editId && (!previous || previous.skillId !== skill.id))
    return { error: "예약이 변경됐습니다. 목록에서 다시 확인하세요." };
  const { start, time, repeat } = when;
  if (
    !validDate(start) ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    start < dayOf(now) ||
    (start === dayOf(now) && time <= clock(now))
  )
    return { error: "예약 시작 시각은 현재 시각보다 뒤로 지정해 주세요." };
  const fields = copy(values);
  if (repeat !== "once" && skill.kind === "purchase") delete fields.delivery;
  const error = inputError(skill, fields, start);
  if (error)
    return {
      error: error.includes("납기일")
        ? "납기일은 예약 시작일과 같거나 이후여야 합니다."
        : error,
    };
  if (
    src.plans.some(
      (p) =>
        p.id !== editId &&
        p.enabled &&
        p.skillId === skill.id &&
        p.start === start &&
        p.repeat === repeat &&
        p.time === time &&
        skill.fields.every(
          (f) =>
            (fields[f.key] || "").trim() === (p.values[f.key] || "").trim(),
        ),
    )
  )
    return { error: "같은 내용과 시각으로 이미 예약했습니다." };
  const library = copy(src);
  const plan: Plan = {
    id: editId || uid(),
    skillId: skill.id,
    values: fields,
    start,
    time,
    repeat,
    enabled: true,
    lastDay: "",
  };
  if (previous)
    library.plans[library.plans.findIndex((p) => p.id === editId)] = plan;
  else library.plans.unshift(plan);
  return { error: "", library };
}
export function runDue(src: Library, now: Date) {
  const library = copy(src),
    ready: Draft[] = [];
  let full = false;
  for (const plan of library.plans) {
    const day = due(plan, now);
    if (!day) continue;
    if (library.drafts.length >= 100) {
      full = true;
      continue;
    }
    const skill = [...library.skills, ...templates].find(
      (s) => s.id === plan.skillId,
    );
    if (!skill) continue;
    const values = copy(plan.values);
    if (
      skill.kind === "purchase" &&
      (plan.repeat !== "once" || values.delivery < dayOf(now))
    )
      delete values.delivery;
    const draft = {
      id: uid(),
      skill: plainSkill(skill),
      values,
      created: now.getTime(),
      day: dayOf(now),
      planId: plan.id,
    };
    plan.lastDay = day;
    if (plan.repeat === "once") plan.enabled = false;
    library.drafts.unshift(draft);
    ready.push(draft);
  }
  return { library, ready, full };
}

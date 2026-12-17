// Step proposals from Claude Code or Codex, applied to a copy of a skill.
// A proposal only adds steps or changes the text of existing ones; it never
// removes a step or touches a recorded click. Inserted steps are manual
// steps whose event names the control, with no id and no address. Nothing
// here saves: the caller shows the result and saves on the user's word.
import type { Proposal, SkillItem } from "../agent-link";
import { eventOf } from "./clicks";
import {
  copy,
  skillSchema,
  stepLimit,
  type Skill,
  type Step,
  type StepEvent,
} from "./model";

// A skill a session drafts from nothing: shared as 새 스킬 without a step,
// the same object for the same id, so that its revision holds after a
// reload. Its proposals open in review as a new skill.
const draftPrefix = "new-";
export const isDraft = (id: string) => id.startsWith(draftPrefix);
export const draftId = () => draftPrefix + crypto.randomUUID();
export function draftSkill(id: string): Skill {
  return {
    id,
    name: "새 스킬",
    dept: "",
    purpose: "",
    kind: "document",
    systems: [],
    terms: [],
    fields: [{ key: "arg0", label: "업무 내용", required: true }],
    steps: [],
  };
}
// A note that is plainly a name, as a session may give its draft one: one
// short line of words, no sentence.
export function noteName(note: string) {
  const name = note.trim();
  return name.length >= 2 &&
    name.length <= 30 &&
    /^[\p{L}\p{N}][\p{L}\p{N} ·()-]*$/u.test(name) &&
    !/(?:다|요)$/u.test(name)
    ? name
    : "";
}
/** The card's word for an edit refused because its wording names another
 * control than the step presses. */
export const controlText = "클릭 대상을 바꾸는 수정 · 적용 안 함";
/** The share line once a proposal applied here changed the skill that the
 * session opened last shared: what it proposes now is refused. */
export const staleText = "스킬 변경됨 · 추가 요청은 다시 열기";

// Keys in a fixed order, so one skill gives one revision however its object
// was put together.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>);
  return Object.fromEntries(
    entries
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]),
  );
}

/** The version of a skill a proposal was made against: SHA-256 of its JSON
 * with the keys in order. */
export async function revisionOf(skill: Skill) {
  const data = new TextEncoder().encode(JSON.stringify(canonical(skill)));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** The skill as shared with a session: its steps in order, a recorded click
 * as the kind and name of its control only, also one saved before presses
 * were kept, whose wording names it. */
export function skillItem(skill: Skill, revision: string): SkillItem {
  return {
    kind: "skill",
    skillId: skill.id,
    revision,
    title: skill.name,
    purpose: skill.purpose,
    steps: skill.steps.map((step, i) => {
      const event = eventOf(step);
      return {
        n: i + 1,
        action: step.action,
        reason: step.reason,
        ...(event?.name.trim() ? { role: event.role, name: event.name } : {}),
      };
    }),
  };
}

/** The controls a proposed step may press, as FACTOR's tool allows. */
export const proposalRoles: readonly string[] = [
  "button",
  "link",
  "menu",
  "tab",
  "check",
  "radio",
];

export type Merged =
  | {
      ok: true;
      skill: Skill;
      /** Positions, from 0, of the inserted steps in the new list. */
      added: number[];
      /** Positions, from 0, of the changed steps in the new list. */
      edited: number[];
    }
  | { ok: false; reason: "changed" | "invalid" | "other" | "control" };

// The control a wording names, read as a recorded click's name is read.
const named = (action: string) =>
  eventOf({ action, reason: "", from: "click", at: null });
const same = (a: StepEvent, b: StepEvent) =>
  a.role === b.role && a.name === b.name;

/** Edits first, by the numbers the proposal saw; then the new steps after
 * step `after`, or at the end. The result must pass the skill schema; a
 * draft's steps alone must, its name and the rest being the user's to give
 * in review. A click step saved before presses were kept names its control
 * in its wording only: that control is kept on the step first, so that no
 * edit of the wording moves the press. An edit whose wording names another
 * control than the step presses is refused. */
export function merge(skill: Skill, proposal: Proposal): Merged {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (skill.id !== proposal.skillId) return { ok: false, reason: "other" };
  const next = copy(skill);
  for (const step of next.steps)
    if (step.from === "click" && !step.event) {
      const event = eventOf(step);
      if (event) step.event = event;
    }
  const count = next.steps.length;
  const seen = new Set<number>();
  for (const edit of proposal.edits) {
    const step = next.steps[edit.n - 1];
    if (!step || seen.has(edit.n)) return invalid;
    seen.add(edit.n);
    if (edit.action !== undefined) {
      const read = step.event && named(edit.action);
      if (step.event && read && !same(read, step.event))
        return { ok: false, reason: "control" };
      step.action = edit.action;
    }
    if (edit.reason !== undefined) step.reason = edit.reason;
  }
  const at = proposal.after ?? count;
  if (!Number.isInteger(at) || at < 0 || at > count) return invalid;
  if (proposal.add.some((add) => !proposalRoles.includes(add.role)))
    return invalid;
  const inserted: Step[] = proposal.add.map((add) => ({
    action: add.action,
    reason: add.reason ?? "",
    from: "manual",
    at: null,
    event: { role: add.role, name: add.name },
  }));
  next.steps.splice(at, 0, ...inserted);
  if (next.steps.length > stepLimit) return invalid;
  const checked = isDraft(skill.id)
    ? skillSchema.shape.steps.safeParse(next.steps).success
      ? { success: true as const, data: next }
      : { success: false as const }
    : skillSchema.safeParse(next);
  if (!checked.success) return invalid;
  return {
    ok: true,
    skill: checked.data,
    added: inserted.map((_, i) => at + i),
    edited: [...seen].map((n) =>
      n - 1 >= at ? n - 1 + inserted.length : n - 1,
    ),
  };
}

/** The proposal applied to a copy of the skill as it stands now, refused
 * when the skill changed after it was shared. */
export async function applyProposal(
  skill: Skill,
  proposal: Proposal,
): Promise<Merged> {
  if (skill.id !== proposal.skillId) return { ok: false, reason: "other" };
  if ((await revisionOf(skill)) !== proposal.revision)
    return { ok: false, reason: "changed" };
  return merge(skill, proposal);
}

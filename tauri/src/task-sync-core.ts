// Only these data fields participate in sharing. No draft text, history,
// account settings, tokens or commands cross the schedule boundary.
import type { Todo } from "./today";

export type SyncAction =
  | "start"
  | "claim"
  | "confirm"
  | "cancel"
  | "retry"
  | "unlink"
  | "local"
  | "remote";
export type SyncPhase =
  "off" | "unavailable" | "invite" | "claim" | "linked" | "conflict";
export type TaskRequest = {
  op: "status" | "start" | "claim" | "confirm" | "cancel" | "sync" | "unlink";
  ticket?: string;
  code?: string;
  pin?: string;
  link?: string;
  revision?: number;
  items?: Todo[];
};
export type TaskResult = {
  state:
    "off" | "invite" | "claim" | "pending" | "linked" | "unavailable" | "error";
  ticket?: string;
  code?: string;
  pin?: string;
  ttl?: number;
  link?: string;
  revision?: number;
  items?: Todo[];
  stale?: boolean;
  kind?: string;
};
export const validLink = (text: unknown): text is string =>
  typeof text === "string" && /^[a-f0-9]{32}$/.test(text);
const date = (v: string) => {
  if (
    typeof v !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    v.startsWith("0000")
  )
    return false;
  const d = new Date(v + "T12:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(v);
};
export function snapshot(input: Todo[]): Todo[] {
  if (!Array.isArray(input) || input.length > 100) throw new Error("limit");
  const seen = new Set<string>();
  return input.map((t) => {
    if (
      !t ||
      typeof t.id !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(t.id) ||
      seen.has(t.id) ||
      typeof t.title !== "string" ||
      !t.title.trim() ||
      t.title.length > 160 ||
      /[\p{Cc}\p{Cs}\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u.test(
        t.title,
      ) ||
      typeof t.time !== "string" ||
      (t.time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t.time)) ||
      typeof t.daily !== "boolean" ||
      (!t.time && (t.daily || t.snoozeUntil || t.dismissedOn)) ||
      (t.dated !== undefined && typeof t.dated !== "boolean") ||
      !date(t.firstOn) ||
      (t.completedOn !== "" && !date(t.completedOn)) ||
      (t.dismissedOn !== "" && !date(t.dismissedOn)) ||
      !Number.isSafeInteger(t.snoozeUntil) ||
      t.snoozeUntil < 0 ||
      t.snoozeUntil > 253402300799999
    )
      throw new Error("invalid");
    seen.add(t.id);
    return {
      id: t.id,
      title: t.title,
      time: t.time,
      daily: t.daily,
      dated: !!t.dated,
      firstOn: t.firstOn,
      completedOn: t.completedOn,
      dismissedOn: t.dismissedOn,
      snoozeUntil: t.snoozeUntil,
    };
  });
}
function equal(a: Todo | undefined, b: Todo | undefined) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.id === b.id &&
      a.title === b.title &&
      a.time === b.time &&
      a.daily === b.daily &&
      !!a.dated === !!b.dated &&
      a.firstOn === b.firstOn &&
      a.completedOn === b.completedOn &&
      a.dismissedOn === b.dismissedOn &&
      a.snoozeUntil === b.snoozeUntil)
  );
}
export function identical(a: Todo[], b: Todo[]) {
  return a.length === b.length && a.every((x, i) => equal(x, b[i]));
}
function occurrence(t: Todo) {
  return JSON.stringify([
    t.title.trim().replace(/\s+/gu, " ").normalize("NFC"),
    t.firstOn,
    t.time,
    t.daily,
  ]);
}
// Three-way reconciliation against the last acknowledged list. No client
// clock decides which edit wins. Unrelated additions and edits survive either
// user choice. A delete concurrent with an edit is explicitly a conflict.
export function reconcile(
  base: Todo[],
  local: Todo[],
  remote: Todo[],
  choice?: "local" | "remote",
) {
  const byID = (arr: Todo[]) => new Map(arr.map((t) => [t.id, t]));
  const before = byID(base),
    here = byID(local),
    there = byID(remote);
  const rows: Todo[] = [];
  const collisions: string[] = [];
  const taken = new Set<string>();
  const newRemote = new Map(
    remote.filter((t) => !before.has(t.id)).map((t) => [occurrence(t), t]),
  );
  const conflicts = (id: string) => {
    collisions.push(id);
    return choice !== "remote";
  };
  // Preserve requested order when possible. Insert independent remote rows
  // even when the other client removed every existing row.
  for (const id of new Set([...here.keys(), ...there.keys()])) {
    const old = before.get(id),
      mine = here.get(id),
      other = there.get(id);
    if (!old && mine && !other) {
      const twin = newRemote.get(occurrence(mine));
      if (twin && !taken.has(twin.id) && !here.has(twin.id)) {
        rows.push({
          ...mine,
          id: twin.id,
          dated: !!(mine.dated || twin.dated),
          completedOn:
            mine.completedOn > twin.completedOn
              ? mine.completedOn
              : twin.completedOn,
          dismissedOn:
            mine.dismissedOn > twin.dismissedOn
              ? mine.dismissedOn
              : twin.dismissedOn,
          snoozeUntil:
            mine.completedOn || twin.completedOn
              ? 0
              : Math.max(mine.snoozeUntil, twin.snoozeUntil),
        });
        taken.add(twin.id);
        continue;
      }
    }
    if (taken.has(id)) continue;
    let result: Todo | undefined;
    if (equal(mine, other) || equal(old, other)) result = mine;
    else if (equal(old, mine)) result = other;
    else if (old && mine && other) {
      // Renaming a task can safely coincide with checking it off. Treat
      // rescheduling, snoozing, and completion as one occurrence state.
      const sameDate = (a: Todo, b: Todo) => equal({ ...a, title: b.title }, b);
      const titleCollision =
        mine.title !== other.title &&
        old.title !== mine.title &&
        old.title !== other.title;
      const dateCollision =
        !sameDate(mine, other) && !sameDate(old, mine) && !sameDate(old, other);
      const pick = titleCollision || dateCollision ? conflicts(id) : true;
      const title = titleCollision
        ? pick
          ? mine.title
          : other.title
        : mine.title === old.title
          ? other.title
          : mine.title;
      const schedule = dateCollision
        ? pick
          ? mine
          : other
        : sameDate(mine, old)
          ? other
          : mine;
      result = { ...schedule, title };
    } else result = conflicts(id) ? mine : other;
    if (result) rows.push({ ...result });
  }
  return { rows, collisions };
}

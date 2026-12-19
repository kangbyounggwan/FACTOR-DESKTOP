import { computed, onBeforeUnmount, onMounted, ref } from "vue";

export type Todo = {
  id: string;
  title: string;
  time: string;
  daily: boolean;
  // A future, date-only commitment remains durable on its due day.
  dated?: boolean;
  firstOn: string;
  completedOn: string;
  dismissedOn: string;
  snoozeUntil: number;
};

export type ScheduleSnapshot = { revision: string; items: Todo[] };
export type TodayServices = {
  // Native code resolves an opaque login generation to the account partition.
  scopeLabel?: () => string;
  createId?: () => string;
  store: (
    generation: number | null,
    update?: ScheduleSnapshot,
  ) => Promise<ScheduleSnapshot>;
  attention: () => void;
  watchClock?: (tick: () => void) => () => void;
  wakeAfter?: (ms: number, tick: () => void) => () => void;
};
export const maxTitle = 160;
export const maxItems = 100;
const two = (n: number) => String(n).padStart(2, "0");
export const taskTitle = (input: string) => input.replace(/\s+/gu, " ").trim();
export const dayOf = (d: Date) =>
  [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join("-");
const clockOf = (d: Date) => two(d.getHours()) + ":" + two(d.getMinutes());
// The scheduler operates at minute precision in the user's local calendar.
// A task in the current minute should still produce its normal reminder.
export function pastSlot(date: string, time: string, now: Date) {
  const day = dayOf(now);
  return (
    (date || day) < day ||
    ((!date || date === day) && !!time && time < clockOf(now))
  );
}
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minute = 60000;
function nextDay(d: Date) {
  const next = new Date(d.getTime());
  next.setDate(next.getDate() + 1);
  return dayOf(next);
}

export function validDate(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const atNoon = new Date(value + "T12:00:00");
  return atNoon.getFullYear() > 0 && dayOf(atNoon) === value;
}
function stored(t: Todo) {
  return !!(t.daily || t.time || t.dated);
}
export function findOccurrence(
  items: Todo[],
  input: string,
  time: string,
  date: string,
  daily: boolean,
  ignoreId?: string,
) {
  const title = taskTitle(input).normalize("NFC");
  return items.find(
    (t) =>
      t.id !== ignoreId &&
      t.time === time &&
      t.title.normalize("NFC") === title &&
      (!date ||
        (t.daily && daily) ||
        t.firstOn === date ||
        (t.daily && t.firstOn < date) ||
        (daily && t.firstOn > date)),
  );
}
export function titleError(
  items: Todo[],
  text: string,
  ignoreId?: string,
  time = "",
  firstOn = "",
  daily = false,
) {
  const title = taskTitle(text);
  if (!title) return "할 일을 입력하세요.";
  if (title.length > maxTitle) return "160자 이내로 줄여 주세요.";
  if (
    /[\p{Cc}\p{Cs}\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u.test(
      title,
    )
  )
    return "제목에서 특수 제어 문자를 지워 주세요.";
  if (findOccurrence(items, text, time, firstOn, daily, ignoreId))
    return "이미 목록에 있는 할 일입니다.";
  if (!ignoreId && items.length >= maxItems)
    return "할 일은 100개까지 담을 수 있습니다.";
  return "";
}

// Only explicit user actions are reported. Server sync, reload and clock
// changes must not appear as actions in a recording.
export function useToday(
  io?: TodayServices,
  account?: number,
  onTask?: (action: "add" | "edit" | "done" | "restore" | "remove") => void,
) {
  // While paired, the FACTOR list is a separate namespace. Nothing from
  // the other account goes into the old PC/employee store, including untimed
  // tasks that were previously session-only. Restore that store on unlink.
  const shared = ref(false);
  let privateSession: Todo[] = [];
  let notifyShared: (() => void) | undefined;
  function useShared(rows: Todo[], notify: () => void) {
    if (!shared.value) {
      privateSession = items.value
        .filter((t) => !stored(t))
        .map((t) => ({ ...t }));
      clearScope();
      shared.value = true;
    }
    notifyShared = notify;
    const date = dayOf(new Date());
    items.value = rows
      .filter((row) => row.daily || !row.completedOn || row.completedOn >= date)
      .map((row) => ({
        ...row,
        completedOn: row.daily && row.completedOn < date ? "" : row.completedOn,
      }));
    syncClock();
  }
  async function leaveShared() {
    if (!shared.value) return;
    shared.value = false;
    notifyShared = undefined;
    items.value = privateSession;
    privateSession = [];
    await activate(generation.value);
  }
  const now = ref(new Date());
  const items = ref<Todo[]>([]);
  const draft = ref("");
  const draftTime = ref("");
  const draftDate = ref("");
  const draftDaily = ref(false);
  const day = computed(() => dayOf(now.value));
  const dateLabel = computed(() =>
    now.value.toLocaleDateString("ko-KR", {
      month: "long",
      day: "numeric",
      weekday: "short",
    }),
  );
  const generation = ref<number | null>(null);
  const scopeLabel = computed(
    () =>
      io?.scopeLabel?.() ??
      (account !== undefined
        ? "FACTOR 계정"
        : generation.value === null
          ? "Windows 계정"
          : "로그인 계정"),
  );
  const storageIssue = ref("");
  const loading = ref(false);
  const saving = ref(false);
  let epoch = 0;
  let revision: string | undefined;
  let dirty = false;
  let conflict = false;
  let alive = true;
  let cancelWake: (() => void) | undefined;
  const notified = new Set<string>();

  // Compare local calendar days, not elapsed multiples of 24 hours. Unfinished
  // one-offs keep their original day. A daily row is one reusable template.
  function dueDay(t: Todo) {
    return t.daily && t.firstOn < day.value ? day.value : t.firstOn;
  }
  function dueAt(t: Todo) {
    if (!t.time) return Infinity;
    const standard = new Date(dueDay(t) + "T" + t.time + ":00").getTime();
    // Do not let a missed snooze from yesterday hide today's next occurrence.
    if (
      t.snoozeUntil &&
      (!t.daily ||
        t.dismissedOn === day.value ||
        (dayOf(new Date(t.snoozeUntil)) === day.value &&
          standard > now.value.getTime()))
    )
      return t.snoozeUntil;
    return standard;
  }
  function isDue(t: Todo) {
    return !t.completedOn && dueAt(t) <= now.value.getTime();
  }
  function when(t: Todo) {
    if (t.completedOn)
      return !t.daily && t.firstOn < day.value
        ? t.firstOn.startsWith(day.value.slice(0, 4))
          ? t.firstOn.slice(5).replace("-", "/")
          : t.firstOn
        : "";
    if (!t.time) {
      if (t.firstOn === day.value) return "";
      if (t.firstOn === nextDay(now.value)) return "내일";
      return (
        (t.firstOn.startsWith(day.value.slice(0, 4))
          ? t.firstOn.slice(5).replace("-", "/")
          : t.firstOn) + (t.firstOn < day.value ? " 지남" : "")
      );
    }
    const due = dueAt(t);
    if (t.snoozeUntil && due === t.snoozeUntil && due > now.value.getTime())
      return clockOf(new Date(due)) + " 다시 알림";
    const date = dayOf(new Date(due));
    if (date > day.value)
      return date === nextDay(now.value)
        ? t.daily
          ? "내일 시작"
          : "내일"
        : date.startsWith(day.value.slice(0, 4))
          ? date.slice(5).replace("-", "/")
          : date;
    if (date < day.value) return date.slice(5).replace("-", "/") + " 지남";
    const delta =
      Math.floor(due / minute) - Math.floor(now.value.getTime() / minute);
    if (!delta) return "지금";
    const n = Math.abs(delta);
    const label = [
      n >= 60 ? Math.floor(n / 60) + "시간" : "",
      n % 60 ? (n % 60) + "분" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return label + (delta > 0 ? " 남음" : " 지남");
  }
  const completed = computed(() => items.value.filter((t) => !!t.completedOn));
  const pending = computed(() =>
    items.value
      .filter((t) => !t.completedOn)
      .sort((a, b) => {
        const order = (t: Todo) =>
          t.time ? dueAt(t) : new Date(dueDay(t) + "T23:59:59").getTime();
        return order(a) - order(b);
      }),
  );
  const alerts = computed(() =>
    pending.value.filter(
      (t) => isDue(t) && (t.dismissedOn !== dueDay(t) || !!t.snoozeUntil),
    ),
  );
  function announce() {
    const active = new Set(alerts.value.map((t) => t.id));
    for (const id of notified) if (!active.has(id)) notified.delete(id);
    const fresh = [...active].filter((id) => !notified.has(id));
    for (const id of fresh) notified.add(id);
    if (fresh.length) io?.attention();
    // A snooze can expire between minute boundaries. Use an exact foreground
    // wake in the last minute, alongside the native pulse and resume checks.
    cancelWake?.();
    cancelWake = undefined;
    const next = pending.value.find((item) => item.time && !isDue(item));
    if (next) {
      const delay = dueAt(next) - now.value.getTime();
      if (delay > 0 && delay <= minute)
        cancelWake = io?.wakeAfter?.(delay, syncClock);
    }
  }
  function syncClock() {
    if (!alive) return;
    const prev = day.value;
    now.value = new Date();
    if (day.value !== prev) {
      const pruned = items.value.some(
        (t) =>
          !t.daily &&
          stored(t) &&
          !!t.completedOn &&
          t.completedOn !== day.value,
      );
      items.value = items.value.filter(
        (t) => t.daily || !t.completedOn || t.completedOn === day.value,
      );
      for (const t of items.value)
        if (t.daily && t.completedOn && t.completedOn !== day.value)
          t.completedOn = "";
      notified.clear();
      if (shared.value) notifyShared?.();
      else if (pruned && io && revision !== undefined) {
        dirty = true;
        void flush();
      }
    }
    announce();
  }
  // Only scheduled rows cross IPC. Keep one write in flight and coalesce rapid
  // edits. A late load/save from an old identity can never populate a new one.
  async function flush() {
    if (!io || !dirty || saving.value || revision === undefined || conflict)
      return;
    const ticket = epoch;
    saving.value = true;
    storageIssue.value = "";
    try {
      while (dirty && ticket === epoch) {
        dirty = false;
        const update = {
          revision,
          items: items.value.filter(stored).map((t) => ({ ...t })),
        };
        const result = await io.store(generation.value, update);
        if (ticket !== epoch) return;
        revision = result.revision;
      }
    } catch (error) {
      if (ticket !== epoch) return;
      dirty = true;
      conflict = String(error).includes("TODAY_CONFLICT");
      storageIssue.value = conflict
        ? "다른 창에서 일정이 바뀌었습니다. 다시 시도하면 이 창의 미저장 변경을 버리고 최신 일정을 불러옵니다."
        : "일정을 저장하지 못했습니다. 창을 닫기 전에 다시 시도하세요.";
    } finally {
      if (ticket === epoch) saving.value = false;
    }
  }
  function changed(persist: boolean) {
    if (shared.value) {
      announce();
      notifyShared?.();
      return;
    }
    announce();
    if (persist && io) {
      dirty = true;
      void flush();
    }
  }
  function clearScope() {
    cancelWake?.();
    cancelWake = undefined;
    epoch++;
    revision = undefined;
    conflict = dirty = loading.value = saving.value = false;
    storageIssue.value = "";
    notified.clear();
  }
  async function activate(scope: number | null, refresh = false) {
    if (shared.value) return;
    clearScope();
    generation.value = scope;
    items.value = items.value.filter((t) => !stored(t));
    if (!refresh) draftDaily.value = false;
    syncClock();
    if (!io || !alive) return;
    const ticket = epoch;
    loading.value = true;
    try {
      const loaded = await io.store(scope);
      if (ticket !== epoch) return;
      revision = loaded.revision;
      syncClock();
      for (const entry of loaded.items) {
        if (
          !entry.daily &&
          entry.completedOn &&
          entry.completedOn !== day.value
        ) {
          dirty = true;
          continue;
        }
        items.value.push({
          ...entry,
          completedOn: entry.completedOn === day.value ? day.value : "",
        });
      }
      announce();
      if (dirty) void flush();
    } catch (error) {
      if (ticket === epoch)
        storageIssue.value = String(error).includes("TODAY_IDENTITY")
          ? "계정을 확인하지 못했습니다. 다시 로그인해야 일정을 사용할 수 있습니다."
          : "일정을 불러오지 못했습니다. 시간 없는 오늘 할 일은 이 창에서 계속 쓸 수 있습니다.";
    } finally {
      if (ticket === epoch) loading.value = false;
    }
  }
  function retry() {
    if (conflict || revision === undefined) return activate(generation.value);
    return flush();
  }
  function reset() {
    shared.value = false;
    privateSession = [];
    notifyShared = undefined;
    clearScope();
    generation.value = null;
    items.value = [];
    draft.value = draftTime.value = draftDate.value = "";
    draftDaily.value = false;
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopClock: (() => void) | undefined;
  onMounted(() => {
    void activate(account ?? null);
    timer = setInterval(syncClock, 15000);
    stopClock = io?.watchClock?.(syncClock);
    window.addEventListener("focus", syncClock);
    window.addEventListener("pageshow", syncClock);
    document.addEventListener("visibilitychange", syncClock);
  });
  onBeforeUnmount(() => {
    alive = false;
    epoch++;
    clearInterval(timer);
    cancelWake?.();
    stopClock?.();
    window.removeEventListener("focus", syncClock);
    window.removeEventListener("pageshow", syncClock);
    document.removeEventListener("visibilitychange", syncClock);
  });
  function invalidTime(
    time: string,
    daily: boolean,
    date: string,
    record = false,
  ) {
    if (daily && !time) return "매일 반복할 시간을 지정하세요.";
    if (time && !timePattern.test(time))
      return "시간은 00:00부터 23:59까지 입력하세요.";
    if (date && !validDate(date)) return "날짜를 확인하세요.";
    if (record && (daily || !pastSlot(date, time, now.value)))
      return "지난 일회성 일정만 완료로 기록할 수 있습니다.";
    if (!record && date && date < day.value)
      return "지난 날짜는 완료한 일정으로 기록해 주세요.";
    const persist = !!(record || daily || time || (date && date > day.value));
    if (persist && loading.value) return "일정을 불러오는 중입니다.";
    if (!shared.value && persist && io && (revision === undefined || conflict))
      return "일정을 먼저 다시 불러오세요.";
    return "";
  }
  function schedule(time: string, daily: boolean, date = "", record = false) {
    const next =
      daily && time < clockOf(now.value) && (!date || date === day.value);
    const firstOn = next ? nextDay(now.value) : date || day.value;
    return {
      time,
      daily,
      firstOn,
      dated: firstOn !== day.value && !daily,
      dismissedOn: record && time ? firstOn : "",
      snoozeUntil: 0,
    };
  }
  function add(
    text: string,
    time = "",
    daily = false,
    date = "",
    record = false,
  ) {
    syncClock();
    const slot = schedule(time, daily, date, record);
    const issue =
      titleError(items.value, text, undefined, time, slot.firstOn, daily) ||
      invalidTime(time, daily, date, record);
    if (issue) return issue;
    items.value.unshift({
      id: io?.createId?.() ?? crypto.randomUUID(),
      title: taskTitle(text),
      // Publish one complete row. Adding first then toggling would briefly
      // ring an overdue alarm and could sync an incomplete copy.
      completedOn: record ? day.value : "",
      ...slot,
    });
    changed(stored(items.value[0]));
    onTask?.("add");
    return "";
  }
  function rename(
    id: string,
    text: string,
    time?: string,
    daily?: boolean,
    date?: string,
  ) {
    syncClock();
    const item = items.value.find((t) => t.id === id);
    if (!item) return "할 일을 찾을 수 없습니다.";
    time ??= item.time;
    daily ??= item.daily;
    const moved =
      item.time !== time || item.daily !== daily || date !== undefined;
    const start =
      date ?? (item.daily && item.firstOn <= day.value ? "" : item.firstOn);
    const record = moved && !daily && pastSlot(start, time, now.value);
    const slot = moved ? schedule(time, daily, start, record) : item;
    const issue =
      titleError(items.value, text, id, time, slot.firstOn, daily) ||
      invalidTime(time, daily, moved ? start : "", record);
    if (issue) return issue;
    const persist = stored(item);
    item.title = taskTitle(text);
    if (moved) {
      Object.assign(item, slot);
      item.completedOn = record ? day.value : "";
      notified.delete(id);
    }
    changed(persist || stored(item));
    onTask?.("edit");
    return "";
  }
  function toggle(id: string) {
    syncClock();
    const item = items.value.find((t) => t.id === id);
    if (!item || item.firstOn > day.value) return;
    item.completedOn = item.completedOn ? "" : day.value;
    if (item.completedOn) {
      item.snoozeUntil = 0;
      if (item.time && item.firstOn <= day.value)
        item.dismissedOn = dueDay(item);
    } else if (dueAt(item) > now.value.getTime()) item.dismissedOn = "";
    changed(stored(item));
    onTask?.(item.completedOn ? "done" : "restore");
  }
  function remove(id: string) {
    const item = items.value.find((t) => t.id === id);
    if (!item) return;
    items.value = items.value.filter((t) => t.id !== id);
    changed(stored(item));
    onTask?.("remove");
  }
  function completeAlert(id: string) {
    syncClock();
    const item = alerts.value.find((t) => t.id === id);
    if (!item) return;
    // Finishing yesterday's snoozed occurrence after midnight should not
    // silently complete today's shift as well.
    if (
      item.daily &&
      item.dismissedOn !== day.value &&
      dueAt(item) === item.snoozeUntil
    )
      dismiss(id);
    else toggle(id);
  }
  function dismiss(id: string, later = false) {
    syncClock();
    const t = alerts.value.find((item) => item.id === id);
    if (!t) return;
    if (!t.snoozeUntil || dueAt(t) !== t.snoozeUntil) t.dismissedOn = dueDay(t);
    t.snoozeUntil = later ? now.value.getTime() + 10 * minute : 0;
    changed(stored(t));
  }
  return {
    now,
    shared,
    useShared,
    leaveShared,
    items,
    pending,
    completed,
    draft,
    dateLabel,
    day,
    draftTime,
    draftDate,
    draftDaily,
    alerts,
    completeAlert,
    isDue,
    when,
    scopeLabel,
    storageIssue,
    loading,
    saving,
    retry,
    refresh: () => {
      if (
        !dirty &&
        !conflict &&
        !loading.value &&
        !saving.value &&
        alive &&
        !shared.value
      )
        return activate(generation.value, true);
    },
    add,
    rename,
    toggle,
    remove,
    reset,
    dismiss,
    activate,
  };
}
export type TodayState = ReturnType<typeof useToday>;

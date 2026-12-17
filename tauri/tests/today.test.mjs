import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as vue from "vue";

const code = ts.transpileModule(
  readFileSync(new URL("../src/today.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
function fixture(at = new Date(2026, 11, 31, 23, 59), io) {
  const exports = {};
  let current = at;
  let init, finish, tick;
  const win = new EventTarget(),
    doc = new EventTarget();
  const dates = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [current.getTime()]));
    }
  };
  const load = (id) => {
    assert.equal(id, "vue");
    return {
      ...vue,
      onMounted: (fn) => (init = fn),
      onBeforeUnmount: (fn) => (finish = fn),
    };
  };
  Function(
    "require",
    "exports",
    "Date",
    "window",
    "document",
    "setInterval",
    "clearInterval",
    code,
  )(
    load,
    exports,
    dates,
    win,
    doc,
    (fn) => {
      tick = fn;
      return 123;
    },
    (id) => {
      assert.equal(id, 123);
      tick = undefined;
    },
  );
  const todo = exports.useToday(io);
  init();
  return {
    todo,
    api: exports,
    finish,
    advance(date, event) {
      current = date;
      if (event === "focus" || event === "pageshow")
        win.dispatchEvent(new Event(event));
      else if (event) doc.dispatchEvent(new Event(event));
      else tick?.();
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
function storage() {
  const scopes = new Map();
  const log = [];
  let flashes = 0;
  return {
    log,
    get flashes() {
      return flashes;
    },
    attention() {
      flashes++;
    },
    async store(scope, update) {
      const current = scopes.get(scope) || { revision: "", items: [] };
      if (!update) return structuredClone(current);
      assert.equal(update.revision, current.revision);
      assert(
        update.items.every((row) => row.daily || row.dated || !!row.time),
        "unscheduled note leaked to disk",
      );
      log.push({ scope, ...structuredClone(update) });
      const saved = {
        revision: String(log.length),
        items: structuredClone(update.items),
      };
      scopes.set(scope, saved);
      return saved;
    },
  };
}
test("timed tasks can share titles in different time slots and editing keeps the correct slot", () => {
  const { todo, finish } = fixture(new Date(2026, 11, 14, 7));
  assert.match(todo.add("보고서", "", true), /시간/);
  for (const bad of ["8:00", "08:60", "24:00", "00:00:00", "08:3x"])
    assert.match(todo.add("점검", bad), /시간/);
  assert.equal(todo.add("서류"), "");
  assert.equal(todo.add("교대 확인", "17:00", true), "");
  assert.equal(todo.add("교대 확인", "08:00", true), "");
  assert.match(todo.add("교대  확인", "08:00"), /이미/);
  assert.deepEqual(
    todo.pending.value.map((t) => t.time),
    ["08:00", "17:00", ""],
  );
  const first = todo.pending.value[0];
  assert.match(todo.rename(first.id, first.title, "17:00", true), /이미/);
  assert.match(todo.rename(first.id, "잘못된 시간", "", true), /시간/);
  assert.equal(first.title, "교대 확인");
  assert.equal(todo.rename(first.id, "아침 교대 확인"), "");
  assert.equal(first.time, "08:00");
  assert.equal(todo.when(first), "1시간 남음");
  finish();
});
test("midnight, last minute of a year, immediate alerts and returning from sleep", async () => {
  const driver = storage();
  const { todo, advance, finish } = fixture(
    new Date(2026, 11, 31, 23, 58),
    driver,
  );
  await settle();
  todo.add("아침 회의", "09:00", true);
  const morning = todo.items.value[0];
  assert.equal(todo.when(morning), "내일 시작");
  todo.add("자정 교대", "00:00", true);
  const midnight = todo.items.value[0];
  todo.add("마감", "23:59", true);
  const close = todo.items.value[0];
  assert.equal(todo.alerts.value.length, 0);
  advance(new Date(2026, 11, 31, 23, 59));
  assert.equal(todo.alerts.value[0].id, close.id);
  assert.equal(todo.when(close), "지금");
  advance(new Date(2026, 11, 31, 23, 59, 40), "focus");
  assert.equal(driver.flashes, 1);
  todo.toggle(close.id);
  advance(new Date(2027, 0, 1), "visibilitychange");
  assert.equal(todo.pending.value.length, 3);
  assert.equal(todo.alerts.value[0].id, midnight.id);
  todo.dismiss(midnight.id);
  advance(new Date(2027, 0, 1, 9, 30), "pageshow");
  assert.deepEqual(
    todo.alerts.value.map((t) => t.id),
    [morning.id],
  );
  assert.equal(todo.when(morning), "30분 지남");
  todo.dismiss(morning.id);
  advance(new Date(2027, 0, 1, 12), "focus");
  assert.equal(todo.alerts.value.length, 0);
  assert.equal(driver.flashes, 3);
  advance(new Date(2027, 0, 4, 10), "focus");
  assert.deepEqual(
    todo.alerts.value.map((t) => t.id),
    [midnight.id, morning.id],
  );
  assert.equal(
    driver.flashes,
    4,
    "one attention signal for a batch of late reminders",
  );
  await settle();
  finish();
});
test("snoozes survive restart, can be acknowledged and cannot cancel tomorrow's alert", async () => {
  const io = storage();
  let f = fixture(new Date(2027, 0, 1, 23, 55), io);
  await settle();
  f.todo.add("마감회의", "23:55", true);
  const id = f.todo.alerts.value[0].id;
  f.todo.dismiss(id, true);
  assert.equal(f.todo.alerts.value.length, 0);
  assert.match(f.todo.when(f.todo.pending.value[0]), /00:05/);
  await settle();
  f.finish();
  f = fixture(new Date(2027, 0, 2, 0, 4, 59), io);
  await settle();
  assert.equal(f.todo.alerts.value.length, 0);
  f.advance(new Date(2027, 0, 2, 0, 5));
  assert.equal(f.todo.alerts.value[0].id, id);
  f.todo.dismiss(id);
  f.advance(new Date(2027, 0, 2, 0, 6));
  assert.equal(f.todo.alerts.value.length, 0);
  f.advance(new Date(2027, 0, 2, 23, 55));
  assert.equal(f.todo.alerts.value[0].id, id);
  f.todo.dismiss(id, true);
  f.todo.toggle(id);
  f.advance(new Date(2027, 0, 3, 1));
  assert.equal(f.todo.alerts.value.length, 0);
  await settle();
  f.finish();
});
test("a snooze completed past midnight cannot consume today's occurrence or revive after an extended absence", () => {
  const { todo, advance, finish } = fixture(new Date(2027, 0, 1, 23, 55, 30));
  todo.add("야간 인계", "23:55", true);
  const id = todo.alerts.value[0].id;
  todo.dismiss(id, true);
  advance(new Date(2027, 0, 2, 0, 5, 30));
  todo.completeAlert(id);
  assert.equal(todo.alerts.value.length, 0);
  assert.equal(todo.completed.value.length, 0);
  advance(new Date(2027, 0, 2, 23, 55));
  assert.equal(todo.alerts.value[0].id, id);
  todo.dismiss(id, true);
  advance(new Date(2027, 0, 5, 10, 0));
  assert.equal(todo.alerts.value.length, 0);
  advance(new Date(2027, 0, 5, 23, 55));
  assert.equal(todo.alerts.value[0].id, id);
  finish();
});
test("upcoming minute and second-precise snooze are rearmed on the foreground clock and cancelled on reset", async () => {
  const io = storage();
  let timer;
  io.wakeAfter = (ms, tick) => {
    assert.equal(timer, undefined);
    timer = { ms, tick };
    return () => {
      timer = undefined;
    };
  };
  const { todo, advance, finish } = fixture(
    new Date(2027, 0, 1, 8, 59, 30),
    io,
  );
  await settle();
  todo.add("오전", "09:00");
  assert.equal(timer.ms, 30000);
  advance(new Date(2027, 0, 1, 9, 0, 25));
  assert.equal(timer, undefined);
  todo.dismiss(todo.alerts.value[0].id, true);
  advance(new Date(2027, 0, 1, 9, 10, 12));
  assert.equal(timer.ms, 13000);
  todo.reset();
  assert.equal(timer, undefined);
  finish();
});
test("recorded one-offs have one silent write, keep the actual date and survive reopening today", async () => {
  const io = storage();
  const now = new Date(2026, 11, 16, 18, 58, 42);
  const f = fixture(now, io);
  await settle();
  const t = f.todo;
  const date = "2026-12-16";
  assert.equal(t.add("생산팀회의", "10:00", false, date, true), "");
  await settle();
  assert.equal(io.log.length, 1);
  assert.equal(io.log[0].items[0].completedOn, date);
  assert.equal(t.alerts.value.length, 0);
  assert.equal(t.pending.value.length, 0);
  assert.equal(t.completed.value.length, 1);
  const id = t.items.value[0].id;
  t.toggle(id);
  assert.equal(t.alerts.value.length, 0);
  t.toggle(id);
  assert.equal(t.add("인계", "", false, "2026-12-15", true), "");
  assert.equal(t.when(t.items.value[0]), "12/15");
  assert.equal(t.add("회의", "21:00", false, date), "");
  const evening = t.items.value[0];
  assert.equal(t.when(evening), "2시간 2분 남음");
  f.advance(new Date(2026, 11, 16, 20, 58));
  assert.equal(t.when(evening), "2분 남음");
  assert.equal(t.rename(evening.id, "회의", "18:00"), "");
  assert.equal(t.completed.value.length, 3);
  assert.equal(t.rename(evening.id, "회의", "21:00"), "");
  assert.equal(t.completed.value.length, 2);
  assert.equal(io.flashes, 0);
  await settle();
  f.finish();
  const other = fixture(now, io);
  await settle();
  assert.equal(other.todo.completed.value.length, 2);
  assert.equal(other.todo.alerts.value.length, 0);
  assert.equal(other.todo.pending.value[0].time, "21:00");
  other.advance(new Date(2026, 11, 16, 21, 0));
  assert.equal(other.todo.alerts.value.length, 1);
  assert.equal(io.flashes, 1);
  other.advance(new Date(2026, 11, 17, 0, 0));
  assert.equal(other.todo.completed.value.length, 0);
  other.finish();
});
test("a stale writer cannot overwrite a second window, and retry keeps the local one-offs", async () => {
  const io = storage();
  const store = io.store;
  io.store = (scope, update) =>
    update ? Promise.reject(Error("TODAY_CONFLICT")) : store(scope);
  const { todo, finish } = fixture(new Date(2027, 0, 1, 8), io);
  await settle();
  todo.add("창에 남겨야 하는 일");
  todo.add("다른 창에서 바뀐 일정", "10:00", true);
  await settle();
  assert.match(todo.storageIssue.value, /다른 창/);
  assert.match(todo.add("또 다른 일정", "14:00", true), /불러/);
  await todo.retry();
  assert.equal(todo.storageIssue.value, "");
  assert.deepEqual(
    todo.items.value.map((t) => t.title),
    ["창에 남겨야 하는 일"],
  );
  assert.equal(io.log.length, 0);
  finish();
});
test("one-off alarms survive restarts without repeating, plain notes and drafts never enter the store", async () => {
  const io = storage();
  const { todo, advance, finish } = fixture(new Date(2027, 0, 1, 10, 15), io);
  await settle();
  todo.draft.value = "작성 중인 질문";
  todo.add("일반 메모");
  todo.add("한 번만", "10:00");
  const once = todo.alerts.value[0];
  todo.dismiss(once.id);
  todo.add("오후", "14:00");
  const late = todo.items.value[0];
  advance(new Date(2027, 0, 2, 10, 15));
  assert.deepEqual(
    todo.alerts.value.map((t) => t.id),
    [late.id],
  );
  todo.toggle(late.id);
  await settle();
  assert.ok(io.log.length);
  todo.add("매일 반복", "16:00", true);
  await settle();
  assert.deepEqual(
    io.log.at(-1).items.map((t) => t.title),
    ["매일 반복", "오후", "한 번만"],
  );
  assert.doesNotMatch(JSON.stringify(io.log), /일반 메모|작성 중인 질문/);
  const daily = todo.items.value[0];
  todo.rename(daily.id, "일회성으로 변경", "", false);
  await settle();
  assert.deepEqual(
    io.log.at(-1).items.map((t) => t.title),
    ["오후", "한 번만"],
  );
  const next = fixture(new Date(2027, 0, 3, 15), io);
  await settle();
  assert.deepEqual(
    next.todo.pending.value.map((t) => t.title),
    ["한 번만"],
  );
  assert.equal(next.todo.alerts.value.length, 0);
  next.finish();
  finish();
});
test("daily completion, edit, deletion, scope separation and late events on unmount", async () => {
  const io = storage();
  const start = new Date(2026, 11, 31, 8);
  const { todo, finish } = fixture(start, io);
  await settle();
  todo.add("PC 일정", "12:00", true);
  await settle();
  await todo.activate(1);
  assert.equal(todo.items.value.length, 0);
  todo.add("개인 일정", "08:00", true);
  const item = todo.items.value[0];
  todo.toggle(item.id);
  todo.rename(item.id, "수정 완료");
  await settle();
  assert.equal(io.log.at(-1).items[0].title, "수정 완료");
  todo.draftDaily.value = true;
  todo.draftTime.value = "08:30";
  todo.reset();
  assert.equal(todo.draftDaily.value, false);
  assert.equal(todo.draftTime.value, "");
  await todo.activate(2);
  assert.equal(todo.items.value.length, 0);
  await todo.activate(null);
  assert.equal(todo.items.value[0].title, "PC 일정");
  await todo.activate(1);
  assert.equal(todo.completed.value[0].id, item.id);
  assert.equal(todo.alerts.value.length, 0);
  finish();
  const second = fixture(new Date(2027, 0, 1, 8), io);
  await second.todo.activate(1);
  assert.equal(second.todo.alerts.value[0].id, item.id);
  second.todo.remove(item.id);
  await settle();
  await second.todo.activate(1);
  assert.equal(second.todo.items.value.length, 0);
  second.finish();
});
test("changing time cancels a snooze, completing early suppresses alerts, reopening before the scheduled time re-arms them", () => {
  const { todo, advance, finish } = fixture(new Date(2027, 0, 1, 8));
  todo.add("회의", "08:00", true);
  const t = todo.alerts.value[0];
  todo.dismiss(t.id, true);
  assert.equal(todo.rename(t.id, "회의", "09:00", true), "");
  advance(new Date(2027, 0, 1, 8, 10));
  assert.equal(todo.alerts.value.length, 0);
  todo.toggle(t.id);
  assert.equal(t.snoozeUntil, 0);
  advance(new Date(2027, 0, 1, 9));
  assert.equal(todo.alerts.value.length, 0);
  advance(new Date(2027, 0, 2, 8, 55));
  todo.toggle(t.id);
  todo.toggle(t.id);
  advance(new Date(2027, 0, 2, 9));
  assert.equal(todo.alerts.value[0].id, t.id);
  finish();
});
test("an old session load or error cannot replace the new list, and explicit retry recovers an unsaved edit", async () => {
  const deferred = Promise.withResolvers();
  const io = storage();
  const store = io.store;
  let fail = true;
  io.store = (scope, update) => {
    if (scope === null) return deferred.promise;
    if (update && fail) return Promise.reject(Error("disk full"));
    return store(scope, update);
  };
  const { todo, finish } = fixture(new Date(2027, 0, 1, 8), io);
  assert.match(todo.add("잠깐", "10:00", true), /불러오는/);
  await todo.activate(2);
  todo.add("로그인 계정", "11:00", true);
  await settle();
  assert.match(todo.storageIssue.value, /저장하지/);
  fail = false;
  await todo.retry();
  assert.equal(todo.storageIssue.value, "");
  assert.equal(io.log.at(-1).scope, 2);
  deferred.resolve({ revision: "wrong", items: [{ title: "이전 사용자" }] });
  await settle();
  assert.deepEqual(
    todo.items.value.map((t) => t.title),
    ["로그인 계정"],
  );
  finish();
});
test("native clock fallback runs without panel mounting and unsubscribes on teardown", async () => {
  let wake;
  const io = storage();
  io.watchClock = (fn) => {
    wake = fn;
    return () => {
      wake = null;
    };
  };
  const f = fixture(new Date(2027, 0, 1, 8), io);
  await settle();
  f.todo.add("작업", "08:00");
  wake();
  assert.equal(io.flashes, 1);
  f.finish();
  assert.equal(wake, null);
});
test("today uses local dates and carries open tasks, never completed work, into a new calendar day", () => {
  for (const event of ["focus", "visibilitychange", undefined]) {
    const { todo, advance, finish } = fixture();
    assert.equal(todo.day.value, "2026-12-31");
    todo.add("교대 인수인계");
    todo.add("생산 실적 확인");
    todo.toggle(todo.items.value[0].id);
    todo.draft.value = "작업 중";
    assert.equal(todo.completed.value.length, 1);
    advance(new Date(2027, 0, 1, 0, 0), event);
    assert.equal(todo.day.value, "2027-01-01");
    assert.equal(todo.completed.value.length, 0);
    assert.equal(todo.pending.value[0].title, "교대 인수인계");
    assert.equal(todo.draft.value, "작업 중");
    finish();
    advance(new Date(2027, 0, 2), event);
    assert.equal(todo.day.value, "2027-01-01");
  }
});
test("today validates and normalizes titles, edits by ID and clears private items and drafts on session reset", () => {
  const { todo, api, finish } = fixture();
  assert.match(todo.add(" \n  "), /입력/);
  assert.equal(todo.add("  출하\t\n확인 "), "");
  const first = todo.pending.value[0];
  assert.equal(first.title, "출하 확인");
  todo.toggle(first.id);
  assert.match(todo.add("출하 확인".normalize("NFD")), /이미/);
  assert.equal(todo.add("가".repeat(api.maxTitle)), "");
  assert.match(todo.add("가".repeat(api.maxTitle + 1)), /160/);
  assert.ok(todo.rename(first.id, todo.pending.value[0].title));
  assert.equal(first.title, "출하 확인");
  assert.equal(todo.rename(first.id, "작업 인계"), "");
  assert.equal(todo.completed.value[0].title, "작업 인계");
  todo.toggle(first.id);
  assert.equal(todo.completed.value.length, 0);
  todo.remove(first.id);
  assert.equal(todo.items.value.length, 1);
  assert.ok(todo.rename(first.id, "지운 항목"));
  todo.draft.value = "이전 사용자";
  todo.reset();
  assert.deepEqual(todo.items.value, []);
  assert.equal(todo.draft.value, "");
  finish();
});
test("full list refuses the next task without evicting work and still allows edits", () => {
  const { todo, api, finish } = fixture();
  for (let i = 0; i < api.maxItems; i++)
    assert.equal(todo.add("점검 " + i), "");
  assert.match(todo.add("추가 작업"), /100/);
  const first = todo.items.value.at(-1);
  assert.equal(first.title, "점검 0");
  assert.equal(todo.rename(first.id, "첫 점검"), "");
  todo.remove(first.id);
  assert.equal(todo.add("추가 작업"), "");
  finish();
});
test("scheduled one-offs remain upcoming, deduplicate by date and can be rescheduled without losing the due date", async () => {
  const io = storage();
  const start = new Date(2027, 0, 1, 10);
  const f = fixture(start, io);
  await settle();
  const t = f.todo;
  assert.match(t.add("잘못된 날짜", "", false, "2027-02-29"), /날짜/);
  assert.match(t.add("이전 날짜", "11:00", false, "2026-12-31"), /날짜/);
  assert.equal(t.add("내일 준비", "", false, "2027-01-02"), "");
  const note = t.items.value[0];
  assert.equal(t.when(note), "내일");
  t.toggle(note.id);
  assert.equal(note.completedOn, "");
  assert.equal(t.add("회의", "09:00", false, "2027-01-02"), "");
  const meeting = t.items.value[0];
  assert.match(t.add("회의", "09:00", false, "2027-01-02"), /이미/);
  assert.equal(t.add("회의", "09:00", false, "2027-01-03"), "");
  assert.match(t.add("회의", "09:00", true), /이미/);
  assert.equal(t.rename(meeting.id, "출하 회의", "08:00"), "");
  assert.equal(meeting.firstOn, "2027-01-02");
  assert.equal(t.alerts.value.length, 0);
  await settle();
  f.finish();
  const reopened = fixture(new Date(2027, 0, 2, 8), io);
  await settle();
  assert.equal(reopened.todo.alerts.value[0].id, meeting.id);
  assert.equal(reopened.todo.items.value.length, 3);
  reopened.todo.toggle(meeting.id);
  await settle();
  reopened.advance(new Date(2027, 0, 3, 10));
  await settle();
  assert.deepEqual(
    reopened.todo.alerts.value.map((t) => t.title),
    ["회의"],
  );
  assert.ok(!io.log.at(-1).items.some((t) => t.id === meeting.id));
  reopened.finish();
});

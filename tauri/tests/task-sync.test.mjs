import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const { outputText } = ts.transpileModule(
  await readFile(new URL("../src/task-sync-core.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  },
);
const { identical, snapshot, reconcile, validLink } = await import(
  "data:text/javascript;base64," + Buffer.from(outputText).toString("base64")
);
const date = "2028-02-29";
const task = (n, fields = {}) => ({
  id: "a57253cc-0972-43de-ae81-" + String(n).padStart(12, "0"),
  title: "점검 " + n,
  time: "",
  daily: false,
  dated: false,
  firstOn: date,
  completedOn: "",
  dismissedOn: "",
  snoozeUntil: 0,
  ...fields,
});

test("paired snapshot is a detached whitelist with no account, chat or draft content", () => {
  const row = task(1);
  const [value] = snapshot([
    { ...row, user: "employee", history: [], draft: "unsent", command: "tool" },
  ]);
  assert.deepEqual(value, row);
  row.title = "업데이트";
  assert.equal(identical([row], [value]), false);
  assert.equal(identical([value], snapshot([value])), true);
  assert.equal(validLink("f".repeat(32)), true);
  assert.equal(validLink("F".repeat(32)), false);
});

test("schedule limits and dates match the authenticated service and native store", () => {
  const values = Array.from({ length: 100 }, (_, i) => task(i));
  assert.equal(snapshot(values).length, 100);
  assert.throws(() => snapshot([...values, task(100)]));
  assert.throws(() => snapshot([task(1), task(1)]));
  for (const partial of [
    { title: "" },
    { title: "x".repeat(161) },
    { title: "A\u200bB" },
    { time: "24:01" },
    { daily: true },
    { firstOn: "2027-02-29" },
    { completedOn: "2026-04-31" },
    { snoozeUntil: -1 },
    { snoozeUntil: 1.5 },
    { dated: 1 },
    { id: "invalid" },
    { dismissedOn: date },
    { snoozeUntil: 100 },
    { title: "\ud800" },
  ])
    assert.throws(() => snapshot([task(1, partial)]));
  assert.equal(
    snapshot([
      task(1, {
        time: "00:00",
        daily: true,
        dismissedOn: date,
        snoozeUntil: 123,
      }),
    ]).length,
    1,
  );
});

test("a rename and completion commute, preserving both sides' independent additions", () => {
  const old = [task(1), task(2)];
  const a = [task(1, { title: "출하 검토" }), task(2), task(3)];
  const b = [task(1, { completedOn: date }), task(4)];
  for (const [left, right] of [
    [a, b],
    [b, a],
  ]) {
    const merged = reconcile(old, left, right);
    assert.deepEqual(merged.collisions, []);
    assert.deepEqual(
      merged.rows.sort((x, y) => x.id.localeCompare(y.id)),
      [task(1, { title: "출하 검토", completedOn: date }), task(3), task(4)],
    );
  }
  assert.equal(old[0].title, "점검 1");
});

test("conflicts require an explicit choice without undoing unrelated changes", () => {
  const a = task(1, { title: "설비 점검" }),
    b = task(1, { title: "라인 점검", completedOn: date });
  const before = [task(1), task(2)];
  const here = [a, task(3)],
    there = [b, task(2, { title: "생산 보고" }), task(4)];
  assert.deepEqual(
    reconcile(before, here, there).collisions,
    before.map((t) => t.id),
  );
  assert.deepEqual(reconcile(before, here, there, "local").rows, [
    { ...a, completedOn: date },
    task(3),
    task(4),
  ]);
  assert.deepEqual(reconcile(before, here, there, "remote").rows, [
    b,
    task(3),
    there[1],
    task(4),
  ]);
  assert.equal(reconcile(before, [a], [a]).collisions.length, 0);
});

test("two independently-added matching tasks retain the acknowledged id and completion", () => {
  const here = task(2, { title: "출하  확인" });
  const there = task(3, {
    title: "출하 확인".normalize("NFD"),
    completedOn: date,
  });
  const { rows, collisions } = reconcile([], [here], [there]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, there.id);
  assert.equal(rows[0].completedOn, date);
  assert.deepEqual(collisions, []);
  for (const change of [{ firstOn: "2028-03-01" }, { time: "14:00" }])
    assert.equal(
      reconcile([], [here], [{ ...there, ...change }]).rows.length,
      2,
    );
});

test("a reschedule and a deletion never silently override a concurrent edit", () => {
  const t = task(1, { daily: true, time: "08:30" }),
    a = { ...t, time: "08:45" },
    b = { ...t, time: "09:00" };
  for (const other of [[b], []]) {
    assert.deepEqual(reconcile([t], [a], other).collisions, [t.id]);
    assert.deepEqual(reconcile([t], [a], other, "remote").rows, other);
    assert.deepEqual(reconcile([t], [a], other, "local").rows, [a]);
  }
});

// The real controller and merge logic with a deterministic clock and transport.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as vue from "vue";
import { readFileSync } from "node:fs";
import ts from "typescript";

function source(name) {
  return ts.transpileModule(
    readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
}
const core = source("task-sync-core"),
  controller = source("task-sync");
const linked = (revision, items, extra = {}) => ({
  state: "linked",
  link: "1".repeat(32),
  revision,
  items,
  ...extra,
});
const task = (n) => ({
  id: "00000000-0000-0000-0000-" + String(n).padStart(12, "0"),
  title: "준비 " + n,
  time: "",
  daily: false,
  dated: false,
  firstOn: "2030-02-04",
  completedOn: "",
  dismissedOn: "",
  snoozeUntil: 0,
});
const settle = () => new Promise((r) => setImmediate(r));
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
function fixture(t, loading = false) {
  const win = new EventTarget(),
    doc = new EventTarget();
  const { ref } = vue;
  const identity = ref(1),
    scope = vue.effectScope();
  let tick, init, stop, change;
  const log = [],
    replies = [],
    sync = {},
    lib = {};
  const require = (id) => {
    if (id === "vue")
      return {
        ...vue,
        onMounted: (fn) => (init = fn),
        onBeforeUnmount: (fn) => (stop = fn),
      };
    if (id === "./task-sync-core") return lib;
    throw new Error(id);
  };
  Function("exports", "require", core)(lib, require);
  Function(
    "exports",
    "require",
    "window",
    "document",
    "setTimeout",
    "clearTimeout",
    controller,
  )(
    sync,
    require,
    win,
    doc,
    (fn, ms) => (tick = { fn, ms }),
    (id) => {
      if (tick === id) tick = undefined;
    },
  );
  const items = ref([]);
  const today = {
    items,
    shared: ref(false),
    loading: ref(loading),
    saving: ref(false),
    storageIssue: ref(""),
    useShared(rows, notify) {
      items.value = rows.map((row) => ({ ...row }));
      today.shared.value = true;
      change = notify;
    },
    async leaveShared() {
      items.value = [];
      today.shared.value = false;
      change = undefined;
    },
  };
  const api = scope.run(() =>
    sync.useTaskSync(
      today,
      "desktop",
      () => identity.value,
      async (g, data) => {
        log.push({ g, data });
        return await replies.shift();
      },
    ),
  );
  init();
  t.after(() => {
    stop();
    scope.stop();
  });
  return {
    ...api,
    log,
    replies,
    items,
    identity,
    today,
    win,
    doc,
    edit(rows) {
      items.value = rows;
      change();
    },
    delay() {
      return tick?.ms;
    },
    async fire() {
      const event = tick;
      tick = undefined;
      assert.ok(event);
      event.fn();
      await settle();
    },
  };
}
test("pair lookup waits for delayed PC storage, not for the next one-minute poll", async (t) => {
  const f = fixture(t, true);
  await f.fire();
  assert.equal(f.log.length, 0);
  assert.ok(f.delay() <= 250);
  f.today.loading.value = false;
  f.replies.push(linked(1, [task(1)]));
  await f.fire();
  assert.equal(f.model.phase, "linked");
  assert.deepEqual(f.items.value, [task(1)]);
  assert.equal(f.delay(), 5000);
  f.doc.hidden = true;
  f.replies.push(linked(1));
  await f.fire();
  assert.equal(f.delay(), 20000);
  assert.equal(f.log[1].data.revision, 1);
  assert.equal("items" in f.log[1].data, false);
});
test("a late reply for a previous login cannot publish another person's tasks", async (t) => {
  const f = fixture(t),
    old = deferred();
  f.replies.push(old.promise, { state: "off" });
  await f.fire();
  f.identity.value = 2;
  await f.fire();
  old.resolve(linked(1, [task(3)]));
  await settle();
  assert.equal(f.model.phase, "off");
  assert.deepEqual(f.items.value, []);
  assert.deepEqual(
    f.log.map((v) => v.g),
    [1, 2],
  );
});
test("only acknowledged edits retire, and the last edit flushes before logout", async (t) => {
  const f = fixture(t),
    pending = deferred();
  f.replies.push(linked(1, []), pending.promise, linked(3));
  await f.fire();
  f.edit([task(1)]);
  await f.fire();
  f.edit([task(1), task(2)]);
  const pendingExit = f.flushPending();
  pending.resolve(linked(2));
  assert.equal(await pendingExit, true);
  assert.deepEqual(
    f.log.map((v) => [v.data.op, v.data.items?.length]),
    [
      ["status", undefined],
      ["sync", 1],
      ["sync", 2],
    ],
  );
  assert.equal(f.model.pending, false);
});
test("two additions at capacity can be reconciled by removing an unwanted item", async (t) => {
  const f = fixture(t),
    shared = Array.from({ length: 99 }, (_, i) => task(i));
  f.replies.push(
    linked(1, shared),
    linked(2, [...shared, task(100)], { stale: true }),
    linked(3),
  );
  await f.fire();
  f.edit([...shared, task(99)]);
  await f.fire();
  assert.equal(f.model.phase, "conflict");
  assert.equal(f.model.overCapacity, true);
  assert.equal(await f.flushPending(), false);
  f.edit([...shared.slice(1), task(99)]);
  assert.equal(f.model.phase, "linked");
  assert.equal(f.model.overCapacity, false);
  await f.fire();
  assert.equal(f.items.value.length, 100);
  assert.deepEqual(f.log.at(-1).data.items.slice(-2), [task(99), task(100)]);
  assert.equal(f.model.pending, false);
});
test("optional disabled service backs off and permits a manual recheck", async (t) => {
  const f = fixture(t);
  f.replies.push({ state: "unavailable" }, { state: "off" });
  await f.fire();
  assert.equal(f.model.phase, "unavailable");
  assert.ok(f.delay() >= 60000);
  f.action("retry");
  await settle();
  assert.equal(f.model.phase, "off");
  assert.equal(f.model.failed, false);
});
test("a lost wire preserves pending changes, warns on exit and resumes on reconnect", async (t) => {
  const f = fixture(t);
  f.replies.push(linked(1, []), undefined, linked(2));
  await f.fire();
  f.edit([task(1)]);
  await f.fire();
  assert.equal(f.model.failed, true);
  assert.equal(f.model.pending, true);
  const exiting = new Event("beforeunload", { cancelable: true });
  // Node's generic Event lacks the writable BeforeUnloadEvent member.
  Object.defineProperty(exiting, "returnValue", { writable: true, value: "" });
  assert.equal(f.win.dispatchEvent(exiting), false);
  f.win.dispatchEvent(new Event("online"));
  await settle();
  assert.equal(f.model.failed, false);
  assert.equal(f.model.pending, false);
  assert.deepEqual(f.log[1].data, f.log[2].data);
});

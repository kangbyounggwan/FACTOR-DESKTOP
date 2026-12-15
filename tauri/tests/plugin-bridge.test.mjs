import assert from "node:assert/strict";
import test from "node:test";
import { installReportBridge } from "../scripts/report-bridge.mjs";
const next = () => new Promise((resolve) => setImmediate(resolve));

async function setup() {
  let token = "report-session-fixture";
  const win = new EventTarget(),
    events = [],
    calls = [];
  win.__FACTOR_ENDPOINTS__ = {
    api: "https://report.invalid",
    chat: "https://chat.invalid",
  };
  win.__TAURI_INTERNALS__ = {
    invoke: async (name, { event }) => events.push({ name, ...event }),
  };
  win.setInterval = () => 1;
  win.clearInterval = () => {};
  const send = (type, detail) =>
    win.dispatchEvent(Object.assign(new Event(type), { detail }));
  const change = (value) => {
    token = value;
    send("factor:session");
  };
  const dispose = installReportBridge({
    win,
    getSession: () => token,
    resetAuth() {},
    notifyUnauthorized: () => change(null),
    buildBody: () => assert.fail(),
    stream: () => assert.fail(),
  });
  const binding = () => events.findLast((e) => e.type === "identity")?.binding;
  const plugin = (id = 1, key = binding()) =>
    send("factor:plugin", {
      id: "plugin-" + id,
      binding: key,
      request: { action: "list" },
    });
  win.fetch = async (...args) => {
    calls.push(args);
    return Response.json({ links: [], access_token: "should-not-cross" });
  };
  await next();
  return { win, events, calls, plugin, binding, change, dispose };
}
test("plugin list is explicit, stays on report HTTPS and only returns the public contract", async () => {
  const { events, calls, plugin, binding, dispose } = await setup();
  assert.equal(calls.length, 0);
  plugin(1, "wrong-binding");
  plugin(2);
  await next();
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, "https://report.invalid/api/reports/v1/plugins");
  assert.equal(options.headers.Authorization, "Bearer report-session-fixture");
  assert.equal(options.method, "POST");
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.cache, "no-store");
  assert.deepEqual(JSON.parse(options.body), { action: "list" });
  assert.deepEqual(events.at(-1), {
    name: "report_event",
    type: "plugin",
    id: "plugin-2",
    binding: binding(),
    text: '{"links":[]}',
  });
  assert.ok(!JSON.stringify(events).includes("report-session-fixture"));
  dispose();
  plugin(3);
  await next();
  assert.equal(calls.length, 1);
});
test("logout aborts active plugin requests, blocks a stale 401 and suppresses delayed account data", async () => {
  const { win, plugin, change, events, binding, dispose } = await setup();
  let finish, signal;
  win.fetch = (_, init) =>
    new Promise((resolve) => {
      finish = resolve;
      signal = init.signal;
    });
  const before = binding();
  plugin();
  change("new");
  assert.equal(signal.aborted, true);
  finish(Response.json({ account: "previous account" }));
  await next();
  assert.ok(!events.find((e) => e.type === "plugin"));
  assert.notEqual(before, binding());
  plugin(2);
  change("another");
  finish(Response.json({ detail: "late" }, { status: 401 }));
  await next();
  assert.ok(binding());
  plugin(3);
  finish(Response.json({ detail: "expired" }, { status: 401 }));
  await next();
  assert.equal(binding(), undefined);
  dispose();
});
test("plugin bridge hides server details, denies invalid origins and bounds replies", async () => {
  const { win, plugin, events, dispose } = await setup();
  const check = async (error) => {
    plugin(events.length);
    await next();
    assert.deepEqual(JSON.parse(events.at(-1).text), { error });
  };
  win.fetch = async () => new Response("secret", { status: 403 });
  await check("permission");
  win.fetch = async () => new Response("secret", { status: 404 });
  await check("disabled");
  win.fetch = async () => Response.json({ result: "한".repeat(90000) });
  await check("too_large");
  win.fetch = async () =>
    Response.json({ error: "STACKTRACE-MUST-STAY-HIDDEN" }, { status: 400 });
  await check("unavailable");
  win.fetch = async () => {
    throw Error("secret");
  };
  await check("unavailable");
  for (const api of [
    "http://report.invalid",
    "https://report.invalid/path",
    "https://usr@report.invalid",
  ]) {
    win.__FACTOR_ENDPOINTS__.api = api;
    await check("disabled");
  }
  dispose();
});

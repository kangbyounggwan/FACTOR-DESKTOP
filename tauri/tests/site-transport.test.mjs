import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installSiteFetch } from "../scripts/site-fetch.mjs";
import { siteProfile, loadProfile } from "../scripts/profile.mjs";
import { reportAdapterPlugin } from "../scripts/report-adapter.mjs";

const { api, chat, storage } = siteProfile();
const endpoint = chat + "/api/chat/v2/stream";
const question = {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: "Bearer test-only",
  },
  body: '{"message":"확인"}',
};
function fixture(handler, endpoints) {
  const calls = [],
    browser = [];
  const win = Object.assign(new EventTarget(), {
    location: { href: "https://tauri.localhost/" },
    async fetch(input) {
      browser.push(input);
      return new Response("browser");
    },
  });
  win.__FACTOR_ENDPOINTS__ = endpoints;
  installSiteFetch(win, {
    Channel: class {},
    invoke(command, params) {
      calls.push([command, params.id]);
      if (command === "site_fetch") return handler(params);
      assert.equal(command, "site_cancel");
    },
  });
  return { win, calls, browser };
}
const headers = {
  type: "headers",
  status: 200,
  headers: {
    "content-type": "text/event-stream",
    "x-conversation-id": "test-thread",
  },
};
const send = (events, data) =>
  events.onmessage({
    type: "data",
    data: Buffer.from(data).toString("base64"),
  });

test("only the fixed site preset uses the native bridge", () => {
  const preset = JSON.parse(readFileSync("profiles/seohan.site.json", "utf8"));
  assert.equal(siteProfile().site, true);
  assert.throws(() => loadProfile("seohan", preset));
  assert.throws(() => siteProfile({ ...preset, client_secret: "unexpected" }));
  for (const k of Object.keys(preset))
    assert.throws(() => siteProfile({ ...preset, [k]: preset[k] + "/other" }));
  const main = readFileSync(".cache/19805f7/report-web/src/main.js", "utf8");
  const normal = reportAdapterPlugin();
  const configured = reportAdapterPlugin({ seohanSite: true });
  assert.ok(
    configured
      .transform(main, "/src/main.js")
      .code.startsWith("import 'virtual:seohan-site'"),
  );
  assert.doesNotMatch(
    normal.transform(main, "/src/main.js").code,
    /virtual:seohan-site/,
  );
  assert.equal(normal.resolveId("virtual:seohan-core"), undefined);
  assert.ok(
    configured
      .resolveId("virtual:seohan-core")
      .endsWith("/@tauri-apps/api/core.js"),
  );
});

test("the site asks the server for login methods again after outages instead of assuming groupware", async () => {
  const adapter = reportAdapterPlugin({ seohanSite: true });
  const id = "/src/api/auth.js";
  const auth = readFileSync(".cache/19805f7/report-web" + id, "utf8");
  assert.equal(reportAdapterPlugin().transform(auth, id), undefined);
  const code = adapter.transform(auth, id).code;
  const methods = code.slice(
    code.indexOf("let methodsCache"),
    code.indexOf("export async function loginWithPassword"),
  );
  const source = `export function client(request) { ${methods.replace("export async function", "async function")}\nreturn getAuthMethods }`;
  const { client } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  );
  for (const enabled of [
    { groupware: true, password: false },
    { groupware: false, password: true },
    { groupware: true, password: true },
  ]) {
    let calls = 0;
    const load = client(async (path, options, meta) => {
      assert.equal(path, "/auth/methods");
      assert.equal(meta.auth, false);
      calls++;
      if (calls === 1) throw Error("offline");
      if (calls === 2) return { password: "yes", groupware: null };
      if (calls === 3) return { password: false, groupware: false };
      return enabled;
    });
    for (let i = 0; i < 3; i++) {
      const result = await load();
      assert.equal(result.unavailable, true);
      assert.equal(result.password, false);
      assert.equal(result.groupware, false);
      assert.equal(!!result.disabled, i === 2);
    }
    assert.deepEqual(await load(), enabled);
    assert.deepEqual(await load(), enabled);
    assert.equal(calls, 4);
  }
});

test("login, chat and storage are isolated and UTF-8 streams arrive before completion", async () => {
  let stream;
  const { win, calls, browser } = fixture(({ request, events }) => {
    stream = events;
    if (request.service === "report") {
      assert.equal(request.path, "/api/reports/v1/auth/methods");
      assert.equal(request.authorization, null);
      events.onmessage({
        ...headers,
        headers: { "content-type": "application/json" },
      });
      send(events, JSON.stringify({ password: true, groupware: false }));
      events.onmessage({ type: "end" });
      return;
    }
    assert.equal(request.path, "/api/chat/v2/stream");
    assert.equal(request.authorization, question.headers.Authorization);
    assert.equal(request.body, question.body);
    assert.equal(request.contentType, "application/json");
    events.onmessage(headers);
  });
  assert.deepEqual(
    await (await win.fetch(api + "/api/reports/v1/auth/methods")).json(),
    { password: true, groupware: false },
  );
  const response = await win.fetch(endpoint, question);
  assert.equal(response.headers.get("X-Conversation-Id"), "test-thread");
  const reader = response.body.getReader();
  const data = Buffer.from("가나다");
  send(stream, data.subarray(0, 4));
  assert.deepEqual(
    Buffer.from((await reader.read()).value),
    data.subarray(0, 4),
  );
  send(stream, data.subarray(4));
  stream.onmessage({ type: "end" });
  assert.deepEqual(Buffer.from((await reader.read()).value), data.subarray(4));
  assert.equal((await reader.read()).done, true);
  assert.equal(
    await (await win.fetch(storage + "/storage/v1/object/sign/file")).text(),
    "browser",
  );
  assert.equal(browser.length, 1);
  assert.equal(calls.length, 2);
  for (const target of [
    api + "/../else",
    api + "-other/test",
    endpoint + "#bad",
  ])
    await assert.rejects(win.fetch(target));
  assert.equal(browser.length, 1);
  assert.equal(calls.length, 2);
});

test("failed, cancelled or partial native results never trigger browser fallback", async () => {
  let ack;
  const controller = new AbortController();
  const { win, calls, browser } = fixture(({ events }) => {
    events.onmessage(headers);
    return new Promise((resolve) => {
      ack = resolve;
    });
  });
  const result = await win.fetch(endpoint, {
    ...question,
    signal: controller.signal,
  });
  controller.abort();
  ack();
  await assert.rejects(result.text(), { name: "AbortError" });
  assert.deepEqual(
    calls.map(([v]) => v),
    ["site_fetch", "site_cancel"],
  );
  assert.equal(calls[0][1], calls[1][1]);
  assert.equal(browser.length, 0);
  const cut = fixture(({ events }) => {
    events.onmessage(headers);
    send(events, "payload");
    events.onmessage({ type: "error" });
    events.onmessage({ type: "end" });
  });
  await assert.rejects((await cut.win.fetch(endpoint, question)).text());
  assert.equal(cut.calls.length, 1);
  assert.equal(cut.browser.length, 0);
  const rejected = fixture(() =>
    Promise.reject(Error("server diagnostics private")),
  );
  await assert.rejects(
    rejected.win.fetch(endpoint, question),
    (e) => !String(e).includes("private"),
  );
  assert.equal(rejected.browser.length, 0);
});

test("page exit cancels active requests and leaves complete responses alone", async () => {
  const { win, calls } = fixture(({ events }) => events.onmessage(headers));
  const response = await win.fetch(endpoint, question);
  const reading = response.text();
  win.dispatchEvent(new Event("pagehide"));
  await assert.rejects(reading, { name: "AbortError" });
  assert.equal(calls[1][0], "site_cancel");
});
test("On-site login and chat use only native requests with neither a hosted retry nor WebView access to loopback", async () => {
  const local = {
    api: "http://127.0.0.1:8765/rapi",
    chat: "http://127.0.0.1:8765/chat-api",
  };
  const requests = [];
  const fx = fixture(({ request, events }) => {
    requests.push(request);
    events.onmessage({ ...headers, status: 401 });
    events.onmessage({ type: "end" });
  }, local);
  const reply = await fx.win.fetch(
    local.chat + "/api/chat/v2/stream",
    question,
  );
  assert.equal(reply.status, 401);
  assert.equal(requests[0].path, "/api/chat/v2/stream");
  assert.equal(requests[0].service, "chat");
  await fx.win.fetch(local.api + "/api/reports/v1/auth/methods");
  assert.equal(requests[1].service, "report");
  await assert.rejects(fx.win.fetch(endpoint, question));
  await assert.rejects(fx.win.fetch("http://127.0.0.1:8765/other", question));
  assert.equal(requests.length, 2);
  assert.deepEqual(fx.browser, []);
  const hosted = fixture(() => assert.fail("not the selected site"));
  await assert.rejects(
    hosted.win.fetch(local.chat + "/api/chat/v2/stream", question),
  );
  assert.deepEqual(hosted.browser, []);
});

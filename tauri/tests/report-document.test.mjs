import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reportAdapterPlugin } from "../scripts/report-adapter.mjs";
import {
  documentFailure,
  printableReport,
} from "../scripts/report-document.mjs";

const root = new URL("../.cache/19805f7/report-web/src/", import.meta.url);
const pinned = (name) => readFileSync(new URL(name, root), "utf8");
const api = reportAdapterPlugin({ seohanSite: true }).transform(
  pinned("api/chat.js"),
  "/src/api/chat.js",
).code;
const fetchFunction = api.slice(
  api.indexOf("export async function fetchChatReportHtml"),
  api.indexOf("/** 로컬 dual 모드"),
);
const moduleFrom = (code) =>
  import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
const { chatReportFetchUrl } = await moduleFrom(
  pinned("lib/chat/chatReport.js"),
);
const { makeReader } = await moduleFrom(
  "export const makeReader=(chatReportFetchUrl, CHAT_API_BASE, chatAuthHeaders, getToken, fetch, readerHtml=(text)=>text)=>(" +
    fetchFunction.replace("export ", "").trim() +
    ")",
);

test("both report paths use a single authenticated GET per click without sending another question", async () => {
  const base = "http://127.0.0.1:8765/chat-api";
  for (const path of ["/reports/", "/api/chat/v2/reports/"]) {
    const id = "face".repeat(8);
    const card = "/chat-api" + path + id;
    const attempts = [],
      sent = [];
    const reader = makeReader(
      chatReportFetchUrl,
      base,
      async (opts) => {
        attempts.push(opts);
        return { Authorization: opts.fresh ? "Bearer second" : "Bearer first" };
      },
      () => "employee",
      async (url, init) => {
        sent.push({ url, ...init });
        return sent.length === 1
          ? new Response(null, { status: 401 })
          : new Response("<h1>시험</h1>");
      },
    );
    const read = new AbortController();
    await assert.rejects(reader(card, { signal: read.signal }), {
      status: 401,
    });
    assert.equal(sent.length, 1);
    assert.equal(await reader(card, { fresh: true }), "<h1>시험</h1>");
    assert.deepEqual(
      attempts.map((a) => a.fresh),
      [false, true],
    );
    assert.deepEqual(
      sent.map((r) => r.headers.Authorization),
      ["Bearer first", "Bearer second"],
    );
    assert.equal(sent[0].signal, read.signal);
    assert.equal(attempts[0].signal, read.signal);
    for (const r of sent) {
      assert.equal(r.url, base + path + id);
      assert.equal(r.method ?? "GET", "GET");
      assert.equal(r.credentials, "omit");
      assert.equal(r.redirect, "error");
      assert.equal(r.body, undefined);
    }
  }
});

test("a dialog closed during authorization or a different sign-in prevents the read", async () => {
  const card = "/chat-api/reports/" + "a".repeat(32);
  for (const kind of ["close", "change", "logout"]) {
    let session = "employee",
      sent = 0;
    const controller = new AbortController();
    const reader = makeReader(
      chatReportFetchUrl,
      "/chat-api",
      async () => {
        if (kind === "close") controller.abort();
        else session = kind === "logout" ? null : "someone-else";
        return { Authorization: "Bearer unused" };
      },
      () => session,
      async () => {
        sent++;
        return new Response("no");
      },
    );
    await assert.rejects(reader(card, { signal: controller.signal }), {
      name: "AbortError",
    });
    assert.equal(sent, 0);
    await assert.rejects(reader("https://other.invalid" + card), {
      status: 400,
    });
    assert.equal(sent, 0);
  }
});

test("only authentication failures suggest login and arbitrary error text never reaches employees", () => {
  const hidden = "private-body-or-ticket";
  const explain = (status, stage = "fetch") =>
    documentFailure({ status, message: hidden }, stage);
  assert.match(explain(401), /인증.*401/);
  assert.match(explain(403), /권한.*403/);
  assert.match(explain(404), /찾지 못/);
  assert.match(explain(503), /503/);
  assert.match(explain(0, "timeout"), /시간.*초과/);
  assert.match(explain(0, "frame"), /미리보기/);
  assert.match(explain(0, "preview"), /형식/);
  for (const message of [
    explain(0),
    explain(404),
    explain(403),
    explain(503),
    explain(500, "preview"),
    explain(0, "frame"),
    documentFailure(new Error(hidden), "fetch"),
  ]) {
    assert.doesNotMatch(message, /로그인|private-body-or-ticket/);
  }
});

test("blank report responses and oversized documents have distinct explanations", () => {
  function rejectsBeforeParsing(body, reason, message) {
    assert.throws(
      () => printableReport(body),
      (error) => {
        assert.equal(error.message, reason);
        assert.match(documentFailure(error, "preview"), message);
        return true;
      },
    );
  }
  for (const body of [null, undefined, "", " \r\n\t\u00a0"]) {
    rejectsBeforeParsing(body, "empty document", /비어 있/);
  }
  // A Korean document can exceed the byte limit well before the character limit.
  const bytes = 16 * 1024 * 1024;
  rejectsBeforeParsing(
    "가".repeat(Math.floor(bytes / 3) + 1),
    "document size",
    /너무 커서/,
  );
  rejectsBeforeParsing("a".repeat(bytes + 1), "document size", /너무 커서/);
});

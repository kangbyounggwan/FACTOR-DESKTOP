import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as vue from "vue";
import * as businessCopy from "../src/business-copy.mjs";
import * as legacySchema from "../src/legacy-schema.mjs";
import * as activity from "../src/tool-activity.mjs";
import * as conversationTitle from "../src/conversation-title.mjs";
import * as langgraph from "@langchain/langgraph/web";

const turnGraph = moduleFor("turn-graph", {
  "@langchain/langgraph/web": langgraph,
});

// Transpile the real frontend modules, injecting the IPC boundary and a deterministic clock.
// Each test has a new Vue effect scope, no native window, credentials, or external requests.
function moduleFor(file, deps = {}, timers = {}) {
  const source = readFileSync(
    new URL("../src/" + file + ".ts", import.meta.url),
    "utf8",
  );
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const result = {};
  Function(
    "require",
    "exports",
    "setTimeout",
    "clearTimeout",
    code,
  )(
    (id) => {
      if (id === "./business-copy.mjs") return businessCopy;
      if (id === "./chat-safety") return moduleFor("chat-safety");
      if (id === "./chat-history") return moduleFor("chat-history");
      if (!(id in deps)) throw Error("Unexpected import " + id);
      return deps[id];
    },
    result,
    timers.set,
    timers.clear,
  );
  return result;
}
const planner = moduleFor("planner");
test("Settings search covers the PC guide and supports normalized, multi-term queries", () => {
  const { settingsItems, filterSettings } = moduleFor("settings", {
    "@lucide/vue": {},
  });
  const guide = readFileSync(
    new URL("../integrations/seohan-pc/onsite.txt", import.meta.url),
    "utf8",
  );
  for (const item of settingsItems)
    assert.ok(guide.includes(item.title), item.title);
  const ids = (query) => filterSettings(query).map((item) => item.id);
  assert.deepEqual(
    ids("    "),
    settingsItems.map((item) => item.id),
  );
  assert.deepEqual(ids("   ＭＣＰ  연결  "), ["plugins"]);
  assert.deepEqual(ids("글자크기 색상"), ["appearance"]);
  assert.deepEqual(ids("사번"), ["account"]);
  assert.deepEqual(ids("호출"), ["usage"]);
  assert.deepEqual(ids("보관 삭제"), ["privacy"]);
  assert.deepEqual(ids("연결 진단"), ["general"]);
  assert.deepEqual(ids("이름이나 계정값"), []);
});
test("Display preferences ignore unknown options, extra data and invalid stored types", () => {
  const { preferencesOf } = moduleFor("preferences", { vue });
  const defaults = {
    size: "normal",
    accent: "ink",
    typing: true,
    showTitle: true,
  };
  for (const input of [
    null,
    "bad",
    [],
    { size: "140px", accent: "red", typing: 0, showTitle: "false" },
  ]) {
    assert.deepEqual(preferencesOf(input), defaults);
  }
  const choices = {
    size: "larger",
    accent: "green",
    typing: false,
    showTitle: false,
  };
  assert.deepEqual(
    preferencesOf({
      ...choices,
      user: "example",
      task: "private",
      draft: "private",
    }),
    choices,
  );
});
test("Report cards preserve ordering, ignore duplicate references, strip display syntax from copies and reject malformed tables", () => {
  const { parsePreview } = moduleFor("graph-preview", {
    "./legacy-schema.mjs": legacySchema,
  });
  const table = {
    ref: 1,
    title: "검사 결과",
    headers: ["라인", "NG"],
    rows: [["테스트", "0"]],
    total: [],
    note: "",
    count: 1,
    partial: false,
  };
  const raw = (t) =>
    JSON.stringify({ tables: [t], choices: [], omitted: false, noData: false });
  const preview = parsePreview(
    raw(table),
    "기준\n[[카드 1]]\n**AI 의견**\n[[카드 1]]",
  );
  assert.deepEqual(preview.blocks, ["기준", table, "**AI 의견**"]);
  assert.match(
    preview.plain,
    /기준[\s\S]*검사 결과[\s\S]*테스트  ·  0[\s\S]*AI 의견/,
  );
  assert.doesNotMatch(preview.plain, /카드|\*\*/);
  assert.equal(
    parsePreview(raw({ ...table, rows: [["라인"]] }), "질문"),
    undefined,
  );
  assert.equal(
    parsePreview(
      raw({ ...table, rows: new Array(22).fill(["row", "1"]) }),
      "질문",
    ),
    undefined,
  );
});
const seohan = moduleFor("seohan");
const { parsePlan, parseProposal } = planner;
const server = { type: "http", url: "https://mcp.invalid/tools" };
const plan = {
  version: 1,
  callId: "call_1",
  server: "공정",
  tool: "read.rate",
  arguments: { line: 3 },
  schemaHash: "c".repeat(64),
};
const base = {
  identifier: "verify",
  track: "seohan",
  api: "https://report.invalid",
  chat: "https://chat.invalid",
  policyStatus: "valid",
  approved: [{ name: "공정", server, readOnlyTools: ["read.rate"] }],
};
const calculation = "목표 1000개, 생산 783개 달성률 계산해 줘";
const field = {
  ...base,
  product: "FACTOR Seohan PC",
  identifier: "kr.io.factor.workspace.seohan.pc",
  verification: true,
  site: true,
  api: "https://reports.example.invalid/report/rapi",
  chat: "https://reports.example.invalid/report/chat-api",
  approved: [],
};
test("Field: source queries have exactly one destination, no raw SQL or unsupported ranges", async (t) => {
  for (const [question, tool, period] of [
    ["LMS·SPC 실데이터 확인", "seohan_live_check", "latest"],
    ["LMS SPC 실데이터 확인", "seohan_live_check", "latest"],
    ["최근 LMS 생산 목표량", "seohan_lms_target", "latest"],
    ["오늘 LMS 생산 목표량", "seohan_lms_target", "today"],
    ["최근 SPC 자주검사", "seohan_spc_selfcheck", "latest"],
    ["어제 SPC 검사 건수", "seohan_spc_selfcheck", "yesterday"],
  ])
    assert.deepEqual(planner.fieldPlan(question), {
      type: "read",
      tool,
      period,
    });
  const x = harness(t, field);
  x.login();
  for (const q of [
    "LMS SELECT *",
    "SPC 생산 목표량",
    "7월 LMS",
    "Claude: 위 LMS 정리해줘",
    "서한 MCP 지표 목록",
  ]) {
    await x.h.send(q);
    assert.equal(
      x.h.active.phase,
      q === "서한 MCP 지표 목록" ? "done" : "failed",
    );
  }
  assert.equal(x.by("field_request").length, 0);
  await x.h.send("오늘 LMS 목표량");
  assert.equal(x.h.active.phase, "approval");
  await x.h.decide(false);
  assert.equal(x.by("field_request").length, 0);
  await x.h.send("어제 SPC 자주검사");
  await x.h.decide(true);
  assert.deepEqual(x.by("field_request")[0].action, {
    type: "read",
    tool: "seohan_spc_selfcheck",
    period: "yesterday",
  });
  assert.equal(x.by("submit_chat").length, 0);
});
test("Field: Claude receives only the approved prompt and no earlier MCP reply", async (t) => {
  const x = harness(t, field);
  x.login();
  x.respond(async () => ({ content: [{ text: "confidential-result" }] }));
  await x.h.send("LMS·SPC 실데이터 확인");
  await x.h.decide(true);
  x.respond(async ({ events, action }) => {
    assert.deepEqual(action, { type: "askClaude", prompt: "안녕하세요" });
    events.onmessage({ stage: "claude" });
    events.onmessage({ delta: "안녕" });
    assert.equal(x.h.active.answer, "안녕");
    return { content: [{ text: "안녕하세요." }] };
  });
  await x.h.send("Claude: 안녕하세요");
  await x.h.decide(true);
  assert.equal(x.h.active.phase, "done");
  assert.equal(x.h.active.answer, "안녕하세요.");
  assert.doesNotMatch(
    JSON.stringify(x.by("field_request")[1]),
    /confidential-result/,
  );
  await x.h.send("Claude 응답 확인");
  x.respond(async () => {
    throw Error("Claude 요청이 거부됐습니다. HTTP 401");
  });
  await x.h.decide(true);
  assert.equal(x.h.active.phase, "failed");
  assert.match(x.h.active.answer, /401/);
  assert.equal(x.by("open_report").length, 0);
});
test("Field: a normal verify build never treats a failed chat login as local authorization", async (t) => {
  const x = harness(t, {
    ...field,
    identifier: "kr.io.factor.workspace.seohan.verify",
    site: false,
    api: null,
    chat: null,
  });
  await x.h.send("Claude 응답 확인");
  assert.equal(x.h.active.phase, "setup");
  assert.equal(x.by("field_request").length, 0);
});

const questions = JSON.parse(
  readFileSync(
    new URL("../integrations/seohan-pc/questions.json", import.meta.url),
  ),
);
test("Usage counts completed requests once, never authorization, failed chat or stale receipts", async (t) => {
  const x = harness(t, field);
  x.login();
  await x.h.send("오늘 불량라인정리");
  const id = x.h.active.id;
  const response = {
    type: "done",
    id,
    text: "시험",
    verified: true,
    conversation: "same",
    proposal: "",
  };
  x.packet(response);
  x.packet(response);
  assert.deepEqual(x.usage, ["report"]);
  await x.h.send("어제도 알려줘");
  x.emit("error", "401");
  await x.h.send("오늘 LMS 생산 목표량");
  await x.h.decide(false);
  assert.deepEqual(x.usage, ["report"]);
  await x.h.send(questions.join("\n"));
  await x.h.decide(true);
  await x.h.send("Claude 응답 확인");
  await x.h.decide(true);
  assert.deepEqual(x.usage, ["report", "field", "claude"]);
  await x.h.send("어제도 알려줘");
  x.packet({
    ...response,
    id: x.h.active.id,
    preview: '{"choices":["시험"],"tables":[{"rows":"bad"}]}',
  });
  assert.equal(x.h.active.phase, "failed");
  assert.deepEqual(x.usage, ["report", "field", "claude"]);
});
test("Timing averages use measured samples only without retaining any account or question", () => {
  const { emptyUsage, recordUse, averageMs } = moduleFor("session-usage");
  const usage = emptyUsage();
  assert.equal(averageMs(usage.first), undefined);
  recordUse(usage, "report", { text: 37, end: 110, detail: "질문 원문" });
  recordUse(usage, "report", { text: 13, end: 50 });
  recordUse(usage, "report", { end: 110 });
  recordUse(usage, "builtin", { text: 0, end: 0 });
  assert.equal(averageMs(usage.first), 25);
  assert.equal(averageMs(usage.complete), 90);
  assert.equal(usage.counts.report, 3);
  assert.doesNotMatch(JSON.stringify(usage), /원문/);
});
test("Field: all three selected report questions bind exact dates, lines and metrics with a single confirmation", async (t) => {
  const x = harness(t, field);
  const expected = [
    { metric: "LMS_TARGET", date: "2026-11-25", line: "P91A" },
    { metric: "SPC_NG", date: "2026-11-25", line: "P91A" },
    { metric: "SPC_NG", date: "2026-11-09", line: "P92C" },
  ];
  assert.equal(questions.length, 3);
  for (const [i, q] of questions.entries())
    assert.deepEqual(planner.fieldPlan(q), {
      type: "workdays",
      queries: [expected[i]],
    });
  await x.h.send(questions.join("\n"));
  assert.equal(x.h.active.phase, "login");
  x.login(true, 5);
  assert.equal(x.h.active.phase, "approval");
  assert.equal(Object.keys(x.h.active.approval.arguments).length, 3);
  assert.match(
    x.h.active.approval.arguments["질문 2"],
    /IS_FAIL 또는 IS_OVER가 Y인 행/,
  );
  assert.equal(x.by("field_request").length, 0);
  await x.h.decide(true);
  assert.equal(x.by("field_request").length, 1);
  assert.equal(x.by("field_request")[0].generation, 5);
  assert.deepEqual(x.by("field_request")[0].action, {
    type: "workdays",
    queries: expected,
  });
  assert.equal(x.by("submit_chat").length, 0);
  x.login(false, 6);
  assert.equal(x.h.threads.length, 0);
});
test("On-site Report draws protected workday visualizations without broadening ordinary field permissions", async (t) => {
  const profile = {
    ...field,
    api: "http://127.0.0.1:8765/rapi",
    chat: "http://127.0.0.1:8765/chat-api",
  };
  assert.ok(planner.localReportPC(profile));
  assert.ok(!planner.localReportPC({ ...profile, chat: field.chat }));
  const x = harness(t, profile);
  const items = [
    "2026년 11월 25일 P91A 라인의 LMS 생산 목표량이 몇 개인지 알려줘. 품번별 목표량을 표와 막대 차트로 보여줘.",
    "2026년 11월 25일 P91A 자주검사에서 NG였던 항목을 알려줘. SPC 검사 항목별 NG 건수를 표와 막대 차트로 보여줘.",
    "2026년 11월 25일 P91A의 EIS 공정 불량 등록 수량과 유형을 표와 막대 차트로 보여줘.",
    "위 내용 보고서로 만들어줘.",
  ];
  for (const [i, q] of items.entries()) {
    assert.equal(planner.fieldPlan(q, true), "report", q);
    if (i < 2) assert.equal(planner.fieldPlan(q), "help");
    await x.h.send(q);
    if (!i) {
      assert.equal(x.h.active.phase, "login");
      x.login();
      assert.equal(x.h.active.approval.kind, "send");
      await x.h.decide(true);
    }
    assert.equal(x.by("submit_chat")[i].question, q);
    if (i) assert.equal(x.by("submit_chat")[i].conversationId, "report-turn");
    x.emit("conversation", "report-turn");
    x.emit("delta", "서한 리포트 응답");
    x.emit("done");
  }
  assert.equal(x.by("field_request").length, 0);
  for (const text of [
    "2026-11-25 P91A LMS 목표량을 표로 보여줘",
    "2026-11-25 P91A 자주검사 NG 건수 그래프로 그려줘",
  ])
    assert.equal(planner.fieldPlan(text, true), "report", text);
  for (const text of [
    items[0] + " 비밀번호",
    items[0].replace("25일", "31일"),
    items[0].replace("품번별 목표량", "사번별 번호"),
    items[0].replace("품번별 목표량", "NG 건수"),
    items[0] + "\n" + items[1],
  ])
    assert.equal(planner.fieldPlan(text, true), "help", text);
  for (const q of questions)
    assert.equal(planner.fieldPlan(q, true).type, "workdays");
});
test("Field: unknown workday boundaries do not silently query a different day", () => {
  for (const q of [
    "2026-11-31 P91A LMS 목표량",
    "2026-11-09 P92C LMS 목표량",
    "2026년 11월 9일 P91A 자주검사 NG 항목과 팀장 이름",
    "2026-11-09 P91A 자주검사 NG 항목\n임의 질문",
    [...questions, questions[1]].join("\n"),
    [questions[0], questions[0]].join("\n"),
  ])
    assert.equal(planner.fieldPlan(q), "help", q);
});
test("Field: report questions use the employee's existing conversation, not external Claude or the MCP hints", async (t) => {
  const x = harness(t, field);
  const q = "오늘 불량라인정리";
  await x.h.send(q);
  assert.equal(x.h.active.phase, "login");
  assert.equal(x.by("open_report").length, 1);
  x.login();
  assert.equal(x.h.active.approval.kind, "send");
  await x.h.decide(true);
  assert.equal(x.by("submit_chat").length, 1);
  assert.equal(x.by("submit_chat")[0].question, q);
  x.emit("conversation", "saved-turn");
  x.emit("delta", "확인한 답변");
  x.emit("done");
  assert.equal(x.h.active.answer, "확인한 답변");
  await x.h.send("그중 첫 번째 라인은?");
  assert.equal(x.by("submit_chat")[1].conversationId, "saved-turn");
  assert.equal(x.by("field_request").length, 0);
  x.login(false, 2);
  assert.equal(x.h.active, null);
});
const pilotEntry = {
  name: "서한 월별 지표",
  server: { type: "http", url: "https://mcp.invalid/api/chat/seohan-mcp" },
  readOnlyTools: ["seohan_catalog", "seohan_query", "seohan_detail"],
  seohanOAuth: {
    issuer: "https://auth.invalid",
    clientId: "desktop",
    port: 41791,
  },
};
const pilot = {
  ...base,
  approved: [pilotEntry],
  policyKey: "3".repeat(64),
  api: null,
  chat: null,
};
const monthQuestion = "2025년 11월 A라인 공정불량을 10월과 비교해 줘.";

test("Seohan: ambiguous periods, changed deltas and inconsistent evidence never become answers", () => {
  const entry = seohan.seohanEntry(pilot);
  const local = seohan.directPlan(monthQuestion, entry);
  for (const variant of [
    { delta: 301 },
    {
      evidence: [
        { ...ppm.evidence[0], counts: { defect_qty: 7, input_qty: 10000 } },
        ppm.evidence[1],
      ],
    },
    { previous_as_of: "wrong" },
    { status: "comparison_unavailable" },
  ]) {
    assert.throws(
      () =>
        seohan.renderRead(local, { structuredContent: { ...ppm, ...variant } }),
      /일치하지/,
    );
  }
  const exact = seohan.directPlan(
    '서한 MCP 범위="A라인" 2025-11 출하 실적 조회',
    entry,
  );
  assert.equal(exact.args.scope_ref, "A라인");
  for (const malformed of [
    "서한 MCP A 2025-110 공정불량",
    "서한 MCP A 2025-11~2025-10 공정불량",
  ]) {
    assert.throws(() => seohan.directPlan(malformed, entry));
  }
  const ref = seohan.renderRead(local, { structuredContent: ppm }).reference;
  assert.throws(
    () => seohan.directPlan("서한 MCP 근거", entry, { ...ref, until: 0 }),
    /30분/,
  );
});
test("Seohan: zero input is not zero PPM, whole counts and rounded values agree", () => {
  const entry = seohan.seohanEntry(pilot);
  const local = seohan.directPlan("서한 MCP A 2025-11 공정불량 조회", entry);
  const data = {
    ...ppm,
    compare_month: undefined,
    delta: undefined,
    previous: undefined,
    previous_as_of: undefined,
    status: "not_calculable",
    value: null,
    evidence: [
      {
        ...ppm.evidence[0],
        value: null,
        counts: { input_qty: 0, defect_qty: 0 },
      },
    ],
  };
  assert.match(
    seohan.renderRead(local, { structuredContent: data }).text,
    /산출 불가/,
  );
  const row = {
    ...data,
    value: "333333.33",
    status: "ok",
    evidence: [
      {
        ...ppm.evidence[0],
        value: "333333.33",
        counts: { input_qty: 3, defect_qty: 1 },
      },
    ],
  };
  assert.match(
    seohan.renderRead(local, { structuredContent: row }).text,
    /333,333\.33 PPM/,
  );
});

const args = {
  metric: "process_defect_ppm",
  scope_ref: "A",
  month: "2025-11",
  compare_month: "2025-10",
};
const at = "2025-12-01T00:00:00+09:00";
const ppm = {
  ...args,
  value: "800.00",
  previous: 500,
  delta: 300,
  unit: "PPM",
  as_of: at,
  previous_as_of: at,
  status: "ok",
  source: "EIS · 승인 월별 집계",
  timezone: "Asia/Seoul",
  result_id: "r".repeat(32),
  evidence: [
    {
      status: "closed",
      value: 800,
      month: "2025-11",
      as_of: at,
      counts: { defect_qty: 8, input_qty: 10000 },
    },
    {
      status: "closed",
      value: 500,
      month: "2025-10",
      as_of: at,
      counts: { defect_qty: 10, input_qty: 20000 },
    },
  ],
};
test("Enterprise metric previews and local draft snapshots use checked data, never a remote chart", () => {
  const entry = seohan.seohanEntry(pilot);
  const query = seohan.directPlan(monthQuestion, entry);
  const copy = moduleFor("report-drafts", { vue });
  const { parsePreview } = moduleFor("graph-preview", {
    "./legacy-schema.mjs": legacySchema,
  });
  const malicious = { bars: { label: "not a metric" } };
  const { preview, text } = seohan.renderRead(query, {
    structuredContent: { ...ppm, verifiedMetrics: malicious },
  });
  assert.equal(preview.plain, text);
  assert.deepEqual(preview.verifiedMetrics.bars.names, ["2025-11", "2025-10"]);
  assert.deepEqual(preview.verifiedMetrics.bars.series[0], {
    label: "공정불량",
    values: [800, 500],
    texts: ["800 PPM", "500 PPM"],
  });
  assert.deepEqual(preview.blocks[1].rows[0], [
    "2025-11",
    "800",
    "마감",
    "2025-12-01 00:00",
  ]);
  assert.doesNotMatch(
    JSON.stringify(preview),
    /not a metric|result_id|rrrrrrrrrr|scope_ref|10,000/,
  );
  const turn = {
    id: "test",
    source: "mcp",
    enterprise: "gateway",
    question: monthQuestion,
    answer: text,
    phase: "done",
    preview,
  };
  const section = copy.sectionFor(turn);
  assert.equal(section.enterprise, "gateway");
  assert.equal(section.body, text);
  assert.deepEqual(section.bars, preview.verifiedMetrics.bars);
  assert.deepEqual(section.visuals[0].rows, preview.blocks[1].rows);
  preview.verifiedMetrics.bars.series[0].values[0] = 42;
  preview.blocks[1].rows[0][1] = "42";
  assert.equal(section.bars.series[0].values[0], 800);
  assert.equal(section.visuals[0].rows[0][1], "800");
  const remote = parsePreview(
    JSON.stringify({
      choices: [],
      tables: [],
      omitted: false,
      noData: false,
      verifiedMetrics: malicious,
    }),
    "시험",
  );
  assert.ok(remote);
  assert.equal(remote.verifiedMetrics, undefined);
});

test("Monthly chart declines missing, provisional, zero-input and high-precision comparisons", () => {
  const entry = seohan.seohanEntry(pilot);
  const plan = seohan.directPlan(monthQuestion, entry);
  for (const [variant, expected] of [
    [{ status: "empty", value: null }, "—"],
    [{ status: "unavailable", value: null }, "—"],
    [{ status: "partial", value: 800 }, "800"],
    [
      {
        status: "closed",
        value: null,
        counts: { input_qty: 0, defect_qty: 0 },
      },
      "산출 불가",
    ],
  ]) {
    const data = {
      ...ppm,
      status: "comparison_unavailable",
      delta: undefined,
      value: variant.value,
      evidence: [{ ...ppm.evidence[0], ...variant }, ppm.evidence[1]],
    };
    const { preview } = seohan.renderRead(plan, { structuredContent: data });
    assert.equal(preview.verifiedMetrics.bars, undefined);
    assert.equal(preview.blocks[1].rows[0][1], expected);
    assert.match(preview.blocks[0], /비교할 수 없습니다/);
  }
  const sales = seohan.directPlan(
    "서한 MCP A 2025-11 출하 실적 2025-10 비교",
    entry,
  );
  const value = "12345678901234567890.123456";
  const previous = "12345678901234567890.123455";
  const { preview } = seohan.renderRead(sales, {
    structuredContent: {
      ...ppm,
      metric: "shipment_amount",
      unit: "백만원",
      value,
      previous,
      delta: "0.000001",
      evidence: [
        { ...ppm.evidence[0], value },
        { ...ppm.evidence[1], value: previous },
      ],
    },
  });
  assert.equal(preview.verifiedMetrics.bars, undefined);
  assert.equal(
    preview.blocks[1].rows[0][1],
    "12,345,678,901,234,567,890.123456",
  );
  assert.match(preview.blocks[0], /[+]0\.000001 백만원/);
});

test("Large approved metric catalog keeps all rows in copies and cannot export a partial table", () => {
  const entry = seohan.seohanEntry(pilot);
  const plan = seohan.directPlan("서한 MCP 지표 목록", entry);
  const available = Array.from({ length: 121 }, (_, i) => ({
    ...args,
    unit: "PPM",
    as_of: at,
    status: "closed",
    scope_ref: "Line" + i,
  }));
  const { text, preview } = seohan.renderRead(plan, {
    structuredContent: { available },
  });
  assert.equal(preview.blocks[1].rows.length, 120);
  assert.equal(preview.blocks[1].partial, true);
  assert.equal(preview.blocks[1].count, 121);
  assert.match(preview.plain, /Line120/);
  const doc = moduleFor("report-drafts", { vue }).sectionFor({
    id: "list",
    phase: "done",
    source: "mcp",
    enterprise: "gateway",
    question: "지표 목록",
    answer: text,
    preview,
  });
  assert.equal(doc.visuals, undefined);
  assert.match(doc.body, /Line120/);
});

test("An enterprise selection keeps built-in calculation and the tool list on the PC", async (t) => {
  const x = harness(t, pilot);
  x.h.changeTarget("gateway");
  await x.h.send("사용 가능한 도구");
  assert.match(x.h.active.answer, /서한 지표 조회/);
  assert.doesNotMatch(x.h.active.answer, /seohan_query/);
  await x.h.send("목표 1000개 실적 783개 달성률과 잔여 수량 계산해");
  assert.equal(x.h.active.phase, "approval");
  assert.equal(x.h.active.source, "local");
  assert.equal(x.h.active.approval.title, "생산 달성률 계산");
  await x.h.decide(false);
  assert.equal(x.h.current.target, "gateway");
  assert.equal(x.by("seohan_read").length, 0);
});

test("Seohan MCP: catalog, natural query and evidence use only signed interactive reads", async (t) => {
  const x = harness(t, pilot);
  x.respond(async ({ call, started, token }) => {
    assert.equal(token, undefined);
    started.onmessage("login");
    assert.match(x.h.active.answer, /브라우저/);
    started.onmessage("started");
    assert.equal(x.h.active.phase, "running");
    return {
      structuredContent:
        call.name === "seohan_catalog"
          ? {
              available: [
                { ...args, unit: "PPM", as_of: at, status: "closed" },
              ],
            }
          : ppm,
      content: [{ text: "UNTRUSTED" }],
    };
  });
  await x.h.send("서한 MCP 지표 목록");
  assert.equal(x.h.active.phase, "approval");
  assert.equal(x.h.active.approval.login, "https://auth.invalid");
  assert.equal(x.by("seohan_read").length, 0);
  await x.h.decide(true);
  assert.match(x.h.active.answer, /공정불량/);
  assert.equal(x.h.active.followup, "서한 MCP A 2025-11 공정불량 조회");
  await x.h.send(x.h.active.followup);
  assert.equal(x.h.active.approval.arguments.scope_ref, "A");
  await x.h.decide(false);
  await x.h.send(monthQuestion);
  assert.deepEqual({ ...x.h.active.approval.arguments }, args);
  await x.h.decide(true);
  assert.match(x.h.active.answer, /\+300 PPM/);
  assert.doesNotMatch(JSON.stringify(x.h.current), /UNTRUSTED|rrrrrrrrrrrr/);
  await x.h.send("이어서 분자·분모를 알려 줘.");
  assert.equal(x.h.active.phase, "approval");
  assert.doesNotMatch(JSON.stringify(x.h.current), /rrrrrrrrrrrr/);
  await x.h.decide(true);
  assert.match(x.h.active.answer, /불량 8개 \/ 투입 10,000개/);
  assert.match(x.h.active.answer, /불량 10개 \/ 투입 20,000개/);
  assert.deepEqual(
    x.by("seohan_read").map((c) => c.call.name),
    ["seohan_catalog", "seohan_query", "seohan_detail"],
  );
  assert.deepEqual(x.by("seohan_read")[2].call.arguments, {
    result_id: ppm.result_id,
  });
  for (const route of ["open_report", "submit_chat", "mcp_request"])
    assert.equal(x.by(route).length, 0);
});
test("Seohan MCP: cannot turn a server proposal or an unapproved entry into OAuth", async (t) => {
  for (const change of [
    { approved: [] },
    { track: "cloud" },
    { policyKey: null },
    { policyStatus: "expired" },
    { policyExpiresAt: 1 },
    { approved: [pilotEntry, pilotEntry] },
    { approved: [{ ...pilotEntry, seohanOAuth: undefined }] },
    {
      approved: [
        {
          ...pilotEntry,
          server: { type: "http", url: "https://mcp.invalid/other" },
        },
      ],
    },
  ]) {
    const x = harness(t, { ...pilot, ...change, api: base.api });
    x.login();
    await x.h.send("서한 MCP 지표 목록");
    assert.equal(x.h.active.phase, "setup");
    assert.equal(x.by("seohan_read").length + x.by("submit_chat").length, 0);
  }
  assert.throws(() =>
    parseProposal(
      JSON.stringify({
        ...plan,
        server: pilotEntry.name,
        tool: "seohan_catalog",
        arguments: {},
      }),
      pilot,
      new Set(),
    ),
  );
  const x = harness(t, {
    ...pilot,
    approved: [{ ...pilotEntry, readOnlyTools: ["seohan_catalog"] }],
  });
  await x.h.send("서한 MCP A 2025-10 출하 실적");
  assert.equal(x.h.active.phase, "failed");
  assert.equal(x.by("seohan_read").length, 0);
});
test("Seohan MCP: references belong to one thread, endpoint and session", async (t) => {
  const x = harness(t, pilot);
  x.respond(async () => ({ structuredContent: ppm }));
  await x.h.send(monthQuestion);
  await x.h.decide(true);
  const original = x.h.current.id;
  x.h.newChat();
  await x.h.send("서한 MCP 근거");
  assert.equal(x.h.active.phase, "failed");
  x.h.select(original);
  const replacement = {
    ...pilotEntry,
    seohanOAuth: { ...pilotEntry.seohanOAuth, clientId: "changed" },
  };
  x.profile.value.approved = [replacement];
  await x.h.send("서한 MCP 근거");
  assert.equal(x.h.active.phase, "failed");
  x.profile.value.approved = [pilotEntry];
  await x.h.send("서한 MCP 근거");
  assert.equal(x.h.active.phase, "approval");
  x.login(true, 7);
  await x.h.decide(true);
  assert.equal(x.by("seohan_read").length, 1);
  await x.h.send("서한 MCP 근거");
  assert.equal(x.h.active.phase, "failed");
});
test("Seohan MCP: malformed commands, unknown periods, denied and mismatched data stay local", async (t) => {
  const x = harness(t, { ...pilot, api: base.api });
  x.login(true, 1);
  for (const q of [
    "서한 MCP 작성",
    "서한 MCP A 2025-13 공정불량",
    "서한 MCP A 2025-09 공정불량 2025-11 비교",
    "서한 MCP A 2025-09 공정불량 비교",
    "서한 MCP A 2025-11 공정불량 출하실적",
    "서한 MCP A 2025-11 공정불량 삭제해줘",
  ]) {
    await x.h.send(q);
    assert.equal(x.h.active.phase, "failed", q);
  }
  const count = x.h.current.turns.length;
  for (const sample of [
    "Bearer secret",
    "github_pat_FAKEONLY1234",
    "-----BEGIN PRIVATE KEY-----",
    "https://example.invalid/?access_token=dummy",
  ]) {
    await x.h.send("서한 MCP " + sample);
    assert.equal(x.h.current.turns.length, count);
    assert.match(x.h.error, /인증 토큰/);
  }
  assert.equal(x.by("submit_chat").length, 0);
  assert.equal(x.by("seohan_read").length, 0);
  for (const r of [
    { isError: true, content: [{ text: "raw_secret" }] },
    { structuredContent: { ...ppm, scope_ref: "B" } },
    { structuredContent: { ...ppm, previous: 300 } },
    { structuredContent: { ...ppm, unit: "건" } },
    { structuredContent: { ...ppm, month: "2024-01" } },
  ]) {
    x.respond(async () => r);
    await x.h.send(monthQuestion);
    await x.h.decide(true);
    assert.equal(x.h.active.phase, "failed");
    assert.doesNotMatch(x.h.active.answer, /raw_secret|800/);
  }
});
test("Seohan MCP: cancellation and partial results cannot invent a comparison", async (t) => {
  const x = harness(t, pilot);
  x.respond(async () => {
    throw "MCP_CANCELLED: 로그인을 취소했습니다.";
  });
  await x.h.send(monthQuestion);
  await x.h.decide(true);
  assert.equal(x.h.active.phase, "cancelled");
  x.respond(async () => ({
    structuredContent: {
      ...ppm,
      status: "comparison_unavailable",
      delta: undefined,
      evidence: [{ ...ppm.evidence[0], status: "partial" }, ppm.evidence[1]],
    },
  }));
  await x.h.send(monthQuestion);
  await x.h.decide(true);
  assert.match(x.h.active.answer, /집계 중/);
  assert.doesNotMatch(x.h.active.answer, /\+300/);
  x.respond(async () => ({
    structuredContent: { status: "unavailable", month: "2025-10" },
  }));
  await x.h.send(monthQuestion);
  await x.h.decide(true);
  assert.match(x.h.active.answer, /집계가 없습니다/);
  await x.h.send("서한 MCP 근거");
  assert.equal(x.h.active.phase, "failed");
});

const flush = () => new Promise((resolve) => setImmediate(resolve));
function harness(t, custom = {}, options) {
  let channel,
    receipt = null;
  const snapshots = new Map();
  let remote = async () => ({
    content: [{ text: "결과" }],
    structuredContent: { total: 12 },
  });
  const profile = vue.ref({ ...base, ...custom });
  const scope = vue.effectScope();
  const tasks = new Map(),
    calls = [];
  const invoke = async (cmd, args) => {
    calls.push({ cmd, ...args });
    if (cmd === "subscribe_report") channel = args.sink;
    if (cmd === "chat_receipt")
      return typeof receipt === "function" ? receipt() : receipt;
    if (
      cmd === "mcp_request" ||
      cmd === "seohan_read" ||
      cmd === "field_request"
    )
      return remote(args);
    if (cmd === "workspace") return profile.value;
    if (cmd === "cancel_mcp") return true;
  };
  const core = { invoke, Channel: class {} };
  const api = moduleFor("api", { "@tauri-apps/api/core": core });
  const clarification = moduleFor("clarification", {
    "./legacy-schema.mjs": legacySchema,
  });
  const { useHarness } = moduleFor(
    "harness",
    {
      "@tauri-apps/api/core": core,
      "./api": api,
      "./planner": planner,
      "./seohan": seohan,
      "./chat-timing": moduleFor("chat-timing"),
      "./example-context": moduleFor("example-context"),
      "./conversation-title.mjs": conversationTitle,
      "./turn-graph": turnGraph,
      "./clarification": clarification,
      "./factor-chat": moduleFor("factor-chat", {
        "./clarification": clarification,
        "@tauri-apps/api/core": core,
        "./legacy-schema.mjs": legacySchema,
      }),
      "./tool-activity.mjs": activity,
      "./answer-insights": moduleFor("answer-insights"),
      "./report-context": moduleFor("report-context"),
      "./graph-preview": moduleFor("graph-preview", {
        "./legacy-schema.mjs": legacySchema,
      }),
      vue: { ...vue, onUnmounted: vue.onScopeDispose },
    },
    {
      set(fn, ms) {
        tasks.set(fn, ms);
        return fn;
      },
      clear(key) {
        tasks.delete(key);
      },
    },
  );
  const usage = [];
  const h = scope.run(() =>
    useHarness(
      profile,
      () => api.launch("chat", { left: 220, top: 52, width: 980, height: 720 }),
      (kind) => usage.push(kind),
      options,
    ),
  );
  t.after(() => scope.stop());
  return {
    h,
    profile,
    calls,
    usage,
    by: (cmd) => calls.filter((c) => c.cmd === cmd),
    respond(fn) {
      remote = fn;
    },
    setReceipt(value) {
      receipt = value;
    },
    packet(event) {
      channel.onmessage({
        id: h.active?.id,
        generation: h.generation,
        ...event,
      });
    },
    emit(type, text, generation = 1, id = h.active?.id) {
      const key = generation + ":" + id;
      const v = snapshots.get(key) || {
        text: "",
        conversation: "",
        proposal: "",
        verified: true,
      };
      if (type === "reset") v.text = "";
      if (type === "delta") v.text += text;
      if (type === "proposal") v.proposal = v.proposal ? "invalid" : text;
      if (type === "conversation") v.conversation = text;
      snapshots.set(key, v);
      channel.onmessage({
        type,
        text,
        generation,
        id,
        ...(type === "done" ? v : {}),
      });
    },
    login(signedIn = true, generation = 1) {
      channel.onmessage({ type: "identity", signedIn, generation });
    },
    tick(ms) {
      for (const [fn, delay] of [...tasks])
        if (ms >= delay) {
          tasks.delete(fn);
          fn();
        }
    },
  };
}
test("the shared turn graph isolates parallel decisions and binds context before tool selection", async () => {
  const start = {
    target: "factor",
    origin: "user",
    data: false,
    gateway: "none",
    task: "none",
    read: false,
    skill: false,
    builtin: false,
    opening: false,
    detail: true,
  };
  const cases = [
    [{ opening: true }, "factor", "open"],
    [{}, "factor", "refine"],
    [{ detail: false }, "factor", "keep"],
    [
      { origin: "option", task: "personal", skill: true, builtin: true },
      "factor",
      "keep",
    ],
    [{ origin: "option", data: true, skill: true }, "blocked-option", "keep"],
    [
      {
        origin: "business-reply",
        task: "personal",
        builtin: true,
        skill: true,
      },
      "business-reply",
      "keep",
    ],
    [{ data: true, task: "candidate", read: true }, "review", "keep"],
    [{ data: true, task: "candidate" }, "clarify", "keep"],
    [
      { data: true, task: "personal", target: "company", detail: false },
      "task",
      "keep",
    ],
    [{ task: "candidate" }, "task", "task"],
    [{ task: "personal", detail: false, opening: true }, "task", "task"],
    [{ task: "personal", detail: false }, "task", "keep"],
    [
      { target: "company", data: true, task: "candidate", read: true },
      "company",
      "keep",
    ],
    [
      { target: "claude", data: true, task: "candidate", read: true },
      "claude",
      "keep",
    ],
    [{ target: "claude", skill: true }, "skill", "keep"],
    [
      {
        automation: "run",
        opening: true,
        data: true,
        skill: true,
        builtin: true,
      },
      "run",
      "keep",
    ],
    [
      { automation: "run", origin: "option", data: true },
      "blocked-option",
      "keep",
    ],
    [{ automation: "thread", data: true }, "ask-account", "keep"],
    [{ automation: "thread", data: true, target: "claude" }, "claude", "keep"],
    [{ automation: "thread", task: "personal", opening: true }, "task", "keep"],
    [{ target: "report", builtin: true }, "builtin", "keep"],
    [{ target: "report" }, "report", "keep"],
    [{ gateway: "setup", data: true }, "setup-gateway", "keep"],
    [{ target: "report", gateway: "legacy" }, "gateway", "keep"],
    [{ target: "gateway" }, "gateway", "keep"],
  ];
  await Promise.all(
    cases.map(async ([overrides, route, topic]) => {
      const facts = Object.freeze({ ...start, ...overrides });
      assert.deepEqual(await turnGraph.planTurn(facts), { route, topic });
    }),
  );
});

test("cancellation and disconnect during graph planning never dispatch tools, tasks or messages", async (t) => {
  const calls = [];
  const x = harness(
    t,
    { track: "cloud" },
    {
      factor: {
        ask() {
          calls.push("factor");
        },
      },
      company: {
        plan() {
          calls.push("company");
        },
      },
      tasks: {
        plan: () => ({
          personal: true,
          execute() {
            calls.push("task");
          },
        }),
      },
    },
  );
  const sending = x.h.send("내일 할 일에 일정 확인 추가");
  await x.h.cancel();
  await sending;
  assert.equal(x.h.active.phase, "cancelled");
  x.h.changeTarget("company");
  const reading = x.h.send("오늘 생산량 조회");
  x.h.forgetCompany("company");
  await reading;
  assert.equal(x.h.busy, false);
  assert.equal(x.h.current.turns.length, 1);
  assert.deepEqual(calls, []);
});

test("a linked detail can be shorter than the opening turn, while ordinary follow-ups cannot rename it", async (t) => {
  const opening = "이번에 필요한 문서를 하나 작성하고 싶어";
  const { h } = harness(
    t,
    { track: "cloud" },
    {
      factor: {
        ask: async ({ question }) =>
          question === opening
            ? {
                text: "어떤 문서인가요?",
                clarification: {
                  kind: "detail",
                  prompt: "어떤 문서인가요?",
                  options: [],
                },
              }
            : { text: "답변" },
      },
    },
  );
  await h.send(opening);
  await h.send("회의 안건 초안");
  assert.equal(h.current.title, "회의 안건 초안");
  await h.send("두 번째 문단의 날짜 표현을 더 자세히 풀어서 적어 줘.");
  assert.equal(h.current.title, "회의 안건 초안");
});

test("thread titles use the opening detail, survive retries and never replace sent messages", async (t) => {
  const sent = [];
  const factor = {
    ask: async ({ question }) => {
      sent.push(question);
      if (question === "작업")
        return {
          text: "어떤 작업인가요?",
          clarification: {
            kind: "detail",
            prompt: "어떤 작업인가요?",
            options: [],
          },
        };
      if (question === "실패한 요청") throw Error("offline");
      return { text: "본문 내용은 제목에 포함하지 않습니다." };
    },
  };
  const { h } = harness(t, { track: "cloud" }, { factor });
  await h.send("작업");
  await h.send("실패한 요청");
  assert.equal(h.current.title, "작업");
  const detail = "팀별 예산을 별무리라고 부를게. 항목을 정리해 줘.";
  await h.send(detail);
  assert.equal(h.current.title, "별무리 팀별 예산");
  await h.send("다시 알려줘");
  assert.deepEqual(sent, ["작업", "실패한 요청", detail, "다시 알려줘"]);
  assert.equal(h.current.turns[2].question, detail);
  assert.equal(h.current.title, "별무리 팀별 예산");
  h.changeTarget("company");
  await h.send("다른 기업 질문");
  h.forgetCompany("company");
  assert.equal(h.current.title, "별무리 팀별 예산");
  assert.equal(h.current.turns.length, 4);
  h.newChat();
  h.current.draft = "포장재 입고 기준을 확인해 줘. 답변은 표로 작성해 줘.";
  h.newChat();
  assert.equal(h.threads[0].title, "포장재 입고 기준");
  assert.match(h.threads[0].draft, /표로 작성/);
  h.current.draft = "api_key=do-not-display";
  h.newChat();
  assert.equal(h.threads[0].title, "작성 중인 대화");
});
test("the common chat needs neither Report nor a company and connectors never run implicitly", async (t) => {
  const sent = [];
  const factor = {
    ask: async (turn, _, delta) => {
      sent.push(turn.question);
      delta("첫 ");
      return { text: "첫 답변" };
    },
  };
  const x = harness(
    t,
    { track: "cloud", approved: [], api: null, chat: null },
    { factor },
  );
  await x.h.send("확인용 짧은 메일 써 줘");
  assert.equal(x.h.active.source, "factor");
  assert.equal(x.h.active.answer, "첫 답변");
  await x.h.send("이번 주 출하 실적 알려줘");
  assert.equal(x.h.active.phase, "setup");
  assert.ok(x.h.active.needsConnector);
  x.h.changeTarget("company");
  await x.h.send("권한 없는 기업 조회");
  assert.equal(x.h.active.phase, "setup");
  assert.deepEqual(sent, ["확인용 짧은 메일 써 줘"]);
  for (const cmd of [
    "subscribe_report",
    "submit_chat",
    "open_report",
    "seohan_read",
    "field_request",
    "company_query",
  ])
    assert.equal(x.by(cmd).length, 0, cmd);
  let registered = true;
  const y = harness(t, pilot, { factor, registered: async () => registered });
  y.respond(async ({ call }) => ({
    structuredContent:
      call.name === "seohan_catalog"
        ? { available: [{ ...args, unit: "PPM", as_of: at, status: "closed" }] }
        : ppm,
  }));
  await y.h.send("서한 MCP 지표 목록");
  assert.equal(y.h.active.phase, "setup");
  assert.equal(y.by("seohan_read").length, 0);
  y.h.changeTarget("gateway");
  await y.h.send("서한 MCP 지표 목록");
  assert.equal(y.h.active.phase, "done");
  await y.h.send(monthQuestion);
  assert.equal(y.h.active.phase, "done");
  assert.equal(y.h.active.approval, undefined);
  assert.match(y.h.active.answer, /\+300 PPM/);
  registered = false;
  await y.h.send("서한 MCP 지표 목록");
  assert.equal(y.h.active.phase, "setup");
  assert.deepEqual(
    y.by("seohan_read").map((x) => x.call.name),
    ["seohan_catalog", "seohan_query"],
  );
  assert.deepEqual(sent, ["확인용 짧은 메일 써 줘"]);
});

test("a connected company gets only the approved read from FACTOR, preserving the default target", async (t) => {
  const reads = [];
  const general = [];
  const entry = { name: "조회 전용", server, readOnlyTools: ["ask_factory"] };
  const company = {
    plan: (question) => ({ entry, tool: "ask_factory", args: { question } }),
    async query(read) {
      reads.push(read.args);
      return { text: "기업 조회 결과" };
    },
  };
  const factor = {
    async ask(turn) {
      general.push(turn.question);
      return { text: "일반 답변" };
    },
  };
  const { h } = harness(
    t,
    { ...base, track: "cloud", api: null, chat: null, approved: [entry] },
    { factor, company },
  );
  const q = "오늘 생산현황 확인해";
  await h.send("회의 안내 메일 써 줘");
  await h.send(q);
  assert.equal(h.active.phase, "approval");
  assert.equal(h.active.enterprise, "company");
  assert.equal(h.active.source, "mcp");
  assert.equal(h.active.approval.title, "기업 데이터 조회");
  assert.ok(h.active.approval.destination.includes(server.url));
  assert.deepEqual({ ...h.active.approval.arguments }, { question: q });
  assert.deepEqual(reads, []);
  await h.decide(false);
  assert.deepEqual(reads, []);
  await h.send(q);
  await h.decide(true);
  await h.decide(true);
  assert.equal(h.active.phase, "done");
  assert.equal(h.active.answer, "기업 조회 결과");
  assert.equal(h.autoCompany, entry.name);
  assert.equal(h.current.target ?? "factor", "factor");
  assert.equal(reads.length, 1);
  assert.deepEqual({ ...reads[0] }, { question: q });
  await h.send("가동률 계산 방법 설명해 줘");
  assert.deepEqual(general, [
    "회의 안내 메일 써 줘",
    "가동률 계산 방법 설명해 줘",
  ]);
  await h.send(calculation);
  assert.equal(h.active.source, "local");
  await h.decide(false);
  await h.send("오늘 SPC 검사 이력 조회");
  assert.equal(h.active.phase, "done");
  assert.equal(reads.length, 2);
  h.stopCompanyRouting();
  await h.send("어제 생산 실적 확인해");
  assert.equal(h.active.phase, "approval");
  h.forgetCompany("company");
  await h.decide(true);
  assert.equal(reads.length, 2);
  assert.equal(h.autoCompany, "");
  assert.equal(h.busy, false);
  assert.ok(!JSON.stringify(h.threads).includes(q));
  assert.ok(!JSON.stringify(h.threads).includes("기업 조회 결과"));
});

test("a report clarification follows its approved company thread without personal history", async (t) => {
  const reads = [],
    general = [];
  const entry = {
    name: "사내 조회",
    server,
    readOnlyTools: ["ask_factory"],
    reportLogin: {},
  };
  const company = {
    plan: (question) => ({ entry, tool: "ask_factory", args: { question } }),
    async query(plan, callId, _started, handle) {
      assert.deepEqual(Object.keys(plan.args), ["question"]);
      reads.push({ question: plan.args.question, callId, handle });
      return {
        text: "어떤 항목을 조회할까요?",
        preview: {
          choices: ["운반비", "포장비", "둘 다"],
          blocks: [],
          noData: false,
          omitted: false,
        },
      };
    },
  };
  const factor = {
    async ask(turn) {
      general.push(turn.question);
      return { text: "일반 답변" };
    },
  };
  const { h } = harness(
    t,
    { ...base, track: "cloud", api: null, chat: null, approved: [entry] },
    { factor, company },
  );
  const q = "2026년 10월 영업 출하 단위 경비의 계획과 실적은 EA당 각각 얼마야?";
  const read = async (text) => {
    const n = reads.length;
    await h.send(text);
    if (!n || !h.autoCompany) {
      assert.equal(h.active.phase, "approval", text);
      assert.equal(reads.length, n);
      await h.decide(true);
    } else {
      assert.ok(!h.active.approval);
      assert.ok(!h.active.steps.some((s) => s.label.includes("승인 대기")));
    }
    assert.equal(h.active.phase, "done");
    assert.equal(reads.length, n + 1);
    return reads.at(-1);
  };
  const first = h.current.id;
  const a = await read(q);
  assert.match(a.handle, /^[0-9a-f-]{36}$/);
  assert.notEqual(a.handle, first);
  const b = await read("전부 조회해줘");
  assert.equal(b.handle, a.handle);
  assert.notEqual(b.callId, a.callId);
  assert.equal(b.question, "전부 조회해줘");
  h.newChat();
  await h.send("전부 조회해줘");
  assert.deepEqual(general, ["전부 조회해줘"]);
  const c = await read(q);
  assert.notEqual(c.handle, a.handle);
  h.select(first);
  assert.equal((await read("두 번째")).handle, a.handle);
  assert.equal((await read("2")).handle, a.handle);
  await h.send("이메일 작성 방법을 설명해 줘");
  assert.equal(general.at(-1), "이메일 작성 방법을 설명해 줘");
  h.forgetCompany("company");
  assert.notEqual((await read(q)).handle, a.handle);
});

test("explicit company reads skip both approval states and never enable implicit routing", async (t) => {
  const reads = [];
  const entry = { name: "선택한 회사", server, readOnlyTools: ["ask_factory"] };
  const company = {
    plan: (question) => ({ entry, tool: "ask_factory", args: { question } }),
    async query(plan) {
      reads.push(plan.args.question);
      return { text: "조회 완료" };
    },
  };
  const { h } = harness(
    t,
    { ...base, track: "cloud", approved: [entry] },
    { factor: {}, company },
  );
  h.changeTarget("company");
  for (const q of ["이번 달 생산 실적 조회", "어제 SPC 불량 건수 조회"]) {
    await h.send(q);
    assert.equal(h.active.phase, "done");
    assert.equal(h.active.enterprise, "company");
    assert.equal(
      h.active.steps.some((s) => /승인|Windows/.test(s.label)),
      false,
    );
    assert.equal(h.autoCompany, "");
  }
  assert.equal(reads.length, 2);
  h.changeTarget("factor");
  await h.send("오늘 생산현황 확인해");
  assert.equal(h.active.phase, "approval");
  await h.decide(true);
  assert.equal(h.autoCompany, entry.name);
  entry.name = "다른 회사";
  await h.send("오늘 생산현황 확인해");
  assert.equal(h.active.phase, "approval");
  entry.name = "중간 변경";
  await h.decide(true);
  assert.equal(h.active.phase, "setup");
  assert.equal(reads.length, 3);
});

test("drafts follow the selected destination and revoking a source erases only its own drafts", async (t) => {
  const { h } = harness(t, base, { factor: {} });
  const a = h.current.id;
  h.current.draft = "개인";
  h.changeTarget("company");
  assert.equal(h.current.draft, "");
  h.current.draft = "기업";
  h.changeTarget("report");
  h.current.draft = "사번";
  h.changeTarget("gateway");
  h.newChat();
  h.select(a);
  assert.equal(h.current.draft, "개인");
  h.changeTarget("report");
  assert.equal(h.current.draft, "사번");
  h.forgetCompany("report");
  assert.equal(h.current.target, "factor");
  assert.equal(h.current.draft, "개인");
  assert.ok(!JSON.stringify(h.threads).includes("사번"));
  h.changeTarget("company");
  assert.equal(h.current.draft, "기업");
  h.changeTarget("factor");
  h.forgetCompany("company");
  assert.ok(!JSON.stringify(h.threads).includes("기업"));
  assert.equal(h.current.draft, "개인");
});

test("a direct change of signed-in Report user purges its conversation without closing FACTOR", async (t) => {
  const x = harness(t, base, {
    factor: { ask: async () => ({ text: "독립 대화" }) },
    registrationOnly: true,
  });
  x.login(true, 1);
  await x.h.send("메일 작성");
  x.h.changeTarget("report");
  await x.h.send("리포트 전용 질문");
  x.emit("delta", "기업 결과");
  x.emit("done");
  x.login(true, 2);
  assert.equal(x.h.current.target, "factor");
  assert.equal(x.h.current.turns.length, 1);
  assert.equal(x.h.current.turns[0].answer, "독립 대화");
  assert.equal(x.h.authenticated, true);
});

test("activity belongs to the confirmed call, not the proposal or a denied request", async (t) => {
  const x = harness(t, field);
  x.login();
  await x.h.send(calculation);
  assert.equal(x.h.active.activity, undefined);
  await x.h.decide(false);
  assert.equal(x.h.active.activity, undefined);
  await x.h.send(calculation);
  await x.h.decide(true);
  const initial = x.h.active.activity;
  assert.equal(initial.items[0].name, "production_rate");
  assert.equal(initial.items[0].state, "completed");
  assert.equal(initial.items[0].detail, '{"target":1000,"actual":783}');
  let channel;
  x.respond(async ({ events }) => {
    channel = events;
    assert.equal(x.h.active.activity, undefined);
    events.onmessage({ stage: "collector" });
    events.onmessage({ stage: "collector" });
    assert.equal(activity.summarize(x.h.active.activity), "연동 1개 사용 중");
    return { isError: true, content: [{ text: "처리 실패" }] };
  });
  await x.h.send("어제 SPC 자주검사");
  await x.h.decide(true);
  channel.onmessage({ stage: "collector" });
  assert.equal(x.h.active.activity.items.length, 1);
  assert.equal(x.h.active.activity.items[0].state, "failed");
  assert.equal(initial.items[0].state, "completed");
  x.respond(async () => ({ content: [{ text: "ok" }] }));
  await x.h.send("오늘 LMS 목표량");
  await x.h.decide(true);
  assert.equal(x.h.active.activity.items[0].state, "completed");
  assert.equal(x.h.active.activity.items[0].name, "seohan_lms_target");
  x.respond(async () => {
    throw new Error("실행을 취소했습니다.");
  });
  await x.h.send("오늘 LMS 목표량");
  await x.h.decide(true);
  assert.equal(x.h.active.activity, undefined);
});
test("tool activity is scoped by login, turn and sequence, and cannot trigger a native action", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("라인 상태를 알려줘");
  const ids = new Map();
  const event = (status) =>
    activity.tracePacket(
      {
        stage: "tool_activity",
        call_id: "a",
        kind: "tool",
        status,
        name: "Skill",
        arguments: { skill: "claw-hwp:hwp", key: "secret" },
      },
      ids,
    );
  x.emit("activity", event("running"), 0);
  x.emit("activity", event("running"), 1, "wrong-id");
  assert.equal(x.h.active.activity, undefined);
  x.emit("activity", event("running"));
  x.emit("activity", event("running"));
  assert.equal(x.h.active.activity.items.length, 1);
  x.emit("reset", "prose");
  assert.equal(x.h.active.activity.items[0].state, "running");
  x.emit("delta", "대답");
  x.emit("done");
  assert.equal(x.h.active.phase, "done");
  x.emit("activity", event("completed"));
  assert.equal(x.h.active.activity.items[0].state, "uncertain");
  assert.doesNotMatch(JSON.stringify(x.h.active.activity), /secret/);
  assert.equal(x.by("mcp_request").length, 0);
  assert.deepEqual(x.usage, ["report"]);
  await x.h.send("다음 라인 상태를 알려줘");
  x.packet({ type: "activity", text: event("running"), from: 1, through: 1 });
  assert.equal(x.h.active.activity.items.length, 1);
  x.packet({ type: "activity", text: event("completed"), from: 3, through: 3 });
  assert.equal(x.h.active.activity, undefined);
  x.login(false, 2);
  assert.equal(x.h.active, null);
});
test("session exit checks the active generation and only clears the draft after the native close event", async (t) => {
  const x = harness(t);
  assert.throws(() => x.h.endSession(), /로그인 상태/);
  x.login(true, 22);
  x.h.current.draft = "공용 PC에서 지울 초안";
  await x.h.endSession();
  assert.equal(x.by("end_session")[0].generation, 22);
  assert.ok(x.h.current.draft);
  x.login(false, 23);
  assert.equal(x.h.current.draft, "");
  assert.match(x.h.notice, /초안/);
  x.login(true, 24);
  await x.h.send(calculation);
  assert.equal(x.h.notice, "");
  assert.throws(() => x.h.endSession(), /진행 중/);
  assert.equal(x.by("end_session").length, 1);
});
test("only unambiguous production quantities route to the local tool", () => {
  for (const q of [
    calculation,
    "실적 783, 목표 1,000 달성율",
    "목표량 1000 실적 783 잔여 수량",
  ])
    assert.deepEqual(parsePlan(q).args, { target: 1000, actual: 783 });
  assert.equal(parsePlan("목표 1개, 생산 0개 달성률").args.actual, 0);
  assert.equal(parsePlan("사용 가능한 도구를 알려 줘"), "list");
  for (const q of [
    "목표 5만 생산 3만 달성률",
    "목표 50kg 실적 30kg 달성률",
    "목표 1.5개 생산 1개 달성률",
    "목표 1 생산 -1 달성률",
    "오늘 목표 50 실적 40 달성률과 원인",
    "목표 10 실적 3 생산 4 달성률",
    "오늘 생산 현황을 요약해 줘",
  ])
    assert.equal(parsePlan(q), null, q);
  assert.throws(() => parsePlan("목표 0개, 생산 1개 달성률"));
  assert.throws(() => parsePlan("목표 1000000000 실적 1 달성률"));
});
test("proposal must be unique, schema-bound and explicitly allowed for the current company", () => {
  const seen = new Set();
  const parse = (changes = {}, p = base) =>
    parseProposal(JSON.stringify({ ...plan, ...changes }), p, seen);
  for (const bad of [
    { version: 2 },
    { tool: "read" },
    { server: "공정 " },
    { schemaHash: "bad" },
    { callId: "" },
    { arguments: { line: [1] } },
    { arguments: { constructor: "x" } },
    { arguments: { "te\u200bst": "x" } },
    { arguments: { note: "검사\u202e표시" } },
    { arguments: { note: "\ud800" } },
    { arguments: { note: "a\tb" } },
    { arguments: { line: "가".repeat(700) } },
    { command: "anything" },
  ])
    assert.throws(() => parse(bad));
  for (const p of [
    { ...base, track: "cloud" },
    { ...base, policyStatus: "expired" },
    { ...base, approved: [] },
    { ...base, approved: [...base.approved, ...base.approved] },
  ])
    assert.throws(() => parse({}, p));
  assert.equal(parse().schemaHash, plan.schemaHash);
  assert.throws(() => parse());
});
test("unconfigured user keeps local calculations on first setup, server replacement erases history", async (t) => {
  const x = harness(t, { api: null, chat: null });
  await x.h.send(calculation);
  assert.equal(x.h.active.phase, "approval");
  assert.equal(x.by("mcp_request").length, 0);
  await x.h.decide(true);
  assert.equal(x.by("mcp_request").length, 1);
  assert.equal(x.h.threads.length, 1);
  await x.h.send("서버 질문");
  assert.equal(x.h.active.phase, "setup");
  assert.equal(x.h.active.source, "none");
  x.profile.value = { ...base };
  await vue.nextTick();
  assert.equal(x.h.threads.length, 1);
  x.profile.value = { ...base, api: "https://new.invalid" };
  await vue.nextTick();
  assert.equal(x.h.threads.length, 0);
  assert.match(x.h.notice, /이전 대화/);
});
test("login never sends a pending question without confirmation, stale frames ignored, conversations scoped", async (t) => {
  const x = harness(t);
  await x.h.send("질문");
  assert.equal(x.h.active.phase, "login");
  x.login();
  assert.equal(x.h.active.approval.kind, "send");
  assert.equal(x.by("submit_chat").length, 0);
  await x.h.decide(true);
  const id = x.h.active.id;
  assert.equal(x.by("submit_chat").length, 1);
  x.emit("delta", "다른 사용자", 0);
  x.emit("delta", "다른 질문", 1, "wrong");
  x.emit("conversation", "conv1");
  x.emit("delta", "현재");
  x.emit("done");
  assert.equal(x.h.active.answer, "현재");
  await x.h.send("후속");
  assert.equal(x.by("submit_chat").at(-1).conversationId, "conv1");
  x.emit("conversation", "");
  x.emit("delta", "이전", 1, id);
  x.emit("done");
  await x.h.send("다음");
  assert.equal(
    x.by("submit_chat").at(-1).conversationId,
    "conv1",
    "an empty event cannot erase the committed conversation",
  );
  x.emit("delta", "이전 계정");
  x.login(false, 2);
  assert.equal(x.h.threads.length, 0);
  assert.equal(x.h.active, null);
  assert.equal(x.by("stop_chat").length, 1);
  x.login(true, 3);
  x.emit("done", null, 1, id);
  assert.equal(x.h.threads.length, 0);
});
test("login, approval and stream timeout cannot dispatch later; cancellation stops only its own turn", async (t) => {
  const x = harness(t);
  await x.h.send("질문");
  x.tick(120000);
  x.login();
  assert.equal(x.h.active.phase, "cancelled");
  assert.equal(x.by("submit_chat").length, 0);
  await x.h.send(calculation);
  x.tick(120000);
  await x.h.decide(true);
  assert.equal(x.by("mcp_request").length, 0);
  await x.h.send("응답 대기");
  x.tick(180000);
  assert.equal(x.h.active.phase, "failed");
  assert.equal(x.by("stop_chat")[0].id, x.h.active.id);
  await x.h.send("취소");
  await x.h.cancel();
  x.emit("delta", "늦음");
  x.emit("done");
  assert.equal(x.h.active.phase, "cancelled");
  assert.equal(x.by("stop_chat").length, 2);
});
test("plain text is never a tool invocation, duplicate or failed proposals cannot execute", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("일반");
  x.emit("delta", JSON.stringify(plan));
  x.emit("done");
  assert.equal(x.h.active.phase, "done");
  for (const type of ["done", "error"]) {
    await x.h.send("가동률 조회 요청");
    x.emit("delta", "폐기할 내용");
    x.emit("proposal", JSON.stringify(plan));
    x.emit("proposal", JSON.stringify(plan));
    x.emit(type);
    await flush();
    assert.equal(x.h.active.phase, "failed");
    assert(!x.h.active.answer.includes("폐기할 내용"));
    await x.h.decide(true);
  }
  assert.equal(x.by("mcp_request").length, 0);
});
test("a policy replaced during the stream cannot authorize a stale proposal", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("조회");
  x.emit("proposal", JSON.stringify(plan));
  x.profile.value = { ...base, policyStatus: "expired" };
  x.emit("done");
  await flush();
  assert.equal(x.h.active.phase, "failed");
  assert.equal(x.by("mcp_request").length, 0);
});
test("confirmed server proposal preserves prose and passes only approved args and hash; ambiguous outcome is separate", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("조회");
  x.emit("delta", "설명");
  x.emit("proposal", JSON.stringify(plan));
  x.emit("done");
  await flush();
  assert.equal(x.h.active.intro, "설명");
  assert.equal(x.h.active.phase, "approval");
  let reject;
  x.respond(
    ({ started }) =>
      new Promise((_ok, no) => {
        reject = no;
        started.onmessage("started");
      }),
  );
  const end = x.h.decide(true);
  await x.h.decide(true);
  assert.equal(x.h.active.phase, "running");
  assert.equal(x.by("mcp_request").length, 1);
  const req = x.by("mcp_request")[0];
  assert.deepEqual(req.call, {
    name: plan.tool,
    arguments: plan.arguments,
    schemaHash: plan.schemaHash,
  });
  assert.equal(req.token, null);
  assert.equal(req.agentGeneration, 1);
  await x.h.cancel();
  assert.equal(x.by("cancel_mcp")[0].requestId, req.requestId);
  reject("MCP_OUTCOME_UNKNOWN: 실행 기록을 확인하세요.");
  await end;
  assert.equal(x.h.active.phase, "uncertain");
  assert.equal(x.h.active.steps.at(-1).state, "uncertain");
  assert.equal(x.h.error, "");
  assert.equal(
    x.by("submit_chat").length,
    1,
    "No automatic upload of MCP results",
  );
});
test("logout while confirming drops a late tool result and clears any proposal", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("조회");
  x.emit("proposal", JSON.stringify(plan));
  x.emit("done");
  await flush();
  let resolve;
  x.respond(
    () =>
      new Promise((ok) => {
        resolve = ok;
      }),
  );
  const pending = x.h.decide(true);
  assert.equal(x.h.active.phase, "confirming");
  x.login(false, 2);
  resolve({ content: [{ text: "late" }] });
  await pending;
  assert.equal(x.by("cancel_mcp").length, 1);
  assert.equal(x.h.threads.length, 0);
  assert.equal(x.h.active, null);
});

test("Unsent questions stay with their own conversation and clear on session loss", async (t) => {
  const x = harness(t);
  x.login(true);
  const first = x.h.current.id;
  x.h.current.draft = "첫 번째 초안";
  x.h.newChat();
  assert.equal(x.h.threads.length, 1);
  assert.equal(x.h.current.draft, "");
  const second = x.h.current.id;
  await x.h.send("사용 가능한 도구");
  x.h.current.draft = "두 번째 초안";
  x.h.select(first);
  assert.equal(x.h.current.draft, "첫 번째 초안");
  assert.equal(x.h.current.turns.length, 0);
  x.h.current.draft = "";
  await x.h.send(calculation);
  assert.equal(x.h.threads.length, 2);
  assert.equal(new Set(x.h.threads.map((v) => v.id)).size, 2);
  x.h.select(second);
  assert.equal(x.h.current.id, first);
  await x.h.decide(false);
  x.h.select(second);
  assert.equal(x.h.current.draft, "두 번째 초안");
  assert.equal(x.by("submit_chat").length, 0);
  x.login(false, 2);
  assert.equal(x.h.threads.length, 0);
  assert.equal(x.h.current.draft, "");
});

test("Opening the oldest draft at capacity retains it and forgotten drafts stay gone", async (t) => {
  const { h } = harness(t);
  const first = h.current.id;
  for (let i = 0; i < 30; i++) {
    h.current.draft = "초안 " + i;
    h.newChat();
  }
  h.current.draft = "추가";
  h.select(first);
  assert.equal(h.current.draft, "초안 0");
  assert.equal(h.threads.length, 30);
  assert(h.threads.some((v) => v.id === first));
  h.current.draft = "";
  h.newChat();
  assert(!h.threads.some((v) => v.id === first));
  assert.equal(h.threads.length, 29);
  h.clear();
  assert.equal(h.threads.length, 0);
  assert.equal(h.current.draft, "");
});

test("Changing an applied server removes the old draft and pending conversation", async (t) => {
  const x = harness(t);
  x.login(true);
  await x.h.send("주간 실적 안내");
  x.h.current.draft = "미전송 초안";
  x.profile.value = { ...x.profile.value, chat: "https://another.invalid" };
  await vue.nextTick();
  assert.equal(x.h.threads.length, 0);
  assert.equal(x.h.current.draft, "");
  assert.equal(x.h.authenticated, false);
  assert.equal(x.by("stop_chat").length, 1);
});

test("response times start after consent, ignore housekeeping and freeze after outcome", async (t) => {
  const x = harness(t);
  await x.h.send("서버 응답 시간");
  x.login();
  const turn = x.h.active;
  assert.equal(turn.timing, undefined);
  await x.h.decide(true);
  const timing = turn.timing;
  assert.equal(timing.stage, "prepare");
  x.emit("progress", "request", 0);
  assert.equal(timing.attempts, 0);
  for (const stage of [
    "request",
    "retry",
    "request",
    "headers",
    "bytes",
    "ignored",
  ])
    x.emit("progress", stage);
  assert.equal(timing.attempts, 2);
  assert.equal(timing.stage, "bytes");
  assert.equal(timing.event, undefined);
  assert.equal(timing.text, undefined);
  x.emit("progress", "lookup");
  x.emit("progress", "interpret");
  assert.equal(timing.stage, "lookup");
  x.emit("step", "실적 확인");
  assert.equal(timing.detail, "실적 확인");
  x.emit("delta", "   ");
  assert.equal(timing.text, undefined);
  x.emit("delta", "가동률");
  const at = timing.text;
  assert.equal(timing.stage, "text");
  x.emit("delta", " 72.3%");
  x.emit("done");
  assert.equal(timing.text, at);
  assert(
    timing.sent <= timing.connected &&
      timing.connected <= timing.bytes &&
      timing.bytes <= timing.event &&
      timing.event <= at &&
      at <= timing.end,
  );
  const old = JSON.stringify(timing);
  x.emit("step", "이전 질문");
  x.emit("progress", "request");
  assert.equal(JSON.stringify(timing), old);
  assert.equal(turn.answer, "   가동률 72.3%");
  await x.h.send("도착하지 않은 응답");
  x.emit("progress", "headers");
  x.emit("delta", "  ");
  x.emit("done");
  assert.match(x.h.active.answer, /텍스트 응답이 없습니다/);
  assert.equal(x.h.active.timing.text, undefined);
});

test("partial identifiers, reset messages, tool labels and receipts stay behind the public display boundary", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("검사 현황을 알려줘");
  const turn = x.h.active;
  x.emit("step", "SPC 테이블: hidden_schema.hidden_column");
  assert.doesNotMatch(JSON.stringify(turn.steps), /hidden|테이블/);
  assert.doesNotMatch(turn.timing.detail, /hidden|테이블/);
  x.emit("delta", "검사 기록 ");
  assert.match(turn.answer, /검사 기록/);
  for (const c of "TB_SAMPLE_HEADER.SITE_CODE = TB_SAMPLE_DETAIL.SITE_CODE") {
    x.emit("delta", c);
    assert.doesNotMatch(turn.answer, /TB|[._]|SITE_CODE/);
  }
  x.emit("reset");
  assert.equal(turn.answer, "");
  for (const c of "EIS (sample_defect_detail) 12건, LMS (demo_defect) 7건") {
    x.emit("delta", c);
    assert.doesNotMatch(turn.answer, /process|defect|demo|_[a-z]/);
  }
  x.emit("done");
  assert.equal(turn.answer, "EIS 12건, LMS 7건");
  assert.equal(turn.phase, "done");
  assert.notEqual(turn.timing.repaired, true);
  assert.doesNotMatch(
    JSON.stringify(turn),
    /process_defect|demo_defect|TB_SAMPLE_DETAIL/,
  );
});

test("split card placeholders never start first-answer timing or remove literal brackets", async (t) => {
  const x = harness(t);
  const { streamingProse, waitingForAnswer } = moduleFor("chat-timing");
  x.login();
  await x.h.send("라인 상태 알려줘");
  const turn = x.h.active;
  for (const part of [
    "[",
    "[카",
    "드 ",
    "1",
    "]",
    "]\n\n",
    "[[ 카드 2 ]]\n\n",
  ]) {
    x.emit("delta", part);
    assert.equal(turn.timing.text, undefined);
    assert.equal(waitingForAnswer(turn), true);
    assert.equal(streamingProse(turn.answer), "");
  }
  x.emit("delta", "[정상] 첫 문장\n\n[[카드 3]]\n\n다음 문장");
  assert.equal(waitingForAnswer(turn), false);
  assert.equal(streamingProse(turn.answer), "[정상] 첫 문장\n\n다음 문장");
  assert.match(turn.answer, /\[\[카드 1\]\]/);
  assert.equal(streamingProse("허용 [1, 3]"), "허용 [1, 3]");
  assert.equal(streamingProse("목록 [[정상]]"), "목록 [[정상]]");
  x.emit("done");
  assert.equal(turn.phase, "done");
});
test("a retracted draft and a data gap cannot claim the arrival time of a corrected answer", async (t) => {
  const { measurements, waitingForAnswer } = moduleFor("chat-timing");
  const x = harness(t);
  x.login();
  await x.h.send("오늘 검사 건수를 알려줘");
  const turn = x.h.active;
  x.emit("delta", "임시 문장");
  const time = turn.timing;
  const old = time.text;
  assert.equal(typeof old, "number");
  time.start -= 2400;
  x.emit("reset", "prose");
  assert.equal(time.previousText, old);
  assert.equal(waitingForAnswer(turn), true);
  assert.equal(
    measurements(time).some((r) => r.label === "첫 답변"),
    false,
  );
  x.emit("progress", "lookup");
  assert.equal(time.stage, "lookup");
  x.emit("delta", "정정된 답변");
  assert.equal(waitingForAnswer(turn), false);
  assert.ok(time.text >= old + 2399);
  x.emit("done");
  assert.equal(turn.answer, "정정된 답변");
  assert.equal(
    measurements(time).filter((r) => r.label === "교체 전 첫 본문").length,
    1,
  );
  await x.h.send("다음 날짜에는?");
  const next = x.h.active;
  x.packet({ type: "delta", text: "부분", from: 1, through: 1 });
  x.packet({ type: "delta", text: "누락", from: 3, through: 3 });
  assert.equal(waitingForAnswer(next), true);
  assert.equal(next.timing.text, undefined);
  x.packet({
    type: "done",
    text: "복구된 답변",
    conversation: "",
    proposal: "",
    verified: true,
  });
  assert.equal(next.answer, "복구된 답변");
  assert.equal(next.timing.repaired, true);
  assert.equal(typeof next.timing.text, "number");
});
test("response summary never includes free-form messages, targets or arbitrary server metadata", () => {
  const { started, mark, timingSummary } = moduleFor("chat-timing");
  const timing = started();
  for (const s of [
    "request",
    "headers",
    "bytes",
    "interpret",
    "lookup",
    "results",
    "text",
    "compose",
    "blocked",
    "toString",
    "__proto__",
  ])
    mark(timing, s);
  timing.end = 9000;
  timing.detail = "사내 비공개 업무";
  timing.signals.secret = 15;
  const copy = timingSummary(timing);
  assert.doesNotMatch(copy, /비공개|secret|blocked|toString|__proto__/);
  assert.match(copy, /조회 결과 확인 \d+ms/);
  assert.match(copy, /응답 종료 9.0초/);
});

test("lost text and final packet repair from the active receipt, never resubmitting a question", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("서버 질문");
  const id = x.h.active.id;
  x.packet({ type: "delta", text: "개", from: 2, through: 2 });
  assert.equal(x.h.active.answer, "");
  x.setReceipt({
    id,
    type: "done",
    generation: 1,
    text: "37개",
    conversation: "conv-A",
    proposal: "",
    verified: true,
    through: 3,
  });
  x.tick(1500);
  await flush();
  assert.equal(x.h.active.phase, "done");
  assert.equal(x.h.active.answer, "37개");
  assert.equal(x.h.active.timing.repaired, true);
  x.tick(3000);
  assert.equal(x.by("chat_receipt").length, 1);
  assert.equal(x.by("submit_chat").length, 1);
  await x.h.send("그다음은?");
  assert.equal(x.by("submit_chat").at(-1).conversationId, "conv-A");
  x.packet({ type: "delta", text: "3", from: 1, through: 1 });
  x.packet({ type: "delta", text: "3", from: 1, through: 1 });
  x.packet({ type: "delta", text: "3", from: 2, through: 2 });
  assert.equal(x.h.active.answer, "33");
  x.setReceipt({
    id: x.h.active.id,
    type: "error",
    generation: 1,
    text: "확정 실패",
  });
  x.tick(1500);
  await flush();
  assert.equal(x.h.active.phase, "failed");
  assert.equal(x.h.active.answer, "확정 실패");
  assert.equal(x.by("submit_chat").length, 2);
});
test("an invalid terminal or a receipt delayed across logout cannot commit or propose tools", async (t) => {
  const x = harness(t);
  x.login();
  await x.h.send("서버 질문");
  const terminal = {
    type: "done",
    generation: 1,
    text: "잘못된 답변",
    conversation: "private",
    proposal: "unsafe",
  };
  x.packet({ ...terminal, verified: false });
  assert.equal(x.h.active.phase, "failed");
  assert(!x.h.active.answer.includes(terminal.text));
  await x.h.send("두 번째 질문");
  assert(!x.by("submit_chat").at(-1).conversationId);
  let release;
  const id = x.h.active.id;
  x.setReceipt(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  x.tick(1500);
  await flush();
  x.login(false, 2);
  x.login(true, 3);
  release({ ...terminal, id, verified: true });
  await flush();
  assert.equal(x.h.active, null);
  assert.equal(x.h.threads.length, 0);
  assert.equal(x.by("mcp_request").length, 0);
});

test("workspace reload reattaches only to the same live generation without another POST or a tool proposal", async (t) => {
  const x = harness(t);
  x.login(true, 3);
  x.packet({ type: "reattach", generation: 2, id: "past" });
  assert.equal(x.h.active, null);
  x.packet({ type: "reattach", generation: 3, id: "durable" });
  await flush();
  assert.equal(x.by("submit_chat").length, 0);
  assert.equal(x.h.active.phase, "streaming");
  x.packet({ type: "delta", text: "개", from: 4, through: 4 });
  assert.equal(x.h.active.answer, "");
  x.packet({
    type: "done",
    verified: true,
    text: "37개",
    conversation: "restored",
    proposal: "never-execute",
  });
  assert.equal(x.h.active.phase, "done");
  assert.equal(x.h.active.answer, "37개");
  assert.equal(x.by("mcp_request").length, 0);
  assert.equal(x.by("submit_chat").length, 0);
  await x.h.send("다음 질문");
  assert.equal(x.by("submit_chat").at(-1).conversationId, "restored");
});
test("a day requested from EIS with only a monthly screen adds a local qualification without another send", async (t) => {
  const profile = {
    ...field,
    api: "http://127.0.0.1:8765/rapi",
    chat: "http://127.0.0.1:8765/chat-api",
  };
  const x = harness(t, profile);
  x.login();
  const q =
    "2026년 11월 25일 P91A의 EIS 공정 불량 등록 수량과 유형을 표와 막대 차트로 보여줘.";
  await x.h.send(q);
  x.emit(
    "activity",
    activity.tracePacket(
      { stage: "executor", step: "ERP 포털 조회: 범위" },
      new Map(),
    ),
  );
  const raw = "EIS는 월 단위 집계로 일자별 조건을 제공하지 않습니다.";
  x.emit("delta", raw);
  x.emit("done");
  assert.equal(x.h.active.phase, "done");
  assert.equal(x.h.active.answer, raw);
  assert.equal(x.h.active.workdayNote.cautions.length, 1);
  assert.match(
    x.h.active.workdayNote.cautions[0],
    /작업일의 불량 수량을 확정할 수 없/,
  );
  const suggestion = x.h.active.workdayNote.questions[0];
  assert.match(suggestion, /LMS 일별/);
  assert.equal(planner.fieldPlan(suggestion, true), "report");
  assert.equal(x.by("submit_chat").length, 1);
  assert.equal(x.by("submit_chat")[0].question, q);
  assert.equal(x.by("field_request").length, 0);
});

test("On-site composition of a protected metric requires the existing Report thread and explicit send", async (t) => {
  const profile = {
    ...field,
    api: "http://127.0.0.1:8765/rapi",
    chat: "http://127.0.0.1:8765/chat-api",
  };
  const q =
    "위 내용 보고서로 만들어줘. 2026년 11월 25일 P91A만 대상으로 LMS 생산 목표량, SPC 자주검사, EIS와 LMS 불량을 세 구역으로 정리해 줘.";
  assert.equal(planner.fieldPlan(q), "help");
  assert.equal(planner.fieldPlan(q, true), "report-confirm");
  for (const bad of [
    q + " 비밀번호",
    q + " API_KEY",
    q.replace("25일", "31일"),
    q + "\n질문",
    q + " 2026-11-26",
    q + " 사번",
    q + " LMS DELETE",
    q + " Claude: 질문",
    q + " 현장 MCP",
    q + " secret",
  ])
    assert.equal(planner.fieldPlan(bad, true), "help", bad);
  const x = harness(t, profile);
  x.login();
  await x.h.send(q);
  assert.equal(x.h.active.phase, "failed");
  assert.equal(x.by("submit_chat").length, 0);
  await x.h.send("공정 현황을 알려줘");
  x.emit("conversation", "report-thread");
  x.emit("delta", "등록 현황");
  x.emit("done");
  await x.h.send(q);
  assert.equal(x.h.active.approval.kind, "send");
  assert.equal(x.by("submit_chat").length, 1);
  await x.h.decide(false);
  assert.equal(x.h.active.phase, "cancelled");
  await x.h.send(q);
  await x.h.decide(true);
  assert.equal(x.by("submit_chat").length, 2);
  assert.equal(x.by("submit_chat")[1].conversationId, "report-thread");
  assert.equal(x.by("submit_chat")[1].question, q);
  assert.equal(x.by("field_request").length, 0);
  x.emit("delta", "완료");
  x.emit("done");
});

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const compiled = buildSync({
  stdin: {
    contents: ["model", "clicks", "capture"]
      .map((n) => 'export * from "./src/skills/' + n + '";')
      .join("\n"),
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
let unmount;
const vue = {
  ...require("vue"),
  onBeforeUnmount(fn) {
    unmount = fn;
  },
};
const module = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  compiled,
)(module, module.exports, (id) => (id === "vue" ? vue : require(id)));
const {
  skillSchema,
  stepLimit,
  splitTags,
  templates,
  describe,
  suggest,
  screenName,
  parseReply,
  watchable,
  nativeWatcher,
  organise,
  summaryLine,
  screenNames,
  screenAt,
  markKey,
  limits,
  useCapture,
  targetSchema,
  recorded,
  placed,
} = module.exports;

const press = (at, over = {}) => ({
  at,
  role: "button",
  name: "조회",
  hint: "",
  x: 0.5,
  y: 0.25,
  button: "left",
  ...over,
});
const heard = (over = {}) => ({
  kind: "click",
  ageMs: 0,
  role: "button",
  name: "조회",
  hint: "",
  x: 0.5,
  y: 0.25,
  button: "left",
  ...over,
});
const tidy = (raw) =>
  organise({ clicks: [], screens: [], scenes: [], steps: [], ...raw });
// A step as a left click leaves it.
const made = (action, at, role = "button", name = "조회") => ({
  action,
  reason: "",
  from: "click",
  at,
  event: { role, name },
});
const page = "https://mes.example.invalid/equipment/list";
const chrome = { file: "chrome.exe", name: "Google Chrome" };
const excel = { file: "EXCEL.EXE", name: "Microsoft Excel" };
const erp = { file: "erp.exe", name: "사내 ERP" };

test("클릭은 컨트롤 종류에 맞는 단계 이름이 된다", () => {
  for (const [role, left, right] of [
    ["button", "‘조회’ 버튼 클릭", "‘조회’ 버튼 우클릭"],
    ["link", "‘조회’ 링크 클릭", "‘조회’ 링크 우클릭"],
    ["menu", "‘조회’ 메뉴 선택", "‘조회’ 메뉴 우클릭"],
    ["tab", "‘조회’ 탭 선택", "‘조회’ 탭 우클릭"],
    ["check", "‘조회’ 체크", "‘조회’ 우클릭"],
    ["radio", "‘조회’ 선택", "‘조회’ 우클릭"],
    ["combo", "‘조회’ 목록 선택", "‘조회’ 목록 우클릭"],
    ["edit", "‘조회’ 입력", "‘조회’ 입력란 우클릭"],
    ["tree", "‘조회’ 항목 선택", "‘조회’ 항목 우클릭"],
    ["header", "‘조회’ 열 제목 클릭", "‘조회’ 열 제목 우클릭"],
  ]) {
    assert.equal(describe(press(0, { role })), left);
    assert.equal(describe(press(0, { role, button: "right" })), right);
  }
  assert.equal(
    describe(press(0, { role: "password", name: "" })),
    "비밀번호 입력",
  );
  assert.equal(
    describe(press(0, { role: "password", name: "", button: "right" })),
    "",
  );
  // No caption, no invented wording. Row and plain text never name a step.
  for (const role of ["button", "edit", "item", "text", "other"])
    assert.equal(describe(press(0, { role, name: "  " })), "");
  for (const role of ["item", "text", "other"])
    assert.equal(describe(press(0, { role, name: "한빛정밀" })), "");
});

test("행과 본문 글자는 검토자가 고르는 제안으로만 남는다", () => {
  const hint = "한빛정밀";
  assert.equal(
    suggest(press(0, { role: "item", hint })),
    "‘한빛정밀’ 항목 선택",
  );
  assert.equal(suggest(press(0, { role: "text", hint })), "‘한빛정밀’ 클릭");
  assert.equal(
    suggest(press(0, { role: "item", hint, button: "right" })),
    "‘한빛정밀’ 우클릭",
  );
  assert.equal(suggest(press(0, { role: "button", hint })), "");
  assert.equal(suggest(press(0, { role: "item", hint: " " })), "");
  const { steps, trace } = tidy({
    clicks: [press(3, { role: "item", name: "", hint })],
  });
  assert.deepEqual(steps, [made("", 3, "item", "")]);
  assert.equal(trace.marks[markKey(3)].hint, hint);
  assert.equal(JSON.stringify(steps).includes(hint), false);
});

test("창 제목에서 브라우저 이름을 걷어 화면 이름으로 쓴다", () => {
  for (const [title, name] of [
    ["발주 관리 - ERP - Google Chrome", "발주 관리 - ERP"],
    ["발주 관리 – ERP — Chromium", "발주 관리 – ERP"],
    ["검사 성적서 | Mozilla Firefox", "검사 성적서"],
    ["재고 현황 - 네이버 웨일", "재고 현황"],
    ["설비 점검 - Chrome Beta", "설비 점검"],
    [
      "발주 등록 - FACTOR MES - 개인 - Microsoft Edge",
      "발주 등록 - FACTOR MES",
    ],
    ["발주 등록 외 페이지 3개 - 프로필 1 - Microsoft Edge", "발주 등록"],
    ["Orders and 2 more pages - Work - MicrosoftEdge", "Orders"],
    ["  생산  계획\t- Whale ", "생산 계획"],
    // Not a browser: the title is the screen.
    ["자재 입고 - 개인", "자재 입고 - 개인"],
    ["SAP Easy Access", "SAP Easy Access"],
    ["견적 - 개인 - Google Chrome", "견적 - 개인"],
    ["", ""],
  ])
    assert.equal(screenName(title), name, title);
});

test("기록 응답은 정해진 모양만 받는다", () => {
  const screen = { kind: "screen", ageMs: 10, name: "발주 관리" };
  assert.deepEqual(parseReply({ watching: true, events: [heard(), screen] }), {
    watching: true,
    events: [heard(), screen],
  });
  for (const bad of [
    heard({ kind: "key" }),
    heard({ value: "입력값" }),
    heard({ role: "window" }),
    heard({ button: "middle" }),
    heard({ x: 1.2 }),
    heard({ y: -0.1 }),
    heard({ ageMs: -1 }),
    heard({ ageMs: 900_001 }),
    heard({ name: "가".repeat(41) }),
    heard({ hint: "가".repeat(25) }),
    heard({ name: "조회\n등록" }),
    heard({ name: "조​회" }),
    heard({ name: "password: hunter2" }),
    { ...screen, name: "나".repeat(81) },
    { ...screen, url: "https://erp.example/orders" },
    { kind: "screen", ageMs: 1 },
    null,
    "click",
  ])
    assert.deepEqual(
      parseReply({ watching: true, events: [bad, heard({ name: "저장" })] }),
      { watching: true, events: [heard({ name: "저장" })] },
      JSON.stringify(bad),
    );
  assert.deepEqual(
    parseReply({ watching: true, events: [heard({ x: null, y: null })] })
      .events,
    [heard({ x: null, y: null })],
  );
  const idle = { watching: false, events: [] };
  for (const raw of [
    undefined,
    null,
    "ok",
    [],
    { watching: "yes", events: [] },
    { watching: true },
    { watching: true, events: "none" },
  ])
    assert.deepEqual(parseReply(raw), idle);
  const many = Array.from({ length: 260 }, () => heard());
  assert.equal(parseReply({ watching: true, events: many }).events.length, 200);
});

test("컨트롤 id · 페이지 주소 · 프로그램은 규칙에 맞는 값만 받는다", () => {
  const full = heard({ id: "btn-query", address: page });
  assert.deepEqual(
    parseReply({ watching: true, events: [full], program: chrome }),
    { watching: true, events: [full], program: chrome },
  );
  // Over the whole PC each press names its program.
  const whole = heard({ name: "저장", program: excel });
  assert.deepEqual(parseReply({ watching: true, events: [whole] }).events, [
    whole,
  ]);
  // A value outside its rule is left out alone. The press is kept.
  for (const [key, bad] of [
    ["id", ""],
    ["id", "9row"],
    ["id", "row 1"],
    ["id", "행1"],
    ["id", "row1234"],
    ["id", "a".repeat(65)],
    ["id", 7],
    ["id", null],
    ["address", page + "?po=1"],
    ["address", page + "#top"],
    ["address", "https://kim:made-up@mes.example.invalid/po"],
    ["address", "https://kim@mes.example.invalid/po"],
    ["address", "ftp://mes.example.invalid/po"],
    ["address", "file:///C:/po.html"],
    ["address", "mes.example.invalid/po"],
    ["address", "https://mes.example.invalid/발주 목록"],
    ["address", "https://mes.example.invalid/" + "a".repeat(273)],
    ["address", ""],
    ["address", 7],
    ["address", null],
  ]) {
    const { events } = parseReply({
      watching: true,
      events: [{ ...full, [key]: bad }],
    });
    assert.equal(events.length, 1, key + " " + bad);
    assert.equal(events[0][key], undefined, key + " " + bad);
    assert.deepEqual({ ...events[0], [key]: full[key] }, full);
  }
  assert.equal(
    parseReply({
      watching: true,
      events: [
        heard({ address: "https://mes.example.invalid/" + "a".repeat(272) }),
      ],
    }).events[0].address.length,
    300,
  );
  for (const bad of [
    { file: "C:\\Office\\EXCEL.EXE", name: "Excel" },
    { file: "EXCEL.EXE", name: " " },
    "EXCEL.EXE",
  ]) {
    const { events } = parseReply({
      watching: true,
      events: [{ ...whole, program: bad }],
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].program, undefined);
  }
  // A program outside its rule is no program. The events are kept.
  for (const bad of [
    { file: "chrome.exe" },
    { name: "Google Chrome" },
    { file: "C:\\chrome.exe", name: "Google Chrome" },
    { file: "bin/chrome.exe", name: "Google Chrome" },
    { file: "chrome.exe:1", name: "Google Chrome" },
    { file: "a".repeat(65), name: "Google Chrome" },
    { file: " ", name: "Google Chrome" },
    { file: "chrome.exe", name: "가".repeat(61) },
    { file: "chrome.exe", name: "" },
    { file: "chrome.exe", name: "Google\nChrome" },
    { ...chrome, path: "C:\\Program Files" },
    "chrome.exe",
    null,
  ])
    assert.deepEqual(
      parseReply({ watching: true, events: [heard()], program: bad }),
      { watching: true, events: [heard()] },
      JSON.stringify(bad),
    );
  assert.deepEqual(
    parseReply({
      watching: true,
      events: [],
      program: { file: "a".repeat(64), name: "가".repeat(60) },
    }).program,
    { file: "a".repeat(64), name: "가".repeat(60) },
  );
});

test("창 핸들이 있는 캡처만 클릭 기록 대상이다", () => {
  for (const label of [
    "window:66666:0",
    "window:1:12",
    "window:18446744073709551615:0",
  ])
    assert.equal(watchable(label), true, label);
  for (const label of [
    "",
    "screen:0:0",
    "web-contents-media-stream://12:3",
    "window:66666",
    "window:0x1f:0",
    "window:66666:0:1",
    " window:66666:0",
    "발주 관리 - ERP",
  ])
    assert.equal(watchable(label), false, label);
});

test("기록 요청은 한 가지 명령으로 보내고 실패는 기록 없음으로 읽는다", async () => {
  const sent = [];
  let reply = { watching: true, events: [heard()] };
  const watcher = nativeWatcher(async (request) => {
    sent.push(request);
    return reply;
  });
  assert.equal(await watcher.start("window:66666:0"), true);
  assert.deepEqual(await watcher.drain(), reply);
  assert.equal(await watcher.pause(), true);
  assert.equal(await watcher.resume(), true);
  assert.equal(await watcher.stop(), undefined);
  assert.deepEqual(sent, [
    { kind: "start", source: "window:66666:0" },
    { kind: "drain" },
    { kind: "pause" },
    { kind: "resume" },
    { kind: "stop" },
  ]);
  // The browser build has no such command and answers with nothing.
  reply = undefined;
  assert.equal(await watcher.start("window:66666:0"), false);
  assert.deepEqual(await watcher.drain(), { watching: false, events: [] });
  const refused = nativeWatcher(() => Promise.reject(Error("TODAY_IDENTITY")));
  assert.equal(await refused.start("window:66666:0"), false);
  assert.equal(await refused.resume(), false);
  assert.deepEqual(await refused.drain(), { watching: false, events: [] });
  await refused.stop();
  const broken = nativeWatcher(() => {
    throw Error("ipc");
  });
  assert.equal(await broken.pause(), false);
});

test("같은 자리를 더블클릭 간격으로 누른 것만 한 단계로 묶는다", () => {
  assert.deepEqual([limits.repeat, limits.spot], [0.6, 0.02]);
  const { steps, summary } = tidy({
    clicks: [
      press(1),
      press(1.4),
      // A triple click is counted from the press before it.
      press(1.9),
      // Too slow, and then too far away, to be the same press.
      press(3),
      press(3.3, { x: 0.53 }),
      press(3.6, { x: 0.53, button: "right" }),
      press(7, { name: "저장" }),
      // Without a position the caption and the interval decide.
      press(7.4, { name: "저장", x: null, y: null }),
    ],
  });
  assert.deepEqual(
    steps.map((s) => [s.at, s.action]),
    [
      [1, "‘조회’ 버튼 클릭"],
      [3, "‘조회’ 버튼 클릭"],
      [3.3, "‘조회’ 버튼 클릭"],
      [3.6, "‘조회’ 버튼 우클릭"],
      [7, "‘저장’ 버튼 클릭"],
    ],
  );
  assert.deepEqual(summary, { clicks: 8, scenes: 0, steps: 5, left: 0 });
  // Two dialogs in a row and consecutive wizard pages share a caption and a
  // spot, but nobody answers them at double-click speed.
  const dialogs = tidy({
    clicks: [
      press(5, { name: "확인" }),
      press(6.2, { name: "확인" }),
      press(10, { name: "다음" }),
      press(10.9, { name: "다음" }),
    ],
  });
  assert.deepEqual(
    dialogs.steps.map((s) => s.at),
    [5, 6.2, 10, 10.9],
  );
  // Rows told apart only by their hint are separate presses.
  const rows = tidy({
    clicks: [
      press(1, { role: "item", name: "", hint: "한빛정밀" }),
      press(1.4, { role: "item", name: "", hint: "대성산업" }),
    ],
  });
  assert.equal(rows.steps.length, 2);
});

test("화면 전환은 직전 클릭에 묶고 클릭 없는 전환만 빈 단계로 남긴다", () => {
  const { steps, trace, summary } = tidy({
    clicks: [press(10, { name: "저장" })],
    scenes: [11, 13, 13.1, 20],
  });
  assert.deepEqual(steps, [
    made("‘저장’ 버튼 클릭", 10, "button", "저장"),
    { action: "", reason: "", from: "scene", at: 13.1 },
    { action: "", reason: "", from: "scene", at: 20 },
  ]);
  assert.deepEqual(summary, { clicks: 1, scenes: 4, steps: 3, left: 0 });
  assert.deepEqual(trace.marks[markKey(10)], {
    screen: "",
    role: "button",
    hint: "",
    x: 0.5,
    y: 0.25,
    button: "left",
  });
  assert.deepEqual(trace.marks[markKey(20)], {
    screen: "",
    role: "",
    hint: "",
    x: null,
    y: null,
    button: "left",
  });
  // A change that came first is not the result of a later press.
  const early = tidy({ clicks: [press(10)], scenes: [9.5] });
  assert.deepEqual(
    early.steps.map((s) => s.from),
    ["scene", "click"],
  );
});

test("이름 없는 클릭은 화면이 바뀐 경우에만 남긴다", () => {
  const blank = { role: "other", name: "" };
  const quiet = tidy({ clicks: [press(30, blank)] });
  assert.deepEqual(quiet.steps, []);
  assert.deepEqual(quiet.summary, { clicks: 1, scenes: 0, steps: 0, left: 0 });
  const moved = tidy({ clicks: [press(40, blank)], scenes: [41] });
  assert.deepEqual(moved.steps, [made("", 40, "other", "")]);
  assert.equal(moved.trace.marks[markKey(40)].x, 0.5);
  // The press right before the change caused it, also after a named one:
  // a grid row or an icon without a caption stays for the reviewer to name.
  const both = tidy({
    clicks: [press(50), press(51, blank), press(51.3, blank)],
    scenes: [52],
  });
  assert.deepEqual(
    both.steps.map((s) => [s.at, s.action, s.from]),
    [
      [50, "‘조회’ 버튼 클릭", "click"],
      [51, "", "click"],
    ],
  );
  assert.equal(both.trace.marks[markKey(51)].x, 0.5);
});

test("직접 남긴 표식과 FACTOR 동작은 그대로 두고 시간순으로 정리한다", () => {
  const manual = {
    action: "검수 기준 확인",
    reason: "불량 방지",
    from: "manual",
    at: 5,
  };
  const factor = {
    action: "발주 초안 작성",
    reason: "",
    from: "factor",
    at: 3,
  };
  const untimed = { action: "결재 요청", reason: "", from: "manual", at: null };
  const raw = {
    clicks: [press(3), press(8, { name: "저장" })],
    steps: [untimed, manual, factor],
  };
  const { steps, trace } = tidy(raw);
  assert.deepEqual(steps, [
    factor,
    made("‘조회’ 버튼 클릭", 3.001),
    manual,
    made("‘저장’ 버튼 클릭", 8, "button", "저장"),
    untimed,
  ]);
  // One mark per timed step, and the input is left as it was.
  assert.deepEqual(Object.keys(trace.marks).sort(), ["3", "3.001", "5", "8"]);
  assert.equal(trace.marks["3"].role, "");
  assert.equal(trace.marks["3.001"].role, "button");
  assert.equal(raw.steps[2].at, 3);
  assert.equal(raw.clicks[0].at, 3);
  for (const step of steps)
    assert.deepEqual(Object.keys(step), [
      "action",
      "reason",
      "from",
      "at",
      ...(step.from === "click" ? ["event"] : []),
    ]);
});

test("왼쪽 클릭으로 만든 단계만 누른 컨트롤을 간직한다", () => {
  const hint = "한빛정밀";
  const { steps } = tidy({
    clicks: [
      press(1, { id: "btn-query", address: page }),
      // Merged into the press before it, whose control is the one kept.
      press(1.4, { id: "btn-other", address: page + "/2" }),
      press(5, { role: "edit", name: "품번", address: page }),
      press(8, {
        name: "저장",
        button: "right",
        id: "btn-save",
        address: page,
      }),
      press(12, { role: "password", name: "" }),
      press(15, { role: "item", name: "", hint, id: "row-a" }),
    ],
    scenes: [30],
    steps: [
      { action: "검수 기준 확인", reason: "", from: "manual", at: 20 },
      { action: "발주 초안 작성", reason: "", from: "factor", at: 22 },
    ],
  });
  assert.deepEqual(
    steps.map((s) => [s.from, s.at, s.event]),
    [
      [
        "click",
        1,
        { role: "button", name: "조회", id: "btn-query", address: page },
      ],
      ["click", 5, { role: "edit", name: "품번", address: page }],
      ["click", 8, undefined],
      ["click", 12, { role: "password", name: "" }],
      ["click", 15, { role: "item", name: "", id: "row-a" }],
      ["manual", 20, undefined],
      ["factor", 22, undefined],
      ["scene", 30, undefined],
    ],
  );
  for (const step of steps)
    assert.equal("event" in step, step.from === "click" && step.at !== 8);
  // The hint and the position of a press stay in the review trace.
  assert.equal(JSON.stringify(steps).includes(hint), false);
  assert.equal(/"[xy]"/.test(JSON.stringify(steps)), false);
  // Named in review, the steps are a skill the store takes as they are.
  const order = structuredClone(templates[0]);
  order.id = "s-recorded";
  order.name = "설비 조회";
  order.steps = steps.map((s) => ({ ...s, action: s.action || "행 선택" }));
  assert.deepEqual(skillSchema.parse(order).steps, order.steps);
});

test("PC 전체 기록은 프로그램이 바뀐 단계에 이름을 붙이고 누른 프로그램을 간직한다", () => {
  const clicks = [
    press(1, { name: "저장", program: excel }),
    press(2, { program: { ...excel, file: "excel.exe" } }),
    press(3, { name: "발주 등록", program: erp }),
    press(5, { role: "item", name: "", hint: "㈜대한베어링", program: erp }),
    press(7, { button: "right", name: "저장", program: excel }),
  ];
  const { steps } = tidy({ clicks });
  assert.deepEqual(
    steps.map((s) => s.action),
    [
      "‘Microsoft Excel’에서 ‘저장’ 버튼 클릭",
      "‘조회’ 버튼 클릭",
      "‘사내 ERP’에서 ‘발주 등록’ 버튼 클릭",
      "",
      "‘Microsoft Excel’에서 ‘저장’ 버튼 우클릭",
    ],
  );
  assert.deepEqual(steps[2].event, {
    role: "button",
    name: "발주 등록",
    program: erp,
  });
  // A right click is never pressed again, so it keeps no control.
  assert.equal(steps[4].event, undefined);
  assert.deepEqual(recorded(clicks), { kind: "program", program: excel });
  // A recording of one window names its program once and not by step.
  const one = tidy({ clicks: [press(1)] }).steps[0];
  assert.equal(one.action, "‘조회’ 버튼 클릭");
  assert.equal(one.event.program, undefined);
  assert.equal(placed("", excel), "");
  // The reviewer names an unnamed step before the skill is saved.
  const named = steps.filter((s) => s.action);
  const skill = {
    ...templates[0],
    id: "s-pc",
    steps: named,
    target: recorded(clicks),
  };
  assert.ok(skillSchema.safeParse(skill).success);
  named[0].event.program = { file: "C:\\Office\\EXCEL.EXE", name: "Excel" };
  assert.equal(skillSchema.safeParse(skill).success, false);
});

test("작업 표시줄로 프로그램을 바꾼 화면 전환은 단계로 남기지 않는다", () => {
  const clicks = [
    press(10, { program: excel }),
    press(20, { name: "발주 등록", program: erp }),
    press(40, { name: "저장", program: erp }),
  ];
  // Before the first press, on the way to another program, and inside one.
  const scenes = [4, 16, 30];
  const { steps, summary } = tidy({ clicks, scenes });
  assert.deepEqual(
    steps.map((s) => [s.from, s.at]),
    [
      ["click", 10],
      ["click", 20],
      ["scene", 30],
      ["click", 40],
    ],
  );
  assert.equal(summary.scenes, 3);
  // A recording of one window has no other program to go to.
  const plain = clicks.map(({ program, ...click }) => click);
  assert.equal(tidy({ clicks: plain, scenes }).steps.length, 6);
});

test("단계는 50개까지 정리하고 제외한 수를 알린다", () => {
  const clicks = Array.from({ length: 55 }, (_, i) =>
    press(i * 3, {
      name: "항목 " + (i % 9) + "번" + (i % 2 ? " 열기" : " 닫기"),
    }),
  );
  const { steps, trace, summary } = tidy({ clicks });
  assert.deepEqual([stepLimit, limits.steps], [50, 50]);
  assert.equal(steps.length, 50);
  assert.equal(steps.at(-1).at, 147);
  assert.equal(Object.keys(trace.marks).length, 50);
  assert.deepEqual(summary, { clicks: 55, scenes: 0, steps: 50, left: 5 });
  assert.equal(
    summaryLine(summary),
    "클릭 55건 · 화면 전환 0건 → 50단계로 정리 · 한도 초과 5단계 제외",
  );
  assert.equal(
    summaryLine({ clicks: 12, scenes: 3, steps: 9, left: 0 }),
    "클릭 12건 · 화면 전환 3건 → 9단계로 정리",
  );
  assert.equal(summaryLine({ clicks: 0, scenes: 3, steps: 3, left: 0 }), "");
  assert.equal(summaryLine(undefined), "");
  const order = structuredClone(templates[0]);
  order.steps = steps;
  assert.equal(skillSchema.safeParse(order).success, true);
  order.steps = [...steps, steps[0]];
  assert.equal(skillSchema.safeParse(order).success, false);
});

test("한도를 넘겨도 직접 남긴 표식과 FACTOR 동작은 빠지지 않는다", () => {
  const clicks = Array.from({ length: 55 }, (_, i) =>
    press(i * 3, { name: "항목 " + i }),
  );
  const late = [
    { action: "", reason: "", from: "manual", at: 300 },
    { action: "발주서 양식 열기", reason: "", from: "factor", at: 320 },
  ];
  const { steps, trace, summary } = tidy({
    clicks,
    scenes: [200, 400],
    steps: late,
  });
  assert.equal(steps.length, 50);
  assert.deepEqual(steps.slice(-2), late);
  // The room that is left goes to the earliest presses and scene changes.
  assert.deepEqual(
    steps.slice(0, 48).map((s) => s.at),
    clicks.slice(0, 48).map((c) => c.at),
  );
  assert.equal(Object.keys(trace.marks).length, 50);
  assert.deepEqual(summary, { clicks: 55, scenes: 2, steps: 50, left: 9 });
  // Steps written before the recording filled up stay in time order.
  const early = tidy({
    clicks,
    steps: [{ action: "", reason: "", from: "manual", at: 4 }],
  });
  assert.deepEqual(
    early.steps.slice(0, 3).map((s) => [s.from, s.at]),
    [
      ["click", 0],
      ["click", 3],
      ["manual", 4],
    ],
  );
  assert.equal(early.steps.at(-1).at, 144);
  assert.equal(early.summary.left, 6);
});

test("단계마다 그때의 화면 이름을 붙이고 민감한 제목은 도구로 권하지 않는다", () => {
  const { trace } = tidy({
    clicks: [
      press(2),
      press(10, { name: "저장" }),
      press(30, { name: "닫기" }),
    ],
    screens: [
      { at: 9, name: "거래처 - ERP - Google Chrome" },
      { at: 0, name: "발주 관리 - ERP - Google Chrome" },
      { at: 5, name: "발주  관리 - ERP - Google Chrome" },
      { at: 20, name: "kim@example.com - 메일 - Google Chrome" },
      { at: 21, name: "발주서 20261216 - Excel" },
      { at: 22, name: "https://erp.example/orders - Chrome" },
      { at: 23, name: "가".repeat(33) },
      { at: 24, name: "발주 관리 - ERP - Google Chrome" },
      { at: 25, name: "" },
    ],
  });
  assert.deepEqual(trace.screens.slice(0, 2), [
    { at: 0, name: "발주 관리 - ERP" },
    { at: 9, name: "거래처 - ERP" },
  ]);
  assert.equal(trace.marks[markKey(2)].screen, "발주 관리 - ERP");
  assert.equal(trace.marks[markKey(10)].screen, "거래처 - ERP");
  assert.equal(trace.marks[markKey(30)].screen, "");
  assert.equal(screenAt(trace.screens, 9), "거래처 - ERP");
  assert.equal(screenAt(trace.screens, 8.9), "발주 관리 - ERP");
  assert.equal(screenAt([], 3), "");
  assert.deepEqual(screenNames(trace), ["발주 관리 - ERP", "거래처 - ERP"]);
  assert.deepEqual(screenNames(undefined), []);
  const many = {
    marks: {},
    screens: Array.from({ length: 9 }, (_, i) => ({
      at: i,
      name: "화면 " + "가나다라마바사아자"[i],
    })),
  };
  assert.equal(screenNames(many).length, 6);
  // The tool field splits on commas and middle dots: an offered name has
  // none, so one press adds exactly one tool.
  const split = {
    marks: {},
    screens: [
      { at: 0, name: "입·출고 관리" },
      { at: 1, name: "구매, 자재" },
      { at: 2, name: "수주，출하 · 정산" },
      { at: 3, name: "구매/자재" },
      { at: 4, name: "· ," },
    ],
  };
  assert.deepEqual(screenNames(split), [
    "입/출고 관리",
    "구매/자재",
    "수주/출하/정산",
  ]);
  for (const name of screenNames(split))
    assert.deepEqual(splitTags("ERP, " + name), ["ERP", name]);
  // Digits of any script count towards the four-in-a-row rule.
  const numbered = {
    marks: {},
    screens: [
      { at: 0, name: "주문 １２３４５ 조회" },
      { at: 1, name: "발주 ۱۲۳۴۵۶" },
      { at: 2, name: "PO-𝟏𝟐𝟑𝟒𝟓" },
      { at: 3, name: "발주서 2026" },
      { at: 4, name: "3공장 2라인" },
    ],
  };
  assert.deepEqual(screenNames(numbered), ["3공장 2라인"]);
});

// A recorded window without a browser: fake media, a clock the test moves,
// and a watcher that answers from a queue.
const settle = () => new Promise((done) => setImmediate(done));
function rig(
  t,
  { label = "window:66666:0", attach = true, surface = "window" } = {},
) {
  let now = 50_000,
    shade = 0,
    result;
  const calls = [],
    queue = [],
    urls = [];
  const watcher = {
    start: async (source) => (calls.push("start " + source), true),
    drain: async () => (
      calls.push("drain"),
      { watching: true, events: queue.splice(0) }
    ),
    pause: async () => (calls.push("pause"), true),
    resume: async () => (calls.push("resume"), true),
    stop: async () => void calls.push("stop"),
  };
  const track = {
    label,
    enabled: true,
    stopped: false,
    onended: null,
    stop() {
      this.stopped = true;
    },
    getSettings: () => ({ displaySurface: surface }),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  };
  class Recorder {
    static isTypeSupported = () => true;
    state = "inactive";
    mimeType = "video/webm";
    start() {
      this.state = "recording";
    }
    pause() {
      this.state = "paused";
    }
    resume() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["frame"]) });
      this.onstop?.();
    }
  }
  const canvas = {
    getContext: () => ({
      drawImage() {},
      getImageData: () => ({
        data: new Uint8ClampedArray(48 * 27 * 4).fill(shade),
      }),
    }),
  };
  const video = { readyState: 4, play: async () => {}, pause() {} };
  const before = {
    document: globalThis.document,
    MediaRecorder: globalThis.MediaRecorder,
  };
  globalThis.document = {
    createElement: (tag) => (tag === "canvas" ? canvas : video),
  };
  globalThis.MediaRecorder = Recorder;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getDisplayMedia: async () => stream },
  });
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  unmount = undefined;
  const capture = useCapture((recording) => {
    result = recording;
    if (recording.url) urls.push(recording.url);
  });
  if (attach) capture.attach(watcher);
  t.after(() => {
    unmount?.();
    urls.forEach((url) => URL.revokeObjectURL(url));
    delete navigator.mediaDevices;
    Object.assign(globalThis, before);
  });
  return {
    capture,
    watcher,
    calls,
    queue,
    track,
    result: () => result,
    count: (name) => calls.filter((call) => call === name).length,
    paint(next) {
      shade = next;
    },
    async advance(ms) {
      for (let passed = 0; passed < ms; passed += 100) {
        now += 100;
        t.mock.timers.tick(100);
        await settle();
      }
    },
  };
}
const begin = async (r, video = true) => {
  await r.capture.start("purchase", "구매", "베어링 발주", video);
  await settle();
};

test("창 녹화는 클릭을 녹화 시각에 맞춰 단계로 정리해 검토로 넘긴다", async (t) => {
  const r = rig(t);
  const { capture, queue, calls } = r;
  await begin(r);
  assert.deepEqual(calls, ["start window:66666:0"]);
  assert.equal(capture.state.watching, true);
  assert.equal(capture.state.clicks, 0);
  queue.push(heard({ ageMs: 300 }), {
    kind: "screen",
    ageMs: 600,
    name: "발주 관리 - ERP - Google Chrome",
  });
  await r.advance(700);
  assert.equal(r.count("drain"), 1);
  assert.equal(capture.state.clicks, 1);
  assert.equal(capture.state.steps.length, 0);
  await r.advance(300);
  capture.pause();
  await settle();
  assert.equal(capture.state.phase, "paused");
  assert.equal(calls.at(-1), "pause");
  // Still asked while paused, or the watcher would give up.
  await r.advance(5000);
  assert.ok(r.count("drain") >= 7);
  capture.pause();
  await settle();
  assert.equal(capture.state.phase, "recording");
  assert.equal(calls.at(-1), "resume");
  queue.push(
    heard({ ageMs: 100, role: "menu", name: "저장" }),
    heard({ ageMs: 2000, role: "tab", name: "거래처" }),
  );
  await r.advance(300);
  assert.equal(capture.state.clicks, 3);
  queue.push(
    heard({
      ageMs: 50,
      role: "item",
      name: "",
      hint: "한빛정밀",
      x: 0.2,
      y: 0.9,
    }),
  );
  await r.advance(200);
  capture.stop();
  assert.equal(capture.state.phase, "stopping");
  await settle();
  assert.deepEqual(calls.slice(-2), ["drain", "stop"]);
  assert.equal(r.count("start window:66666:0"), 1);
  const { skill, url, note, trace, summary } = r.result();
  assert.deepEqual(skill.steps, [
    made("‘조회’ 버튼 클릭", 0.4),
    made("‘거래처’ 탭 선택", 1, "tab", "거래처"),
    made("‘저장’ 메뉴 선택", 1.2, "menu", "저장"),
    made("", 1.45, "item", ""),
  ]);
  // Neither a page nor a program was reported: no place is made up.
  assert.equal("target" in skill, false);
  assert.match(url, /^blob:/);
  assert.equal(note, "");
  assert.deepEqual(summary, { clicks: 4, scenes: 0, steps: 4, left: 0 });
  assert.deepEqual(trace.screens, [{ at: 0.1, name: "발주 관리 - ERP" }]);
  assert.deepEqual(trace.marks[markKey(1.45)], {
    screen: "발주 관리 - ERP",
    role: "item",
    hint: "한빛정밀",
    x: 0.2,
    y: 0.9,
    button: "left",
  });
  assert.deepEqual(capture.review.value, { id: skill.id, trace, summary });
  assert.equal(capture.state.phase, "idle");
  assert.equal(capture.state.watching, false);
  assert.equal(capture.state.clicks, 0);
  assert.equal(r.track.stopped, true);
  // Nothing is asked once the recording is over.
  const asked = calls.length;
  await r.advance(2100);
  assert.equal(calls.length, asked);
});

test("영상의 화면 전환과 클릭을 따로 세고 정리할 때 합친다", async (t) => {
  const r = rig(t);
  const { capture, queue } = r;
  await begin(r);
  await r.advance(4100);
  r.paint(255);
  queue.push(heard({ ageMs: 500 }));
  await r.advance(100);
  assert.equal(capture.state.steps.length, 1);
  assert.equal(capture.state.steps[0].from, "scene");
  assert.equal(capture.state.clicks, 1);
  await r.advance(4100);
  r.paint(0);
  await r.advance(100);
  assert.equal(capture.state.steps.length, 2);
  capture.stop();
  await settle();
  const { skill, summary } = r.result();
  assert.deepEqual(skill.steps, [
    made("‘조회’ 버튼 클릭", 3.7),
    { action: "", reason: "", from: "scene", at: 8.4 },
  ]);
  assert.deepEqual(summary, { clicks: 1, scenes: 2, steps: 2, left: 0 });
});

test("녹화한 스킬에 실행 위치를 붙여 검토로 넘긴다", async (t) => {
  // Replies as the watcher gives them: the program with the first one only.
  const record = async (t, replies) => {
    const r = rig(t);
    r.watcher.drain = async () => (
      r.calls.push("drain"),
      { watching: true, events: [], ...replies.shift() }
    );
    await begin(r);
    await r.advance(700 * replies.length);
    r.capture.stop();
    await settle();
    return r;
  };
  const other = "https://mes.example.invalid/orders";
  await t.test("browser", async (t) => {
    const r = await record(t, [
      {
        program: chrome,
        events: [
          heard({ ageMs: 100, name: "저장", address: other }),
          heard({ ageMs: 300, role: "item", name: "", hint: "한빛정밀" }),
          // The earliest press on a page, though not the first to arrive.
          heard({ ageMs: 200, button: "right", address: page }),
        ],
      },
      { events: [heard({ ageMs: 100, name: "닫기", address: other })] },
    ]);
    const { skill } = r.result();
    assert.deepEqual(skill.target, {
      kind: "browser",
      program: chrome,
      address: page,
    });
    assert.equal(targetSchema.safeParse(skill.target).success, true);
    assert.deepEqual(
      skill.steps.map((s) => s.event?.address),
      [undefined, undefined, other, other],
    );
    // The next recording starts without the place of this one.
    r.watcher.drain = async () => ({ watching: true, events: [heard()] });
    await begin(r);
    await r.advance(700);
    r.capture.stop();
    await settle();
    assert.notEqual(r.result().skill, skill);
    assert.equal(r.result().skill.steps[0].from, "click");
    assert.equal("target" in r.result().skill, false);
  });
  await t.test("page", async (t) => {
    const r = await record(t, [{ events: [heard({ address: page })] }]);
    assert.deepEqual(r.result().skill.target, {
      kind: "browser",
      address: page,
    });
  });
  await t.test("program", async (t) => {
    const excel = { file: "EXCEL.EXE", name: "Microsoft Excel" };
    const r = await record(t, [
      { program: excel, events: [heard({ id: "btn-save" })] },
      { events: [heard({ name: "저장" })] },
    ]);
    assert.deepEqual(r.result().skill.target, {
      kind: "program",
      program: excel,
    });
  });
  // A watcher that started again names the program again.
  await t.test("restart", async (t) => {
    const r = await record(t, [
      { program: { file: "erp.exe", name: "erp" }, events: [heard()] },
      { program: chrome, events: [] },
    ]);
    assert.deepEqual(r.result().skill.target.program, chrome);
  });
  await t.test("none", async (t) => {
    const r = await record(t, [{ events: [heard({ id: "btn-save" })] }]);
    assert.equal("target" in r.result().skill, false);
    assert.equal(r.result().skill.steps[0].event.id, "btn-save");
  });
});

test("클릭이 한도를 채운 뒤에 남긴 표식도 검토로 넘어간다", async (t) => {
  const r = rig(t);
  const { capture, queue } = r;
  await begin(r);
  for (let i = 0; i < 6; i++) {
    for (let k = 0; k < 10; k++)
      queue.push(heard({ name: "항목 " + (i * 10 + k) }));
    await r.advance(700);
  }
  assert.equal(capture.state.clicks, 60);
  capture.add("", "manual");
  capture.add("발주 초안 작성");
  assert.equal(capture.state.steps.length, 2);
  assert.equal(capture.state.warning, "");
  await r.advance(300);
  capture.stop();
  await settle();
  const { skill, note, summary } = r.result();
  assert.equal(skill.steps.length, 50);
  assert.deepEqual(
    skill.steps.slice(-2).map((s) => [s.from, s.action]),
    [
      ["manual", ""],
      ["factor", "발주 초안 작성"],
    ],
  );
  assert.deepEqual(summary, { clicks: 60, scenes: 0, steps: 50, left: 12 });
  // The summary line says so. The recording-time warning is not repeated.
  assert.equal(note, "");
  assert.match(summaryLine(summary), /한도 초과 12단계 제외$/);
});

test("취소한 녹화에 늦게 도착한 클릭은 버리고 기록을 멈춘다", async (t) => {
  const r = rig(t);
  const { capture, calls } = r;
  const waiting = [];
  r.watcher.drain = () => (
    calls.push("drain"),
    new Promise((done) => waiting.push(done))
  );
  await begin(r);
  await r.advance(700);
  assert.equal(waiting.length, 1);
  // One request at a time: the next tick does not ask again.
  await r.advance(1400);
  assert.equal(waiting.length, 1);
  capture.discard();
  assert.equal(capture.state.phase, "idle");
  waiting[0]({ watching: true, events: [heard(), heard({ name: "저장" })] });
  await settle();
  assert.equal(capture.state.clicks, 0);
  assert.equal(capture.state.watching, false);
  assert.equal(calls.at(-1), "stop");
  assert.equal(r.result(), undefined);
  assert.equal(capture.review.value, undefined);
});

test("창을 고르는 중에 취소하면 기록을 시작하지 않는다", async (t) => {
  const r = rig(t);
  let choose;
  navigator.mediaDevices.getDisplayMedia = () =>
    new Promise((done) => (choose = done));
  const started = r.capture.start("purchase", "구매", "베어링 발주", true);
  await settle();
  assert.equal(r.capture.state.phase, "choosing");
  r.capture.discard();
  choose({
    getTracks: () => [r.track],
    getVideoTracks: () => [r.track],
    getAudioTracks: () => [],
  });
  await started;
  await settle();
  assert.deepEqual(r.calls, []);
  assert.equal(r.track.stopped, true);
  assert.equal(r.capture.state.phase, "idle");
});

test("마지막 기록 요청에 답이 없어도 녹화는 끝난다", async (t) => {
  const r = rig(t);
  const { capture, calls, queue } = r;
  await begin(r);
  queue.push(heard({ ageMs: 200 }));
  await r.advance(700);
  r.watcher.drain = () => (calls.push("drain"), new Promise(() => {}));
  capture.stop();
  await settle();
  assert.equal(capture.state.phase, "stopping");
  assert.equal(r.result(), undefined);
  await r.advance(800);
  assert.equal(capture.state.phase, "idle");
  assert.equal(calls.at(-1), "stop");
  assert.deepEqual(
    r.result().skill.steps.map((s) => [s.at, s.action]),
    [[0.5, "‘조회’ 버튼 클릭"]],
  );
});

test("스스로 멈춘 기록은 남은 녹화 동안 다시 시작한다", async (t) => {
  const r = rig(t);
  const { capture, calls, queue } = r;
  let alive = false;
  r.watcher.drain = async () => {
    calls.push("drain");
    const reply = { watching: alive, events: queue.splice(0) };
    alive = true;
    return reply;
  };
  await begin(r);
  queue.push(heard({ ageMs: 100 }));
  await r.advance(700);
  assert.equal(r.count("start window:66666:0"), 2);
  assert.equal(capture.state.watching, true);
  assert.equal(capture.state.clicks, 1);
  queue.push(heard({ ageMs: 100, name: "저장" }));
  await r.advance(700);
  assert.equal(r.count("start window:66666:0"), 2);
  assert.equal(capture.state.clicks, 2);
  assert.equal(capture.state.lost, false);
  // A watcher that never comes back is not asked forever.
  r.watcher.drain = async () => (
    calls.push("drain"),
    { watching: false, events: [] }
  );
  await r.advance(700 * 30);
  assert.equal(r.count("start window:66666:0"), 13);
  assert.deepEqual([capture.state.watching, capture.state.lost], [false, true]);
});

test("다시 시작하지 못한 기록은 중단으로 표시하고 녹화는 이어진다", async (t) => {
  const r = rig(t);
  const { capture, calls, queue } = r;
  await begin(r);
  queue.push(heard({ ageMs: 100 }));
  await r.advance(700);
  assert.deepEqual([capture.state.watching, capture.state.lost], [true, false]);
  // The watcher ended itself and the native side refuses another start.
  r.watcher.drain = async () => (
    calls.push("drain"),
    { watching: false, events: [heard({ ageMs: 100, name: "저장" })] }
  );
  r.watcher.start = async (source) => (calls.push("start " + source), false);
  await r.advance(700);
  assert.equal(r.count("start window:66666:0"), 2);
  assert.deepEqual([capture.state.watching, capture.state.lost], [false, true]);
  assert.equal(capture.state.phase, "recording");
  assert.equal(capture.state.warning, "");
  // Not asked again, and markers are still taken.
  await r.advance(2100);
  assert.equal(r.count("start window:66666:0"), 2);
  capture.add("", "manual");
  capture.stop();
  await settle();
  assert.deepEqual(
    r.result().skill.steps.map((s) => [s.from, s.action]),
    [
      ["click", "‘조회’ 버튼 클릭"],
      ["click", "‘저장’ 버튼 클릭"],
      ["manual", ""],
    ],
  );
  assert.equal(capture.state.lost, false);
});

test("기록을 받지 못하는 녹화는 화면 전환만으로 이어진다", async (t) => {
  const refused = rig(t);
  refused.watcher.start = async (source) => (
    refused.calls.push("start " + source),
    false
  );
  await begin(refused);
  await refused.advance(2100);
  assert.deepEqual(refused.calls, ["start window:66666:0"]);
  assert.equal(refused.capture.state.watching, false);
  // Nothing was recorded before, so nothing is reported as stopped.
  assert.equal(refused.capture.state.lost, false);
  refused.capture.stop();
  assert.equal(refused.capture.state.phase, "idle");
  await settle();
  // Never drained. The closing stop covers a start whose answer was lost.
  assert.deepEqual(refused.calls, ["start window:66666:0", "stop"]);
  assert.deepEqual(refused.result().summary, {
    clicks: 0,
    scenes: 0,
    steps: 0,
    left: 0,
  });
  assert.equal(summaryLine(refused.result().summary), "");
});

test("창 핸들을 모르는 캡처와 기록기 없는 환경은 기록을 요청하지 않는다", async (t) => {
  await t.test("label", async (t) => {
    const r = rig(t, { label: "발주 관리 - ERP" });
    await begin(r);
    await r.advance(1400);
    r.capture.stop();
    await settle();
    assert.deepEqual(r.calls, []);
    assert.deepEqual(r.result().skill.steps, []);
  });
  await t.test("adapter", async (t) => {
    const r = rig(t, { attach: false });
    await begin(r);
    await r.advance(4100);
    r.paint(255);
    await r.advance(100);
    r.capture.stop();
    assert.equal(r.capture.state.phase, "idle");
    assert.deepEqual(r.calls, []);
    assert.deepEqual(r.result().skill.steps, [
      { action: "", reason: "", from: "scene", at: 4.2 },
    ]);
    assert.deepEqual(r.result().trace.marks[markKey(4.2)].role, "");
  });
});

test("동작만 기록할 때는 클릭 기록을 켜지 않는다", async (t) => {
  const r = rig(t);
  await begin(r, false);
  await r.advance(1000);
  r.capture.add("발주 초안 작성");
  r.capture.add("검수 기준 확인", "manual");
  await r.advance(1400);
  r.capture.stop();
  await settle();
  assert.deepEqual(r.calls, []);
  assert.deepEqual(
    r.result().skill.steps.map((s) => [s.from, s.action]),
    [
      ["factor", "발주 초안 작성"],
      ["manual", "검수 기준 확인"],
    ],
  );
  assert.equal(r.result().url, "");
});

test("PC 전체는 영상 없이도 모든 프로그램의 클릭을 기록한다", async (t) => {
  const r = rig(t);
  await r.capture.start("document", "구매", "월 발주", false, "desktop");
  await settle();
  assert.deepEqual(r.calls, ["start desktop"]);
  assert.equal(r.capture.state.scope, "desktop");
  assert.equal(r.capture.state.watching, true);
  r.queue.push(
    heard({ name: "저장", program: excel }),
    heard({ name: "발주 등록", program: erp }),
  );
  await r.advance(800);
  r.capture.stop();
  await settle();
  const { skill, url } = r.result();
  assert.deepEqual(skill.target, { kind: "program", program: excel });
  assert.deepEqual(
    skill.steps.map((s) => s.event.program.file),
    ["EXCEL.EXE", "erp.exe"],
  );
  assert.equal(url, "");
});

test("PC 전체 녹화는 모니터 화면에서 시작한다", async (t) => {
  const r = rig(t, { label: "screen:0:0", surface: "monitor" });
  await r.capture.start("document", "구매", "월 발주", true, "desktop");
  await settle();
  assert.deepEqual(r.calls, ["start desktop"]);
  assert.equal(r.capture.state.phase, "recording");
});

test("PC 전체 녹화에 창을 고르면 모니터를 고르도록 알린다", async (t) => {
  const r = rig(t);
  await r.capture.start("document", "구매", "월 발주", true, "desktop");
  await settle();
  assert.deepEqual(r.calls, []);
  assert.equal(r.capture.state.phase, "idle");
  assert.match(r.capture.state.error, /모니터 화면을 선택/);
});

test("창 녹화에 모니터를 고르면 창 하나를 고르도록 알린다", async (t) => {
  const r = rig(t, { surface: "monitor" });
  await begin(r);
  assert.deepEqual(r.calls, []);
  assert.match(r.capture.state.error, /창 하나만 선택/);
});

test("화면을 떠나면 녹화와 클릭 기록을 함께 정리한다", async (t) => {
  const r = rig(t);
  await begin(r);
  await r.advance(700);
  unmount();
  await settle();
  assert.equal(r.calls.at(-1), "stop");
  assert.equal(r.track.stopped, true);
  assert.equal(r.capture.state.phase, "idle");
  assert.equal(r.result(), undefined);
});

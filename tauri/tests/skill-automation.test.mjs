import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const compiled = buildSync({
  stdin: {
    contents: ["model", "clicks", "automation", "store"]
      .map((n) => "export * as " + n + ' from "./src/skills/' + n + '";')
      .join("\n"),
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
let mount, unmount;
const vue = {
  ...require("vue"),
  onMounted(fn) {
    mount = fn;
  },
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
const { model, clicks, automation, store } = module.exports;
const { emptyLibrary, librarySchema, skillSchema, templates } = model;
const {
  riskyWords,
  alwaysWords,
  alwaysWholeWords,
  lookupEnds,
  lookupWords,
  badgeWords,
  questionWords,
  yesCaptions,
  noCaptions,
  risky,
  badge,
  lookup,
  pressPlan,
  asking,
  held,
  dialogNote,
  classify,
  tally,
  tallyText,
  marks,
  formOf,
  buildAutomation,
  runOf,
  dueRuns,
  toggled,
  scheduleOf,
  nextRun,
  passedText,
  useRuns,
  runReply,
  loginFor,
  loginsText,
  choiceNames,
  programsOf,
  targetOf,
  questionText,
  lineText,
  reasonText,
  endedText,
  progress,
  summary,
  resultText,
  addressText,
  whereText,
  kinds,
  statuses,
  reasons,
  states,
  choices,
  asks,
  details,
  choiceText,
  checks,
  areaOf,
  dockOf,
  useSessions,
  sessionList,
  sessionsMost,
  sessionRead,
  sessionState,
  sessionStates,
  liveState,
  shortWhen,
  headText,
  interruptedText,
  endedOf,
  stepsText,
  timeline,
  withLive,
  answerText,
} = automation;

const press = (role, name, over = {}) => ({
  action:
    clicks.describe({ role, name, button: "left" }) || name || "이름 없는 단계",
  reason: "",
  from: "click",
  at: 1,
  event: { role, name, ...over },
});
const start = "https://lms.example.com/work/result";
const lms = {
  id: "s-lms",
  name: "작업 실적 조회",
  dept: "생산팀",
  purpose: "LMS에서 라인별 작업 실적을 조회합니다.",
  kind: "document",
  systems: ["LMS"],
  terms: ["실적"],
  fields: [{ key: "arg0", label: "업무 내용", required: true }],
  steps: [
    {
      ...press("menu", "작업 실적", { address: start }),
      reason: "라인별 실적은 작업 실적 화면에서 확인합니다.",
    },
    press("tab", "라인별", { id: "tabLine" }),
    press("edit", "기간"),
    press("button", "조회"),
    press("button", "저장"),
    { action: "결과 확인", reason: "", from: "manual", at: null },
  ],
  target: {
    kind: "browser",
    program: { file: "chrome.exe", name: "Google Chrome" },
    address: start,
  },
};
const erp = {
  ...lms,
  id: "s-erp",
  name: "재고 조회",
  steps: [press("button", "재고 조회"), press("item", "")],
  target: { kind: "program", program: { file: "erp.exe", name: "ERP" } },
};
// Recorded before a click kept its control: the wording is all there is.
const old = {
  ...lms,
  id: "s-old",
  name: "출하 조회",
  steps: [
    { action: "‘조회’ 버튼 클릭", reason: "", from: "click", at: 2 },
    { action: "‘저장’ 버튼 클릭", reason: "", from: "click", at: 4 },
    { action: "‘기간’ 입력", reason: "", from: "click", at: 6 },
    { action: "화면 전환", reason: "", from: "scene", at: 8 },
  ],
};
delete old.target;
const shelf = (...automations) => ({
  ...emptyLibrary(),
  skills: [lms, erp, old],
  ...(automations.length ? { automations } : {}),
});
const noon = new Date(2026, 11, 16, 12, 0);
const today = "2026-12-16";
const form = (skill, over = {}) => ({ ...formOf(skill, noon), ...over });
const made = (skill = lms, over = {}, src = shelf()) => {
  const built = buildAutomation(src, skill, form(skill, over), noon);
  assert.equal(built.error, "");
  return built.library;
};
const daily = (over = {}) => ({
  id: "s-auto",
  skillId: lms.id,
  name: "아침 실적 조회",
  target: { kind: "browser", address: start },
  start: "2026-12-01",
  time: "09:00",
  repeat: "daily",
  lastDay: "",
  enabled: true,
  ...over,
});
const at = (day, time) => new Date(day + "T" + time + ":00");
const two = (n) => String(n).padStart(2, "0");
const dayOf = (d) =>
  [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join("-");
const until = async (check, what) => {
  for (const end = Date.now() + 5000; Date.now() < end;) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.fail("기다림 초과: " + what);
};
// A controller polls for as long as a run is active: it is always let go,
// also when the test fails half way.
const control = (t, e, notify = () => {}, pause = 2) => {
  const runs = useRuns(e.io, notify, pause);
  t.after(() => runs.dispose());
  return runs;
};
const rest = (ms = 30) => new Promise((r) => setTimeout(r, ms));
// The pane's slot as the renderer measures it, in physical pixels.
const slot = { left: 760, top: 110, width: 640, height: 690 };

// The run command of the native side, as the contract describes it.
function engine() {
  const live = () => ["approval", "running", "asking"].includes(e.state);
  const e = {
    calls: [],
    started: [],
    answers: [],
    state: "idle",
    run: null,
    index: 0,
    total: 0,
    log: [],
    question: null,
    result: null,
    shown: false,
    ids: 0,
    refuse: "",
    closing: 0,
    silent: false,
    // The answer changes nothing: the same question stays on show.
    stubborn: false,
    opened: "",
    area: null,
    forgot: 0,
    logins: { state: "missing", line: 0, entries: [] },
    // The FACTOR browser drawn over the pane, and the areas asked for.
    docked: false,
    page: null,
    docks: [],
    // Set: every dock reply waits for it.
    hold: null,
    session: "",
    sessions: 0,
    reply: (extra = {}) =>
      structuredClone({
        state: e.state,
        run: e.run,
        index: e.index,
        total: e.total,
        log: e.log,
        question: e.question,
        result: e.result,
        shown: e.shown,
        docked: e.docked,
        page: e.page,
        ...(e.run ? { session: e.session } : {}),
        ...extra,
      }),
    begin(run) {
      e.run = { id: run.id, name: run.name, kind: run.target.kind };
      e.state = run.target.kind === "program" ? "approval" : "running";
      e.index = 0;
      e.total = run.steps.length;
      e.log = [];
      e.question = e.result = null;
      e.session = "r-" + ++e.sessions;
    },
    ask(kind, choices, over = {}) {
      e.state = "asking";
      e.question = {
        id: ++e.ids,
        kind,
        step: e.index,
        role: "button",
        name: "조회",
        count: 0,
        text: "",
        choices,
        tried: false,
        ...over,
      };
      e.log.push({ step: e.index, status: "asked", detail: kind });
    },
    end(reason, pages = [], unsure = []) {
      e.state =
        reason === "finished"
          ? "done"
          : reason === "failed"
            ? "failed"
            : "stopped";
      e.question = null;
      if (reason === "finished") e.index = e.total;
      e.result = {
        reason,
        started: 1000,
        ended: 61000,
        pages,
        sent: 0,
        unsure,
      };
    },
    async io(request) {
      e.calls.push(
        request.kind === "start"
          ? "start " + request.run.id
          : request.kind === "answer"
            ? "answer " + request.question + " " + request.choice
            : request.kind,
      );
      switch (request.kind) {
        case "start":
          if (e.refuse) throw e.refuse;
          // The run before is still closing down.
          if (e.closing > 0) {
            e.closing--;
            throw "RUN_BUSY";
          }
          if (e.state !== "idle") throw "RUN_BUSY";
          e.started.push(structuredClone(request.run));
          e.begin(request.run);
          return e.reply();
        case "poll":
          if (e.silent) throw "TODAY_IDENTITY";
          return e.reply();
        case "answer":
          if (e.question?.id === request.question && !e.stubborn) {
            e.answers.push(request.choice);
            if (request.choice === "stop") e.end("stopped");
            else {
              e.log.push({
                step: e.index,
                status: "skipped",
                detail: "",
              });
              e.state = "running";
              e.question = null;
              e.index++;
            }
          }
          return e.reply();
        case "stop":
          if (live()) e.end("stopped");
          return e.reply();
        case "clear":
          if (!live()) {
            e.state = "idle";
            e.run = e.result = null;
            e.index = e.total = 0;
            e.log = [];
            // The run's browser went with it.
            e.docked = false;
            e.page = null;
          }
          return e.reply();
        case "dock":
          e.docks.push(request.area);
          if (e.hold) await e.hold;
          // A browser to draw: the run's, or the one 미리 로그인 opened.
          e.docked =
            request.area !== null &&
            (live() ? e.run.kind === "browser" : !!e.opened);
          e.page = e.docked
            ? { title: "작업 실적 · LMS", address: start }
            : null;
          return e.reply();
        case "open":
          if (e.state !== "idle") throw "RUN_BUSY";
          e.opened = request.address;
          e.area = request.area;
          e.docked = true;
          e.page = { title: "로그인 · LMS", address: request.address };
          return e.reply();
        case "forget":
          if (e.state !== "idle") throw "RUN_BUSY";
          e.forgot++;
          return e.reply();
        case "logins":
        case "logins_open":
          return e.reply({ logins: e.logins });
      }
      throw "RUN_FORMAT";
    },
  };
  return e;
}
const browserRun = (id = "s-run", name = "아침 실적 조회") =>
  runOf(daily({ id, name }), lms, false);
const programRun = (id = "s-erp-run") =>
  runOf(
    daily({ id, name: "재고 조회", skillId: erp.id, target: erp.target }),
    erp,
    true,
  );

test("데이터를 바꿀 수 있는 이름은 정해진 38개 낱말로 가린다", () => {
  assert.deepEqual(riskyWords, [
    "저장",
    "삭제",
    "등록",
    "수정",
    "승인",
    "결재",
    "반려",
    "전송",
    "발송",
    "제출",
    "상신",
    "발주",
    "주문",
    "결제",
    "확정",
    "적용",
    "취소",
    "마감",
    "업로드",
    "초기화",
    "로그아웃",
    "save",
    "delete",
    "remove",
    "submit",
    "send",
    "approve",
    "reject",
    "pay",
    "order",
    "confirm",
    "apply",
    "update",
    "upload",
    "cancel",
    "reset",
    "signout",
    "logout",
  ]);
  assert.equal(riskyWords.length, 38);
  for (const name of [
    "저장",
    "임시 저 장",
    "발주서 등록",
    "결재 상신",
    "Save As",
    "SIGN OUT",
    "Log\tOut",
    "Re-Order",
    "Apply filter",
    "업로드",
  ])
    assert.equal(risky(name), true, name);
  for (const name of ["조회", "검색", "닫기", "다음", "Search", "Open", ""])
    assert.equal(risky(name), false, name);
});

test("이름은 보이는 대로 읽는다: 전각 · 풀어 쓴 한글 · 보이지 않는 문자", () => {
  const nfd = "저장".normalize("NFD");
  assert.notEqual(nfd, "저장");
  for (const name of [
    "ＳＡＶＥ",
    "Ｄｅｌｅｔｅ",
    nfd,
    "발주서 " + "등록".normalize("NFD"),
    "삭\u200b제",
    "결\u200c재",
    "승\u200d인",
    "\ufeff상신",
    "제\u2060출",
    "sub\u200emit",
    "can\u200fcel",
    "up\u202edate\u202c",
    "lo\u2066g\u2069out",
    "re\u061cset",
    "취\u2063소",
    "발\u3000주",
    "ｓｉｇｎ\u00a0ｏｕｔ",
    // Format characters, the grapheme joiner, tag characters and variation
    // selectors; Hangul they split composes again.
    "삭\u00ad제",
    "Sa\u034fve",
    "결\u{e0041}\u{e007f}재",
    "승\u{fe0f}인",
    "삭\u{e0100}제",
    "결\u180e재",
    "\u1109\u00ad\u1161\u11a8\u110c\u1166",
    "확\u{fff9}정",
  ])
    assert.equal(risky(name), true, JSON.stringify(name));
  for (const name of [
    "조회".normalize("NFD"),
    "ＳＥＡＲＣＨ",
    "검\u200b색",
    "\u200b",
    "\u110c\u1169\u1112\u116c",
    "닫기",
  ])
    assert.equal(risky(name), false, JSON.stringify(name));
  assert.equal(classify(press("button", "ＳＡＶＥ")), "risky");
  assert.equal(classify(press("button", "삭\u200b제")), "risky");
  assert.equal(pressPlan({ role: "menu", name: "일괄 승\u200d인" }), "risky");
  assert.equal(pressPlan({ role: "link", name: "결재\u00ad함" }), "press");
  assert.equal(pressPlan({ role: "link", name: "Pa\u00adid" }), "risky");
  assert.equal(
    pressPlan({ role: "button", name: "\u1107\u1161\u11af\u110c\u116e 현황" }),
    "press",
  );
});

test("단계 이름은 실행 엔진처럼 앞뒤 아이콘을 빼고 판단한다", () => {
  // The engine reads a caption as click_watch::shown does before the rule.
  for (const [role, name, plan] of [
    ["button", "\u25b6 수정", "risky"],
    ["button", "저장 \u2b07", "risky"],
    ["button", "\u2714 확인", "press"],
    ["button", "\u25b6", "manual"],
    ["link", "\u{1f4c1}", "manual"],
    ["menu", "\u2630 결재함 (3)", "press"],
    ["button", "\ue001 취소", "dismiss"],
    ["link", "\u25b6 삭제", "risky"],
    ["button", "  주간   현황  ", "press"],
  ])
    assert.equal(pressPlan({ role, name }), plan, JSON.stringify(name));
  // The automation dialog marks follow, with the dialog note of the caption.
  assert.equal(classify(press("button", "\u25b6")), "manual");
  assert.equal(
    dialogNote(press("button", "\u2714 확인")),
    "질문형 대화상자에서는 확인 요청",
  );
  assert.equal(
    dialogNote(press("button", "\ue001 취소")),
    "질문형 대화상자에서는 자동",
  );
  assert.equal(clicks.shown("\u25b6  주간\t현황 \u2b07"), "주간 현황");
});

test("네이티브의 낱말 목록과 순서까지 같다", () => {
  const source = readFileSync("src-tauri/src/skill_run.rs", "utf8");
  const list = /const RISKY: \[&str; 38\] = \[([^\]]*)\];/u.exec(source);
  assert.ok(list, "const RISKY: [&str; 38]");
  assert.deepEqual(
    [...list[1].matchAll(/"([^"]*)"/gu)].map((m) => m[1]),
    riskyWords,
  );
  for (const [name, what, ours] of [
    ["ALWAYS", "always-ask words", alwaysWords],
    ["ALWAYS_WORDS", "always-ask whole words", alwaysWholeWords],
    ["LOOKUPS", "lookup endings", lookupEnds],
    ["LOOKUP_WORDS", "English lookup words", lookupWords],
    ["BADGES", "marks after a caption", badgeWords],
    ["ASKING", "question words", questionWords],
    ["AFFIRMATIVE", "yes captions", yesCaptions],
    ["DISMISSING", "no captions", noCaptions],
  ])
    assert.deepEqual(native(what, name), ours, name);
  assert.deepEqual(alwaysWords, [
    "결재",
    "승인",
    "반려",
    "삭제",
    "결제",
    "전송",
    "발송",
    "approv",
    "reject",
    "delet",
    "remov",
    "pay",
    "send",
  ]);
  assert.deepEqual(alwaysWholeWords, ["paid", "sent"]);
  assert.deepEqual(questionWords, [
    "?",
    "습니까",
    "합니까",
    "까요",
    "겠어요",
    "areyousure",
    "doyouwant",
  ]);
  assert.deepEqual(lookupEnds, [
    "현황",
    "조회",
    "내역",
    "목록",
    "이력",
    "검색",
    "함",
  ]);
  assert.deepEqual(lookupWords, [
    "history",
    "list",
    "status",
    "search",
    "inbox",
    "log",
    "logs",
    "report",
    "reports",
    "view",
  ]);
  assert.deepEqual(badgeWords, ["n", "new"]);
  // An always-ask stem begins a risky word; a whole word is none.
  assert.ok(
    alwaysWords.every((stem) => riskyWords.some((w) => w.startsWith(stem))),
  );
  assert.ok(alwaysWholeWords.every((word) => !risky(word)));
  assert.ok(yesCaptions.every((word) => !noCaptions.includes(word)));
  for (const end of [...lookupEnds, ...lookupWords])
    assert.ok(!risky(end) && !badge(end), end);
});

test("저장 · 등록 같은 낱말은 버튼에서만 묻는다", () => {
  for (const name of [
    "발주 등록",
    "임시 저 장",
    "Save",
    "Log Out",
    "Submit",
    "Re-Order",
  ]) {
    assert.equal(classify(press("button", name)), "risky", name);
    for (const role of ["link", "menu", "tab", "check", "radio"])
      assert.equal(classify(press(role, name)), "auto", role + " " + name);
  }
  for (const name of ["조회", "검색", "닫기", "출고 처리"])
    assert.equal(classify(press("button", name)), "auto", name);
});

test("이름의 마지막 낱말이 현황 · 조회 · 내역 · 목록 · 이력 · 검색 · 함으로 끝나면 조회로 누른다", () => {
  for (const [role, name] of [
    ["menu", "발주 현황"],
    ["button", "발주 현황"],
    ["button", "발주 조회"],
    ["button", "주문내역조회"],
    ["menu", "결재함"],
    ["menu", "반려함"],
    ["tab", "결재 현황"],
    ["link", "삭제 이력"],
    ["button", "전송 목록"],
    ["button", "결제 내역"],
    ["button", "발주 등록 현황"],
    ["menu", "Send 이력"],
    ["button", "Order 조회"],
  ])
    assert.equal(classify(press(role, name)), "auto", role + " " + name);
  // The last word as the name is split on white space, the whole name
  // when it has none.
  for (const name of [
    "발주 현황",
    "결재함",
    "보관함",
    "결재\u3000현황",
    "결재\u200b현황",
  ])
    assert.equal(lookup(name), true, JSON.stringify(name));
  assert.equal(lookup("Payment history"), true);
  for (const name of [
    "결재 현황표",
    "현황 결재",
    "현황 삭제",
    "",
    " ",
    "history 결재",
  ])
    assert.equal(lookup(name), false, JSON.stringify(name));
});

const roles = ["button", "link", "menu", "tab", "check", "radio"];
test("어느 항목이든 묻는 낱말은 조회 낱말 바로 앞에 있을 때만 조회로 본다", () => {
  // The word is what is looked up: right before the ending, white space
  // aside.
  for (const name of [
    "결재 현황",
    "삭제 내역",
    "승인 목록",
    "결재함",
    "반려함",
    "일괄 결재 현황",
    "결 재 현황",
    "결재현황",
    "전송　이력",
    "Send 이력",
    "발주 결재 현황",
  ])
    assert.equal(lookup(name), true, JSON.stringify(name));
  // Anything between makes it no lookup, and so does another always-ask
  // word further ahead.
  for (const name of [
    "삭제 후 조회",
    "승인 처리 결과 조회",
    "결재 진행 현황",
    "결재진행현황",
    "결재 진행현황",
    "승인 문서 검색",
    "결재 내역 조회",
    "결재삭제 현황",
    "삭제 결재 현황",
    "Send 후 이력",
  ]) {
    assert.equal(lookup(name), false, JSON.stringify(name));
    for (const role of roles)
      assert.equal(pressPlan({ role, name }), "risky", role + " " + name);
  }
  // A name without an always-ask word keeps to the ending alone.
  for (const name of [
    "발주 등록 후 조회",
    "저장 처리 결과 조회",
    "수정 진행 현황",
  ]) {
    assert.equal(lookup(name), true, name);
    assert.equal(pressPlan({ role: "button", name }), "press", name);
  }
});

test("마지막 낱말 뒤의 건수 · 표시는 빼고 읽는다", () => {
  for (const name of [
    "결재함 (3)",
    "결재함 [12]",
    "결재함 3",
    "결재함 N",
    "결재함 n",
    "결재함 new",
    "결재함 NEW",
    "결재함 （３）",
    "결재함 ［１２］",
    "결재 현황 99",
    "Approval inbox (3)",
    "발주 현황 ​N",
    "결재함 99+",
    // Glued to the last word as well.
    "결재함(3)",
    "결재함[12]",
    "결재함99+",
    "결재함N",
    "결재함new",
    "반려함NEW",
    "결재함（３）",
    "결재 현황(3)",
  ]) {
    assert.equal(lookup(name), true, JSON.stringify(name));
    assert.equal(pressPlan({ role: "menu", name }), "press", name);
  }
  // One mark only, a whole word only, and never the name itself.
  for (const name of [
    "결재함 3 N",
    "결재함 (3",
    "결재함 3)",
    "결재함 (x)",
    "결재함 ()",
    "결재함 3건",
    "결재함 news",
    "(3)",
    "N",
    "결재 진행 현황 (3)",
    "결재함(3) N",
    "결재함3",
    "결재함(3건)",
    "결재함(3",
    "Login",
    "Renew",
  ])
    assert.equal(lookup(name), false, JSON.stringify(name));
  for (const [word, mark] of [
    ["3", true],
    ["(12)", true],
    ["[0]", true],
    ["Ｎ", true],
    ["New", true],
    ["3.5", false],
    ["-3", false],
    ["(3]", false],
    ["no", false],
    ["", false],
    ["99+", true],
    ["+", false],
    ["3+3", false],
    ["(3)+", false],
  ])
    assert.equal(badge(word), mark, JSON.stringify(word));
});

test("영어 조회 낱말은 마지막 낱말 전체로 보고, 앞에 홀로 선 묻는 낱말은 명령으로 본다", () => {
  for (const name of [
    "Payment history",
    "Approval inbox",
    "Sales report",
    "Monthly reports",
    "Stock list",
    "Shipping status",
    "Audit log",
    "Error logs",
    "Detail view",
    "Search",
    "INBOX",
    "Saved view",
    "Submitted reports",
    "Deleted log",
    "Approver list",
    "Payment status",
    "Pending approvals list",
    "Sent log",
  ]) {
    assert.equal(lookup(name), true, name);
    for (const role of roles)
      assert.equal(pressPlan({ role, name }), "press", role + " " + name);
  }
  // Matched whole and on the last word only.
  for (const name of [
    "Histories",
    "Overview",
    "Dialog",
    "Payment history page",
    "Blacklist",
  ])
    assert.equal(lookup(name), false, name);
  // A risky word of its own before an English lookup word gives an order:
  // it is asked about as any name holding it.
  for (const name of [
    "Approve all",
    "Send report",
    "Delete log",
    "Remove view",
    "Pay status",
    "Resend report",
    "Delete payment history",
    "Deleted payment history",
    "결제 내역 history",
    "Approval request list",
    "Sent items log",
    "Paid invoices 현황",
  ]) {
    assert.equal(lookup(name), false, name);
    for (const role of roles)
      assert.equal(pressPlan({ role, name }), "risky", role + " " + name);
  }
  // Without an always-ask word such a name is asked about on a button only,
  // as before.
  for (const name of [
    "Order history",
    "Submit report",
    "Update status",
    "Update order status",
    "Save view",
    "Upload log",
    "Log out history",
    "Sub mit report",
    "저장 report",
  ]) {
    assert.equal(lookup(name), false, name);
    assert.equal(pressPlan({ role: "button", name }), "risky", name);
    assert.equal(pressPlan({ role: "link", name }), "press", name);
  }
  // The marks of the automation dialog follow.
  assert.equal(classify(press("link", "Payment history")), "auto");
  assert.equal(classify(press("menu", "Approval inbox")), "auto");
  assert.equal(classify(press("button", "Approve all")), "risky");
  assert.equal(classify(press("button", "Order history")), "risky");
});

test("결재 · 승인 · 반려 · 삭제 · 결제 · 전송 · 발송은 어느 항목에서나 묻는다", () => {
  for (const role of ["button", "link", "menu", "tab", "check", "radio"])
    for (const name of [
      "결재 상신",
      "일괄 승인",
      "삭제",
      "반려",
      "결제하기",
      "전송",
      "메일 발송",
      "Approve all",
      "Reject",
      "Delete",
      "Remove",
      "Pay",
      "Send",
      // English stems inside a word, and two words whole.
      "Approval",
      "Approving",
      "Deleting",
      "Removal",
      "Mark as paid",
      "Sent",
      "Re-sent",
      "ＰＡＩＤ",
    ])
      assert.equal(classify(press(role, name)), "risky", role + " " + name);
  for (const role of ["button", "link", "menu", "tab", "check", "radio"])
    for (const name of [
      "Present",
      "Prepaid card",
      "Consent",
      "Sentence",
      "Unpaid",
    ])
      assert.equal(pressPlan({ role, name }), "press", role + " " + name);
  assert.equal(classify(press("menu", "일괄 승인")), "risky");
  assert.equal(classify(press("link", "삭제")), "risky");
  assert.equal(classify(press("menu", "결재함")), "auto");
  assert.equal(classify(press("tab", "결재 현황")), "auto");
  assert.equal(classify(press("menu", "일괄 승\u200d인")), "risky");
  assert.equal(classify(press("link", "Ｄｅｌｅｔｅ")), "risky");
});

test("질문형 대화상자에서는 취소 · 아니오 · 닫기만 누르고 나머지는 묻는다", () => {
  const asked = "출고 확정 출고 처리하시겠습니까?";
  // Its yes and any other caption, whatever the dialog speaks of: Korean
  // and English, the key letter or hint of a message box.
  for (const name of [
    "확인",
    "예",
    "네",
    "계속",
    "진행",
    "예(Y)",
    "계속하기",
    "진행 하기",
    "OK",
    "Okay",
    "Yes",
    "Continue",
    "Proceed",
    "확인(Enter)",
    "확인 요청",
    "보관",
    "Print",
    "출고",
  ])
    assert.equal(held(asked, [], name), true, name);
  // Its no is pressed, also one held back as a risky word elsewhere.
  for (const name of [
    "취소",
    "닫기",
    "아니오",
    "아니요(N)",
    "No",
    "Close",
    "Cancel (Esc)",
  ]) {
    assert.equal(held(asked, [], name), false, name);
    assert.equal(held(asked, [], name, true), false, name);
  }
  // What makes the words a question: a question mark anywhere, a Korean
  // ending, an English phrase.
  for (const said of [
    "출고 처리하시겠습니까",
    "조회를 계속할까요",
    "삭제합니까",
    "다음 단계를 진행할까요",
    "변경 사항이 있습니다. 계속하시겠습니까",
    "메일을 보내시겠습니까",
    "선택한 항목을 지우시겠습니까",
    "화면을 나가시겠습니까",
    "그대로 진행하겠습니까",
    "지울까요",
    "삭제하시겠어요",
    "Delete 3 rows? This cannot be undone.",
    "선택한 3건을 지울까요？",
    "Are you sure you want to leave this page",
    "ARE  YOU SURE",
    "Do you want to save the changes",
    "출고 처리\u200b하시겠습니까",
    "출고 처리하시겠습\u00ad니까",
  ]) {
    assert.equal(asking(said, []), true, said);
    assert.equal(held(said, [], "OK"), true, said);
    assert.equal(held(said, [], "Cancel", true), false, said);
  }
  // Words that ask nothing hold no press back.
  for (const said of [
    "저장되었습니다",
    "출고 처리합니다",
    "Saved",
    "3 rows deleted.",
    "",
  ]) {
    assert.equal(held(said, [], "확인"), false, said);
    assert.equal(held(said, [], "OK"), false, said);
  }
  // A dialog with a yes beside a no asks, also when its words cannot be
  // read; one with a yes or a no alone does not.
  for (const buttons of [
    ["예", "아니요"],
    ["확인(O)", "취소"],
    ["OK", "Cancel", "도움말"],
  ]) {
    assert.equal(asking("", buttons), true, buttons.join());
    assert.equal(held("", buttons, "확인"), true, buttons.join());
    assert.equal(held("", buttons, "취소", true), false, buttons.join());
  }
  for (const buttons of [["확인"], ["닫기"], ["저장", "취소"], []])
    assert.equal(
      held("저장되었습니다", buttons, "확인"),
      false,
      buttons.join(),
    );
  // A no held back as a risky word goes to the user outside such a dialog.
  for (const said of ["", "저장되었습니다", "Saved"])
    assert.equal(held(said, ["확인"], "취소", true), true, said);
  // A button whose caption closes a dialog and holds a risky word waits for
  // the dialog it sits in. A whole caption only, and a button only.
  for (const name of ["취소", "Cancel", "취소(C)", "CANCEL", "취 소"])
    assert.equal(pressPlan({ role: "button", name }), "dismiss", name);
  assert.equal(pressPlan({ role: "button", name: "주문 취소" }), "risky");
  assert.equal(pressPlan({ role: "button", name: "결재 취소" }), "risky");
  assert.equal(pressPlan({ role: "link", name: "취소" }), "press");
  for (const name of ["닫기", "아니오", "아니요(N)", "No", "Close"])
    assert.equal(pressPlan({ role: "button", name }), "press", name);
  // The key letter or hint Windows gives a caption is no part of it.
  for (const [name, no] of [
    ["아니요(&N)", true],
    ["Cancel (Esc)", true],
    ["닫기(C)", true],
    ["취소(10)", true],
    ["(N)", false],
    ["취소(가)", false],
    ["취소(C+C)", false],
  ])
    assert.equal(held(asked, [], name), !no, name);
  // The dialog marks go by the name, with what such a dialog changes.
  assert.equal(classify(press("button", "취소")), "risky");
  assert.equal(
    dialogNote(press("button", "취소")),
    "질문형 대화상자에서는 자동",
  );
  assert.equal(classify(press("button", "확인")), "auto");
  assert.equal(
    dialogNote(press("button", "확인")),
    "질문형 대화상자에서는 확인 요청",
  );
  assert.equal(
    dialogNote(press("link", "예(Y)")),
    "질문형 대화상자에서는 확인 요청",
  );
  for (const step of [
    press("button", "조회"),
    press("button", "저장"),
    press("edit", "확인"),
    press("menu", "일괄 승인"),
    { action: "결과 확인", reason: "", from: "manual", at: null },
  ])
    assert.equal(dialogNote(step), "", step.action);
});

// The words the run engine sends, as skill_run.rs lists them for its own
// checks. Each has a place in the reply schema and Korean text here, and
// nothing here waits for a word the engine never sends.
function native(what, ...names) {
  const source = readFileSync("src-tauri/src/skill_run.rs", "utf8");
  for (const name of names) {
    const list = new RegExp(
      "const " +
        name +
        ": &?\\[&(?:'static )?str(?:; \\d+)?\\] = &?\\[([^\\]]*)\\];",
      "u",
    ).exec(source);
    if (list) return [...list[1].matchAll(/"([^"]*)"/gu)].map((m) => m[1]);
  }
  assert.fail(
    "src-tauri/src/skill_run.rs: no " +
      names.map((n) => "const " + n + ": [&str; N]").join(" or ") +
      " listing the " +
      what +
      " the engine sends",
  );
}
const sameWords = (what, theirs, ours) =>
  assert.deepEqual([...theirs].sort(), [...ours].sort(), what);
test("PC 전체 기록의 자동화는 쓰는 프로그램을 모두 보이고 없는 창을 이름으로 묻는다", () => {
  const excel = { file: "EXCEL.EXE", name: "Microsoft Excel" };
  const step = (name, program) => ({
    action: name,
    reason: "",
    from: "click",
    at: null,
    event: { role: "button", name, ...(program && { program }) },
  });
  const skill = {
    ...erp,
    steps: [
      step("조회", erp.target.program),
      step("발주", excel),
      step("검색", { file: "erp.EXE", name: "ERP" }),
      step("목록"),
    ],
  };
  assert.deepEqual(programsOf(skill), [erp.target.program, excel]);
  assert.deepEqual(programsOf({ ...erp, steps: [step("조회")] }), [
    erp.target.program,
  ]);
  // A step the reviewer left out takes its program along, the first one too.
  const left = { ...skill, steps: skill.steps.slice(1) };
  assert.deepEqual(
    programsOf(left).map((p) => p.file),
    ["EXCEL.EXE", "erp.EXE"],
  );
  assert.deepEqual(targetOf(left, form(left)), {
    kind: "program",
    program: excel,
  });
  // What kept to the pages of one browser runs like a recording of it.
  const chrome = { file: "chrome.exe", name: "Google Chrome" };
  const address = "https://mes.example.com/ship";
  const page = step("조회", chrome);
  const pages = {
    ...erp,
    target: { kind: "program", program: excel },
    steps: [{ ...page, event: { ...page.event, address } }],
  };
  assert.deepEqual(programsOf(pages), [chrome]);
  assert.equal(formOf(pages, noon).where, "browser");
  assert.deepEqual(targetOf(pages, form(pages)), { kind: "browser", address });
  assert.deepEqual(targetOf(pages, form(pages, { where: "program" })), {
    kind: "program",
    program: chrome,
  });
  pages.steps.push(step("저장", excel));
  assert.equal(formOf(pages, noon).where, "program");
  const run = runOf(daily({ target: erp.target }), erp, false);
  const question = {
    kind: "program",
    name: "Microsoft Excel",
    role: "",
    choices: ["retry", "skip", "stop"],
    step: 1,
  };
  assert.equal(
    questionText(question, run),
    "‘Microsoft Excel’ 창 찾지 못함 · 프로그램을 연 뒤 다시 찾기",
  );
});

test("네이티브가 보내는 단어마다 화면 문구가 있고, 그 반대도 같다", () => {
  const run = runOf(daily(), lms, false);
  const program = runOf(daily({ target: erp.target }), erp, false);
  sameWords("question kinds", native("question kinds", "ASKS", "KINDS"), kinds);
  for (const kind of kinds) {
    assert.match(asks[kind], /[가-힣]/u, kind);
    const q = {
      id: 1,
      kind,
      step: 0,
      role: "button",
      name: "조회",
      count: 2,
      text: "변경할까요?",
      choices: ["go", "stop"],
      tried: false,
    };
    for (const where of [run, program])
      assert.match(questionText(q, where), /[가-힣].* · .*[가-힣]/u, kind);
  }
  sameWords("log statuses", native("log statuses", "STATUSES"), statuses);
  // A line of these three says what by its detail.
  const by = { asked: "login", failed: "timeout", info: "opened" };
  for (const status of statuses) {
    const detail = by[status] ?? "";
    assert.match(lineText({ step: 0, status, detail }), /[가-힣]/u, status);
  }
  const codes = native("log details", "DETAILS").filter(Boolean);
  sameWords("log details", codes, Object.keys(details));
  // Lines that tell what went on within a step; every other one ends a run
  // and says what to do next.
  const within = [
    "timeout",
    "gone",
    "opened",
    "switched",
    "signed-in",
    "dialog",
    "download",
    "unread",
    "filled",
    "searched",
  ];
  for (const code of codes) {
    assert.match(details[code][0], /[가-힣]/u, code);
    if (!within.includes(code))
      assert.match(details[code][1] ?? "", /[가-힣]/u, code);
  }
  sameWords("reasons", native("reasons", "REASONS"), reasons);
  for (const reason of reasons)
    for (const kind of ["browser", "program"]) {
      const text = reasonText({
        run: { id: "s-a", name: "이름", kind },
        result: { reason },
        log: [],
      });
      assert.match(
        text,
        ["finished", "stopped"].includes(reason)
          ? /^[가-힣 ]+$/u
          : /[가-힣] · [가-힣]/u,
        reason,
      );
    }
  sameWords("states", native("states", "STATES"), states);
  sameWords("choices", native("choices", "CHOICES"), choices);
  for (const choice of choices) assert.match(choiceNames[choice], /[가-힣]/u);
});

test("단계는 자동 · 확인 요청 · 기록 없음으로 나뉜다", () => {
  for (const role of ["button", "link", "menu", "tab", "check", "radio"]) {
    assert.equal(classify(press(role, "조회")), "auto", role);
    const saving = role === "button" ? "risky" : "auto";
    assert.equal(classify(press(role, "저장")), saving, role);
    assert.equal(classify(press(role, "삭제")), "risky", role);
    assert.equal(classify(press(role, "")), "manual", role);
    assert.equal(classify(press(role, "  ")), "manual", role);
  }
  for (const role of [
    "combo",
    "edit",
    "tree",
    "header",
    "password",
    "item",
    "text",
    "other",
  ])
    assert.equal(classify(press(role, "기간")), "manual", role);
  assert.deepEqual(lms.steps.map(classify), [
    "auto",
    "auto",
    "manual",
    "auto",
    "risky",
    "note",
  ]);
  // An earlier recording: only a left press with the exact wording counts.
  assert.deepEqual(old.steps.map(classify), ["auto", "risky", "note", "note"]);
  assert.deepEqual(templates[0].steps.map(classify), [
    "note",
    "note",
    "note",
    "note",
  ]);
  assert.deepEqual(tally(lms.steps), { auto: 3, ask: 2, note: 1 });
  assert.equal(tallyText(tally(lms.steps)), "");
  assert.equal(
    tallyText(tally([press("edit", "기간"), press("button", "저장")])),
    "자동 실행 단계 없음 · 단계마다 확인 요청",
  );
  assert.equal(
    tallyText(tally(templates[0].steps)),
    "클릭 기록 없음 · 자동 실행 단계 없음",
  );
  assert.deepEqual(
    [marks.auto, marks.risky, marks.manual, marks.note],
    ["자동", "확인 요청", "확인 요청", "기록 없음"],
  );
});

test("자동화 만들기는 녹화한 위치에서 시작한다", () => {
  for (const skill of [lms, erp, old]) skillSchema.parse(skill);
  assert.deepEqual(formOf(lms, noon), {
    name: "작업 실적 조회",
    where: "browser",
    address: start,
    signIn: false,
    repeat: "manual",
    start: "2026-12-17",
    time: "09:00",
  });
  assert.equal(formOf(erp, noon).where, "program");
  assert.equal(formOf(erp, noon).address, "");
  // No recorded place: the first page a step was pressed on.
  const paged = {
    ...old,
    steps: [
      old.steps[0],
      press("link", "출하", { address: "https://mes.example.com/ship" }),
    ],
  };
  assert.equal(formOf(paged, noon).address, "https://mes.example.com/ship");
  assert.equal(formOf(old, noon).address, "");
  assert.equal(formOf(old, noon).where, "browser");

  const library = made(lms, { name: "  아침 실적 조회 " });
  const [saved] = library.automations;
  assert.match(saved.id, /^s-[0-9a-f-]{36}$/);
  assert.deepEqual(saved, {
    id: saved.id,
    skillId: "s-lms",
    name: "아침 실적 조회",
    target: { kind: "browser", address: start },
    start: today,
    time: "00:00",
    repeat: "manual",
    lastDay: "",
    enabled: true,
  });
  librarySchema.parse(library);
  assert.equal("automations" in shelf(), false);

  const timed = made(erp, {
    repeat: "weekly",
    start: "2026-12-18",
    time: "07:30",
    signIn: true,
  }).automations[0];
  assert.deepEqual(
    { ...timed, id: "" },
    {
      id: "",
      skillId: "s-erp",
      name: "재고 조회",
      target: { kind: "program", program: { file: "erp.exe", name: "ERP" } },
      start: "2026-12-18",
      time: "07:30",
      repeat: "weekly",
      lastDay: "",
      enabled: true,
      signIn: true,
    },
  );
  // A browser recording may also run in the program it was recorded in, and
  // the user may add a query or a fragment to the start address.
  assert.deepEqual(made(lms, { where: "program" }).automations[0].target, {
    kind: "program",
    program: { file: "chrome.exe", name: "Google Chrome" },
  });
  assert.equal(
    made(lms, { address: start + "?line=3#top" }).automations[0].target.address,
    start + "?line=3#top",
  );
});

test("자동화 만들기는 값이 맞지 않으면 이유를 알린다", () => {
  const refuse = (skill, over, src = shelf()) => {
    const built = buildAutomation(src, skill, form(skill, over), noon);
    assert.equal(built.library, undefined);
    return built.error;
  };
  assert.equal(refuse(lms, { name: "  " }), "이름 입력 필요");
  assert.equal(refuse(lms, { address: " " }), "시작 주소 입력 필요");
  for (const address of [
    "lms.example.com/work",
    "ftp://lms.example.com/work",
    "https://worker:pw@lms.example.com/work",
    "https://lms.example.com/work?token=abc",
    "https://lms.example.com/" + "a".repeat(300),
    "https://lms.example.com/a b",
  ])
    assert.match(refuse(lms, { address }), /^시작 주소 형식 확인/u, address);
  assert.equal(
    refuse(old, { where: "program" }),
    "프로그램 정보가 없는 녹화 · 다시 녹화하면 선택 가능",
  );
  assert.equal(
    refuse(templates[0], { address: start }),
    "저장한 스킬만 자동화 가능",
  );
  for (const when of [
    { start: "2026-12-15", time: "23:00" },
    { start: today, time: "12:00" },
    { start: today, time: "08:00" },
    { start: "2026-02-30", time: "09:00" },
    { start: "2026-12-17", time: "24:00" },
  ])
    assert.equal(
      refuse(lms, { repeat: "daily", ...when }),
      "시작 시각은 현재 시각 이후로 지정",
    );
  assert.equal(
    buildAutomation(
      shelf(),
      lms,
      form(lms, { repeat: "once", start: today, time: "12:01" }),
      noon,
    ).error,
    "",
  );
  // A past start is no matter for a run by hand.
  assert.equal(
    buildAutomation(
      shelf(),
      lms,
      form(lms, { start: "2020-01-01", time: "" }),
      noon,
    ).error,
    "",
  );
  assert.equal(
    refuse(lms, { name: "password: hunter2" }),
    "이름과 시작 주소 확인 · 인증 정보는 저장 불가",
  );
  const once = made();
  assert.equal(
    refuse(lms, { name: "다른 이름" }, once),
    "같은 실행 위치와 일정의 자동화가 이미 있음",
  );
  assert.equal(
    buildAutomation(once, lms, form(lms, { where: "program" }), noon).error,
    "",
  );
  const full = shelf(
    ...Array.from({ length: 20 }, (_, i) =>
      daily({ id: "s-a" + i, time: two(i) + ":00" }),
    ),
  );
  librarySchema.parse(full);
  assert.equal(
    refuse(lms, {}, full),
    "자동화는 20개까지 저장 · 사용하지 않는 자동화 삭제 후 추가",
  );
});

test("실행 요청은 계약한 모양 그대로 나간다", () => {
  const run = runOf(daily({ signIn: true }), lms, true);
  assert.deepEqual(run, {
    id: "s-auto",
    skillId: "s-lms",
    name: "아침 실적 조회",
    scheduled: true,
    signIn: true,
    target: { kind: "browser", address: start },
    steps: [
      {
        label: "‘작업 실적’ 메뉴 선택",
        event: { role: "menu", name: "작업 실적", address: start },
      },
      {
        label: "‘라인별’ 탭 선택",
        event: { role: "tab", name: "라인별", id: "tabLine" },
      },
      { label: "‘기간’ 입력", event: { role: "edit", name: "기간" } },
      { label: "‘조회’ 버튼 클릭", event: { role: "button", name: "조회" } },
      { label: "‘저장’ 버튼 클릭", event: { role: "button", name: "저장" } },
      { label: "결과 확인" },
    ],
  });
  assert.equal(runOf(daily(), lms, false).signIn, false);
  assert.equal(runOf(daily(), lms, false).scheduled, false);
  // An earlier recording runs on what its wording says.
  assert.deepEqual(runOf(daily({ skillId: old.id }), old, false).steps, [
    { label: "‘조회’ 버튼 클릭", event: { role: "button", name: "조회" } },
    { label: "‘저장’ 버튼 클릭", event: { role: "button", name: "저장" } },
    { label: "‘기간’ 입력" },
    { label: "화면 전환" },
  ]);
  // The stored skill is not handed over itself.
  run.steps[0].event.name = "변경";
  run.target.address = "https://other.example.com/";
  assert.equal(lms.steps[0].event.name, "작업 실적");
  assert.equal(lms.target.address, start);
});

test("일정은 오늘 회차만 실행하고 지난 날의 회차는 넘긴다", () => {
  // Due today, late but on the same day.
  let r = dueRuns(shelf(daily()), at(today, "15:40"));
  assert.deepEqual(
    r.ready.map((a) => a.id),
    ["s-auto"],
  );
  assert.equal(r.passed, 0);
  assert.equal(r.library.automations[0].lastDay, today);
  assert.equal(r.library.automations[0].enabled, true);
  // The second window reads what the first one saved: nothing left to start.
  r = dueRuns(r.library, at(today, "15:40"));
  assert.deepEqual([r.ready.length, r.passed], [0, 0]);
  // Not yet time today, and yesterday was missed: marked, not run.
  r = dueRuns(shelf(daily({ lastDay: "2026-12-10" })), at(today, "08:59"));
  assert.deepEqual([r.ready.length, r.passed], [0, 1]);
  assert.equal(r.library.automations[0].lastDay, "2026-12-15");
  r = dueRuns(r.library, at(today, "09:00"));
  assert.deepEqual([r.ready.length, r.passed], [1, 0]);
  // Weekdays: Saturday and Sunday have no occurrence.
  const weekdays = daily({ repeat: "weekdays", lastDay: "2026-12-18" });
  r = dueRuns(shelf(weekdays), at("2026-12-20", "10:00"));
  assert.deepEqual([r.ready.length, r.passed], [0, 0]);
  r = dueRuns(shelf(weekdays), at("2026-12-21", "10:00"));
  assert.deepEqual([r.ready.length, r.passed], [1, 0]);
  // Weekly keeps the weekday of its start.
  const weekly = daily({ repeat: "weekly", start: "2026-12-09" });
  r = dueRuns(shelf(weekly), at("2026-12-17", "10:00"));
  assert.deepEqual([r.ready.length, r.passed], [0, 1]);
  assert.equal(r.library.automations[0].lastDay, today);
  // Once: on its day it runs and ends; found later, it only ends.
  const once = daily({ repeat: "once", start: today });
  r = dueRuns(shelf(once), at(today, "08:00"));
  assert.deepEqual([r.ready.length, r.passed], [0, 0]);
  r = dueRuns(shelf(once), at(today, "09:00"));
  assert.deepEqual([r.ready.length, r.passed], [1, 0]);
  assert.deepEqual(
    [r.library.automations[0].enabled, r.library.automations[0].lastDay],
    [false, today],
  );
  r = dueRuns(shelf(once), at("2026-12-19", "09:00"));
  assert.deepEqual([r.ready.length, r.passed], [0, 1]);
  assert.equal(r.library.automations[0].enabled, false);
  // By hand only, or switched off: never due.
  for (const quiet of [
    daily({ repeat: "manual", time: "00:00" }),
    daily({ enabled: false }),
  ]) {
    r = dueRuns(shelf(quiet), at("2026-12-25", "23:59"));
    assert.deepEqual([r.ready.length, r.passed], [0, 0]);
    assert.deepEqual(r.library, shelf(quiet));
  }
  // The source library is left as it was.
  const src = shelf(daily());
  dueRuns(src, at(today, "15:40"));
  assert.equal(src.automations[0].lastDay, "");
  assert.equal(passedText(2), "지난 자동화 일정 2건 미실행");
});

test("일정 표시와 켜고 끄기", () => {
  assert.equal(scheduleOf(daily({ repeat: "manual" })), "수동");
  assert.equal(scheduleOf(daily()), "매일 09:00");
  assert.equal(scheduleOf(daily({ repeat: "weekdays" })), "평일 09:00");
  assert.equal(
    scheduleOf({ repeat: "weekly", start: "2026-12-17", time: "07:30" }),
    "매주 목요일 07:30",
  );
  assert.equal(scheduleOf(daily({ repeat: "once" })), "한 번 09:00");
  assert.equal(nextRun(daily({ repeat: "manual" }), noon), "");
  assert.equal(nextRun(daily(), noon), "다음 실행 2026-12-17 09:00");
  assert.equal(
    nextRun(daily(), at(today, "08:00")),
    "다음 실행 2026-12-16 09:00",
  );
  assert.equal(nextRun(daily({ enabled: false }), noon), "일정 꺼짐");
  assert.equal(
    nextRun(daily({ repeat: "once", enabled: false, lastDay: today }), noon),
    "일정 종료",
  );
  // Off for a week, then on: the week is not reported as passed over.
  const off = shelf(daily({ enabled: false, lastDay: "2026-12-08" }));
  const on = toggled(off, "s-auto", at(today, "08:00"));
  assert.equal(on.enabled, true);
  assert.equal(on.library.automations[0].lastDay, "2026-12-15");
  assert.deepEqual(
    [
      dueRuns(on.library, at(today, "08:00")).passed,
      dueRuns(on.library, at(today, "09:00")).ready.length,
    ],
    [0, 1],
  );
  assert.equal(off.automations[0].enabled, false);
  assert.equal(toggled(on.library, "s-auto", noon).enabled, false);
  assert.equal(toggled(off, "s-none", noon), undefined);
  assert.equal(
    toggled(shelf(daily({ repeat: "manual" })), "s-auto", noon),
    undefined,
  );
  assert.equal(
    toggled(
      shelf(daily({ repeat: "once", enabled: false, lastDay: today })),
      "s-auto",
      noon,
    ),
    undefined,
  );
  assert.equal(
    whereText({ kind: "browser", address: start }),
    "FACTOR 브라우저 · lms.example.com",
  );
  assert.equal(
    whereText({ kind: "browser", address: start }, true),
    "FACTOR 브라우저 · " + start,
  );
  assert.equal(whereText(erp.target), "PC 프로그램 · ERP");
  assert.equal(whereText({ kind: "program" }), "PC 프로그램");
});

test("실행은 한 번에 하나, 나머지는 차례를 기다린다", async (t) => {
  const e = engine();
  let rings = 0;
  const runs = control(t, e, () => rings++);
  assert.equal(runs.start(browserRun("s-one", "첫째")), true);
  assert.equal(runs.start(browserRun("s-two", "둘째")), true);
  assert.equal(runs.start(browserRun("s-one", "첫째")), false);
  assert.equal(runs.pending("s-two"), true);
  assert.equal(runs.active("s-two"), false);
  await until(() => runs.state.live.state === "running", "첫 실행");
  assert.equal(runs.state.live.run.id, "s-one");
  assert.equal(runs.active("s-one"), true);
  assert.deepEqual(
    runs.state.queue.map((q) => q.id),
    ["s-two"],
  );
  assert.equal(progress(runs.state.live), "단계 1 / 6");
  await until(() => e.calls.filter((c) => c === "poll").length >= 3, "poll");
  assert.deepEqual(e.started.length, 1);
  // Only between runs.
  assert.equal(runs.preview(start), false);
  assert.equal(runs.state.preview, undefined);
  await runs.open(slot);
  assert.equal(await runs.forget(), false);
  assert.equal(e.opened, "");

  e.log.push({ step: 0, status: "done", detail: "" });
  e.end("finished");
  await until(() => runs.state.live.run?.id === "s-two", "둘째 실행");
  assert.deepEqual(
    e.calls.filter((c) => !["poll"].includes(c)),
    ["start s-one", "clear", "start s-two"],
  );
  assert.equal(rings, 1);
  assert.equal(runs.state.results.length, 1);
  const [first] = runs.state.results;
  assert.deepEqual(
    [first.run, first.result.reason, first.seen, first.labels.length],
    [{ id: "s-one", name: "첫째", kind: "browser" }, "finished", false, 6],
  );
  assert.equal(first.where, "FACTOR 브라우저 · " + start);
  assert.equal(endedText(first), "자동화 완료");
  // Its journal record, named in the replies of the run.
  assert.equal(first.session, "r-1");

  // 브라우저 보기: the browser of the run is drawn over the pane's slot.
  await until(() => runs.state.live.session === "r-2", "둘째 기록");
  runs.dock(slot);
  await until(() => runs.state.live.docked, "브라우저 보기");
  assert.deepEqual(runs.state.live.page, {
    title: "작업 실적 · LMS",
    address: start,
  });
  assert.deepEqual(e.docks, [slot]);
  runs.stop();
  await until(() => runs.state.live.state === "idle", "중지");
  assert.deepEqual(
    runs.state.results.map((r) => [r.run.id, r.result.reason]),
    [
      ["s-two", "stopped"],
      ["s-one", "finished"],
    ],
  );
  assert.equal(endedText(runs.state.results[0]), "자동화 중지 · 사용자 요청");
  assert.notEqual(runs.state.results[0].key, runs.state.results[1].key);
  runs.seen(runs.state.results[0].key);
  assert.deepEqual(
    runs.state.results.map((r) => r.seen),
    [true, false],
  );
  assert.equal(runs.pending("s-one") || runs.pending("s-two"), false);
  // Idle again: nothing is asked of the native side.
  const quiet = e.calls.length;
  await rest();
  assert.equal(e.calls.length, quiet);
  // 미리 로그인: the pane opens the start address in its slot, once.
  assert.equal(runs.preview(start), true);
  assert.deepEqual(runs.state.preview, { address: start });
  const opening = runs.open(slot);
  await runs.open(slot);
  await opening;
  assert.equal(runs.state.preview.opened, true);
  assert.equal(e.opened, start);
  assert.deepEqual(e.area, slot);
  assert.equal(e.calls.filter((c) => c === "open").length, 1);
  assert.equal(runs.state.live.docked, true);
  assert.equal(runs.state.live.page.address, start);
  // Followed for its page while it is drawn, and not after it closes.
  await until(() => e.calls.at(-1) === "poll", "미리 로그인 화면 확인");
  runs.dock(slot);
  runs.closePreview();
  runs.dock(null);
  await until(() => !runs.state.live.docked, "닫힘");
  assert.deepEqual(e.docks.slice(1), [null]);
  await rest();
  const still = e.calls.length;
  await rest();
  assert.equal(e.calls.length, still);
  assert.equal(await runs.forget(), true);
  assert.equal(e.forgot, 1);
});

test("질문에는 지금 질문에 있는 답만 한 번 보낸다", async (t) => {
  const e = engine();
  let rings = 0;
  const runs = control(t, e, () => rings++);
  runs.start(browserRun());
  await until(() => runs.state.live.state === "running", "실행");
  e.index = 3;
  e.ask("missing", ["retry", "skip", "stop"]);
  await until(() => runs.state.live.state === "asking", "질문");
  const q = runs.state.live.question;
  assert.deepEqual([q.id, q.kind, q.step], [1, "missing", 3]);
  assert.equal(rings, 1);
  assert.equal(
    questionText(q, runs.state.run),
    "‘조회’ 버튼 찾지 못함 · 녹화한 화면으로 이동한 뒤 다시 찾기",
  );
  const sent = () => e.calls.filter((c) => c.startsWith("answer"));
  runs.answer(q.id, "accept"); // not among the choices
  runs.answer(q.id + 1, "skip"); // not the question on show
  runs.answer(0, "skip");
  await rest();
  assert.deepEqual(sent(), []);
  runs.answer(q.id, "skip");
  runs.answer(q.id, "retry"); // already answered
  runs.answer(q.id, "skip");
  await until(() => runs.state.live.state === "running", "계속");
  assert.deepEqual(sent(), ["answer 1 skip"]);
  assert.equal(runs.state.live.index, 4);
  // The same question shown for long is one notice, a new one is another.
  await rest();
  assert.equal(rings, 1);
  e.ask("risky", ["go", "stop"], { name: "저장" });
  await until(() => runs.state.live.question?.id === 2, "둘째 질문");
  assert.equal(rings, 2);
  // An answer to the question before is not sent.
  runs.answer(1, "skip");
  await rest();
  assert.deepEqual(sent(), ["answer 1 skip"]);
  runs.answer(2, "stop");
  await until(() => runs.state.live.state === "idle", "중지");
  assert.deepEqual(sent(), ["answer 1 skip", "answer 2 stop"]);
  assert.equal(rings, 3);
  const [o] = runs.state.results;
  assert.equal(o.result.reason, "stopped");
  assert.deepEqual(
    o.log.map((l) => l.status + " " + l.detail),
    ["asked missing", "skipped ", "asked risky"],
  );
});

test("누름 결과를 모르는 단계는 다시 누르지 않고 확인 필요로 남는다", async (t) => {
  const e = engine();
  const runs = control(t, e);
  runs.start(browserRun());
  await until(() => runs.state.live.state === "running", "실행");
  e.index = 3;
  e.log.push({ step: 3, status: "unsure", detail: "" });
  e.ask("unsure", ["go", "stop"]);
  await until(() => runs.state.live.state === "asking", "질문");
  const q = runs.state.live.question;
  assert.equal(
    questionText(q, runs.state.run),
    "‘조회’ 버튼 클릭 결과 확인 불가 · FACTOR 브라우저에서 확인 뒤 계속 · 다시 누르지 않음",
  );
  // Neither 다시 찾기 nor 건너뛰기 is offered: either could press it again.
  runs.answer(q.id, "retry");
  runs.answer(q.id, "skip");
  await rest();
  assert.deepEqual(
    e.calls.filter((c) => c.startsWith("answer")),
    [],
  );
  runs.answer(q.id, "go");
  await until(() => runs.state.live.state === "running", "계속");
  const shot = {
    step: 3,
    title: "작업 실적 · LMS",
    address: start,
    headings: [],
    tables: [],
    text: "",
    changing: true,
  };
  e.end("finished", [shot], [3]);
  await until(() => runs.state.results.length === 1, "끝");
  const [o] = runs.state.results;
  assert.deepEqual(o.result.unsure, [3]);
  assert.deepEqual(checks(o), [{ step: 3, page: shot }]);
  assert.equal(endedText(o), "자동화 완료 · 확인 필요 1건");
});

test("응답의 새 필드는 늘 있어야 하고 새 단어만 더 받는다", () => {
  const page = {
    step: 0,
    title: "작업 실적",
    address: start,
    headings: [],
    tables: [],
    text: "",
    changing: false,
  };
  const result = {
    reason: "finished",
    started: 1,
    ended: 2,
    pages: [page],
    sent: 0,
    unsure: [],
  };
  const reply = (over) =>
    runReply({
      state: "done",
      run: { id: "s-a", name: "이름", kind: "browser" },
      index: 1,
      total: 1,
      log: [],
      result,
      shown: false,
      docked: false,
      page: null,
      session: "r-1",
      ...over,
    });
  assert.ok(reply({}));
  // Whether the browser is docked and what it shows come with every reply;
  // the journal record comes with a run.
  assert.deepEqual(
    reply({ docked: true, page: { title: "", address: start } }).page,
    { title: "", address: start },
  );
  assert.equal(reply({ session: undefined }).session, undefined);
  for (const bad of [
    { docked: undefined },
    { docked: "true" },
    { page: undefined },
    { page: { title: "작업 실적" } },
    { page: { title: 1, address: start } },
    { session: "" },
    { session: 7 },
  ])
    assert.equal(reply(bad), undefined, JSON.stringify(bad));
  assert.equal(
    reply({ result: { ...result, reason: "interrupted" } }).result.reason,
    "interrupted",
  );
  const { unsure, ...before } = result;
  assert.deepEqual(unsure, []);
  for (const bad of [
    before,
    { ...result, unsure: [-1] },
    { ...result, unsure: [1.5] },
    { ...result, pages: [{ ...page, changing: undefined }] },
    { ...result, pages: [{ ...page, changing: "yes" }] },
  ])
    assert.equal(reply({ result: bad }), undefined, JSON.stringify(bad));
  assert.ok(reply({ log: [{ step: 2, status: "unsure", detail: "" }] }));
  assert.equal(
    reply({ log: [{ step: 2, status: "uncertain", detail: "" }] }),
    undefined,
  );
  const question = (kind, choices) => ({
    id: 1,
    kind,
    step: null,
    role: "",
    name: "",
    count: 0,
    text: "",
    choices,
    tried: false,
  });
  for (const [kind, choices] of [
    ["unsure", ["go", "stop"]],
    ["away", ["retry", "skip", "stop"]],
    ["start", ["retry", "stop"]],
  ])
    assert.equal(
      reply({
        state: "asking",
        question: question(kind, choices),
        result: null,
      })?.question.kind,
      kind,
    );
  assert.equal(
    reply({
      state: "asking",
      question: question("lost", ["go"]),
      result: null,
    }),
    undefined,
  );
});

test("바뀌지 않는 질문은 여섯 번 확인한 뒤 다시 답할 수 있다", async (t) => {
  const e = engine();
  const runs = control(t, e, undefined, 20);
  runs.start(browserRun());
  await until(() => runs.state.live.state === "running", "실행");
  // Signed in by hand, or so the user said: the form is still there.
  e.ask("login", ["go", "stop"]);
  e.stubborn = true;
  await until(() => runs.state.live.state === "asking", "질문");
  const sent = () => e.calls.filter((c) => c.startsWith("answer")).length;
  runs.answer(1, "go");
  await until(() => sent() === 1, "답");
  assert.equal(runs.state.answered, 1);
  runs.answer(1, "go");
  await rest(40);
  assert.equal(sent(), 1);
  assert.equal(runs.state.answered, 1);
  await until(() => runs.state.answered === 0, "다시 답할 수 있음");
  runs.answer(1, "go");
  await until(() => sent() === 2, "다시 답");
});

test("허용 창에 답이 없던 PC 프로그램 실행은 허용 대기로 남는다", async (t) => {
  const e = engine();
  let rings = 0;
  const runs = control(t, e, () => rings++);
  runs.start(programRun());
  await until(() => runs.state.live.state === "approval", "허용 대기");
  assert.equal(runs.state.live.run.kind, "program");
  e.end("unanswered");
  await until(() => runs.state.live.state === "idle", "끝");
  assert.deepEqual(
    runs.state.waiting.map((w) => w.id),
    ["s-erp-run"],
  );
  assert.equal(runs.state.results.length, 0);
  assert.equal(rings, 1);
  assert.equal(runs.pending("s-erp-run"), false);
  // Allowing in the app starts the run again: the native prompt shows again.
  runs.allow("s-erp-run");
  await until(() => runs.state.live.state === "approval", "다시 허용 대기");
  assert.deepEqual(runs.state.waiting, []);
  assert.equal(e.started.length, 2);
  assert.deepEqual(e.started[1], e.started[0]);
  assert.equal(e.started[1].scheduled, true);
  e.end("refused");
  await until(() => runs.state.live.state === "idle", "거부");
  assert.deepEqual(runs.state.waiting, []);
  assert.equal(runs.state.results[0].result.reason, "refused");
  assert.equal(endedText(runs.state.results[0]), "자동화 중지 · 허용 거부");
  // Unanswered again, then given up from the app.
  runs.start(programRun());
  await until(() => runs.state.live.state === "approval", "셋째");
  e.end("unanswered");
  await until(() => runs.state.waiting.length === 1, "허용 대기 목록");
  runs.drop("s-erp-run");
  assert.deepEqual(runs.state.waiting, []);
  // A question nobody answered is a result, not a waiting allow.
  runs.start(programRun());
  await until(() => runs.state.live.state === "approval", "넷째");
  e.state = "running";
  await until(() => runs.state.live.state === "running", "허용됨");
  e.ask("program", ["retry", "stop"]);
  await until(() => runs.state.live.state === "asking", "질문");
  e.end("unanswered");
  await until(() => runs.state.live.state === "idle", "시간 초과");
  assert.deepEqual(runs.state.waiting, []);
  assert.equal(runs.state.results[0].result.reason, "unanswered");
  assert.equal(
    endedText(runs.state.results[0]),
    "자동화 중지 · 응답 시간 초과",
  );
});

test("결과는 이번 세션의 최근 10건만 남긴다", async (t) => {
  const e = engine();
  const runs = control(t, e, undefined, 1);
  for (let i = 0; i < 12; i++) {
    runs.start(browserRun("s-run-" + i, "실행 " + i));
    await until(() => runs.state.live.run?.id === "s-run-" + i, "시작 " + i);
    e.end(i % 2 ? "closed" : "finished");
    await until(() => runs.state.results[0]?.run.id === "s-run-" + i, "끝");
  }
  await until(() => runs.state.live.state === "idle", "쉼");
  assert.equal(runs.state.results.length, 10);
  assert.deepEqual(
    [runs.state.results[0].run.id, runs.state.results[9].run.id],
    ["s-run-11", "s-run-2"],
  );
  assert.equal(new Set(runs.state.results.map((r) => r.key)).size, 10);
});

test("화면을 다시 불러와도 진행 중인 실행을 이어서 따라간다", async (t) => {
  const e = engine();
  // The run went on while the page reloaded, and asks now.
  e.begin(browserRun("s-run", "아침 실적 조회"));
  e.ask("risky", ["go", "stop"]);
  let rings = 0;
  const runs = control(t, e, () => rings++);
  await until(() => runs.state.live.state === "asking", "진행 중인 실행");
  assert.equal(runs.state.live.run.id, "s-run");
  assert.equal(runs.state.live.session, "r-1");
  assert.equal(runs.active("s-run"), true);
  assert.equal(rings, 1);
  // It is answered and followed to its end as one started here.
  runs.answer(runs.state.live.question.id, "go");
  await until(() => runs.state.live.state === "running", "답");
  e.end("finished");
  await until(() => runs.state.results.length === 1, "결과");
  assert.equal(runs.state.results[0].session, "r-1");
  assert.equal(runs.state.live.state, "idle");
});

test("이전 실행이 끝나는 중이면 잠시 기다렸다가 다시 시작한다", async (t) => {
  const e = engine();
  const runs = control(t, e, undefined, 2);
  await until(() => e.calls.includes("poll"), "처음 확인");
  // Refused three times while the run before closes, then started.
  e.closing = 3;
  const at = Date.now();
  runs.start(browserRun("s-late", "늦은 시작"));
  await until(() => runs.state.live.run?.id === "s-late", "시작");
  assert.equal(runs.state.problem, "");
  assert.equal(e.calls.filter((c) => c === "start s-late").length, 4);
  // Asked again every two pauses, not at once.
  assert.ok(Date.now() - at >= 3 * 4, "기다림");
  e.end("finished");
  await until(() => runs.state.live.state === "idle", "끝");
  // Refused for longer than twenty pauses: given up with the reason.
  e.closing = Infinity;
  runs.start(browserRun("s-never", "막힌 시작"));
  await until(() => runs.state.problem, "포기");
  assert.equal(
    runs.state.problem,
    "‘막힌 시작’ 시작 실패 · 다른 자동화 실행 중",
  );
  assert.equal(runs.pending("s-never"), false);
});

test("시작하지 못한 실행과 끊긴 실행은 알리고 다음으로 넘어간다", async (t) => {
  const e = engine();
  const runs = control(t, e, undefined, 1);
  e.refuse = "RUN_FORMAT";
  runs.start(browserRun("s-bad", "형식"));
  await until(() => runs.state.problem, "형식 오류");
  assert.equal(
    runs.state.problem,
    "‘형식’ 시작 실패 · 단계 또는 실행 위치 형식 오류",
  );
  assert.equal(runs.pending("s-bad"), false);
  e.refuse = "TODAY_IDENTITY";
  runs.start(browserRun("s-out", "계정"));
  await until(() => runs.state.problem.includes("계정"), "계정");
  assert.equal(
    runs.state.problem,
    "‘계정’ 시작 실패 · FACTOR 로그인 확인 후 다시 실행",
  );
  e.refuse = "";
  // A run another window started is followed and kept, then ours starts.
  e.begin(browserRun("s-else", "다른 창"));
  runs.start(browserRun("s-mine", "내 실행"));
  await until(() => runs.state.live.run?.id === "s-else", "따라가기");
  assert.equal(runs.state.problem, "");
  assert.equal(runs.pending("s-mine"), true);
  e.end("finished");
  await until(() => runs.state.live.run?.id === "s-mine", "내 실행 시작");
  assert.deepEqual(
    [runs.state.results[0].run.id, runs.state.results[0].labels],
    ["s-else", []],
  );
  // The native side stops answering: the run is given up after six misses.
  runs.start(browserRun("s-after", "다음 실행"));
  e.silent = true;
  await until(() => runs.state.problem, "끊김");
  assert.equal(
    runs.state.problem,
    "‘내 실행’ 실행 상태 확인 실패 · 자동화 중지",
  );
  assert.equal(runs.state.live.state, "idle");
  e.silent = false;
  e.end("lost");
  // The next one waits behind the run the native side still holds.
  await until(() => runs.state.live.run?.id === "s-after", "다음 실행");
  assert.equal(runs.state.results[0].result.reason, "lost");
  // The native side forgot the run: it is not shown as running for ever.
  e.state = "idle";
  e.run = null;
  await until(() => runs.state.problem.includes("다음 실행"), "사라짐");
  assert.equal(runs.state.problem, "‘다음 실행’ 실행 중단 · 다시 실행 필요");
  assert.equal(runs.pending("s-after"), false);
  // Nothing goes on after the login is left.
  runs.start(browserRun("s-last", "마지막"));
  await until(() => runs.state.live.run?.id === "s-last", "마지막");
  runs.dispose();
  const calls = e.calls.length;
  await rest();
  assert.ok(e.calls.length <= calls + 1);
  assert.equal(runReply({ state: "running" }), undefined);
  assert.equal(runReply(null), undefined);
});

test("로그인 정보는 이름과 위치만 받아 이 자리의 항목을 찾는다", async (t) => {
  const e = engine();
  const runs = control(t, e, undefined, 2);
  const browser = { kind: "browser", address: start };
  assert.deepEqual(await runs.logins(), e.logins);
  assert.equal(loginsText(await runs.logins(), browser), "로그인 정보 없음");
  e.logins = { state: "empty", line: 0, entries: [] };
  assert.equal(loginsText(await runs.logins(), browser), "로그인 정보 없음");
  e.logins = { state: "refused", line: 12, entries: [] };
  assert.equal(
    loginsText(await runs.logins(true), browser),
    "로그인 정보 파일 형식 오류 · 12번째 줄",
  );
  // The state asked for once at the start, then the file's four times.
  assert.deepEqual(e.calls, [
    "poll",
    "logins",
    "logins",
    "logins",
    "logins_open",
  ]);
  const ready = {
    state: "ready",
    line: 0,
    entries: [
      { name: "LMS", origin: "https://LMS.example.com:443", program: "" },
      { name: "MES", origin: "http://mes.example.com:8080", program: "" },
      { name: "ERP", origin: "", program: "ERP.exe" },
    ],
  };
  e.logins = ready;
  const logins = await runs.logins();
  assert.deepEqual(logins, ready);
  assert.equal(loginFor(logins, browser).name, "LMS");
  assert.equal(loginsText(logins, browser), "로그인 정보 설정됨 · LMS");
  for (const [address, name] of [
    ["https://lms.example.com/other?x=1#top", "LMS"],
    ["http://lms.example.com/work", undefined],
    ["https://lms.example.com:8443/work", undefined],
    ["https://lms.example.com.evil.test/work", undefined],
    ["http://MES.example.com:8080/", "MES"],
    ["http://mes.example.com/", undefined],
    ["", undefined],
    ["lms.example.com", undefined],
  ])
    assert.equal(
      loginFor(logins, { kind: "browser", address })?.name,
      name,
      address,
    );
  assert.equal(loginFor(logins, erp.target).name, "ERP");
  assert.equal(loginsText(logins, erp.target), "로그인 정보 설정됨 · ERP");
  assert.equal(loginFor(logins, lms.target).name, "LMS");
  assert.equal(
    loginFor(logins, { kind: "program", program: lms.target.program }),
    undefined,
  );
  assert.equal(loginFor(logins, { kind: "program" }), undefined);
  assert.equal(loginFor({ ...ready, state: "refused" }, browser), undefined);
  assert.equal(loginFor(undefined, browser), undefined);
  assert.equal(loginsText(undefined, browser), "로그인 정보 확인 실패");
  // The reply is read for names and places. Nothing else is kept.
  e.logins = {
    ...ready,
    entries: [{ ...ready.entries[0], id: "worker", password: "hunter2" }],
  };
  assert.deepEqual(Object.keys((await runs.logins()).entries[0]).sort(), [
    "name",
    "origin",
    "program",
  ]);
  const broken = useRuns(async () => {
    throw "RUN_FORMAT";
  });
  assert.equal(await broken.logins(), undefined);
  broken.dispose();
});

test("질문 · 기록 · 사유는 정해진 문구로 보인다", () => {
  const run = runOf(daily(), lms, false);
  const program = runOf(daily({ target: erp.target }), erp, false);
  const q = (kind, over = {}) => ({
    id: 1,
    kind,
    step: 3,
    role: "button",
    name: "조회",
    count: 0,
    text: "",
    choices: ["go", "stop"],
    tried: false,
    ...over,
  });
  assert.deepEqual(
    ["go", "sign", "retry", "skip", "accept", "dismiss", "stop"].map(
      (c) => choiceNames[c],
    ),
    ["계속", "자동 로그인", "다시 찾기", "건너뛰기", "확인", "취소", "중지"],
  );
  assert.equal(
    questionText(q("login", { step: null }), run),
    "로그인 필요 · FACTOR 브라우저에서 로그인한 뒤 계속",
  );
  assert.equal(
    questionText(q("login", { choices: ["sign", "go", "stop"] }), run),
    "로그인 필요 · 자동 로그인 또는 직접 로그인한 뒤 계속",
  );
  assert.equal(
    questionText(q("login", { tried: true }), run),
    "자동 로그인 실패 · FACTOR 브라우저에서 직접 로그인한 뒤 계속",
  );
  assert.equal(
    questionText(q("login"), program),
    "로그인 필요 · 프로그램에서 로그인한 뒤 계속",
  );
  assert.equal(
    questionText(q("login", { tried: true }), program),
    "자동 로그인 실패 · 프로그램에서 직접 로그인한 뒤 계속",
  );
  assert.equal(
    questionText(q("missing"), run),
    "‘조회’ 버튼 찾지 못함 · 녹화한 화면으로 이동한 뒤 다시 찾기",
  );
  assert.equal(
    questionText(q("missing", { name: "" }), run),
    "대상 찾지 못함 · 녹화한 화면으로 이동한 뒤 다시 찾기",
  );
  assert.equal(
    questionText(q("several", { role: "link", name: "상세", count: 3 }), run),
    "‘상세’ 링크 3개 · 직접 누른 뒤 건너뛰기",
  );
  assert.equal(
    questionText(q("risky", { name: "저장", step: 4 }), run),
    "‘저장’ 버튼은 자동 실행 제외 · 데이터 변경 가능 · 필요하면 직접 누른 뒤 계속",
  );
  assert.equal(
    questionText(q("risky", { role: "menu", name: "삭제" }), run),
    "‘삭제’ 메뉴는 자동 실행 제외 · 데이터 변경 가능 · 필요하면 직접 누른 뒤 계속",
  );
  assert.equal(
    questionText(q("manual", { role: "edit", name: "기간", step: 2 }), run),
    "‘기간’ 입력 · 직접 처리한 뒤 계속",
  );
  assert.equal(
    questionText(q("manual", { role: "edit", name: "기간" })),
    "‘기간’ 입력란 · 직접 처리한 뒤 계속",
  );
  assert.equal(
    questionText(q("dialog", { text: "변경 내용을 저장할까요?" }), run),
    "페이지 확인 창 · 변경 내용을 저장할까요?",
  );
  assert.equal(
    questionText(q("program", { step: null, name: "erp.exe" }), program),
    "‘ERP’ 창 찾지 못함 · 프로그램을 연 뒤 다시 찾기",
  );
  for (const where of [run, program])
    assert.equal(
      questionText(q("hidden"), where),
      "대상이 다른 창 · 팝업에 가려짐 · 가린 창을 닫은 뒤 다시 찾기",
    );
  // The yes of a dialog that asks a question: its words come along.
  assert.equal(
    questionText(
      q("risky", { name: "확인", text: "출고 처리하시겠습니까?" }),
      run,
    ),
    "‘확인’ 버튼은 자동 실행 제외 · 질문형 대화상자 · 필요하면 직접 누른 뒤 계속",
  );
  assert.equal(
    questionText(q("risky", { name: "예", text: "삭제할까요?" }), program),
    "‘예’ 버튼은 자동 실행 제외 · 질문형 대화상자 · 필요하면 직접 누른 뒤 계속",
  );
  assert.equal(
    questionText(q("unsure", { name: "출고 처리" }), run),
    "‘출고 처리’ 버튼 클릭 결과 확인 불가 · FACTOR 브라우저에서 확인 뒤 계속 · 다시 누르지 않음",
  );
  assert.equal(
    questionText(q("unsure", { role: "menu", name: "출고" }), program),
    "‘출고’ 메뉴 클릭 결과 확인 불가 · 대상 창에서 확인 뒤 계속 · 다시 누르지 않음",
  );
  assert.equal(
    questionText(q("away", { choices: ["retry", "skip", "stop"] }), run),
    "기록한 사이트와 다른 화면 · FACTOR 브라우저에서 기록한 사이트로 이동한 뒤 다시 찾기",
  );
  const opening = q("start", {
    step: null,
    name: "",
    choices: ["retry", "stop"],
  });
  assert.equal(
    questionText(opening, run),
    "시작 주소 연결 실패 · 사내망 또는 VPN 확인 뒤 다시 열기",
  );
  // The start address is opened again; anything else is looked for again.
  assert.deepEqual(
    opening.choices.map((c) => choiceText(opening, c)),
    ["다시 열기", "중지"],
  );
  assert.deepEqual(
    ["retry", "skip", "stop"].map((c) => choiceText(q("away"), c)),
    ["다시 찾기", "건너뛰기", "중지"],
  );
  assert.deepEqual(
    ["go", "stop"].map((c) => choiceText(q("unsure"), c)),
    ["계속", "중지"],
  );
  const line = (status, detail = "") => lineText({ step: 0, status, detail });
  assert.deepEqual(
    [
      line("done"),
      line("skipped"),
      line("note"),
      line("asked", "login"),
      line("asked", "risky"),
      line("asked", "unsure"),
      line("asked", "away"),
      line("asked", "start"),
      line("unsure"),
      line("failed", "timeout"),
      line("failed", "gone"),
      line("failed", "window"),
      line("failed", "protocol"),
      line("failed", "uia"),
      line("failed", "elevated"),
      line("failed", "alerts"),
      line("failed", "internal"),
      line("info", "opened"),
      line("info", "signed-in"),
      line("info", "dialog"),
      line("info", "download"),
    ],
    [
      "자동 실행",
      "건너뜀",
      "기록 없음",
      "확인 요청 · 로그인 필요",
      "확인 요청 · 데이터 변경 가능",
      "확인 요청 · 클릭 결과 확인",
      "확인 요청 · 기록한 사이트와 다른 화면",
      "확인 요청 · 시작 주소 연결 실패",
      "확인 필요 · 클릭 결과 확인 불가",
      "실패 · 시간 초과",
      "실패 · 대상 사라짐",
      "실패 · FACTOR 브라우저 창 생성 불가 · 앱 재시작 후 다시 실행",
      "실패 · FACTOR 브라우저 제어 연결 끊김 · 다시 실행",
      "실패 · PC 프로그램 제어 시작 불가 · 앱 재시작 후 다시 실행",
      "실패 · 관리자 권한 프로그램 제어 불가 · 프로그램을 일반 권한으로 연 뒤 다시 실행",
      "실패 · 페이지 알림 반복 · 사이트에서 알림 확인 뒤 다시 실행",
      "실패 · 실행 오류 · 앱 재시작 후 다시 실행",
      "실행 위치 열림",
      "자동 로그인 완료",
      "페이지 알림 자동 닫음",
      "파일 다운로드 받지 않음",
    ],
  );
  const outcome = (reason, kind = "browser", log = [], unsure = []) => ({
    run: { id: "s-a", name: "이름", kind },
    result: { reason, unsure },
    log,
  });
  const ended = (...args) => reasonText(outcome(...args));
  assert.deepEqual(
    [
      "finished",
      "stopped",
      "closed",
      "refused",
      "unanswered",
      "lost",
      "account",
      "failed",
    ].map((reason) => ended(reason)),
    [
      "완료",
      "사용자 요청",
      "FACTOR 브라우저 닫힘 · 다시 실행",
      "허용 거부 · 필요하면 다시 실행 후 허용",
      "응답 시간 초과 · 다시 실행 후 확인 요청에 응답",
      "앱 응답 중단 · 다시 실행",
      "로그인 계정 변경 · 다시 실행",
      "실행 오류 · 앱 재시작 후 다시 실행",
    ],
  );
  assert.equal(
    ended("closed", "program"),
    "대상 프로그램 닫힘 · 프로그램을 연 뒤 다시 실행",
  );
  // A failed run is named by the failure it wrote last.
  const broke = (...lines) =>
    outcome(
      "failed",
      "browser",
      lines.map(([status, detail]) => ({ step: null, status, detail })),
    );
  const cut = broke(["info", "opened"], ["failed", "window"]);
  assert.equal(
    reasonText(cut),
    "FACTOR 브라우저 창 생성 불가 · 앱 재시작 후 다시 실행",
  );
  assert.equal(endedText(cut), "자동화 중지 · FACTOR 브라우저 창 생성 불가");
  for (const odd of [
    broke(["failed", "timeout"]),
    broke(["failed", "window"], ["info", "opened"]),
    broke(["failed", "새 코드"]),
  ])
    assert.equal(reasonText(odd), "실행 오류 · 앱 재시작 후 다시 실행");
  // A press that went out unconfirmed is told in every end.
  assert.equal(
    endedText(outcome("finished", "browser", [], [3])),
    "자동화 완료 · 확인 필요 1건",
  );
  assert.equal(
    endedText(outcome("stopped", "program", [], [1, 4])),
    "자동화 중지 · 사용자 요청 · 확인 필요 2건",
  );
});

test("실행 결과는 요약 · 단계 기록 · 읽은 화면을 글로 옮긴다", () => {
  const outcome = {
    key: 1,
    run: { id: "s-auto", name: "아침 실적 조회", kind: "browser" },
    where: "FACTOR 브라우저 · " + start,
    labels: lms.steps.map((s) => s.action),
    seen: false,
    log: [
      { step: null, status: "info", detail: "opened" },
      { step: 0, status: "done", detail: "" },
      { step: 1, status: "done", detail: "" },
      { step: 2, status: "asked", detail: "manual" },
      { step: 2, status: "skipped", detail: "" },
      { step: 3, status: "done", detail: "" },
      { step: 4, status: "asked", detail: "risky" },
      { step: 5, status: "note", detail: "" },
    ],
    result: {
      reason: "stopped",
      started: new Date(2026, 11, 16, 9, 0, 5).getTime(),
      ended: new Date(2026, 11, 16, 9, 2, 40).getTime(),
      sent: 2,
      pages: [
        {
          step: 3,
          title: "작업 실적 · LMS",
          address: start,
          headings: ["라인별 작업 실적"],
          tables: [
            {
              caption: "12월 16일 실적",
              head: ["라인", "계획", "실적"],
              rows: [
                ["A1", "1,200", "1,180"],
                ["A2", "900", "910"],
              ],
              more: 38,
            },
          ],
          text: "조회 기준 2026-12-16 09:00",
          changing: false,
        },
      ],
      unsure: [],
    },
  };
  assert.deepEqual(summary(outcome), [
    ["자동화", "아침 실적 조회"],
    ["실행 위치", "FACTOR 브라우저 · " + start],
    ["시작", "2026-12-16 09:00:05"],
    ["종료", "2026-12-16 09:02:40"],
    ["단계", "자동 실행 3 · 건너뜀 1 · 확인 요청 2"],
    ["데이터 전송 요청", "2건"],
    ["중지 사유", "사용자 요청"],
  ]);
  assert.equal(
    resultText(outcome),
    [
      "실행 결과",
      "자동화  아침 실적 조회",
      "실행 위치  FACTOR 브라우저 · " + start,
      "시작  2026-12-16 09:00:05",
      "종료  2026-12-16 09:02:40",
      "단계  자동 실행 3 · 건너뜀 1 · 확인 요청 2",
      "데이터 전송 요청  2건",
      "중지 사유  사용자 요청",
      "",
      "단계 기록",
      "준비  실행 위치 열림",
      "1. ‘작업 실적’ 메뉴 선택  자동 실행",
      "2. ‘라인별’ 탭 선택  자동 실행",
      "3. ‘기간’ 입력  확인 요청 · 직접 처리",
      "3. ‘기간’ 입력  건너뜀",
      "4. ‘조회’ 버튼 클릭  자동 실행",
      "5. ‘저장’ 버튼 클릭  확인 요청 · 데이터 변경 가능",
      "6. 결과 확인  기록 없음",
      "",
      "읽은 화면 1 · 작업 실적 · LMS",
      start,
      "라인별 작업 실적",
      "",
      "12월 16일 실적",
      "라인\t계획\t실적",
      "A1\t1,200\t1,180",
      "A2\t900\t910",
      "외 38행",
      "",
      "조회 기준 2026-12-16 09:00",
    ].join("\n"),
  );
  const clean = {
    ...outcome,
    result: { ...outcome.result, reason: "finished", sent: 0, pages: [] },
  };
  assert.deepEqual(
    summary(clean).map((row) => row[0]),
    ["자동화", "실행 위치", "시작", "종료", "단계"],
  );
  assert.deepEqual(checks(clean), []);
});

test("누름 결과를 모르는 단계는 결과 맨 앞에 누른 뒤 화면과 함께 둔다", () => {
  const ship = "https://lms.example.com/ship";
  const page = (step, title, over = {}) => ({
    step,
    title,
    address: ship,
    headings: [],
    tables: [],
    text: "",
    changing: false,
    ...over,
  });
  const outcome = {
    key: 2,
    run: { id: "s-auto", name: "출하 처리", kind: "browser" },
    where: "FACTOR 브라우저 · " + ship,
    labels: [
      "‘출하 목록’ 메뉴 선택",
      "‘출고 처리’ 버튼 클릭",
      "‘상세’ 링크 클릭",
    ],
    seen: false,
    log: [
      { step: 0, status: "done", detail: "" },
      { step: 1, status: "unsure", detail: "" },
      { step: 1, status: "asked", detail: "unsure" },
      { step: 2, status: "unsure", detail: "" },
      { step: 2, status: "asked", detail: "unsure" },
    ],
    result: {
      reason: "stopped",
      started: new Date(2026, 11, 16, 9, 0, 5).getTime(),
      ended: new Date(2026, 11, 16, 9, 2, 40).getTime(),
      sent: 1,
      pages: [
        page(1, "출하 처리 · LMS", {
          text: "출고 처리 중 · 잠시 기다려 주세요",
          changing: true,
        }),
      ],
      unsure: [1, 2],
    },
  };
  assert.deepEqual(checks(outcome), [
    { step: 1, page: outcome.result.pages[0] },
    { step: 2, page: undefined },
  ]);
  assert.equal(endedText(outcome), "자동화 중지 · 사용자 요청 · 확인 필요 2건");
  assert.equal(
    resultText(outcome),
    [
      "실행 결과",
      "자동화  출하 처리",
      "실행 위치  FACTOR 브라우저 · " + ship,
      "시작  2026-12-16 09:00:05",
      "종료  2026-12-16 09:02:40",
      "단계  자동 실행 1 · 건너뜀 0 · 확인 요청 2",
      "데이터 전송 요청  1건",
      "중지 사유  사용자 요청",
      "",
      "확인 필요 2건 · 클릭 결과 확인 불가 · 다시 누르지 않음 · 처리 여부 직접 확인",
      "2. ‘출고 처리’ 버튼 클릭  클릭 뒤 화면 · 출하 처리 · LMS",
      "3. ‘상세’ 링크 클릭  클릭 뒤 화면 없음",
      "",
      "단계 기록",
      "1. ‘출하 목록’ 메뉴 선택  자동 실행",
      "2. ‘출고 처리’ 버튼 클릭  확인 필요 · 클릭 결과 확인 불가",
      "2. ‘출고 처리’ 버튼 클릭  확인 요청 · 클릭 결과 확인",
      "3. ‘상세’ 링크 클릭  확인 필요 · 클릭 결과 확인 불가",
      "3. ‘상세’ 링크 클릭  확인 요청 · 클릭 결과 확인",
      "",
      "읽은 화면 1 · 출하 처리 · LMS",
      ship,
      "화면 변경 중에 읽음 · 표 일부 누락 가능 · 사이트에서 직접 확인",
      "",
      "출고 처리 중 · 잠시 기다려 주세요",
    ].join("\n"),
  );
});

test("브라우저 칸은 보고서 창과 같이 물리 픽셀로 잰다", () => {
  const box = { left: 607.5, top: 96.25, width: 672.25, height: 703.75 };
  assert.deepEqual(areaOf(box, 1), {
    left: 608,
    top: 96,
    width: 672,
    height: 704,
  });
  assert.deepEqual(areaOf(box, 1.25), {
    left: 759,
    top: 120,
    width: 840,
    height: 880,
  });
  assert.equal(areaOf({ ...box, width: 79 }, 1), null);
  assert.equal(areaOf({ ...box, height: 59 }, 2), null);
  assert.equal(areaOf(undefined, 1), null);
  assert.equal(areaOf({ ...box, left: -0.4 }, 1).left, 0);
  // A minimised or hidden window sends nothing: the browser is not put out
  // of sight, and a run that ends meanwhile keeps its last page.
  const none = { left: 0, top: 0, width: 0, height: 0 };
  assert.equal(dockOf(none, 1, true), undefined);
  assert.equal(dockOf(undefined, 1, true), undefined);
  assert.equal(dockOf(none, 1, false), null);
  assert.deepEqual(dockOf(box, 1, true), areaOf(box, 1));
  assert.deepEqual(dockOf(box, 1.25, false), areaOf(box, 1.25));
});

test("도킹 요청은 하나씩, 마지막 영역만, 그려진 영역은 다시 보내지 않는다", async (t) => {
  const e = engine();
  const runs = control(t, e);
  runs.start(browserRun());
  await until(() => runs.state.live.state === "running", "실행");
  let release;
  e.hold = new Promise((r) => (release = r));
  const wide = { ...slot, width: 700 },
    narrow = { ...slot, left: 880, width: 520 };
  runs.dock(slot);
  runs.dock(wide);
  runs.dock(narrow);
  await until(() => e.docks.length === 1, "첫 요청");
  await rest();
  assert.deepEqual(e.docks, [slot]);
  e.hold = null;
  release();
  await until(() => e.docks.length === 2, "마지막 영역");
  await until(() => runs.state.live.docked, "그려짐");
  assert.deepEqual(e.docks, [slot, narrow]);
  assert.equal(runs.state.live.page.title, "작업 실적 · LMS");
  // Drawn there already: not sent again. A new place is.
  runs.dock({ ...narrow });
  await rest();
  assert.equal(e.docks.length, 2);
  runs.dock(wide);
  await until(() => e.docks.length === 3, "넓힘");
  runs.dock(null);
  await until(() => e.docks.length === 4 && !runs.state.live.docked, "닫힘");
  runs.dock(null);
  await rest();
  assert.equal(e.docks.length, 4);
  // No browser to draw: the same area is asked for again with the next try.
  runs.stop();
  await until(() => runs.state.live.state === "idle", "중지");
  runs.dock(slot);
  await until(() => e.docks.length === 5, "브라우저 없음");
  await rest();
  assert.equal(runs.state.live.docked, false);
  runs.dock(slot);
  await until(() => e.docks.length === 6, "다시 요청");
  // The pane of 미리 로그인 closes when a run takes the browser.
  assert.equal(runs.preview(start), true);
  runs.start(browserRun("s-next", "다음 실행"));
  assert.equal(runs.state.preview, undefined);
  assert.equal(runs.preview(start), false);
});

const headOf = (over = {}) => ({
  id: "r-1",
  automationId: "s-auto",
  skillId: "s-lms",
  name: "아침 실적 조회",
  kind: "browser",
  scheduled: false,
  started: new Date(2026, 11, 16, 9, 0, 5).getTime(),
  ended: new Date(2026, 11, 16, 9, 2, 40).getTime(),
  reason: "finished",
  counts: { done: 3, skipped: 1, asked: 2, failed: 0, unsure: 0 },
  interrupted: false,
  ...over,
});
const asked = (id, kind, step, answer = "go") => ({
  id,
  kind,
  step,
  text: "",
  choices: kind === "missing" ? ["retry", "skip", "stop"] : ["go", "stop"],
  answer,
  askedAt: id * 1000,
  answeredAt: answer ? id * 1000 + 500 : null,
});
const shown = (step, title, over = {}) => ({
  step,
  title,
  address: start,
  headings: [],
  tables: [],
  text: "",
  changing: false,
  ...over,
});

test("실행 기록 목록과 기록은 계약한 모양만 받는다", () => {
  const list = sessionList({
    sessions: [headOf({ id: "r-2", ended: null, reason: null }), headOf()],
  });
  assert.deepEqual(
    list.sessions.map((s) => [s.id, s.reason]),
    [
      ["r-2", null],
      ["r-1", "finished"],
    ],
  );
  assert.equal(
    sessionList({
      sessions: Array.from({ length: sessionsMost + 1 }, (_, i) =>
        headOf({ id: "r-" + i }),
      ),
    }),
    undefined,
  );
  for (const bad of [
    { id: "" },
    { kind: "web" },
    { reason: "closed-by-user" },
    { ended: undefined },
    { started: "1000" },
    { counts: { done: 1, skipped: 0, asked: 0, failed: 0 } },
    { counts: { done: -1, skipped: 0, asked: 0, failed: 0, unsure: 0 } },
    { interrupted: undefined },
    { scheduled: "no" },
  ])
    assert.equal(
      sessionList({ sessions: [headOf(bad)] }),
      undefined,
      JSON.stringify(bad),
    );
  assert.equal(sessionList({ sessions: "r-1" }), undefined);
  assert.equal(sessionList(undefined), undefined);
  const session = {
    ...headOf(),
    labels: ["‘작업 실적’ 메뉴 선택", "‘라인별’ 탭 선택"],
    log: [{ step: 1, status: "asked", detail: "missing" }],
    questions: [asked(4, "missing", 1, "retry")],
    pages: [shown(1, "작업 실적 · LMS")],
    result: null,
  };
  const read = sessionRead({ session });
  assert.equal(read.session.questions[0].answer, "retry");
  assert.equal(read.session.pages[0].title, "작업 실적 · LMS");
  assert.equal(
    sessionRead({
      session: { ...session, questions: [asked(4, "missing", 1, null)] },
    }).session.questions[0].answeredAt,
    null,
  );
  for (const bad of [
    { labels: undefined },
    { result: undefined },
    { pages: [{ ...shown(1, "작업 실적"), changing: undefined }] },
    { log: [{ step: 1, status: "maybe", detail: "" }] },
    { questions: [{ ...asked(4, "missing", 1), answer: "later" }] },
    { questions: [{ ...asked(4, "missing", 1), answeredAt: undefined }] },
    { questions: [{ ...asked(4, "lost", 1) }] },
  ])
    assert.equal(
      sessionRead({ session: { ...session, ...bad } }),
      undefined,
      JSON.stringify(bad),
    );
});

test("실행 기록은 하나씩 요청하고, 다른 모양의 답은 아무것도 바꾸지 않는다", async () => {
  const calls = [];
  let records = [headOf({ id: "r-2" }), headOf({ id: "r-1" })],
    odd = false,
    release;
  const slow = new Promise((r) => (release = r));
  const full = (id) => ({
    ...records.find((r) => r.id === id),
    labels: [],
    log: [],
    questions: [],
    pages: [],
    result: null,
  });
  const sessions = useSessions(async (request) => {
    calls.push(request.id ? request.kind + " " + request.id : request.kind);
    if (odd) return { sessions: "r-1" };
    if (request.kind === "read") {
      if (request.id === "r-1") await slow;
      return { session: full(request.id) };
    }
    if (request.kind === "remove")
      records = records.filter((r) => r.id !== request.id);
    return { sessions: records };
  });
  assert.equal(await sessions.list(), true);
  assert.deepEqual(
    sessions.state.list.map((s) => s.id),
    ["r-2", "r-1"],
  );
  // The record opened last is the one on show, whatever answered first.
  const first = sessions.read("r-1"),
    second = sessions.read("r-2");
  await rest();
  assert.deepEqual(calls, ["list", "read r-1"]);
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(calls, ["list", "read r-1", "read r-2"]);
  assert.equal(sessions.state.open.id, "r-2");
  // The list takes what a record says about itself.
  records = [headOf({ id: "r-2", reason: "stopped" }), records[1]];
  await sessions.read("r-2");
  assert.equal(sessions.state.list[0].reason, "stopped");
  assert.equal("labels" in sessions.state.list[0], false);
  assert.equal(await sessions.remove("r-2"), true);
  assert.deepEqual(
    sessions.state.list.map((s) => s.id),
    ["r-1"],
  );
  assert.equal(sessions.state.open, undefined);
  odd = true;
  assert.equal(await sessions.list(), false);
  assert.equal(await sessions.read("r-1"), false);
  assert.equal(await sessions.remove("r-1"), false);
  assert.deepEqual(
    sessions.state.list.map((s) => s.id),
    ["r-1"],
  );
  const broken = useSessions(async () => {
    throw "RUN_FORMAT";
  });
  assert.equal(await broken.list(), false);
  assert.deepEqual(broken.state.list, []);
});

test("실행 기록의 상태는 실행 중 · 완료 · 확인 필요 · 중지 · 중단됨", () => {
  const counts = (unsure = 0) => ({
    done: 1,
    skipped: 0,
    asked: 0,
    failed: 0,
    unsure,
  });
  for (const [over, state, text] of [
    [{ ended: null, reason: null }, "running", "실행 중"],
    [{}, "done", "자동화 완료"],
    [{ counts: counts(2) }, "check", "자동화 완료 · 확인 필요 2건"],
    [{ reason: "stopped" }, "stopped", "자동화 중지 · 사용자 요청"],
    [
      { reason: "closed", kind: "program" },
      "stopped",
      "자동화 중지 · 대상 프로그램 닫힘",
    ],
    // A record of the list has no log to name a failure by.
    [{ reason: "failed" }, "stopped", "자동화 중지 · 실행 오류"],
    [
      { reason: "stopped", counts: counts(1) },
      "check",
      "자동화 중지 · 사용자 요청 · 확인 필요 1건",
    ],
    [
      { ended: null, reason: null, interrupted: true },
      "interrupted",
      "중단됨 · 처리 여부 확인",
    ],
    [{ reason: "interrupted" }, "interrupted", "중단됨 · 처리 여부 확인"],
  ]) {
    const head = headOf({ counts: counts(), ...over });
    assert.equal(sessionState(head), state, JSON.stringify(over));
    assert.equal(headText(head), text, JSON.stringify(over));
  }
  assert.deepEqual(Object.values(sessionStates), [
    "실행 중",
    "허용 대기",
    "응답 대기",
    "완료",
    "확인 필요",
    "중지",
    "중단됨",
  ]);
  // The run going on says when it waits for the user.
  assert.equal(liveState({ state: "running" }), "running");
  assert.equal(liveState({ state: "approval" }), "approval");
  assert.equal(liveState({ state: "asking" }), "asking");
  // The list tells runs of one automation apart by when they started.
  const noon = new Date(2026, 11, 16, 12, 0).getTime();
  assert.equal(
    shortWhen(new Date(2026, 11, 16, 9, 5).getTime(), noon),
    "09:05",
  );
  assert.equal(
    shortWhen(new Date(2026, 11, 15, 9, 0).getTime(), noon),
    "12.15",
  );
  assert.equal(shortWhen(new Date(2026, 0, 3, 9, 0).getTime(), noon), "1.3");
  assert.equal(interruptedText, "중단됨 · 처리 여부 확인");
});

test("실행 기록은 대화처럼 단계 · 질문 · 읽은 화면 차례로 놓인다", () => {
  const line = (step, status, detail = "") => ({ step, status, detail });
  const log = [
    line(null, "info", "opened"),
    line(null, "asked", "login"),
    line(0, "done"),
    line(1, "asked", "missing"),
    line(1, "skipped"),
    line(2, "note"),
    line(3, "info", "unread"),
    line(4, "done"),
  ];
  const questions = [asked(1, "login", null), asked(2, "missing", 1, "skip")];
  const pages = [
    shown(2, "작업 실적"),
    shown(4, "마지막 화면"),
    shown(6, "기록 밖"),
  ];
  const told = (entries) =>
    entries.map((e) =>
      e.type === "lines"
        ? "lines " + e.lines.map((l) => l.status).join(",")
        : e.type === "question"
          ? "question " + e.question.id
          : e.type === "page"
            ? "page " + e.page.title
            : "unread " + e.line.step,
    );
  assert.deepEqual(told(timeline(log, questions, pages)), [
    "lines info",
    "question 1",
    "lines done",
    "question 2",
    "lines skipped,note",
    "page 작업 실적",
    "unread 3",
    "lines done",
    "page 마지막 화면",
    "page 기록 밖",
  ]);
  // A log cut at its start: questions are paired from the end, and those
  // older than the log open the record.
  assert.deepEqual(told(timeline(log.slice(3), questions, [])), [
    "question 1",
    "question 2",
    "lines skipped,note",
    "unread 3",
    "lines done",
  ]);
  // The same question twice at one step: each line has its own answer.
  assert.deepEqual(
    timeline(
      [line(1, "asked", "missing"), line(1, "asked", "missing")],
      [asked(5, "missing", 1, "retry"), asked(6, "missing", 1, "skip")],
      [],
    ).map((e) => e.question.answer),
    ["retry", "skip"],
  );
  // An asked line with no question stays a line.
  assert.deepEqual(told(timeline([line(2, "asked", "risky")], [], [])), [
    "lines asked",
  ]);
  // The question on show now, which the journal may not have yet.
  const now = {
    id: 7,
    kind: "risky",
    step: 5,
    role: "button",
    name: "저장",
    count: 0,
    text: "",
    choices: ["go", "stop"],
    tried: false,
  };
  const all = withLive(questions, now);
  assert.deepEqual(all.at(-1), {
    id: 7,
    kind: "risky",
    step: 5,
    text: "",
    choices: ["go", "stop"],
    answer: null,
    askedAt: 0,
    answeredAt: null,
  });
  assert.equal(withLive(all, now), all);
  assert.equal(withLive(questions, null), questions);
  assert.equal(answerText(questions[1]), "건너뛰기 선택");
  assert.equal(answerText({ ...questions[1], answer: null }), "응답 없음");
  assert.equal(
    answerText({ ...asked(9, "start", null), answer: "retry" }),
    "다시 열기 선택",
  );
});

test("앱이 닫혀 끊긴 실행은 중단됨으로 남고, 결과를 모르는 누름을 알린다", () => {
  const where = "FACTOR 브라우저 · " + start;
  const session = {
    ...headOf({
      ended: null,
      reason: null,
      interrupted: true,
      counts: { done: 1, skipped: 0, asked: 0, failed: 0, unsure: 1 },
    }),
    labels: ["‘작업 실적’ 메뉴 선택", "‘출고 처리’ 버튼 클릭"],
    log: [
      { step: 0, status: "done", detail: "" },
      { step: 1, status: "unsure", detail: "" },
      { step: 1, status: "unsure", detail: "" },
    ],
    questions: [],
    pages: [shown(1, "출하 처리 · LMS", { text: "처리 중" })],
    result: null,
  };
  const o = endedOf(session, where);
  assert.deepEqual(o.run, {
    id: "s-auto",
    name: "아침 실적 조회",
    kind: "browser",
  });
  assert.equal(o.result.reason, "interrupted");
  assert.deepEqual(o.result.unsure, [1]);
  assert.equal(reasonText(o), "실행 중단 · 처리 여부 확인 뒤 다시 실행");
  assert.deepEqual(summary(o), [
    ["자동화", "아침 실적 조회"],
    ["실행 위치", where],
    ["시작", "2026-12-16 09:00:05"],
    ["단계", "자동 실행 1 · 건너뜀 0 · 확인 요청 0"],
    ["중지 사유", "실행 중단 · 처리 여부 확인 뒤 다시 실행"],
  ]);
  const text = resultText(o);
  for (const part of [
    "실행 결과\n자동화  아침 실적 조회\n실행 위치  " + where,
    "확인 필요 1건 · 클릭 결과 확인 불가 · 다시 누르지 않음 · 처리 여부 직접 확인",
    "2. ‘출고 처리’ 버튼 클릭  클릭 뒤 화면 · 출하 처리 · LMS",
    "2. ‘출고 처리’ 버튼 클릭  확인 필요 · 클릭 결과 확인 불가",
    "읽은 화면 1 · 출하 처리 · LMS",
  ])
    assert.ok(text.includes(part), part);
  // With its result, the journal's counts and pages tell the run.
  const done = endedOf(
    {
      ...session,
      interrupted: false,
      reason: "finished",
      ended: headOf().ended,
      counts: { done: 5, skipped: 1, asked: 2, failed: 0, unsure: 0 },
      result: {
        reason: "finished",
        started: headOf().started,
        ended: headOf().ended,
        pages: [],
        sent: 2,
        unsure: [],
      },
    },
    where,
  );
  assert.equal(stepsText(done), "자동 실행 5 · 건너뜀 1 · 확인 요청 2");
  assert.deepEqual(done.result.pages, session.pages);
  assert.deepEqual(
    summary(done).map((row) => row[0]),
    ["자동화", "실행 위치", "시작", "종료", "단계", "데이터 전송 요청"],
  );
});

test("실행 결과의 주소는 출처와 경로만 보이고 복사한다", () => {
  // As the native side keeps it (skill_run.rs `place`).
  for (const [address, told] of [
    [
      "https://lms.example.com/work/result?line=A1&key=x#top",
      "https://lms.example.com/work/result",
    ],
    ["https://kim:pw@lms.example.com/a", "https://lms.example.com/a"],
    ["HTTP://LMS.Example.COM", "http://lms.example.com/"],
    ["https://user:pw@10.0.0.7:8443/x;y?z", "https://10.0.0.7:8443/x;y"],
    [
      "https://intra.example.com/결재/목록?id=7",
      "https://intra.example.com/%EA%B2%B0%EC%9E%AC/%EB%AA%A9%EB%A1%9D",
    ],
    ["https://한국.example/a#b", "https://xn--3e0b707e.example/a"],
    ["about:blank", ""],
    ["data:text/html,kim.factory", ""],
    ["chrome-error://chromewebdata/", ""],
    ["file:///C:/a.html", ""],
    ["javascript:alert(1)", ""],
    ["작업 실적", ""],
    ["", ""],
  ])
    assert.equal(addressText(address), told, address);
  // A record kept before the native side cut its addresses is copied cut
  // as well; a screen of a program has no address line.
  const session = {
    ...headOf(),
    labels: ["‘작업 실적’ 메뉴 선택", "‘조회’ 버튼 클릭"],
    log: [
      { step: 0, status: "done", detail: "" },
      { step: 1, status: "done", detail: "" },
    ],
    questions: [],
    pages: [
      shown(0, "작업 실적 · LMS", {
        address: start + "?line=A1&from=2026-12-16#grid",
        text: "12건",
      }),
      shown(1, "재고", { address: "", text: "3건" }),
    ],
    result: {
      reason: "finished",
      started: headOf().started,
      ended: headOf().ended,
      pages: [],
      sent: 0,
      unsure: [1],
    },
  };
  const text = resultText(endedOf(session, "FACTOR 브라우저 · " + start));
  assert.ok(text.includes("읽은 화면 1 · 작업 실적 · LMS\n" + start + "\n"));
  assert.ok(text.includes("읽은 화면 2 · 재고\n\n3건"), text);
  for (const part of ["?", "#", "line=A1", "from="])
    assert.ok(!text.includes(part), part);
});

// One storage shared by every window of a login, as the native store is.
function storage(data) {
  let saved = { revision: "1", data: structuredClone(data) };
  return {
    saved: () => structuredClone(saved.data),
    io: async (generation, update) => {
      if (update) {
        if (update.revision !== saved.revision) throw "SKILLS_CONFLICT";
        saved = {
          revision: String(Number(saved.revision) + 1),
          data: structuredClone(update.data),
        };
      }
      return structuredClone(saved);
    },
  };
}
function studioOn(t, disk, e) {
  const studio = store.useSkills(
    7,
    vue.ref(new Date()),
    () => {},
    disk.io,
    (generation, request) => {
      assert.equal(generation, 7);
      return e.io(request);
    },
  );
  t.after(unmount);
  return { studio, begin: mount };
}

test("두 창이 같은 회차를 보아도 한 창만 실행한다", async (t) => {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const lastWeek = new Date(yesterday);
  lastWeek.setDate(yesterday.getDate() - 7);
  const disk = storage(
    shelf(
      daily({ time: "00:00", start: "2026-01-01" }),
      // Its weekday was yesterday: missed, and not run today.
      daily({
        id: "s-weekly",
        name: "주간 점검",
        repeat: "weekly",
        time: "00:00",
        start: dayOf(lastWeek),
      }),
      daily({ id: "s-hand", name: "수동 실행", repeat: "manual" }),
    ),
  );
  const e = engine();
  const a = studioOn(t, disk, e);
  const b = studioOn(t, disk, e);
  // Both windows read the library before either one marks the occurrence.
  a.begin();
  b.begin();
  await until(
    () =>
      (a.studio.state.error || b.studio.state.error) &&
      !a.studio.state.busy &&
      !b.studio.state.busy,
    "한 창의 저장 실패",
  );
  await until(() => e.started.length === 1, "한 번 시작");
  const [won, lost] = a.studio.state.error
    ? [b.studio, a.studio]
    : [a.studio, b.studio];
  assert.match(lost.state.error, /다른 창/u);
  assert.equal(lost.state.passed, 0);
  assert.equal(won.state.passed, 1);
  assert.equal(passedText(won.state.passed), "지난 자동화 일정 1건 미실행");
  assert.deepEqual(e.started[0], {
    ...runOf(daily(), lms, true),
    scheduled: true,
  });
  assert.deepEqual(
    disk.saved().automations.map((x) => x.lastDay),
    [dayOf(now), dayOf(yesterday), ""],
  );
  // The window that lost reads again and finds the occurrence taken.
  await lost.read();
  await rest();
  assert.equal(lost.state.error, "");
  assert.equal(e.started.length, 1);
  assert.equal(lost.runs.pending("s-auto"), false);
  assert.equal(won.runs.pending("s-auto"), true);

  // By hand: the same run is not started twice, another one waits its turn.
  const [auto, , hand] = won.db.automations;
  assert.equal(won.launch(auto), false);
  assert.equal(won.launch(hand), true);
  assert.equal(won.launch(hand), false);
  assert.equal(e.started.length, 1);
  // A queued run is taken out with its automation, a running one is kept.
  assert.equal(await won.remove("automations", "s-auto"), false);
  assert.equal(won.state.alert, "실행 중인 자동화 · 중지 뒤 삭제");
  assert.equal(await won.remove("automations", "s-hand"), true);
  assert.equal(won.runs.pending("s-hand"), false);
  assert.equal(won.db.automations.length, 2);
  e.end("finished");
  await until(() => won.runs.state.results.length === 1, "결과");
  await rest();
  assert.equal(e.started.length, 1);
});

test("자동화가 쓰는 스킬은 고치거나 지울 수 없고, 초안에는 절차만 남는다", async (t) => {
  const disk = storage(shelf(daily({ repeat: "manual" })));
  const e = engine();
  const { studio, begin } = studioOn(t, disk, e);
  begin();
  await until(() => studio.state.loaded && !studio.state.loading, "읽기");
  assert.equal(await studio.remove("skills", "s-lms"), false);
  assert.equal(studio.state.alert, "이 스킬을 쓰는 자동화 먼저 삭제");
  studio.edit(lms, lms.id);
  studio.state.reviewed = true;
  assert.equal(
    await studio.register({ ...lms, purpose: "바꾼 목적입니다." }),
    false,
  );
  assert.equal(
    studio.state.alert,
    "자동화에서 사용 중 · 자동화 삭제 뒤 수정하거나 새 스킬로 복제",
  );
  studio.finishEdit();

  // A draft keeps the procedure, not where it was recorded or what was pressed.
  studio.run(lms, { arg0: "12월 16일 실적" });
  await studio.saveDraft(lms, { arg0: "12월 16일 실적" });
  const [draft] = disk.saved().drafts;
  assert.equal("target" in draft.skill, false);
  assert.ok(draft.skill.steps.every((step) => !("event" in step)));
  assert.equal(draft.skill.steps.length, lms.steps.length);

  // Twenty at most, and a library without automations has no such key.
  const full = {
    ...studio.db,
    automations: Array.from({ length: 21 }, (_, i) =>
      daily({ id: "s-a" + i, time: two(i) + ":00" }),
    ),
  };
  assert.equal(await studio.save(full), false);
  assert.match(studio.state.alert, /자동화/u);
  assert.equal(await studio.remove("automations", "s-none"), false);
  assert.equal(await studio.remove("automations", "s-auto"), true);
  assert.equal("automations" in disk.saved(), false);
  assert.equal(await studio.remove("skills", "s-lms"), true);
  // Nothing but the state asked for once at the start.
  assert.deepEqual(e.calls, ["poll"]);
});

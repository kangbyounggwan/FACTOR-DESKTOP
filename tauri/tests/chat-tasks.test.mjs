import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const compiled = buildSync({
  stdin: {
    contents:
      'export * from "./src/task-graph"; export * from "./src/task-language"; export * from "./src/chat-tasks"; export * from "./src/today"; export * from "./src/turn-graph"',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
let init, finish;
const vue = {
  ...require("vue"),
  onMounted(fn) {
    init = fn;
  },
  onBeforeUnmount(fn) {
    finish = fn;
  },
};
const module = { exports: {} };
const at = new Date(2026, 11, 16, 8, 30);
const Clock = class extends Date {
  constructor(...args) {
    super(...(args.length ? args : [at.getTime()]));
  }
};
Function(
  "module",
  "exports",
  "require",
  "Date",
  "window",
  "document",
  "setInterval",
  "clearInterval",
  compiled,
)(
  module,
  module.exports,
  (id) => (id === "vue" ? vue : require(id)),
  Clock,
  new EventTarget(),
  new EventTarget(),
  () => 1,
  () => {},
);
const {
  understandTask: read,
  answerSuggestion,
  taskGraph,
  useToday,
  chatTasks,
  planTurn,
} = module.exports;
const add = (title, date = "2026-12-16", time = "", daily = false) => ({
  kind: "add",
  task: { title, date, time, daily },
});
const review = (...args) => ({ ...add(...args), kind: "suggest" });
const next = "2026-12-17";

test("explicit Korean tasks, local calendar, relative offsets, daily roll-over and time styles", () => {
  for (const [q, want] of [
    ["오늘 할 일에 월간 정산을 추가해줘", add("월간 정산")],
    ["오늘할일에 출하 실적 확인 추가", add("출하 실적 확인")],
    [
      "일정에 추가해줘: 내일 9시 리포트 준비",
      add("리포트 준비", next, "09:00"),
    ],
    [
      "내일 오전 9시에 보고서 확인 추가해 줘",
      add("보고서 확인", next, "09:00"),
    ],
    [
      "오늘 할 일에 내일 14:30 고객 방문 추가해줘",
      add("고객 방문", next, "14:30"),
    ],
    [
      "내일 오후 2시 반에 출하 검토를 일정에 넣어 줘",
      add("출하 검토", next, "14:30"),
    ],
    [
      "모레 오후 두 시 반에 검토 일정 등록해 주세요",
      add("검토", "2026-12-18", "14:30"),
    ],
    [
      "오늘 오전 10시 생산 보고서 확인 리마인드해줘",
      add("생산 보고서 확인", "2026-12-16", "10:00"),
    ],
    [
      "다음 주 월요일 10시에 설비 점검 알려줘",
      add("설비 점검", "2026-12-21", "10:00"),
    ],
    [
      "매일 아침 일곱 시에 품질 점검을 알려줘",
      add("품질 점검", next, "07:00", true),
    ],
    [
      "매일 오후 12시 출하 확인 알림 설정해줘",
      add("출하 확인", "2026-12-16", "12:00", true),
    ],
    ["30분 후에 전화 알려줘", add("전화", "2026-12-16", "09:00")],
    [
      "12월 31일 오후 11시 30분 업무 인계 일정 등록",
      add("업무 인계", "2026-12-31", "23:30"),
    ],
    [
      "1월 2일 정오에 발주 확인을 일정에 추가",
      add("발주 확인", "2027-01-02", "12:00"),
    ],
    ["내일 오전 10시 회의가 있어", review("회의", next, "10:00")],
    ["내일은 보고서를 제출해야 해", review("보고서를 제출", next)],
    ["오늘할일에 보고서 작성", review("보고서 작성")],
    [
      "일정에 추가해줘 내일 오전 9시 보고서 확인",
      add("보고서 확인", next, "09:00"),
    ],
    [
      "오른쪽에 내일 오후 3시 고객 미팅 추가해줘",
      add("고객 미팅", next, "15:00"),
    ],
    ["두 시간 뒤 보고서 제출 알림", add("보고서 제출", "2026-12-16", "10:30")],
    ["한 시간 뒤에 회의 알림", add("회의", "2026-12-16", "09:30")],
    [
      "매일 9시마다 업무 정리 알림",
      add("업무 정리", "2026-12-16", "09:00", true),
    ],
    ["날마다 오전 9시 회의 알림", add("회의", "2026-12-16", "09:00", true)],
    [
      "내일 오전 9시 회의 참석 잊지 말고 알려 줘",
      add("회의 참석", next, "09:00"),
    ],
    ["내일오전9시에보고서 확인 일정 추가", add("보고서 확인", next, "09:00")],
    [
      "내일 오전 9시 에너지 보고서 작성 일정 추가",
      add("에너지 보고서 작성", next, "09:00"),
    ],
    ["내일 오전 11시에 로봇 점검 일정 추가", add("로봇 점검", next, "11:00")],
    [
      "다음주 화요일 오전 9시 생산 계획 논의하기로 했어",
      review("생산 계획 논의", "2026-12-22", "09:00"),
    ],
    ["내일 인천마을을 일정에 추가", add("인천마을", next)],
  ])
    assert.deepEqual(read(q, at), want, q);
  assert.deepEqual(
    read("내일 오전 12시 교대 일정 추가", new Date(2026, 11, 31, 10)),
    add("교대", "2027-01-01", "00:00"),
  );
  assert.deepEqual(
    read("오늘할일에 추가", at, "생산 실적 확인"),
    add("생산 실적 확인"),
  );
  const task = add("설비 점검", next, "09:00");
  assert.deepEqual(read("이거 일정에 추가해 줘", at, task.task), task);
});

test("queries, examples, negatives and sensitive material do not authorize a mutation", () => {
  for (const q of [
    "오늘 목표량 알려줘",
    "오전 10시 출하량 알려줘",
    "오늘 할 일을 보여줘",
    "오늘 불량라인 정리",
    "어제 가동률 표에 내일 예상치를 추가해줘",
    "오픈이슈 오늘 3시에 있던 항목 알려줘",
    "주간보고서 생성",
    "내일 오후 3시 회의가 있어?",
    "내일 9시 일정을 추가하면 어떻게 돼?",
    "내일 오전 9시 일정 등록하지 마",
    "오늘할일에 추가 혹은 nlp가 일정에 추가해야할때 라고판단되면 오른쪽에 추가하게끔 가능한가?",
    "오늘 할 일에 추가하지 말고 표를 만들어줘",
    "매일 오전 9시 알림 취소해줘",
    "오늘 할 일에 비밀번호:abc 추가해",
    "오늘 할 일에 https://example.invalid 추가해",
    "오늘 할 일에 \u202Eabc 추가해",
  ])
    assert.notEqual(read(q, at).kind, "add", q);
  for (const q of [
    "오늘 10시 날씨 알려줘",
    "오늘 10시 생산 실적 확인해서 알려줘",
    "내일 오전 10시 불량률이 얼마인지 알려줘",
    "내일 9시 열 추가해줘",
    "오늘 목표량 알려줘",
    "오전 10시 출하량 알려줘",
    "내일 할 일 목록 보여줘",
    "오늘 9시 실적 알려줘",
    "출장은 현장 방문과 정기 교육 중 하나야. 일정부터 잡아 줘",
    "두 업체 중에서 어느 곳을 방문할지 일정에 추가해 줘",
    "내일 온라인 또는 대면 회의 일정 추가",
    "일정이 확정되면 오늘 할 일에 추가해 줘",
    "예를 들어 내일 오전 10시 회의 일정 추가해 줘",
    "연습용으로 내일 오전 10시 회의 일정에 추가해 줘",
  ])
    assert.equal(read(q, at).kind, "pass", q);
});
test("report percentages never become calendar dates or erase a real task date", () => {
  for (const q of [
    "P92C 코일 사용률 70.5% 미만 보여줘. 기간도 적어줘.",
    "수율 11.25 % 미만만 적어 주세요",
    "목표 10.2퍼센트 기준을 적어줘",
    "오차 5.4％ 이내인 곳만 적어줘",
  ])
    assert.equal(read(q, at).kind, "pass", q);
  assert.deepEqual(
    read("12.23 오전 9시 가동률 70.5% 확인 일정 추가", at),
    add("가동률 70.5% 확인", "2026-12-23", "09:00"),
  );
});
test("ambiguity and invalid calendar dates ask for a correction without guessing", () => {
  for (const q of [
    "오늘할일에 추가",
    "매일 출하 확인 할 일에 등록",
    "매주 월요일 9시 회의 일정 추가",
    "내일 25:00 회의 일정 등록",
    "내일 오전 13시 점검 등록해줘",
    "2026-02-29 출하 확인 일정 등록",
    "어제부터 매일 오전 7시 점검 일정 추가",
    "내일과 모레 09:00 회의 일정 추가",
    "내일 오전 9시 오후 4시 일정에 점검 추가",
  ])
    assert.equal(read(q, at).kind, "clarify", q);
});
test("elapsed one-offs use the original local date and time without backdating a reminder", () => {
  const now = new Date(2026, 11, 16, 18, 58, 30);
  const recorded = (title, date, time, kind = "add") => ({
    kind,
    task: { title, date, time, daily: false, record: true },
  });
  for (const [line, expected] of [
    [
      "오늘 오전 10시에 생산팀회의했었어 추가해줘",
      recorded("생산팀회의", "2026-12-16", "10:00"),
    ],
    [
      "오늘 오전 10시 생산팀 회의 일정 등록",
      recorded("생산팀 회의", "2026-12-16", "10:00"),
    ],
    [
      "오늘 9시 서한 2공장 회의일정등록해",
      recorded("서한 2공장 회의", "2026-12-16", "09:00", "suggest"),
    ],
    [
      "오늘 저녁 9시 서한 2공장 회의일정등록해",
      add("서한 2공장 회의", "2026-12-16", "21:00"),
    ],
    ["오늘 18:58 고객 통화 일정 추가", add("고객 통화", "2026-12-16", "18:58")],
    [
      "어제 오전 9시에 회의가 있었어 추가해줘",
      recorded("회의", "2026-12-15", "09:00"),
    ],
    ["그저께 현장 점검 일정 등록", recorded("현장 점검", "2026-12-14", "")],
    [
      "지난주 월요일 14:00 현장 점검 일정 등록",
      recorded("현장 점검", "2026-12-07", "14:00"),
    ],
    [
      "12월 15일 오후 3시에 공장 미팅 했었어 추가해줘",
      recorded("공장 미팅", "2026-12-15", "15:00"),
    ],
    [
      "오늘 오전 10시 자료 확인 알려줘",
      recorded("자료 확인", "2026-12-16", "10:00", "suggest"),
    ],
    [
      "매일 아침 9시에 LMS 불량 이상 상황 확인 일정 추가해",
      add("LMS 불량 이상 상황 확인", next, "09:00", true),
    ],
  ])
    assert.deepEqual(read(line, now), expected, line);
  assert.equal(
    answerSuggestion("오늘 오전 10시 회의 일정 추가", now),
    undefined,
  );
  assert.notEqual(read("어제 오전 10시 생산 실적 알려줘", now).kind, "add");
  assert.notEqual(read("오늘 오전 10시 회의 추가하지 마", now).kind, "add");
  assert.notEqual(read("내일 오전 10시 회의했었어 추가해줘", now).kind, "add");
  assert.equal(
    read("어제 9시 점검 일정 추가", new Date(2027, 0, 1, 8)).task.date,
    "2026-12-31",
  );
});
test("elapsed task completion is atomic through LangGraph and gated on explicit local intent", async () => {
  const today = useToday();
  init();
  const shown = [];
  const bridge = chatTasks(today, (id) => shown.push(id));
  const ask = (question) =>
    bridge
      .plan({ created: at.getTime(), question }, undefined)
      ?.execute(() => true);
  const result = await ask("오늘 오전 7시 생산팀 회의했었어 추가해줘");
  assert.equal(result.action.status, "added");
  assert.equal(result.action.task.record, true);
  assert.equal(today.pending.value.length, 0);
  assert.equal(today.alerts.value.length, 0);
  assert.equal(today.completed.value[0].time, "07:00");
  assert.equal(today.completed.value[0].completedOn, "2026-12-16");
  assert.deepEqual(shown, [result.action.id]);
  assert.equal(
    (await ask("오늘 오전 7시 생산팀 회의 일정 추가")).action.status,
    "duplicate",
  );
  const review = await ask("오늘 6시 점검 일정 추가");
  assert.equal(review.action.status, "proposed");
  assert.equal(today.items.value.length, 1);
  assert.equal(bridge.suggestion("", review.action.task), undefined);
  assert.equal(
    (await bridge.confirm(review.action.task, () => true)).action.status,
    "added",
  );
  assert.equal(today.completed.value.length, 2);
  for (const spec of [
    { ...review.action.task, daily: true },
    { ...review.action.task, date: next },
    { ...review.action.task, record: undefined },
  ])
    assert.equal((await bridge.confirm(spec, () => true)).action, undefined);
  assert.equal(today.items.value.length, 2);
  finish();
});
test("answer text only produces an inert candidate, excludes tables and code", () => {
  assert.deepEqual(
    answerSuggestion(
      "조회가 완료됐습니다.\n내일 오전 10시 보고서를 제출해야 해요.",
      at,
    ),
    add("보고서를 제출", next, "10:00").task,
  );
  assert.equal(answerSuggestion("| 내일 10시 점검 등록 |", at), undefined);
  assert.equal(
    read("내일 오전 9시 출하 검토 일정 추가", at, undefined, true).kind,
    "suggest",
  );
  assert.equal(
    answerSuggestion("2026-11-25 검사 항목별 결과입니다.", at),
    undefined,
  );
});

test("arbitration resolves date filters and task candidates before allowing a single write", async () => {
  const today = useToday();
  init();
  const shown = [];
  const bridge = chatTasks(today, (id) => shown.push(id));
  for (const [question, expected] of [
    ["오늘 P92C 생산 실적을 보여줘. 기간도 적어줘.", "review"],
    ["12월 15일 P91B 가동률 조회해줘. 조회 시각도 적어줘.", "review"],
    ["내일 생산 실적 확인 추가해줘", "clarify"],
    ["오늘 P91A 생산량 조회해서 내 일정에 추가해줘", "clarify"],
    ["매일 아침 9시에 LMS 불량 이상 상황 확인 일정 추가해", "task"],
  ]) {
    const proposal = bridge.plan({ created: at.getTime(), question });
    assert.ok(proposal, question);
    const { route } = await planTurn({
      target: "factor",
      origin: "user",
      data: true,
      gateway: "none",
      task: proposal.personal ? "personal" : "candidate",
      read: proposal.read,
      skill: false,
      builtin: false,
      opening: true,
      detail: false,
    });
    assert.equal(route, expected, question);
    assert.equal(today.items.value.length, 0);
    assert.equal(shown.length, 0);
    if (route === "task") {
      const result = await proposal.execute(() => true);
      assert.equal(result.action.status, "added");
      assert.equal(result.action.task.title, "LMS 불량 이상 상황 확인");
    }
  }
  assert.equal(today.items.value.length, 1);
  assert.equal(shown.length, 1);
  finish();
});

test("real LangGraph invokes the scoped tool once, replays deduplicate and rejected scopes never write", async () => {
  const today = useToday();
  init();
  let active = true;
  const graph = taskGraph(
    today,
    () => active,
    () => at,
  );
  const execute = async (intent) => (await graph.invoke({ intent })).result;
  const task = add("팀 회의", next, "10:30");
  const p = await execute({ ...task, kind: "suggest" });
  assert.equal(p.action.status, "proposed");
  assert.equal(today.items.value.length, 0);
  const bad = await execute({
    kind: "add",
    task: { ...task.task, privateKey: "bad" },
  });
  assert.equal(bad.action, undefined);
  assert.equal(today.items.value.length, 0);
  const added = await execute(task);
  assert.equal(added.action.status, "added");
  const repeat = await execute(task);
  assert.equal(repeat.action.status, "duplicate");
  assert.equal(repeat.action.id, added.action.id);
  active = false;
  await assert.rejects(execute(add("새로운 회의")), /만료/);
  assert.deepEqual(
    today.items.value.map((x) => x.title),
    ["팀 회의"],
  );
  finish();
});
test("local schedule questions reveal the right panel, do not expose titles, and never write", async () => {
  const today = useToday();
  init();
  let reveals = 0;
  const bridge = chatTasks(
    today,
    () => assert.fail("no edit"),
    () => reveals++,
  );
  const read = (question, ok = true) =>
    bridge
      .plan({ created: at.getTime(), question }, undefined)
      ?.execute(() => ok);
  assert.match((await read("오늘 할 일 목록 보여줘")).message, /비어/);
  today.add("내 비공개 일정", "09:30", true);
  today.add("다른 비공개 일정", "11:30", false, next);
  today.add("어제 기록", "", false, "2026-12-15", true);
  today.toggle(today.items.value.find((x) => x.daily).id);
  const before = JSON.stringify(today.items.value);
  for (const q of [
    "오늘 할 일을 보여줘",
    "오늘 내 일정은 몇 건이야?",
    "내 일정 좀 알려 주세요",
  ]) {
    const r = await read(q);
    assert.ok(r.ran && r.listed && !r.action, q);
    assert.match(r.message, /완료 2건, 남은 일 0건/);
    assert.doesNotMatch(r.message, /비공개|어제 기록/);
  }
  for (const q of ["내일은 무슨 일정이 있어?", "내일 할 일 목록 보여줘"]) {
    const r = await read(q);
    assert.match(r.message, /내일 일정은 2건/);
    assert.match(r.message, /1건은 매일/);
  }
  assert.equal(reveals, 6);
  await assert.rejects(read("오늘 일정 확인", false));
  assert.equal(reveals, 6);
  for (const q of [
    "예를 들어 오늘 일정을 보여줘",
    "내일 공장 생산 일정을 보여줘",
    "할 일 목록 만드는 방법은?",
    "오늘 할 일을 보여주지 마",
  ]) {
    assert.equal(read(q), undefined, q);
  }
  assert.equal(JSON.stringify(today.items.value), before);
  today.storageIssue.value = "저장 불가";
  assert.match((await read("오늘 일정 확인")).message, /저장 상태/);
  finish();
});
test("suggest, confirm, cancel during execution and panel focus use the actual chat binding", async () => {
  const today = useToday();
  init();
  const shown = [];
  const bridge = chatTasks(today, (id) => shown.push(id));
  const request = (question) =>
    bridge
      .plan({ created: at.getTime(), question }, undefined)
      ?.execute(() => true);
  assert.equal(request("오늘 생산량 알려줘"), undefined);
  const suggestion = await request("내일 아침 9시 품질 회의가 있어");
  assert.equal(suggestion.action.status, "proposed");
  assert.equal(shown.length, 0);
  const answer = await bridge.confirm(suggestion.action.task, () => true);
  assert.equal(answer.action.id, today.items.value[0].id);
  assert.deepEqual(shown, [answer.action.id]);
  const repeat = await request("내일 오전 9시 품질 회의 일정 추가");
  assert.equal(repeat.action.status, "duplicate");
  assert.equal(today.items.value.length, 1);
  let live = true;
  const waiting = bridge.confirm(
    add("야간 회의", next, "22:00").task,
    () => live,
  );
  live = false;
  await assert.rejects(waiting);
  assert.equal(today.items.value.length, 1);
  finish();
});

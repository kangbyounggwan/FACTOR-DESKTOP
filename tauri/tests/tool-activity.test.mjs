import test from "node:test";
import assert from "node:assert/strict";
import {
  projectTrace,
  traceStep,
  tracePacket,
  traceFromPacket,
  addTrace,
  startLocal,
  closeCalls,
  summarize,
} from "../src/tool-activity.mjs";

function signal(id, kind = "tool", status = "running", extra = {}) {
  return {
    stage: "tool_activity",
    call_id: String(id),
    kind,
    status,
    ...extra,
  };
}
test("current call counts match the five categories without counting Skill twice or replaying IDs", () => {
  let direct, workspace;
  const ids = new Map();
  function add(p) {
    direct = addTrace(direct, projectTrace(p), 100);
    const item = traceFromPacket(tracePacket(p, ids));
    workspace = addTrace(workspace, item, 100);
    assert.deepEqual(workspace, direct);
  }
  let i = 0;
  for (const [category, n] of [
    ["integration", 7],
    ["command", 1],
    ["read", 6],
    ["write", 1],
  ])
    for (let j = 0; j < n; j++) add(signal(++i, category));
  const skill = signal(++i, "tool", "running", {
    name: "Skill",
    arguments: { skill: "claw-hwp:hwp", api_key: "secret" },
  });
  add(skill);
  add(skill);
  assert.equal(i, 16);
  assert.equal(
    summarize(workspace),
    "연동 7개 사용 중, 명령 1개 실행 중, 파일 6개 읽는 중, 파일 1개 수정 중 및 도구 1개 사용 중",
  );
  assert.equal(workspace.items.at(-1).detail, '{"skill":"claw-hwp:hwp"}');
  assert.ok(!JSON.stringify(workspace).includes("secret"));
  add(signal(1, "integration", "completed"));
  add(signal(1, "integration", "failed"));
  add(signal(1, "integration", "running"));
  assert.equal(workspace.items[0].state, "completed");
  assert.match(summarize(workspace), /^연동 6개 사용 중/);
  for (let j = 2; j <= 16; j++)
    add(
      signal(
        j,
        "tool",
        j === 2 ? "cancelled" : j === 3 ? "failed" : "completed",
      ),
    );
  assert.equal(
    summarize(workspace),
    "도구 호출 · 완료 14건 · 실패 1건 · 취소 1건",
  );
});
test("unsourced names, prose, sensitive fields and raw arguments cannot get into activity detail", () => {
  for (const payload of [
    null,
    {},
    { stage: "heartbeat", step: "표 만들기" },
    { stage: "nlu", name: "Read" },
    signal("bad id"),
    signal(1, "action"),
    signal(1, "tool", "hijack"),
    { stage: "tool_activity", name: "Skill" },
  ]) {
    assert.equal(projectTrace(payload), undefined);
  }
  for (const kind of ["read", "command", "write", "integration", "tool"]) {
    const p = signal("private-id", kind, "running", {
      step: "private-step",
      label: "private-label",
      name: "sk-ant-private-key",
      arguments: {
        file: "D:/private/file",
        token: "private",
        command: "private",
      },
      env: "private",
    });
    const packet = tracePacket(p, new Map());
    assert.doesNotMatch(packet, /private/);
    assert.equal(traceStep(p), "");
  }
  for (const skill of [
    "../private",
    "a:sk-ant-private",
    {},
    null,
    "hidden\u202ename",
    "x:y:z",
    "a".repeat(300),
  ])
    assert.equal(
      projectTrace(
        signal(1, "tool", "running", { name: "Skill", arguments: { skill } }),
      ).skill,
      undefined,
    );
  for (const raw of [
    null,
    "",
    "1",
    "{}",
    "[]",
    "bad-json",
    JSON.stringify({ kind: "tool", state: "running", id: "new-login" }),
    " ".repeat(516),
  ])
    assert.equal(traceFromPacket(raw), undefined);
});
test("the legacy Seohan trace without call IDs is a notification, never a claimed running or successful call", () => {
  const p = { stage: "executor", step: "SPC 자료 조회: private-table" };
  const info = projectTrace(p);
  assert.equal(traceStep(p), "자료 조회");
  assert.deepEqual(info, { state: "observed", kind: "tool", name: "run_sql" });
  let log = addTrace(undefined, info);
  log = addTrace(log, projectTrace({ stage: "executor", step: "표 만들기" }));
  assert.equal(log.items[1].name, "make_table");
  log = addTrace(
    log,
    projectTrace({
      stage: "tool_call",
      tool: "query_metric",
      label: "private",
    }),
  );
  assert.ok(!JSON.stringify(log).includes("private"));
  assert.equal(log.items.length, 3);
  assert.deepEqual(closeCalls(log, "done"), log);
  assert.doesNotMatch(summarize(log), /사용 중|완료|실행 중/);
  assert.equal(
    projectTrace({ stage: "executor", step: "unrecognised" }),
    undefined,
  );
});
test("bounded calls still accept terminal events, drop unconfirmed work and preserve distinct local outcomes", () => {
  const ids = new Map();
  let log;
  const append = (p) =>
    (log = addTrace(log, traceFromPacket(tracePacket(p, ids)), 10));
  for (let i = 0; i < 73; i++) append(signal(i, "integration"));
  assert.equal(ids.size, 64);
  assert.equal(log.items.length, 64);
  assert.ok(log.limited);
  append(signal(0, "integration", "completed"));
  assert.equal(log.items[0].state, "completed");
  let closed = closeCalls(log, "done");
  assert.equal(closed.items[1].state, "uncertain");
  assert.ok(!summarize(closed).includes("사용 중"));
  assert.match(summarize(closed), /일부만/);
  const request = startLocal(
    undefined,
    "builtin",
    "production_rate",
    { target: 1000, actual: 783, password: "private" },
    120,
  );
  assert.equal(request.items[0].detail, '{"target":1000,"actual":783}');
  assert.equal(closeCalls(request, "done", 313).items[0].elapsed, 193);
  assert.equal(closeCalls(request, "uncertain").items[0].state, "uncertain");
  assert.equal(closeCalls(request, "failed").items[0].state, "failed");
  assert.equal(closeCalls(request, "cancelled").items[0].state, "cancelled");
  const proposal = closeCalls(
    startLocal(undefined, "factor", "propose_today_task"),
    "done",
  );
  const addition = closeCalls(
    startLocal(proposal, "builtin", "add_today_task"),
    "done",
  );
  assert.deepEqual(
    addition.items.map((i) => [i.name, i.state]),
    [
      ["propose_today_task", "completed"],
      ["add_today_task", "completed"],
    ],
  );
  assert.equal(startLocal(addition, "builtin", "add_today_task"), addition);
  assert.equal(startLocal(addition, "factor", "propose_today_task"), addition);
  assert.equal(
    startLocal(undefined, "field", "seohan_workday", { count: 3 }).items[0]
      .detail,
    "조회 조건 3건",
  );
  assert.equal(
    startLocal(undefined, "claude", "Claude", { prompt: "private" }).items[0]
      .detail,
    undefined,
  );
});

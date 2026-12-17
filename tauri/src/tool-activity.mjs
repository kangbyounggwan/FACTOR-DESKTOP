// Shared by the two chat renderers. This is a display projection only.
// Never extract calls from assistant text, user questions, tool results or a
// desktop_tool_call proposal. No paths, commands, tokens or generic argument bags.
const MAX_CALLS = 64;
const categories = ["integration", "command", "read", "write", "tool"];
const states = new Set(["running", "completed", "failed", "cancelled"]);
const origins = {
  builtin: "이 PC",
  factor: "FACTOR 일반 대화",
  field: "서한 현장 MCP",
  mcp: "승인된 MCP",
  claude: "Claude 직접 요청",
  report: "리포트 서버",
};
const names = {
  production_rate: "생산 달성률 계산",
  add_today_task: "오늘 할 일 추가",
  propose_today_task: "일정 제안",
  list_today_tasks: "할 일 목록 확인",
  draft_purchase_order: "발주서 초안 작성",
  find_work_skill: "업무 스킬 검색",
  ask_user_question: "확인 질문",
  propose_work_rule: "업무 기준 제안",
  seohan_workday: "작업일별 조회",
  seohan_live_check: "LMS·SPC 검산",
  seohan_lms_target: "LMS 생산 목표량",
  seohan_spc_selfcheck: "SPC 자주검사",
  ask_factory: "기업 데이터 조회",
  seohan_catalog: "서한 지표 목록",
  seohan_query: "서한 지표 조회",
  seohan_detail: "서한 계산 근거",
  query_metric: "지표 조회",
  metric_catalog: "지표 목록",
  list_metrics: "지표 목록",
  query_anomaly: "이상 조회",
  lookup_term: "용어 사전 확인",
  find_tables: "표 찾기",
  describe_table: "표 구조 확인",
  read_routine: "화면 루틴 읽기",
  run_sql: "자료 조회",
  eis_grid: "ERP 포털 조회",
  eis_describe: "ERP 화면 확인",
  make_chart: "차트 그리기",
  make_table: "표 만들기",
  holidays: "공휴일 · 영업일 계산",
  match_name: "이름 매칭",
  summarize: "조회 결과 집계 · 요약",
  make_report: "보고서 만들기",
  update_glossary: "용어 사전에 적기",
};
const generic = {
  integration: "연동",
  command: "명령 실행",
  read: "파일 읽기",
  write: "파일 수정",
  tool: "도구",
};
const identifier = (v) =>
  typeof v === "string" &&
  /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(v) &&
  !/(?:password|authorization|secret|token|api[-_]?key|^sk-|^gh[pousr]_|^eyJ)/i.test(
    v,
  );
const callId = (v) => typeof v === "string" && /^[\w.-]{1,96}$/.test(v);
function skillId(x) {
  return typeof x === "string" &&
    x.split(":").length <= 2 &&
    x.split(":").every(identifier)
    ? x
    : undefined;
}
// The Seohan v2 service sends narrate(name, args) once per requested tool.
// Resolve the fixed part of that label only. It carries no start or end proof.
function graphTool(label) {
  if (typeof label !== "string") return;
  const title = label.slice(0, 80).split(":")[0].trim();
  for (const [name, text] of Object.entries(names)) {
    if (
      title === text ||
      (["find_tables", "describe_table", "read_routine", "run_sql"].includes(
        name,
      ) &&
        title.endsWith(" " + text))
    )
      return name;
  }
}
// Never pass freeform labels from operational events to the legacy steps UI.
export function traceStep(p) {
  if (p?.stage === "executor") {
    const name = graphTool(p.step);
    return name ? (readerTitles[name] ?? names[name]) : "";
  }
  if (
    ["tool_activity", "tool_call", "tool_step_call", "heartbeat"].includes(
      p?.stage,
    )
  )
    return "";
  return typeof p?.step === "string" ? p.step.trim().slice(0, 120) : "";
}
function safeTool(kind, value) {
  if (kind === "command") return "Command";
  if (kind === "read") return "Read";
  if (kind === "write") return "Edit";
  return identifier(value) ? value : kind === "integration" ? "MCP" : "Tool";
}
export function projectTrace(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  if (p.stage === "executor") {
    const name = graphTool(p.step);
    if (name) return { kind: "tool", name, state: "observed" };
    return;
  }
  const legacy = p.stage === "tool_call" || p.stage === "tool_step_call";
  if (!legacy && p.stage !== "tool_activity") return;
  const name = p.name ?? p.tool;
  const kind = p.kind ?? "tool";
  if (!categories.includes(kind)) return;
  const state = p.status ?? (legacy ? "running" : undefined);
  if (!states.has(state)) return;
  const id = p.call_id ?? p.callId;
  if (!callId(id) && (!legacy || id !== undefined)) return;
  const item = {
    kind,
    name: safeTool(kind, name),
    state: id ? state : "observed",
  };
  if (id) item.id = id;
  const skill = item.name === "Skill" && skillId(p.arguments?.skill);
  if (skill) item.skill = skill;
  return item;
}

// Even the correlation key that crosses the native boundary is local to one turn.
export function tracePacket(p, ids) {
  const item = projectTrace(p);
  if (!item) return;
  if (item.id) {
    if (!ids.has(item.id)) {
      if (ids.size >= MAX_CALLS) return '{"limited":true}';
      ids.set(item.id, String(ids.size + 1));
    }
    item.id = ids.get(item.id);
  }
  return JSON.stringify(item);
}
export function traceFromPacket(text) {
  if (typeof text !== "string" || text.length > 512) return;
  try {
    const p = JSON.parse(text);
    if (p?.limited === true) return { limited: true };
    if (!categories.includes(p?.kind)) return;
    if (p.state === "observed" && p.id === undefined) {
      return projectTrace({
        stage: "tool_call",
        kind: p.kind,
        name: p.name,
        arguments: { skill: p.skill },
      });
    }
    if (typeof p.id !== "string" || !/^(?:[1-9]|[1-5][0-9]|6[0-4])$/.test(p.id))
      return;
    return projectTrace({
      stage: "tool_activity",
      call_id: p.id,
      status: p.state,
      kind: p.kind,
      name: p.name,
      arguments: { skill: p.skill },
    });
  } catch {
    return;
  }
}

function append(log, item) {
  const items = log?.items || [];
  if (!item || items.length >= MAX_CALLS)
    return log?.limited ? log : { items, limited: true };
  return { items: [...items, item], limited: log?.limited || false };
}
export function addTrace(
  log,
  event,
  now = performance.now(),
  origin = "report",
) {
  if (!event) return log;
  if (event.limited) return append(log);
  const items = log?.items || [];
  const key = event.id ? "remote-" + event.id : "notice-" + items.length;
  const existing = items.find((i) => i.key === key);
  if (existing) {
    // A replay or late start must never re-open a finished call. Completion
    // events carry no new display information, only status for this ID.
    if (
      existing.state !== "running" ||
      event.state === "running" ||
      event.state === "observed"
    )
      return log;
    const ended = {
      ...existing,
      state: event.state,
      elapsed: Math.max(0, Math.round(now - existing.start)),
    };
    return { ...log, items: items.map((i) => (i.key === key ? ended : i)) };
  }
  return append(log, {
    key,
    origin,
    name: event.name,
    kind: event.kind,
    state: event.state,
    ...(event.state === "running" ? { start: now } : {}),
    ...(event.skill ? { detail: JSON.stringify({ skill: event.skill }) } : {}),
  });
}

// Native calls are registered only after the user approves. The "started"
// channel marks the end of the Windows confirmation/login wait.
export function startLocal(log, origin, name, args, now = performance.now()) {
  const key =
    origin === "factor" && name === "propose_today_task" ? "proposal" : "local";
  if (log?.items.some((i) => i.key === key)) return log;
  const kind =
    origin === "builtin" || origin === "factor" ? "tool" : "integration";
  const item = {
    key,
    origin,
    name: safeTool(kind, name),
    kind,
    state: "running",
    start: now,
  };
  if (
    origin === "builtin" &&
    name === "production_rate" &&
    Number.isSafeInteger(args?.target) &&
    Number.isSafeInteger(args?.actual)
  )
    item.detail = JSON.stringify({ target: args.target, actual: args.actual });
  else if (
    origin === "field" &&
    name === "seohan_workday" &&
    [1, 2, 3].includes(args?.count)
  )
    item.detail = "조회 조건 " + args.count + "건";
  else if (
    origin === "field" &&
    ["today", "yesterday", "latest"].includes(args?.period)
  )
    item.detail = JSON.stringify({ period: args.period });
  return append(log, item);
}
export function closeCalls(log, outcome, now = performance.now()) {
  if (!log?.items.some((item) => item.state === "running")) return log;
  return {
    ...log,
    items: log.items.map((item) => {
      if (item.state !== "running") return item;
      // A successful chat answer doesn't prove that each individual tool succeeded.
      if (item.origin === "report") return { ...item, state: "uncertain" };
      const state =
        outcome === "done"
          ? "completed"
          : outcome === "failed"
            ? "failed"
            : outcome === "cancelled"
              ? "cancelled"
              : "uncertain";
      return {
        ...item,
        state,
        elapsed: Math.max(0, Math.round(now - item.start)),
      };
    }),
  };
}
const readerTitles = {
  find_tables: "자료 찾기",
  describe_table: "조회 항목 확인",
  read_routine: "조회 기준 확인",
  run_sql: "자료 조회",
  eis_grid: "등록 내역 조회",
  eis_describe: "조회 범위 확인",
};
export function toolLabel(name) {
  return Object.hasOwn(names, name) ? names[name] : undefined;
}
export function activityTitle(item) {
  if (item.origin === "report") {
    if (Object.hasOwn(readerTitles, item.name)) return readerTitles[item.name];
    if (!Object.hasOwn(names, item.name)) return generic[item.kind];
  }
  if (["read", "write", "command"].includes(item.kind))
    return generic[item.kind];
  return Object.hasOwn(names, item.name)
    ? names[item.name]
    : item.name === "Tool" || item.name === "MCP"
      ? generic[item.kind]
      : item.name;
}
export function activitySource(item) {
  return origins[item.origin];
}
const captions = {
  integration: (n) => "연동 " + n + "개 사용 중",
  command: (n) => "명령 " + n + "개 실행 중",
  read: (n) => "파일 " + n + "개 읽는 중",
  write: (n) => "파일 " + n + "개 수정 중",
  tool: (n) => "도구 " + n + "개 사용 중",
};
const stateNames = {
  running: "실행 중",
  completed: "완료",
  failed: "실패",
  cancelled: "취소",
  uncertain: "확인 필요",
  observed: "호출 알림",
};
export const stateName = (state) => stateNames[state];
export function summarize(log) {
  const { items, limited } = log;
  const active = items.filter((i) => i.state === "running");
  const tail = limited ? " · 일부만 표시" : "";
  if (active.length) {
    const groups = categories.flatMap((k) => {
      const count = active.filter((i) => i.kind === k).length;
      return count ? [captions[k](count)] : [];
    });
    return (
      (groups.length === 1
        ? groups[0]
        : groups.slice(0, -1).join(", ") + " 및 " + groups.at(-1)) + tail
    );
  }
  const counts = [
    "completed",
    "failed",
    "cancelled",
    "uncertain",
    "observed",
  ].flatMap((s) => {
    const count = items.filter((i) => i.state === s).length;
    return count ? [stateNames[s] + " " + count + "건"] : [];
  });
  if (items.length && items.every((i) => i.state === "observed"))
    return "도구 호출 알림 " + items.length + "건" + tail;
  return "도구 호출 · " + counts.join(" · ") + tail;
}

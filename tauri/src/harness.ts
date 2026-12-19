import { Channel, invoke } from "@tauri-apps/api/core";
import {
  companyReply,
  needsData,
  factorError,
  type FactorChat,
  type ChatTarget,
} from "./factor-chat";
import { hasCredential } from "./chat-safety";
import { conversationTitle } from "./conversation-title.mjs";
import type { CompanyClient } from "./company-chat";
import { illustrative } from "./example-context";
import { asReply, pendingQuestion, type Clarification } from "./clarification";
import { reactive, watch, onUnmounted, type Ref } from "vue";
import {
  local,
  request,
  load,
  cancelRequest,
  destination,
  type Profile,
  type Reply,
  type Entry,
} from "./api";
import type {
  ClaudeClient,
  Harness,
  Phase,
  RunChat,
  Thread,
  Turn,
} from "./harness-contract";
import { reviewLabel, workdayEvidence } from "./answer-insights";
import { priorReportInputs } from "./report-context";
import { parsePreview, stripMarks } from "./graph-preview";
import { businessText, publicStep } from "./business-copy.mjs";
import {
  parsePlan,
  parseProposal,
  type Plan,
  fieldPC,
  localReportPC,
  fieldPlan,
  fieldTools,
  type FieldAction,
} from "./planner";
import {
  started,
  mark,
  elapsed,
  phases,
  retractText,
  streamingProse,
} from "./chat-timing";
import {
  addTrace,
  closeCalls,
  startLocal,
  toolLabel,
  traceFromPacket,
} from "./tool-activity.mjs";
import {
  directPlan,
  isSeohan,
  renderRead,
  seohanEntry,
  type Lookup,
  type SeohanPlan,
} from "./seohan";

type ReportEvent = {
  type: string;
  id?: string;
  text?: string;
  signedIn?: boolean;
  verified?: boolean;
  conversation?: string;
  proposal?: string;
  preview?: string;
  repaired?: boolean;
  from?: number;
  through?: number;
  generation?: number;
};
const thread = (): Thread => ({
  id: crypto.randomUUID(),
  title: "새 대화",
  draft: "",
  turns: [],
});
// Recompute from retained user turns only, including after a company disconnect.
// Only a linked free-text clarification can replace the opening topic.
function updateTitle(item: Thread) {
  // An automation owns its conversation title, even on its first failed run.
  if (item.automation) return;
  if (!item.turns.length && hasCredential(item.draft)) {
    item.title = "작성 중인 대화";
    return;
  }
  const source = item.turns.filter((turn) => turn.titleSource).at(-1);
  const taskName =
    source?.titleSource === "task" && source.taskAction?.task.title;
  const subject =
    taskName || source?.question || item.turns[0]?.question || item.draft;
  item.title = conversationTitle(subject) || "새 대화";
}
const readable = (reply: Reply) =>
  reply.content
    ?.flatMap((c) => (typeof c.text === "string" ? [c.text] : []))
    .join("\n") || "";
const status = (t: Turn, label: string, phase: Phase) => {
  const prev = t.steps.at(-1);
  const nextState =
    phase === "failed" || phase === "uncertain" || phase === "cancelled"
      ? phase
      : "done";
  if (prev?.state === "active") prev.state = nextState;
  if (t.steps.length >= 16) t.steps.splice(1, 1);
  t.steps.push({
    label,
    state:
      phase === "setup"
        ? "pending"
        : ["done", "failed", "uncertain", "cancelled"].includes(phase)
          ? nextState
          : "active",
  });
  t.phase = phase;
};

export function useHarness(
  profile: Ref<Profile | undefined>,
  openLogin: () => Promise<void>,
  recordUse?: import("./session-usage").CountUse,
  options?: {
    factor?: FactorChat;
    claude?: ClaudeClient;
    company?: CompanyClient;
    tasks?: import("./chat-tasks").ChatTasks;
    skills?: import("./skills/store").Studio["ask"];
    recorded?: (action: string) => void;
    // The conversations of automations.
    runs?: RunChat;
    registrationOnly?: boolean;
    registered?: () => Promise<boolean>;
  },
): Harness {
  const first = thread();
  // Revocation can race the lazy graph load as well as an in-flight call.
  const planningFor = new WeakMap<Turn, NonNullable<Turn["enterprise"]>>();
  const conversations = new Map<string, string>();
  // A report handle is scoped to one connection and one visible thread. It
  // must not correlate the user's personal chat with an enterprise session.
  const reportThreads = new Map<string, string>();
  // Only for crossing from general FACTOR chat to a company. This is a
  // routing choice, not authority to run a tool. Rust owns the actual grant.
  let routingScope = "",
    reviewScope = "";
  const verifiedConversation = new WeakMap<Turn, string>();
  const lookups = new Map<string, Lookup>();
  const seenCalls = new Set<string>();
  let generation = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Plan | SeohanPlan | { field: FieldAction } | undefined;
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;
  // Only one request can be live. Keep its provisional wire text out of the
  // reactive turn, search index, clipboard, rail, and accessibility tree.
  let wireText = "";
  let revision = 0;
  let gap = false;
  let submit: Promise<unknown> | undefined;
  const h: Harness = reactive({
    threads: [] as Thread[],
    current: first,
    active: null as Turn | null,
    busy: false,
    authenticated: false,
    generation: 0,
    endSession() {
      if (!h.authenticated || h.busy)
        throw Error("로그인 상태와 진행 중인 작업을 확인하세요.");
      return invoke<void>("end_session", { generation });
    },
    error: "",
    notice: "",
    send,
    decide,
    cancel,
    clear,
    forgetCompany,
    autoCompany: "",
    stopCompanyRouting() {
      routingScope = "";
      h.autoCompany = "";
    },
    changeTarget(target: ChatTarget) {
      if (!h.busy) selectSource(h.current, target);
    },
    newChat() {
      if (h.busy) return;
      keepDraft();
      const t = thread();
      h.current = t;
      h.active = null;
      h.error = "";
    },
    select(id: string) {
      const t = h.threads.find((v) => v.id === id);
      if (!h.busy && t && h.current.id !== id) {
        keepDraft(id);
        h.current = t;
        h.active = null;
        h.error = "";
      }
    },
    open(t: Thread) {
      if (h.busy || h.current === t) return;
      keepDraft();
      h.current = t;
      h.active = null;
      h.error = "";
    },
  });
  // Drafts share the lifetime and retention limit of their own conversation.
  // Moving to an older conversation must not evict the one we are opening.
  function remember(item: Thread, protect?: string) {
    // The conversation of an automation is kept with its runs.
    if (item.automation) return;
    const index = h.threads.findIndex((t) => t.id === item.id);
    if (index >= 0) h.threads.splice(index, 1);
    h.threads.unshift(item);
    if (h.threads.length > 30) {
      const remove =
        h.threads.at(-1)?.id === protect
          ? h.threads.length - 2
          : h.threads.length - 1;
      const removed = h.threads.splice(remove, 1)[0].id;
      conversations.delete(removed);
      reportThreads.delete(removed);
      lookups.delete(removed);
    }
  }
  // A source switch must never turn a partly composed company request into
  // a prompt for the common AI, or send a personal draft to a company.
  function selectSource(t: Thread, target: ChatTarget) {
    const old = t.target || "factor";
    if (old === target) return;
    const saved = (t.savedDrafts ??= {});
    if (t.draft.trim()) saved[old] = t.draft;
    t.draft = saved[target] ?? "";
    delete saved[target];
    t.target = target;
  }
  function parkedSource(t: Thread) {
    return (Object.keys(t.savedDrafts ?? {}) as ChatTarget[])[0];
  }
  function keepDraft(protect?: string) {
    const t = h.current;
    if (t.turns.length || t.automation) return;
    const parked = parkedSource(t);
    if (!t.draft.trim() && parked) selectSource(t, parked);
    if (t.draft.trim()) {
      updateTitle(t);
      remember(t, protect);
    } else {
      const index = h.threads.findIndex((item) => item.id === t.id);
      if (index >= 0) h.threads.splice(index, 1);
    }
  }
  const current = (t: Turn) => h.active?.id === t.id && h.busy;
  function finish(t: Turn, phase: Phase, answer: string) {
    if (!current(t)) return;
    if (t.activity) t.activity = closeCalls(t.activity, phase);
    if (t.timing) t.timing.end ??= elapsed(t.timing);
    clearTimeout(timer);
    wireText = "";
    t.answer = answer;
    planningFor.delete(t);
    if (h.current.turns.length === 1 && !t.titleSource) updateTitle(h.current);
    if (t.clarifiedBy && (phase === "cancelled" || phase === "failed")) {
      const previous = h.current.turns.find(
        (item) => item.id === t.clarifiedBy,
      );
      if (previous?.clarification) {
        delete t.titleSource;
        previous.clarification.status = "waiting";
        updateTitle(h.current);
      }
    }
    if (
      phase === "done" &&
      t.source === "server" &&
      !t.reattached &&
      !t.taskAction
    ) {
      // No tool is ever run on output text. It may only create a review card.
      if (
        !illustrative(t.question) &&
        !t.preview?.noData &&
        !t.preview?.choices.length &&
        !t.preview?.clarification &&
        !t.preview?.checks?.length
      )
        t.taskAction = options?.tasks?.suggestion(answer, t.preview?.task);
    }
    delete t.approval;
    status(
      t,
      (
        {
          done: "작업 완료",
          cancelled: "취소됨",
          failed: "처리 실패",
          uncertain: "실행 여부 확인 필요",
          setup: "연결 설정 필요",
        } as Record<string, string>
      )[phase] || "처리 종료",
      phase,
    );
    if (
      phase === "done" &&
      t.source !== "factor" &&
      t.source !== "account" &&
      !t.clarification &&
      t.enterprise !== "company" &&
      localReportPC(profile.value)
    ) {
      const priorMonthly =
        !!t.reportInputs?.length &&
        h.current.turns.some(
          (previous) =>
            previous.workdayNote?.monthlyOnly &&
            t.reportInputs?.includes(previous.id),
        );
      const note = workdayEvidence(t, priorMonthly);
      if (note) t.workdayNote = note;
      const label = reviewLabel(note);
      const last = t.steps.at(-1);
      if (last && label) {
        last.label = label;
        last.state = "uncertain";
      }
    }
    h.error = "";
    h.busy = false;
    pending = undefined;
    reviewScope = "";
    clearTimeout(receiptTimer);
    // What the user asked about a run, and its answer, stay with the run.
    if (
      phase === "done" &&
      h.current.automation &&
      (t.source === "account" || t.source === "factor")
    )
      options?.runs?.said(t, h.current);
    if (phase === "done" && options?.recorded && !t.reattached) {
      if (t.skill?.kind === "draft") options.recorded("발주서 초안 작성");
      else if (t.skill?.kind === "find") options.recorded("업무 스킬 검색");
      else if (
        t.preview?.blocks.some(
          (block) => typeof block !== "string" && "headers" in block,
        )
      )
        options.recorded("조회 결과 표 확인");
      else if (t.source === "mcp") options.recorded("연결한 도구의 결과 확인");
      else if (t.source === "factor") options.recorded("업무 대화 답변 확인");
      else if (t.source === "server") options.recorded("리포트 답변 확인");
    }
  }
  function reset() {
    wireText = "";
    const t = h.active;
    if (t && h.busy) {
      if (t.phase === "streaming") {
        if (t.source === "factor")
          void options?.factor?.abort(t.id).catch(() => {});
        else if (t.source === "account")
          void options?.claude?.stop(t.id).catch(() => {});
        else void invoke("stop_chat", { id: t.id }).catch(() => {});
      }
      if (["confirming", "running"].includes(t.phase))
        void cancelRequest(t.id).catch(() => {});
    }
    clearTimeout(timer);
    h.busy = false;
    h.active = null;
    h.error = "";
    h.current = thread();
    h.threads = [];
    pending = undefined;
    clearTimeout(receiptTimer);
    conversations.clear();
    reportThreads.clear();
    h.stopCompanyRouting();
    lookups.clear();
  }
  // Company-specific revocation removes its answers and current work without
  // invalidating the independent FACTOR session or other conversations.
  function forgetCompany(target: "company" | "report" | "gateway") {
    if (target === "company") {
      reportThreads.clear();
      h.stopCompanyRouting();
      reviewScope = "";
    }
    const belongs = (t: Turn) =>
      t.enterprise === target ||
      planningFor.get(t) === target ||
      (target === "report" && (t.source === "server" || !!t.reattached)) ||
      (target === "gateway" && !!t.seohan);
    if (h.active && belongs(h.active)) {
      if (h.busy && ["confirming", "running"].includes(h.active.phase))
        void cancelRequest(h.active.id).catch(() => {});
      clearTimeout(timer);
      clearTimeout(receiptTimer);
      pending = undefined;
      wireText = "";
      h.active = null;
      h.busy = false;
    }
    if (target === "report") {
      conversations.clear();
      seenCalls.clear();
    }
    if (target === "gateway") lookups.clear();
    // Automation chats live outside the recent chat list. Switching chats
    // before disconnecting must not leave their company answers or drafts.
    const runs = options?.runs?.threads() ?? [];
    for (const thread of new Set([...h.threads, ...runs, h.current])) {
      const affected =
        thread.turns.some(belongs) ||
        thread.target === target ||
        !!thread.savedDrafts?.[target];
      if (!affected) continue;
      thread.turns = thread.turns.filter((t) => !belongs(t));
      if (thread.target === target) selectSource(thread, "factor");
      if (thread.savedDrafts) delete thread.savedDrafts[target];
      const parked = parkedSource(thread);
      if (
        !thread.turns.length &&
        !thread.draft.trim() &&
        parked &&
        thread !== h.current
      )
        selectSource(thread, parked);
      updateTitle(thread);
    }
    h.threads = h.threads.filter(
      (t) => t.turns.length || t.draft.trim() || parkedSource(t),
    );
  }
  function clear() {
    if (!h.busy) {
      reset();
      h.notice = "이 창의 대화 목록을 지웠습니다.";
    }
  }
  watch(
    () => [
      profile.value?.identifier,
      profile.value?.api,
      profile.value?.chat,
      profile.value?.storage,
    ],
    (values, prev) => {
      if (!prev?.[0] || prev.every((v, i) => v === values[i])) return;
      if (prev[1] || prev[0] !== values[0]) {
        const hadHistory = h.threads.length > 0 || !!h.current.draft.trim();
        if (options?.factor && prev[0] === values[0]) forgetCompany("report");
        else reset();
        if (hadHistory)
          h.notice = options?.factor
            ? "리포트 서버 연결을 변경했습니다. 이전 리포트 대화를 지웠습니다."
            : "연결 대상이 바뀌어 이 창의 할 일, 이전 대화, 초안과 도구 결과를 지웠습니다.";
      }
      h.authenticated = false;
      h.generation = generation = 0;
      seenCalls.clear();
    },
  );
  async function cancel() {
    const t = h.active;
    if (!t || !current(t)) return;
    if (t.phase === "running" || t.phase === "confirming") {
      try {
        const stopped = await cancelRequest(t.id);
        if (current(t))
          t.answer =
            (stopped
              ? "대기 취소를 요청했습니다. "
              : "이미 종료된 요청인지 확인하고 있습니다. ") +
            (t.phase === "confirming"
              ? "승인 창이 닫힐 때까지 잠시 기다리세요."
              : "서버에서 실행이 중단되었는지는 별도로 확인해야 합니다.");
      } catch {
        if (current(t)) h.error = "취소 요청을 전달하지 못했습니다.";
      }
      return;
    }
    if (
      t.phase === "streaming" &&
      (t.source === "factor" || t.source === "account")
    ) {
      const reply =
        t.source === "factor"
          ? options?.factor?.abort(t.id)
          : options?.claude?.stop(t.id);
      finish(t, "cancelled", "답변 생성을 중단했습니다.");
      await reply?.catch(() => {
        if (h.active === t) h.error = "중단 요청을 확인하지 못했습니다.";
      });
      return;
    }
    if (t.phase === "streaming") {
      if (submit) await submit.catch(() => {});
      if (!current(t)) return;
      try {
        await invoke("stop_chat", { id: t.id });
      } catch {
        if (current(t))
          h.error = "중단 요청을 보내지 못했습니다. 연결 상태를 확인하세요.";
        return;
      }
    }
    if (!current(t)) return;
    finish(
      t,
      "cancelled",
      t.phase === "streaming"
        ? "답변 받기를 중단했습니다. 이미 저장 중인 답변은 이력에 남을 수 있습니다."
        : "요청을 취소했습니다.",
    );
  }
  function companyScope(plan: Plan) {
    const { name, server, readOnlyTools, reportLogin, claudeTools } =
      plan.entry;
    return JSON.stringify([
      name,
      server,
      readOnlyTools,
      reportLogin,
      claudeTools,
      profile.value?.policyExpiresAt,
      h.generation,
    ]);
  }
  function companyRead(t: Turn, plan: Plan, explicit: boolean) {
    // Only user-entered questions on the dedicated connection use this
    // path. Model tool proposals always retain their own confirmation.
    t.source = "mcp";
    if (
      plan.tool !== "ask_factory" ||
      plan.entry.server.type !== "http" ||
      plan.args.question !== t.question ||
      !options?.company
    ) {
      return finish(t, "setup", "기업 MCP 연결과 조회할 질문을 확인해 주세요.");
    }
    if (explicit) return execute(t, plan);
    const scope = companyScope(plan);
    if (routingScope === scope) return execute(t, plan);
    h.stopCompanyRouting();
    reviewScope = scope;
    return approve(t, plan);
  }
  function approve(t: Turn, plan: Plan | SeohanPlan) {
    const direct = "direct" in plan ? plan.direct : undefined;
    const title = direct
      ? direct.title
      : plan.tool === "ask_factory" && t.enterprise === "company"
        ? "기업 데이터 조회"
        : plan.tool === "production_rate" &&
            plan.entry.server.type === "builtin"
          ? "생산 달성률 계산"
          : plan.tool;
    pending = plan;
    t.source = plan.entry.server.type === "builtin" ? "local" : "mcp";
    t.approval = {
      title,
      destination: plan.entry.name + " · " + destination(plan.entry.server),
      detail: direct
        ? "등록한 서한 지표 MCP에 조회 조건만 보냅니다. 질문과 결과는 AI 서버로 보내지 않습니다."
        : t.enterprise === "company"
          ? "이 질문과 이후 FACTOR 대화에서 사내 자료 조회로 판단한 질문을 이 회사에 보냅니다. 입력창 아래에서 자동 조회를 끌 수 있습니다."
          : t.source === "local"
            ? "입력한 두 수량만 이 PC에서 계산합니다."
            : "승인된 읽기 도구에 아래 값만 전달합니다. 결과는 채팅 서버로 자동 전송되지 않습니다.",
      ...(direct ? { login: direct.login.issuer } : {}),
      arguments:
        direct && plan.tool === "seohan_detail"
          ? { ...direct.query, 참조: "이 대화의 직전 조회" }
          : plan.args,
    };
    status(t, "도구와 입력값 승인 대기", "approval");
    if (t.answer) t.intro = t.answer;
    t.answer = "2분 안에 아래에서 도구와 입력값을 확인해 주세요.";
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (current(t) && t.phase === "approval")
        finish(t, "cancelled", "승인 시간이 만료되었습니다.");
    }, 120000);
  }
  function prepareField(
    t: Turn,
    action: Exclude<ReturnType<typeof fieldPlan>, "report" | "report-confirm">,
  ) {
    if (action === "help") {
      finish(
        t,
        "failed",
        "조회 조건을 확인해 주세요. 현장 자료를 읽거나 질문을 전송하지 않았습니다.\n작업일과 라인을 포함해 ‘2026-11-25 P91A LMS 목표량’ 또는 ‘2026-11-09 P92C 자주검사 NG 항목’처럼 입력하세요. 한 번에 세 줄까지 조회할 수 있습니다.",
      );
      return;
    }
    if (action === "catalog") {
      finish(
        t,
        "done",
        fieldTools +
          "\n\n일반 업무 질문은 로그인한 서한 리포트에서 처리합니다. 현장 조회는 승인한 조건만 사용하며 결과를 외부 AI에 보내지 않습니다.",
      );
      return;
    }
    pending = { field: action };
    const reading = action.type === "read" || action.type === "workdays";
    t.source = reading ? "mcp" : "claude";
    t.approval =
      action.type === "workdays"
        ? {
            title: "작업일별 조회 " + action.queries.length + "건",
            destination: "서한 PC · 읽기 전용 MCP",
            detail:
              "아래 작업일과 라인만 조회합니다. Windows에서 승인한 뒤 수집기 잠금을 한 번 해제하세요. 질문과 결과는 외부 AI에 보내지 않습니다.",
            arguments: Object.fromEntries(
              action.queries.map((q, i) => [
                "질문 " + (i + 1),
                [
                  q.date,
                  q.line,
                  q.metric === "LMS_TARGET"
                    ? "LMS 생산 목표량"
                    : "SPC 자주검사 NG 건수와 항목 (IS_FAIL 또는 IS_OVER가 Y인 행)",
                ].join(" · "),
              ]),
            ),
          }
        : action.type === "read"
          ? {
              title:
                action.tool === "seohan_live_check"
                  ? "LMS·SPC 실데이터 확인"
                  : action.tool === "seohan_lms_target"
                    ? "LMS 생산 목표량"
                    : "SPC 자주검사 상세 건수",
              destination: "서한 PC · 읽기 전용 MCP",
              detail:
                "Windows에서 승인한 뒤 이 PC의 수집기 잠금을 해제하세요. 질문과 조회 결과는 외부로 보내지 않습니다.",
              arguments: {
                기간: {
                  today: "오늘",
                  yesterday: "어제",
                  latest: "최근 7일 중 각 원천에 자료가 있는 최신 하루",
                }[action.period],
              },
            }
          : {
              title:
                action.type === "checkClaude"
                  ? "Claude 응답 확인"
                  : "일반 질문 전송",
              destination: "Anthropic · Claude Sonnet 4.6",
              detail:
                "아래 문장만 외부 AI에 보냅니다. 이전 대화와 조회 결과는 첨부하지 않습니다. 업무 기밀이나 개인 정보가 없는지 확인하세요.",
              arguments: {
                질문:
                  action.type === "checkClaude"
                    ? "Reply with OK only."
                    : action.prompt,
              },
            };
    status(t, "현장 요청 승인 대기", "approval");
    t.answer = "2분 안에 요청 대상과 내용을 확인하세요.";
    timer = setTimeout(
      () => finish(t, "cancelled", "승인 시간이 지나 요청하지 않았습니다."),
      120000,
    );
  }
  async function runField(t: Turn, action: FieldAction) {
    const events = new Channel<{ stage?: string; delta?: string }>();
    let answer = "";
    const read = action.type === "workdays" || action.type === "read";
    const registerField = () => {
      if (action.type === "workdays")
        t.activity = startLocal(t.activity, "field", "seohan_workday", {
          count: action.queries.length,
        });
      else if (action.type === "read")
        t.activity = startLocal(t.activity, "field", action.tool, {
          period: action.period,
        });
      else t.activity = startLocal(t.activity, "claude", "Claude");
    };
    events.onmessage = (e) => {
      if (!current(t)) return;
      if (e.stage === "collector" || e.stage === "claude") {
        if (read !== (e.stage === "collector") || answer) return;
        registerField();
        t.answer = read
          ? "수집기 잠금 해제와 조회를 기다립니다. 비밀번호는 이 PC의 잠금 해제 창에만 입력하세요."
          : "Claude가 응답을 준비하고 있습니다.";
        status(t, read ? "원천 읽기 및 검산" : "Claude 연결", "running");
      } else if (e.delta && action.type === "askClaude") {
        registerField();
        if (!answer) status(t, "답변 작성", "running");
        answer += e.delta;
        t.answer = answer;
      }
    };
    if (!h.authenticated) throw Error("서한 리포트에 로그인하세요.");
    const reply = await invoke<Reply>("field_request", {
      generation,
      requestId: t.id,
      action,
      events,
    });
    if (!current(t)) return;
    // The reply can beat a separate Tauri progress channel for a fast call.
    registerField();
    const text = readable(reply);
    if (!reply.isError && text)
      recordUse?.(
        action.type === "read" || action.type === "workdays"
          ? "field"
          : "claude",
      );
    finish(
      t,
      reply.isError || !text ? "failed" : "done",
      text || "완료된 응답을 확인하지 못했습니다.",
    );
  }
  function confirmSend(t: Turn, report = false) {
    status(
      t,
      report ? "대화 보고서 요청 확인" : "로그인 후 질문 전송 확인",
      "approval",
    );
    t.answer = report
      ? "현재 대화를 기준으로 보고서를 만들지 확인해 주세요."
      : "로그인한 계정으로 이 질문을 보낼지 2분 안에 확인해 주세요.";
    t.approval = {
      kind: "send",
      title: report ? "대화 보고서 만들기" : "사내 AI 질문 전송",
      destination: profile.value?.chat || "사내 채팅 서버",
      detail: report
        ? "기존 서한 리포트 대화에 아래 요청을 보냅니다. 이 PC에서 따로 조회한 값은 첨부하지 않습니다."
        : "본인 계정으로 로그인했는지 확인하세요. 취소하면 질문을 보내지 않습니다.",
      arguments: {},
    };
    timer = setTimeout(() => {
      if (current(t) && t.phase === "approval")
        finish(t, "cancelled", "확인 시간이 지나 질문을 보내지 않았습니다.");
    }, 120000);
  }
  async function decide(yes: boolean) {
    const t = h.active,
      plan = pending;
    if (!t || !current(t) || t.phase !== "approval") return;
    if (t.approval?.kind === "send") {
      clearTimeout(timer);
      delete t.approval;
      if (!yes || !h.authenticated) {
        finish(t, "cancelled", "질문을 보내지 않았습니다.");
        return;
      }
      await begin(t);
      return;
    }
    if (!plan) return;
    clearTimeout(timer);
    if (!yes) {
      finish(t, "cancelled", "도구를 실행하지 않았습니다.");
      return;
    }
    pending = undefined;
    delete t.approval;
    if (t.enterprise === "company" && !("field" in plan)) {
      if (!reviewScope || reviewScope !== companyScope(plan)) {
        return finish(
          t,
          "setup",
          "기업 MCP 권한이 바뀌었습니다. 다시 질문해 주세요.",
        );
      }
      routingScope = reviewScope;
      reviewScope = "";
      h.autoCompany = plan.entry.name;
    }
    return execute(t, plan);
  }
  async function execute(
    t: Turn,
    plan: Plan | SeohanPlan | { field: FieldAction },
  ) {
    const external = "field" in plan || plan.entry.server.type !== "builtin";
    const company = t.enterprise === "company";
    const confirming = external && !company && !("direct" in plan);
    t.answer = confirming
      ? "Windows 확인 창에서 2분 안에 대상과 입력값을 확인하세요. 아니오 또는 Esc로 취소할 수 있습니다."
      : "";
    status(
      t,
      confirming
        ? "Windows 확인 창 대기"
        : company
          ? "기업 데이터 조회"
          : "도구 실행",
      confirming ? "confirming" : "running",
    );
    try {
      if ("field" in plan) {
        await runField(t, plan.field);
        return;
      }
      const call = {
        name: plan.tool,
        arguments: plan.args,
        ...(plan.schemaHash ? { schemaHash: plan.schemaHash } : {}),
      };
      const started = new Channel<string>();
      started.onmessage = () => {
        if (current(t) && t.phase === "confirming") {
          t.activity = startLocal(t.activity, "mcp", plan.tool);
          t.answer = "승인된 도구에서 응답을 기다립니다.";
          status(t, "도구 실행", "running");
        }
      };
      if (company) {
        if (plan.tool !== "ask_factory" || !options?.company)
          throw Error("기업 MCP를 다시 연결해 주세요.");
        t.activity = startLocal(t.activity, "mcp", plan.tool);
        const thread = h.current.id;
        const handle = reportThreads.get(thread) ?? crypto.randomUUID();
        // Only a result accepted by this client can anchor the next question.
        // The remote gateway may have retained an answer we had to discard.
        reportThreads.delete(thread);
        const result = await options.company.query(plan, t.id, started, handle);
        if (!current(t)) return;
        reportThreads.set(thread, handle);
        t.preview = result.preview;
        recordUse?.("mcp");
        finish(t, "done", result.text);
        return;
      }
      if ("direct" in plan) {
        started.onmessage = (step) => {
          if (!current(t) || !["confirming", "running"].includes(t.phase))
            return;
          if (step === "login") {
            t.answer =
              "기본 브라우저에서 본인 계정으로 로그인하세요. 2분 안에 인증을 마치면 이 화면에 결과가 표시됩니다.";
            status(t, "서한 MCP 로그인 대기", "running");
          } else if (step === "started") {
            t.activity = startLocal(t.activity, "mcp", plan.tool);
            t.answer = "서한 MCP에서 승인된 월별 집계를 조회하고 있습니다.";
            status(t, "서한 MCP 조회", "running");
          }
        };
        const reply = await invoke<Reply>("seohan_read", {
          server: plan.entry.server,
          call,
          login: plan.direct.login,
          requestId: t.id,
          started,
        });
        if (!current(t)) return;
        t.activity = startLocal(t.activity, "mcp", plan.tool);
        const read = renderRead(plan, reply);
        t.preview = read.preview;
        if (read.reference) lookups.set(h.current.id, read.reference);
        t.followup = read.followup;
        recordUse?.("mcp");
        finish(t, "done", read.text);
        return;
      }
      if (!external)
        t.activity = startLocal(t.activity, "builtin", plan.tool, plan.args);
      const reply = !external
        ? await request(local.server, call, undefined, t.id)
        : await invoke<Reply>("mcp_request", {
            server: plan.entry.server,
            call,
            token: null,
            requestId: t.id,
            agentGeneration: generation,
            started,
          });
      if (!current(t)) return;
      if (external) t.activity = startLocal(t.activity, "mcp", plan.tool);
      if (!reply.isError) recordUse?.(external ? "mcp" : "builtin");
      t.result =
        reply.structuredContent && plan.entry.server.type === "builtin"
          ? reply.structuredContent
          : reply;
      const summary =
        readable(reply) ||
        (reply.isError
          ? "도구가 오류를 반환했습니다."
          : "이 답변 아래의 결과 상세를 확인하세요.");
      finish(
        t,
        reply.isError ? "failed" : "done",
        summary + (external ? "\n이 결과는 AI 서버로 보내지 않았습니다." : ""),
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      finish(
        t,
        msg.startsWith("MCP_OUTCOME_UNKNOWN:")
          ? "uncertain"
          : msg.startsWith("MCP_CANCELLED:") || msg === "실행을 취소했습니다."
            ? "cancelled"
            : "failed",
        msg.replace(/^MCP_[A-Z_]+: /, ""),
      );
    }
  }
  async function begin(t: Turn) {
    if (!current(t)) return;
    t.timing = started();
    wireText = "";
    revision = 0;
    gap = !!t.reattached;
    status(
      t,
      t.reattached ? "접수된 답변 확인 중" : phases.prepare,
      "streaming",
    );
    t.answer = "";
    const id = t.id;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (current(t)) {
        void invoke("stop_chat", { id }).catch(() => {});
        finish(
          t,
          "failed",
          "답변을 받지 못했습니다. 연결 상태를 확인하고 다시 시도하세요.",
        );
      }
    }, 180000);
    try {
      submit = t.reattached
        ? Promise.resolve()
        : invoke("submit_chat", {
            id,
            question: t.question,
            conversationId: conversations.get(h.current.id) || null,
            generation,
          });
      await submit;
      // A lost Channel push must not turn into another execution. Pull only
      // the terminal receipt for the active in-memory identity and turn.
      const expected = generation;
      const watchReceipt = async () => {
        if (!current(t) || expected !== generation || t.phase !== "streaming")
          return;
        try {
          const result = await invoke<ReportEvent | null>("chat_receipt", {
            id,
            generation: expected,
          });
          if (
            result &&
            expected === generation &&
            current(t) &&
            t.phase === "streaming"
          )
            receive(result);
        } catch {
          /* the existing turn deadline still applies */
        }
        if (current(t) && expected === generation && t.phase === "streaming")
          receiptTimer = setTimeout(watchReceipt, 1500);
      };
      if (current(t) && t.phase === "streaming")
        receiptTimer = setTimeout(watchReceipt, 1500);
    } catch (e) {
      finish(t, "failed", String(e));
    } finally {
      if (h.active?.id === id) submit = undefined;
    }
  }
  function clarify(t: Turn, spec: Clarification, answer = spec.prompt) {
    // A draft typed while the reply streamed may be an unrelated question.
    t.clarification = {
      spec,
      status: h.current.draft.trim() ? "skipped" : "waiting",
    };
    t.activity = startLocal(t.activity, "factor", "ask_user_question");
    recordUse?.("factor");
    finish(t, "done", answer);
  }
  async function beginFactor(t: Turn, client: FactorChat) {
    t.source = "factor";
    t.timing = started();
    const timing = t.timing;
    status(t, "FACTOR에 질문 전송", "streaming");
    mark(timing, "request");
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!current(t)) return;
      void client.abort(t.id).catch(() => {});
      finish(
        t,
        "failed",
        "FACTOR 서버 응답을 받지 못했습니다. 잠시 후 다시 시도하세요.",
      );
    }, 145000);
    try {
      const reply = await client.ask(
        t,
        h.current.turns.slice(0, -1),
        (text) => {
          if (!current(t) || t.phase !== "streaming") return;
          if (timing.text === undefined && text.trim()) mark(timing, "text");
          if (t.answer.length + text.length <= 131072) t.answer += text;
        },
      );
      if (!current(t)) return;
      if (timing.text === undefined) mark(timing, "text");
      if (reply.clarification)
        return clarify(t, reply.clarification, reply.text);
      if (reply.learning) {
        t.learning = reply.learning;
        t.activity = startLocal(t.activity, "factor", "propose_work_rule");
      }
      if (!reply.learning && !illustrative(t.question))
        t.taskAction = options?.tasks?.suggestion(reply.text, reply.task);
      // Only a validated structured proposal is a model tool. An inferred
      // suggestion in ordinary prose must not count as a tool invocation.
      if (reply.task && t.taskAction)
        t.activity = startLocal(t.activity, "factor", "propose_today_task");
      recordUse?.("factor");
      finish(t, "done", reply.text);
    } catch (error) {
      if (!current(t)) return;
      if (error === "FACTOR_CHAT_CANCELLED")
        finish(t, "cancelled", "답변 생성을 중단했습니다.");
      else finish(t, "failed", factorError(error));
    }
  }
  // One answer of the user's own Claude Code for this send. Nothing retries
  // or resends it; only the user's next send asks again.
  async function beginClaude(t: Turn, client: ClaudeClient, thread: string) {
    t.source = "account";
    t.timing = started();
    const timing = t.timing;
    const who = () => client.name?.(t) || "Claude";
    status(t, who() + "에 질문 전송", "streaming");
    mark(timing, "request");
    clearTimeout(timer);
    // Leave time for the initial data permission and the actual reads.
    const reading = client.reads?.() ?? false;
    timer = setTimeout(
      () => {
        if (!current(t)) return;
        void client.stop(t.id).catch(() => {});
        finish(t, "failed", who() + " 답변 시간 초과 · 다시 시도");
      },
      reading ? 610000 : 310000,
    );
    try {
      const reply = await client.ask(
        t,
        thread,
        (text) => {
          if (!current(t) || t.phase !== "streaming") return;
          if (timing.text === undefined && text.trim()) mark(timing, "text");
          if (t.answer.length + text.length <= 131072) t.answer += text;
        },
        (event) => {
          if (current(t))
            t.activity = addTrace(t.activity, event, undefined, "mcp");
        },
      );
      if (!current(t)) return;
      if (timing.text === undefined) mark(timing, "text");
      if (reply.unread)
        t.intro = "FACTOR 데이터 연결 실패 · 조회 없이 작성한 답변";
      else if (reply.unshared)
        t.intro = "실행 결과 전달 안 함 · 결과 없이 작성한 답변";
      finish(t, "done", reply.text);
    } catch (error) {
      if (!current(t)) return;
      const problem = client.problem(error);
      if (problem.cancelled) {
        finish(t, "cancelled", "답변 생성을 중단했습니다.");
        return;
      }
      if (problem.setup) t.needsAccount = true;
      finish(t, problem.setup ? "setup" : "failed", problem.line);
    }
  }
  async function send(question: string) {
    question = question.trim();
    if (h.busy || !question) return;
    const target = h.current.target || "factor";
    const pendingAsk =
      options?.factor && target === "factor"
        ? pendingQuestion(h.current.turns, options.factor.scope?.())
        : undefined;
    const parent =
      pendingAsk?.clarification?.status === "waiting" ? pendingAsk : undefined;
    const prompt = parent?.clarification?.spec;
    if (prompt) question = asReply(prompt, question);
    // Never reinterpret a suggested option as a command, even if edited
    // with trailing details. A separately typed local command stays local.
    const fromOption =
      !!prompt && prompt.options.some((o) => question.startsWith(o.label));
    if (hasCredential(question)) {
      h.error =
        "인증 토큰을 질문에 넣지 마세요. 기업 MCP 인증은 설정에서 등록할 때 진행합니다.";
      return;
    }
    if (question.length > 4000) {
      h.error = "질문은 4,000자까지 입력할 수 있습니다.";
      return;
    }
    h.error = "";
    h.notice = "";
    if (target === "factor" && illustrative(question)) {
      for (const prior of h.current.turns) {
        if (prior.learning?.status === "review")
          prior.learning.status = "dismissed";
      }
    }
    h.busy = true;
    pending = undefined;
    clearTimeout(receiptTimer);
    remember(h.current);
    h.current.turns.push({
      id: crypto.randomUUID(),
      question,
      answer: "",
      phase: "planning",
      source: "none",
      steps: [],
      created: Date.now(),
    });
    const opening = h.current.turns.length === 1;
    if (h.current.turns.length > 80) h.current.turns.shift();
    const t = h.current.turns.at(-1)!;
    h.active = t;
    status(t, "요청 확인", "planning");
    try {
      const previous = h.current.turns.at(-2);
      const origin = fromOption
        ? "option"
        : (target === "factor" || target === "company") &&
            companyReply(question, previous)
          ? "business-reply"
          : "user";
      // The conversation of an automation: a message that asks to run it,
      // stop it or answer its question goes to the run and to no AI. One
      // that runs it and asks besides is answered below once the run is
      // over, with the result it read.
      const runs = h.current.automation ? options?.runs : undefined;
      const asked =
        origin === "user" ? runs?.take(question, h.current) : undefined;
      if (runs && asked?.kind === "done") {
        t.source = "local";
        finish(t, "done", asked.text);
        return;
      }
      const prev = lookups.get(h.current.id);
      const data = needsData(question, previous);
      // Gather pure candidates first. No local mutations, authorization
      // dialogs, repository reads or network sends occur during arbitration.
      const skill =
        origin === "user" && options?.skills?.(question, previous?.skill);
      const scheduling =
        origin === "user" ? options?.tasks?.plan(t, previous) : undefined;
      const plan = origin === "user" && !skill ? parsePlan(question) : null;
      if (target === "company" || target === "gateway" || target === "report")
        planningFor.set(t, target);
      else if (target === "factor") {
        if (!options?.factor) planningFor.set(t, "report");
        else if (data || origin === "business-reply")
          planningFor.set(t, "company");
      }
      const { planTurn } = await import("./turn-graph");
      if (!current(t)) return;
      const { route, topic } = await planTurn({
        target: !options?.factor && target === "factor" ? "report" : target,
        origin,
        automation: asked?.kind === "run" ? "run" : runs ? "thread" : undefined,
        data,
        gateway:
          target === "factor" &&
          options?.factor &&
          (isSeohan(question, false, false) || /^서한\s*지표/u.test(question))
            ? "setup"
            : !options?.factor &&
                !fieldPC(profile.value) &&
                isSeohan(question, !!prev, !!seohanEntry(profile.value))
              ? "legacy"
              : "none",
        task: !scheduling
          ? "none"
          : scheduling.personal
            ? "personal"
            : "candidate",
        read: !!scheduling?.read,
        skill: !!skill,
        builtin: !!plan,
        opening,
        detail:
          !!parent &&
          (parent === h.current.turns[0] || !!parent.titleSource) &&
          prompt?.kind === "detail",
      });
      if (!current(t)) return;
      planningFor.delete(t);
      if (route === "run" && runs && asked?.kind === "run") {
        t.source = "run";
        status(t, "자동화 실행", "running");
        const refused = await runs.start(t, h.current, asked.conditions);
        if (!current(t)) return;
        if (refused) {
          finish(t, "failed", refused);
          return;
        }
        if (!asked.rest) {
          finish(t, "done", "");
          return;
        }
        status(t, "실행 결과 기다리는 중", "running");
        await runs.ended(t, () => current(t));
        if (!current(t)) return;
        if (!t.run?.session) {
          finish(t, "failed", "자동화가 시작되지 않음 · 실행 막대의 안내 확인");
          return;
        }
        // Never route a run result to the common chat or company MCP.
        if (target !== "claude") return finish(t, "done", "");
      }
      if (route === "ask-account") {
        t.askAccount = true;
        return finish(
          t,
          "setup",
          "실행 결과 질문은 Claude나 연결한 API에서 답변 · 질문은 전송하지 않음",
        );
      }
      if (topic === "open") {
        t.titleSource = "question";
        updateTitle(h.current);
      }
      if (route === "clarify")
        return finish(
          t,
          "done",
          "사내 자료를 조회할까요, 아니면 개인 할 일에 추가할까요? 원하시는 작업을 함께 적어 주세요.",
        );
      if (route === "blocked-option") {
        t.needsConnector = true;
        return finish(
          t,
          "done",
          "사내 자료 조회가 필요하면 조회할 내용을 직접 입력해 주세요. 질문은 전송하지 않았습니다.",
        );
      }
      if (route === "business-reply") {
        t.enterprise = "company";
        const read = options?.company?.plan(question);
        if (read?.tool === "ask_factory")
          return companyRead(t, read, target === "company");
        t.needsConnector = true;
        return finish(
          t,
          "setup",
          "이 질문에 사용한 기업 MCP 연결을 확인하세요. 질문은 전송하지 않았습니다.",
        );
      }
      if (route === "skill" && skill) {
        t.source = "local";
        if (skill.kind === "skip") {
          finish(t, "done", skill.message);
          return;
        }
        t.skill = skill;
        t.activity = startLocal(
          t.activity,
          "builtin",
          skill.kind === "draft" ? "draft_purchase_order" : "find_work_skill",
        );
        recordUse?.("builtin");
        finish(t, "done", skill.message);
        return;
      }
      if (route === "task" && scheduling) {
        t.scheduling = true;
        t.source = "local";
        status(t, "할 일과 날짜 확인", "planning");
        const response = await scheduling.execute(() => current(t));
        if (!current(t)) return;
        t.taskAction = response.action;
        // Only a task parsed from this user's request can supply a title.
        // Suggestions inferred later from model output never take this path.
        if (topic === "task" && response.action && !response.action.error) {
          t.titleSource = "task";
          updateTitle(h.current);
        }
        if (response.ran) {
          t.activity = startLocal(
            t.activity,
            "builtin",
            response.listed ? "list_today_tasks" : "add_today_task",
          );
          if (response.action?.error)
            t.activity = closeCalls(t.activity, "failed");
          else recordUse?.(response.listed ? "builtin" : "schedule");
        }
        finish(t, "done", response.message);
        return;
      }
      // These built-ins stay local even with an enterprise source selected.
      if (route === "builtin" && plan === "list") {
        t.source = "local";
        const p = await load();
        if (!current(t)) return;
        const common = p.track === "cloud";
        const gateway = seohanEntry(p);
        const companies = common
          ? (options?.company?.directory?.(p) ?? [])
          : [];
        const entries = common ? (gateway ? [gateway] : []) : p.approved;
        const tools = entries.flatMap((e: Entry) =>
          (e.readOnlyTools || []).map(
            (name) => e.name + " · " + (toolLabel(name) ?? name),
          ),
        );
        finish(
          t,
          "done",
          [
            "생산 달성률 계산 · 이 PC",
            ...(options?.factor
              ? [
                  "확인 질문 · 요청이 모호할 때 방향과 조건 확인",
                  "일정과 업무 기준 제안 · 직접 확인한 뒤에만 저장",
                ]
              : []),
            ...(options?.tasks
              ? ["오늘 할 일 · 오늘과 내일 일정 확인, 일정 추가와 알림"]
              : []),
            ...(options?.skills
              ? [
                  "업무 스킬 · 저장한 양식 검색과 초안 작성",
                  "/스킬 검색어 · 관련 스킬 찾기 · /발주 예시 양식 열기",
                ]
              : []),
            ...(fieldPC(p) ? [fieldTools] : []),
            ...companies.map(
              (c) =>
                c.name +
                " · 기업 데이터 조회 · " +
                (c.connected ? "연결됨 · 읽기 전용" : "승인됨 · 연결 필요"),
            ),
            ...(common && !companies.length && !gateway
              ? ["현재 승인된 기업 MCP가 없습니다."]
              : []),
            ...(tools.length
              ? [
                  "관리자가 승인한 도구 · 연결 상태와 실행 권한은 별도로 확인합니다.",
                  ...tools,
                ]
              : []),
            ...(gateway?.readOnlyTools?.includes("seohan_catalog")
              ? ["‘서한 MCP 지표 목록’으로 조회 가능한 월과 범위를 확인하세요."]
              : []),
            common
              ? "기업 데이터 연결은 환경설정 → MCP 및 플러그인에서 관리하세요."
              : "서버별 도구 목록은 환경설정 → 플러그인 → 내 연결에서 조회하세요.",
          ].join("\n"),
        );
        return;
      }
      if (route === "builtin" && plan && plan !== "list") {
        approve(t, plan);
        return;
      }
      if (route === "claude" || route === "run") {
        if (!options?.claude) {
          t.needsAccount = true;
          return finish(t, "setup", "이 FACTOR 버전에서 사용 중지");
        }
        // In the conversation of an automation the latest result goes along,
        // once the user allows it in a Windows prompt.
        if (runs) {
          const session = runs.share(h.current);
          // A failed or interrupted rerun must never attach an older result.
          if (t.run && h.current.share !== false && session !== t.run.session)
            return finish(
              t,
              "failed",
              "이번 실행 결과를 확인하지 못했습니다. 질문은 전송하지 않았습니다.",
            );
          t.share = session;
        }
        return await beginClaude(t, options.claude, h.current.id);
      }
      if (route === "setup-gateway") {
        t.seohan = "setup";
        t.needsConnector = profile.value?.track === "cloud";
        return finish(
          t,
          "setup",
          "서한 지표 MCP를 등록한 뒤 입력창에서 ‘서한 지표’를 선택하세요. 질문을 전송하지 않았습니다.",
        );
      }
      if (route === "gateway") {
        t.enterprise = "gateway";
        t.seohan = "setup";
        const fresh = seohanEntry(await load());
        if (!current(t)) return;
        if (!fresh) {
          finish(
            t,
            "setup",
            profile.value?.track === "seohan" || profile.value?.managedCompanies
              ? "서한 MCP의 유효한 승인 설정이 없어 질문을 전송하지 않았습니다. 관리자가 정책을 배포하면 내 연결에서 정책을 새로고침하세요."
              : "서한 MCP는 서한 업무 공간에서만 사용할 수 있습니다. 질문은 전송하지 않았습니다.",
          );
          return;
        }
        if (options?.registered && !(await options.registered())) {
          if (!current(t)) return;
          t.needsConnector = true;
          return finish(
            t,
            "setup",
            "서한 지표 MCP를 먼저 등록하세요. 질문은 전송하지 않았습니다.",
          );
        }
        if (!current(t)) return;
        const read = directPlan(question, fresh, prev);
        t.seohan = read.tool as Turn["seohan"];
        if (read.tool === "seohan_query") lookups.delete(h.current.id);
        // The selected gateway already has a native grant for exactly its
        // signed monthly reads. Never extend it to an inferred destination.
        if (target === "gateway" && options?.registered) {
          t.source = "mcp";
          return execute(t, read);
        }
        approve(t, read);
        return;
      }
      if (route === "company") {
        t.enterprise = "company";
        const plan = options?.company?.plan(question);
        if (!plan) {
          t.needsConnector = true;
          return finish(
            t,
            "setup",
            "기업 MCP를 먼저 연결하세요. 질문을 전송하지 않았습니다.",
          );
        }
        return companyRead(t, plan, true);
      }
      if (route === "review") {
        const read =
          profile.value?.track === "cloud"
            ? options?.company?.plan(question)
            : undefined;
        if (read?.tool === "ask_factory") {
          t.enterprise = "company";
          return companyRead(t, read, false);
        }
        t.needsConnector = true;
        return finish(
          t,
          "setup",
          "사내 자료를 조회하려면 기업 MCP를 연결해 주세요. 질문은 전송하지 않았습니다.",
        );
      }
      if (route === "factor" && options?.factor) {
        if (parent?.clarification) {
          parent.clarification.status = "answered";
          t.clarifiedBy = parent.id;
          if (topic === "refine") {
            t.titleSource = "question";
            updateTitle(h.current);
          }
        }
        return await beginFactor(t, options.factor);
      }
      if (route !== "report")
        return finish(
          t,
          "failed",
          "선택한 도구를 사용할 수 없습니다. 질문을 전송하지 않았습니다.",
        );
      t.enterprise = "report";
      const field = fieldPC(profile.value)
        ? fieldPlan(question, localReportPC(profile.value))
        : "report";
      const conversation = conversations.get(h.current.id);
      if (
        (field === "report" || field === "report-confirm") &&
        conversation &&
        h.authenticated &&
        localReportPC(profile.value)
      ) {
        const inputs = priorReportInputs(
          h.current.turns.slice(0, -1),
          question,
          (turn) => verifiedConversation.get(turn) === conversation,
        );
        if (inputs.length) t.reportInputs = inputs;
      }
      if (field === "report-confirm") {
        if (!h.authenticated || !conversations.has(h.current.id)) {
          return finish(
            t,
            "failed",
            "이 대화에 연결된 리포트 답변이 없습니다. 업무 대화에서 조회한 뒤 보고서를 요청하세요. 질문은 전송하지 않았습니다.",
          );
        }
        t.source = "server";
        return confirmSend(t, true);
      }
      if (field === "catalog" || field === "help")
        return prepareField(t, field);
      if (!profile.value?.api) {
        finish(
          t,
          "setup",
          profile.value?.track === "cloud"
            ? "클라우드 AI 계정은 준비 중입니다. 생산 계산과 MCP 도구 연결을 이용하세요."
            : "사내 AI를 사용하려면 환경설정에서 서버 주소를 적용해 주세요. 입력한 질문은 전송되지 않았습니다.",
        );
        return;
      }
      if (
        profile.value?.site &&
        field === "report" &&
        [...question].length > 2000
      ) {
        finish(
          t,
          "failed",
          "서한 리포트는 질문을 2,000자까지 처리합니다. 내용을 줄여 다시 보내세요. 질문은 전송하지 않았습니다.",
        );
        return;
      }
      t.source =
        field === "report"
          ? "server"
          : field.type === "read" || field.type === "workdays"
            ? "mcp"
            : "claude";
      if (!h.authenticated) {
        if (options?.registrationOnly) {
          t.source = "none";
          t.needsConnector = true;
          return finish(
            t,
            "setup",
            "MCP 및 플러그인에서 서한 리포트를 연결하세요. 이 질문은 전송하지 않았습니다.",
          );
        }
        if (field !== "report") pending = { field };
        status(t, "사내 로그인 · 최대 2분", "login");
        t.answer =
          "2분 안에 사내 계정으로 로그인한 뒤 이 창에서 질문 전송을 확인하세요.";
        timer = setTimeout(
          () => finish(t, "cancelled", "로그인 대기 시간이 만료되었습니다."),
          120000,
        );
        await openLogin();
        return;
      }
      if (field !== "report") return prepareField(t, field);
      await begin(t);
    } catch (e) {
      finish(t, "failed", e instanceof Error ? e.message : String(e));
    }
  }
  async function checkProposal(t: Turn, raw: string) {
    try {
      const p = await load();
      if (!current(t)) return;
      approve(t, parseProposal(raw, p, seenCalls));
    } catch {
      finish(
        t,
        "failed",
        "도구 요청이 승인 목록 또는 요청 형식과 일치하지 않아 실행하지 않았습니다.",
      );
    }
  }
  const channel = new Channel<ReportEvent>();
  function receive(e: ReportEvent) {
    if (e.type === "interrupted") {
      h.notice = e.text ?? "";
      return;
    }
    if (e.type === "reattach") {
      if (
        !h.authenticated ||
        e.generation !== generation ||
        h.busy ||
        !e.id ||
        h.threads.length
      )
        return;
      // The original report renderer still receives this turn. Never submit a
      // question during restoration. A fresh UI sees only the verified answer.
      h.current.title = "이전 질문의 답변";
      h.current.turns.push({
        id: e.id,
        question: h.current.title,
        answer: "",
        phase: "streaming",
        source: "server",
        steps: [],
        created: Date.now(),
        reattached: true,
      });
      remember(h.current);
      h.active = h.current.turns[0];
      h.busy = true;
      h.notice =
        "같은 세션에서 보낸 질문의 답변을 이어 받습니다. 도구 승인은 복원하지 않습니다.";
      void begin(h.active);
      return;
    }
    const t = h.active;
    if (e.type === "closed") {
      if (t?.phase === "login")
        finish(t, "cancelled", "로그인이 중단되었습니다.");
      return;
    }
    if (e.type === "identity") {
      const old = h.authenticated;
      const boundary =
        generation !== (e.generation ?? 0) || old !== !!e.signedIn;
      if (boundary && !options?.factor) {
        lookups.clear();
        if (t?.seohan && current(t) && e.signedIn) {
          if (["confirming", "running"].includes(t.phase))
            void cancelRequest(t.id).catch(() => {});
          finish(
            t,
            "cancelled",
            "세션이 바뀌어 조회를 중단했습니다. 다시 요청하세요.",
          );
        }
      }
      h.generation = generation = e.generation ?? 0;
      h.authenticated = !!e.signedIn;
      if (old && (!h.authenticated || (boundary && options?.factor))) {
        const hadHistory = h.threads.length > 0 || !!h.current.draft.trim();
        if (options?.factor) forgetCompany("report");
        else reset();
        seenCalls.clear();
        h.notice = options?.factor
          ? h.authenticated
            ? "리포트 계정이 바뀌어 이전 리포트 대화와 초안을 지웠습니다."
            : "리포트 연결을 해제했습니다. FACTOR 일반 대화와 할 일은 유지됩니다."
          : hadHistory
            ? "서한 리포트 연결이 종료되어 대화와 초안, 도구 결과를 지웠습니다. FACTOR 계정의 할 일은 유지됩니다."
            : "이 PC의 리포트 세션이 끝났습니다.";
      }
      if (!old && h.authenticated && t?.phase === "login" && current(t)) {
        clearTimeout(timer);
        if (pending && "field" in pending) {
          prepareField(t, pending.field);
          void invoke("focus_workspace").catch(() => {});
          return;
        }
        confirmSend(t);
        void invoke("focus_workspace").catch(() => {});
      }
      return;
    }
    if (
      !t ||
      !current(t) ||
      t.source !== "server" ||
      t.phase !== "streaming" ||
      t.id !== e.id ||
      e.generation !== generation
    )
      return;
    const text = e.text || "";
    if (e.type === "reset") {
      if (e.through !== undefined && e.through <= revision) return;
      if (text !== "prose") delete t.activity;
      if (t.timing) retractText(t.timing);
      wireText = "";
      t.answer = "";
      gap = !!t.reattached;
      revision = e.through ?? 0;
      status(t, "저장된 답변 확인 중", "streaming");
      return;
    }
    if (
      e.from !== undefined &&
      e.through !== undefined &&
      !["done", "error", "cancelled"].includes(e.type)
    ) {
      if (e.through <= revision) return;
      if (e.from !== revision + 1) {
        if (!gap) status(t, "빠진 답변 확인 중", "streaming");
        delete t.activity;
        if (t.timing) retractText(t.timing);
        wireText = "";
        t.answer = "";
        gap = true;
      }
      revision = e.through;
      if (gap) return;
    }
    const timing = t.timing;
    if (e.type === "activity") {
      if (!gap) t.activity = addTrace(t.activity, traceFromPacket(text));
      return;
    }
    if (e.type === "progress" && timing) {
      const label = mark(timing, text);
      if (label) {
        // Reflect the real connection stage without filling the task list
        // with one completed row for every network milestone.
        const last = t.steps.at(-1);
        if (
          last?.state === "active" &&
          ["request", "headers", "bytes", "retry"].includes(text)
        ) {
          last.label = text === "bytes" ? phases.headers : label;
        } else status(t, label, "streaming");
      }
    }
    if (e.type === "step" && text.trim()) {
      const label = publicStep(text);
      if (!label) return;
      if (timing) {
        timing.event ??= elapsed(timing);
        timing.detail = label;
      }
      if (t.steps.at(-1)?.label !== label) status(t, label, "streaming");
    }
    if (e.type === "delta") {
      wireText += text;
      t.answer = businessText(wireText, true);
      if (timing && timing.text === undefined && streamingProse(t.answer)) {
        mark(timing, "text");
        status(t, phases.text, "streaming");
      }
    }
    if (e.type === "error" || e.type === "cancelled")
      finish(
        t,
        e.type === "error" ? "failed" : "cancelled",
        businessText(text) || "질문이 중단되었습니다.",
      );
    if (e.type === "done") {
      clearTimeout(receiptTimer);
      if (
        !e.verified ||
        typeof e.text !== "string" ||
        typeof e.conversation !== "string" ||
        typeof e.proposal !== "string"
      ) {
        finish(t, "failed", "답변이 끝까지 전달되었는지 확인하지 못했습니다.");
        return;
      }
      if (e.repaired || gap || wireText !== text) {
        if (timing) {
          timing.repaired = true;
          if (wireText && !text.startsWith(wireText)) retractText(timing);
        }
        status(t, "원본 답변 복구", "streaming");
      }
      wireText = "";
      const display = businessText(text);
      if (e.preview !== undefined && !e.proposal) {
        const preview = parsePreview(e.preview, text);
        if (!preview) {
          finish(
            t,
            "failed",
            "리포트의 표와 질문 선택지를 확인하지 못했습니다.",
          );
          return;
        }
        t.preview = preview;
      }
      t.answer = t.preview ? stripMarks(display) : display;
      if (t.reportInputs && e.conversation !== conversations.get(h.current.id))
        delete t.reportInputs;
      if (e.conversation) {
        conversations.set(h.current.id, e.conversation);
        if (!e.proposal && !t.reattached)
          verifiedConversation.set(t, e.conversation);
      }
      if (timing && timing.text === undefined && streamingProse(t.answer))
        mark(timing, "text");
      if (timing) timing.end ??= elapsed(timing);
      recordUse?.("report", t.reattached ? undefined : timing);
      if (e.proposal && !t.reattached) {
        if (t.activity) t.activity = closeCalls(t.activity, "done");
        status(t, "서명된 도구 목록 확인", "planning");
        void checkProposal(t, e.proposal);
      } else
        finish(
          t,
          "done",
          (t.answer.trim() ? t.answer : "") ||
            (t.preview?.blocks.length
              ? "조회 결과입니다."
              : "텍스트 응답이 없습니다. 리포트 대화에서 자료를 확인하세요."),
        );
    }
  }
  channel.onmessage = receive;
  let listening = false;
  watch(
    () => profile.value?.track,
    (track) => {
      if (listening || (options?.factor && track !== "seohan")) return;
      listening = true;
      void invoke("subscribe_report", { sink: channel }).catch(() => {
        listening = false;
        h.error = "리포트 연결을 초기화하지 못했습니다. 앱을 다시 열어 주세요.";
      });
    },
    { immediate: true, flush: "sync" },
  );
  onUnmounted(reset);
  return h;
}

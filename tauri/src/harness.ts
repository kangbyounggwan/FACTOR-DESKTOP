import { Channel, invoke } from "@tauri-apps/api/core";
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
import type { Harness, Phase, Thread, Turn } from "./harness-contract";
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
): Harness {
  const first = thread();
  const conversations = new Map<string, string>();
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
  });
  // Drafts share the lifetime and retention limit of their own conversation.
  // Moving to an older conversation must not evict the one we are opening.
  function remember(item: Thread, protect?: string) {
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
      lookups.delete(removed);
    }
  }
  function keepDraft(protect?: string) {
    const t = h.current;
    if (t.turns.length) return;
    if (t.draft.trim()) {
      t.title = t.draft.trim().slice(0, 44);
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
    if (phase === "done" && localReportPC(profile.value)) {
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
    clearTimeout(receiptTimer);
  }
  function reset() {
    wireText = "";
    const t = h.active;
    if (t && h.busy) {
      if (t.phase === "streaming")
        void invoke("stop_chat", { id: t.id }).catch(() => {});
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
    lookups.clear();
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
        reset();
        if (hadHistory)
          h.notice =
            "연결 대상이 바뀌어 이 창의 할 일, 이전 대화, 초안과 도구 결과를 지웠습니다.";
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
  function approve(t: Turn, plan: Plan | SeohanPlan) {
    const direct = "direct" in plan ? plan.direct : undefined;
    const title = direct
      ? direct.title
      : plan.tool === "production_rate" && plan.entry.server.type === "builtin"
        ? "생산 달성률 계산"
        : plan.tool;
    pending = plan;
    t.source = plan.entry.server.type === "builtin" ? "local" : "mcp";
    t.approval = {
      title,
      destination: plan.entry.name + " · " + destination(plan.entry.server),
      detail: direct
        ? "Windows에서 승인한 뒤 브라우저에서 서한 MCP 계정으로 로그인하세요. 이 조회에만 인증을 사용하며 질문과 결과는 AI 서버로 보내지 않습니다."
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
                    : "SPC 자주검사 NG 건수와 항목 (NGYN 또는 OVYN이 Y인 행)",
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
    const external = "field" in plan || plan.entry.server.type !== "builtin";
    pending = undefined;
    delete t.approval;
    t.answer = external
      ? "Windows 확인 창에서 2분 안에 대상과 입력값을 확인하세요. 아니오 또는 Esc로 취소할 수 있습니다."
      : "";
    status(
      t,
      external ? "Windows 확인 창 대기" : "도구 실행",
      external ? "confirming" : "running",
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
  async function send(question: string) {
    question = question.trim();
    if (h.busy || !question) return;
    if (/\bBearer\s+\S+|\beyJ[\w-]{5,}\.[\w-]+\.[\w-]+/i.test(question)) {
      h.error =
        "인증 토큰을 질문에 넣지 마세요. 서한 MCP 로그인은 브라우저에서 진행합니다.";
      return;
    }
    if (question.length > 4000) {
      h.error = "질문은 4,000자까지 입력할 수 있습니다.";
      return;
    }
    h.error = "";
    h.notice = "";
    h.busy = true;
    pending = undefined;
    clearTimeout(receiptTimer);
    if (!h.current.turns.length) h.current.title = question.slice(0, 44);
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
    if (h.current.turns.length > 80) h.current.turns.shift();
    const t = h.current.turns.at(-1)!;
    h.active = t;
    status(t, "요청 확인", "planning");
    try {
      const prev = lookups.get(h.current.id);
      if (
        !fieldPC(profile.value) &&
        isSeohan(question, !!prev, !!seohanEntry(profile.value))
      ) {
        t.seohan = "setup";
        const fresh = seohanEntry(await load());
        if (!current(t)) return;
        if (!fresh) {
          finish(
            t,
            "setup",
            profile.value?.track === "seohan"
              ? "서한 MCP의 유효한 승인 설정이 없어 질문을 전송하지 않았습니다. 관리자가 정책을 배포하면 내 연결에서 정책을 새로고침하세요."
              : "서한 MCP는 서한 업무 공간에서만 사용할 수 있습니다. 질문은 전송하지 않았습니다.",
          );
          return;
        }
        const read = directPlan(question, fresh, prev);
        t.seohan = read.tool as Turn["seohan"];
        if (read.tool === "seohan_query") lookups.delete(h.current.id);
        approve(t, read);
        return;
      }
      const plan = parsePlan(question);
      if (plan === "list") {
        t.source = "local";
        const p = await load();
        if (!current(t)) return;
        const tools = p.approved.flatMap((e: Entry) =>
          (e.readOnlyTools || []).map((name) => e.name + " · " + name),
        );
        finish(
          t,
          "done",
          [
            "생산 달성률 계산 · 이 PC",
            ...(fieldPC(p) ? [fieldTools] : []),
            ...tools,
            ...(seohanEntry(p)?.readOnlyTools?.includes("seohan_catalog")
              ? ["‘서한 MCP 지표 목록’으로 조회 가능한 월과 범위를 확인하세요."]
              : []),
            "서버별 도구 목록은 환경설정 → 플러그인 → 내 연결에서 조회하세요.",
          ].join("\n"),
        );
        return;
      }
      if (plan) {
        approve(t, plan);
        return;
      }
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
      if (boundary) {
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
      if (old && !h.authenticated) {
        const hadHistory = h.threads.length > 0 || !!h.current.draft.trim();
        reset();
        seenCalls.clear();
        h.notice = hadHistory
          ? "세션이 끝나 이전 사용자의 할 일, 대화, 초안과 도구 결과를 이 창에서 지웠습니다."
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
  void invoke("subscribe_report", { sink: channel }).catch(() => {
    h.error = "리포트 연결을 초기화하지 못했습니다. 앱을 다시 열어 주세요.";
  });
  onUnmounted(reset);
  return h;
}

import { invoke, type Channel } from "@tauri-apps/api/core";
import { computed, ref, watch, onMounted, onUnmounted, type Ref } from "vue";
import { cancelRequest, type Profile, type Entry } from "./api";
import type { Plan } from "./planner";
import { parsePreview, stripMarks } from "./graph-preview";
import { businessText } from "./business-copy.mjs";
import { projectCompanyPreview } from "./legacy-schema.mjs";
import { reportReadMessages, reportReadProblem } from "./report-read.mjs";

type Approved = Entry & { server: { type: "http"; url: string } };
type Answer = {
  answer?: unknown;
  cards?: unknown;
  clarification?: { message?: unknown } | null;
};
const invalid =
  "기업 MCP 응답을 확인할 수 없습니다. 조회 조건과 연결 상태를 확인하세요.";

function reportConnectionError(reason: string) {
  switch (reason) {
    case "FACTOR_AUTH_EXPIRED":
      return "FACTOR 로그인이 만료되었습니다. 다시 로그인한 뒤 연결하세요.";
    case "FACTOR_AUTH_FORBIDDEN":
      return "FACTOR 로그인은 확인했습니다. 회사 자료 조회 권한은 관리자에게 요청하세요.";
    case "FACTOR_AUTH_BUSY":
      return "연결 요청이 많습니다. 잠시 후 다시 시도하세요.";
    case "FACTOR_AUTH_UPDATE":
      return "이 서버는 아직 FACTOR 계정 연결을 지원하지 않습니다. 관리자에게 서버 업데이트를 요청하세요.";
    case "FACTOR_AUTH_UNAVAILABLE":
      return "FACTOR 인증 서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.";
    default:
      return reason.startsWith("MCP_TIMEOUT:")
        ? "연결 시간이 초과되었습니다. FACTOR 계정으로 다시 연결하세요."
        : "리포트 서버에 연결하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도하세요.";
  }
}

export function approvedCompanies(p?: Profile, now = Date.now()): Approved[] {
  if (
    !p?.policyKey ||
    p.policyStatus !== "valid" ||
    !p.policyExpiresAt ||
    p.policyExpiresAt * 1000 <= now
  )
    return [];
  return p.approved.filter(
    (e): e is Approved =>
      e.server.type === "http" &&
      e.server.url.startsWith("https://") &&
      !e.seohanOAuth &&
      e.readOnlyTools?.length === 1 &&
      e.readOnlyTools[0] === "ask_factory" &&
      p.approved.filter(
        (x) =>
          x.server.type === "http" &&
          e.server.type === "http" &&
          x.server.url === e.server.url,
      ).length === 1,
  );
}

/** What a company connection opens to the user's own Claude: its name and
 * its reads, each by name and title. */
export type ClaudeData = {
  name: string;
  allowed: boolean;
  tools: { name: string; title: string }[];
};
export function claudeData(value: unknown): ClaudeData | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { name, tools } = value as { name?: unknown; tools?: unknown };
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 192 ||
    !Array.isArray(tools) ||
    !tools.length ||
    tools.length > 8
  )
    return null;
  const list = tools.flatMap((t) => {
    const { name, title } = (t ?? {}) as { name?: unknown; title?: unknown };
    return typeof name === "string" &&
      /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name) &&
      typeof title === "string" &&
      title.length <= 40
      ? [{ name, title }]
      : [];
  });
  return list.length === tools.length
    ? {
        name,
        tools: list,
        allowed: (value as { allowed?: unknown }).allowed === true,
      }
    : null;
}

class ReportReadError extends Error {}

export function companyAnswer(value: Answer, question?: string) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.answer !== "string" ||
    value.answer.length > 131072
  )
    throw Error(invalid);
  const raw =
    value.answer.trim() ||
    (typeof value.clarification?.message === "string"
      ? value.clarification.message.trim()
      : "");
  // Older native bridges send {message:null,examples:[]} even for a
  // regular reply. Validate the actual answer and cards independently of
  // any accompanying suggestions. A prompt-only reply has no answer body.
  if (question) {
    const problem = reportReadProblem(question, value.answer, value.cards);
    if (problem) throw new ReportReadError(reportReadMessages[problem]);
  }
  const answer = businessText(raw);
  const preview = parsePreview(
    projectCompanyPreview(value.cards, value.clarification),
    answer,
  );
  if (
    !preview ||
    (!answer && !preview.blocks.length && !preview.choices.length)
  )
    throw Error(invalid);
  return { text: stripMarks(answer), preview };
}

// Registration tokens live in native memory for one account only. The shell
// can name a signed server, but never reads a secret back or includes it in
// a conversation. Check the same origin again when approval actually arrives.
export function useCompanyChat(
  profile: Ref<Profile | undefined>,
  generation: number,
) {
  const checked = ref(Date.now());
  const entries = computed(() =>
    approvedCompanies(profile.value, checked.value),
  );
  const options = computed(() =>
    entries.value.map((e) => ({
      id: e.server.url,
      name: e.name,
      url: e.server.url,
      factorLogin: !!e.reportLogin,
      sharesReads: !!e.claudeTools?.length,
      readScope: e.claudeTools ?? [],
      // Consent is only valid for the displayed account, destination and policy.
      ...(e.reportLogin
        ? {
            expiresAt: profile.value?.policyExpiresAt ?? 0,
            clientId: e.reportLogin.clientId,
          }
        : {}),
    })),
  );
  const selected = ref("");
  const claude = ref<ClaudeData | null>(null);
  // Registration only proves identity and tool discovery. Keep a separate
  // in-memory outcome for this connection, never a question or response.
  const lastRead = ref<"none" | "received" | "failed">("none");
  watch(
    selected,
    () => {
      // Never advertise the prior company's grant while a new status
      // request is in flight.
      claude.value = null;
      lastRead.value = "none";
    },
    { flush: "sync" },
  );
  const connected = computed(() =>
    options.value.find((e) => e.url === selected.value),
  );
  const busy = ref(false),
    error = ref("");
  let seq = 0,
    id = "",
    alive = true,
    asked = 0;
  let forgetting = false;
  async function readClaude(forget = false) {
    if (forgetting || !alive) return;
    forgetting = forget;
    const turn = ++asked;
    let found: ClaudeData | null = null;
    if (selected.value || forget)
      try {
        found = claudeData(
          await invoke<unknown>("company_claude", { generation, forget }),
        );
      } catch {
        /* no reads for Claude */
      }
    forgetting = false;
    if (turn === asked && alive) claude.value = selected.value ? found : null;
  }
  async function check() {
    if (busy.value || !alive) return;
    checked.value = Date.now();
    const turn = ++seq;
    if (!entries.value.length && !selected.value) return;
    let url: string | null = null;
    try {
      url = await invoke<string | null>("company_connection", {
        action: "status",
        generation,
        server: null,
        token: null,
        requestId: null,
      });
    } catch {
      /* unknown state must not authorize a query */
    }
    if (turn === seq && alive) {
      if (!url && connected.value?.factorLogin && !error.value)
        error.value =
          "리포트 연결이 종료되었습니다. MCP 및 플러그인에서 FACTOR 계정으로 다시 연결하세요.";
      selected.value = url || "";
    }
    void readClaude();
  }
  function cancel() {
    if (id) void cancelRequest(id).catch(() => {});
  }
  async function change(
    action: "register" | "disconnect",
    url: string,
    token?: string,
  ) {
    if (busy.value || !alive || (action === "register" && selected.value))
      return;
    const entry = approvedCompanies(profile.value).find(
      (e) => e.server.url === url,
    );
    if (!entry) {
      error.value = "승인된 기업 MCP 목록을 새로고침하세요.";
      return;
    }
    if (
      action === "register" &&
      !!entry.reportLogin !== (token === undefined)
    ) {
      error.value = "로그인 방식이 변경되었습니다. 승인 정책을 새로고침하세요.";
      return;
    }
    const turn = ++seq;
    busy.value = true;
    error.value = "";
    id = action === "register" ? crypto.randomUUID() : "";
    try {
      const result = await invoke<string | null>("company_connection", {
        action,
        generation,
        server: entry.server,
        token: token ?? null,
        requestId: id || null,
      });
      if (turn !== seq || !alive) return;
      if (action === "register" ? result !== url : result !== null)
        throw Error();
      selected.value = result ?? "";
      void readClaude();
    } catch (e) {
      if (turn === seq && alive) {
        const reason = String(e);
        error.value = reason.includes("취소")
          ? "등록을 취소했습니다."
          : action === "disconnect"
            ? "기업 MCP 연결을 해제하지 못했습니다. 다시 시도하세요."
            : !entry.reportLogin
              ? "기업 MCP를 연결하지 못했습니다. 토큰과 데이터 조회 권한을 확인하세요."
              : reportConnectionError(reason);
      }
    } finally {
      if (turn === seq) {
        busy.value = false;
        id = "";
        if (error.value) void check();
      }
    }
  }
  function plan(question: string): Plan | undefined {
    if (busy.value || !alive) return;
    const entry = approvedCompanies(profile.value).find(
      (e) => e.server.url === selected.value,
    );
    if (entry) return { entry, tool: "ask_factory", args: { question } };
  }
  // A policy entry alone says nothing about the account's connection.
  // This view uses the existing local selection. It never contacts a server.
  function directory(current: Profile) {
    return approvedCompanies(current).map((entry) => ({
      name: entry.name,
      connected: alive && !busy.value && entry.server.url === selected.value,
    }));
  }
  async function query(
    approved: Plan,
    requestId: string,
    started: Channel<string>,
    reportThread: string,
  ) {
    const question = approved.args.question;
    const current = typeof question === "string" ? plan(question) : undefined;
    const server = approved.entry.server;
    if (
      !current ||
      approved.tool !== current.tool ||
      server.type !== "http" ||
      current.entry.server.type !== "http" ||
      server.url !== current.entry.server.url ||
      current.entry.name !== approved.entry.name
    )
      throw Error("기업 MCP를 다시 선택해 주세요.");
    try {
      const reply = await invoke<Answer>("company_query", {
        generation,
        requestId,
        server,
        question,
        started,
        // No desktop thread id, history or personal context goes to a tool.
        ...(current.entry.reportLogin ? { reportThread } : {}),
      });
      if (!alive || selected.value !== server.url) throw Error();
      const answer = companyAnswer(
        reply,
        current.entry.reportLogin && typeof question === "string"
          ? question
          : undefined,
      );
      lastRead.value = "received";
      return answer;
    } catch (e) {
      const cancelled =
        typeof e === "string" &&
        (e.startsWith("MCP_CANCELLED:") || e === "실행을 취소했습니다.");
      if (!cancelled && alive && selected.value === server.url)
        lastRead.value = "failed";
      void check();
      if (e instanceof ReportReadError) throw e;
      if (typeof e === "string") {
        if (approved.entry.reportLogin) {
          if (e.startsWith("REPORT_LOGIN_REQUIRED:")) {
            error.value =
              "리포트 인증이 만료되었습니다. MCP 및 플러그인에서 FACTOR 계정으로 다시 연결하세요.";
            throw Error(error.value);
          }
          if (e.startsWith("REPORT_CHAT_DENIED:"))
            throw Error(
              "채팅 서버가 리포트 인증을 거부했습니다. 관리자에게 리포트와 채팅 서버의 인증 설정 확인을 요청하세요.",
            );
          if (e.startsWith("REPORT_CHAT_FAILED:"))
            throw Error(
              "기업 MCP 인증을 통과했지만 리포트 서버가 답변 생성을 완료하지 못했습니다. 문제가 계속되면 관리자에게 리포트 서버 점검을 요청하세요.",
            );
          if (e.startsWith("REPORT_SOURCE_MISSING:"))
            throw Error(reportReadMessages.blocked_source);
          if (e.startsWith("REPORT_SOURCE_FAILED:"))
            throw Error(reportReadMessages.source_error);
          if (e.startsWith("REPORT_UNVERIFIED:"))
            throw Error(
              "리포트에서 답변의 근거를 확인하지 못했습니다. 조회할 기간과 항목을 구체적으로 입력해 주세요.",
            );
          if (e.startsWith("REPORT_THROTTLED:"))
            throw Error("조회 요청이 많습니다. 잠시 뒤 다시 시도하세요.");
        }
        if (e.startsWith("MCP_OUTCOME_UNKNOWN:"))
          throw Error(
            "MCP_OUTCOME_UNKNOWN: 기업 MCP의 응답을 받지 못했습니다. 처리 여부를 확인하세요.",
          );
        if (cancelled) throw Error("MCP_CANCELLED: 기업 조회를 취소했습니다.");
      }
      throw Error(invalid);
    }
  }
  watch(
    profile,
    () => {
      void check();
    },
    { immediate: true },
  );
  const refresh = () => {
    if (entries.value.length || selected.value) void check();
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => {
    timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
  });
  onUnmounted(() => {
    alive = false;
    seq++;
    cancel();
    clearInterval(timer);
    window.removeEventListener("focus", refresh);
  });
  return {
    options,
    connected,
    lastRead,
    claude,
    readClaude,
    busy,
    error,
    plan,
    directory,
    query,
    cancel,
    check,
    register: (url: string, token?: string) => change("register", url, token),
    disconnect: () => change("disconnect", selected.value),
  };
}
export type CompanyClient = Pick<
  ReturnType<typeof useCompanyChat>,
  "plan" | "query" | "directory"
>;

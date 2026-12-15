import type { DiagnosticKey, Profile, Check } from "./api";
import { checksFor, supportText, type DiagnosticState } from "./diagnostics";
import { seohanEntry } from "./seohan";

type Tone = "idle" | "ok" | "warn";
type Status = { state: string; detail: string; tone: Tone };
type Row = Status & { key: DiagnosticKey; label: string; ms: number | null };
export type SiteStatusModel = {
  authenticated: boolean;
  route: "history" | "chat" | undefined;
  busy: boolean;
  opening: boolean;
  error: string;
  time: string;
  date: string;
  title: string;
  guidance: string;
  tone: Tone;
  score: string;
  support: string;
  endpoints: { label: string; value: string }[];
  rows: Row[];
  mcp: Status;
};

const ready: Record<DiagnosticKey, string> = {
  login: "서한 게이트웨이가 응답했습니다.",
  methods: "사번 로그인을 지원합니다.",
  report: "채팅 서버가 응답했습니다.",
  ticket: "서버에 인증 키가 설정돼 있습니다.",
  chat: "서버에 모델 키가 설정돼 있습니다.",
};

function connectionProblem(c: Check): string {
  switch (c.code) {
    case "network":
      return "사내망 연결과 서버 인증서를 확인하세요.";
    case "timeout":
      return "8초 안에 서버가 응답하지 않았습니다.";
    case "redirect":
      return "다른 페이지로 이동했습니다. 연결 주소를 확인하세요.";
    case "format":
    case "size":
      return "서버 응답 형식을 확인할 수 없습니다.";
    case "transfer":
      return "응답 수신이 중간에 끊겼습니다.";
    case "http":
      if (c.status === 403 || c.status === 401) return "접근이 거부됐습니다.";
      if (c.status === 404) return "요청한 경로를 찾을 수 없습니다.";
      if (c.status === 429) return "요청이 많습니다. 잠시 후 다시 시도하세요.";
      return "서버에서 오류를 반환했습니다.";
    case "disabled":
    case "groupware":
      return "사번 로그인을 사용할 수 없습니다.";
    case "serviceUnavailable":
      return "채팅 서비스가 준비되지 않았습니다.";
    default:
      return "관리자에게 진단 요약을 전달하세요.";
  }
}

function statusRow(
  key: DiagnosticKey,
  label: string,
  diagnostic: DiagnosticState,
): Row {
  const { report, busy } = diagnostic;
  const base = { key, label, ms: null };
  if (!report)
    return {
      ...base,
      tone: "idle",
      state: busy ? "진단 중" : "미확인",
      detail: "",
    };
  const c = report.results[key];
  // One /healthz request supplies the service and two flags. Never repeat
  // transport success as evidence of a working credential or a model call.
  if (key === "ticket" || key === "chat") {
    if (
      !report.results.report.ok ||
      (!c.ok &&
        c.code !== (key === "ticket" ? "ticketMissing" : "modelMissing"))
    )
      return {
        ...base,
        tone: "idle",
        state: "미확인",
        detail: !report.results.report.ok
          ? ""
          : "서버가 설정 상태를 보내지 않았습니다.",
      };
    if (c.ok)
      return { ...base, tone: "ok", state: "설정됨", detail: ready[key] };
    return {
      ...base,
      tone: "warn",
      state: "설정 필요",
      detail:
        key === "ticket"
          ? "채팅 인증 키가 적용되지 않았습니다."
          : "AI 모델 키가 적용되지 않았습니다.",
    };
  }
  return {
    ...base,
    ms: c.status !== null ? c.elapsedMs : null,
    tone: c.ok ? "ok" : "warn",
    state: c.ok ? "정상" : c.code === "timeout" ? "시간 초과" : "확인 필요",
    detail: c.ok ? ready[key] : connectionProblem(c),
  };
}

function policy(profile: Profile, access: boolean): Status {
  if (access && seohanEntry(profile))
    return {
      tone: "ok",
      state: "승인됨",
      detail: "플러그인에서 서버 연결과 별도 로그인을 확인하세요.",
    };
  if (
    profile.policyStatus === "expired" ||
    (profile.policyExpiresAt != null &&
      profile.policyExpiresAt * 1000 <= Date.now())
  )
    return {
      tone: "warn",
      state: "승인 만료",
      detail: "관리자에게 승인 갱신을 요청하세요.",
    };
  if (
    profile.policyStatus &&
    !["valid", "missing", "validEmpty"].includes(profile.policyStatus)
  )
    return {
      tone: "warn",
      state: "확인 필요",
      detail: "플러그인에서 승인 파일을 확인하세요.",
    };
  return {
    tone: "idle",
    state: "승인 필요",
    detail: "사내 지표를 조회하려면 별도 승인이 필요합니다.",
  };
}

type Overview = Pick<SiteStatusModel, "tone" | "title" | "guidance">;
function overview(
  diagnostic: DiagnosticState,
  authenticated: boolean,
): Overview {
  const { report, busy, error } = diagnostic;
  if (busy)
    return {
      tone: "idle",
      title: "서버 상태를 확인하고 있습니다",
      guidance: "질문과 계정 정보는 전송하지 않습니다.",
    };
  if (error)
    return {
      tone: "warn",
      title: "진단을 완료하지 못했습니다",
      guidance: "잠시 후 다시 진단하세요.",
    };
  if (!report)
    return {
      tone: "idle",
      title: "서버 연결을 확인해 주세요",
      guidance: "주소가 적용됐습니다. 연결 진단으로 서버 상태를 확인하세요.",
    };
  const r = report.results;
  if (!r.login.ok && !r.methods.ok && !r.report.ok)
    return {
      tone: "warn",
      title: "사내 서버 연결을 확인해 주세요",
      guidance:
        "사내망에 연결한 후 다시 진단하세요. 생산 계산기는 이 PC에서 계속 사용할 수 있습니다.",
    };
  if (!r.methods.ok)
    return {
      tone: "warn",
      title: "보고서 로그인을 확인해 주세요",
      guidance:
        "보고서와 업무 대화에는 사번 로그인이 필요합니다. 관리자에게 진단 요약을 전달하세요.",
    };
  if (!r.report.ok)
    return {
      tone: "warn",
      title: "채팅 서버를 확인해 주세요",
      guidance:
        "채팅 인증과 AI 모델 설정을 확인할 수 없습니다. 잠시 후 다시 진단하세요.",
    };
  if (!r.ticket.ok || !r.chat.ok) {
    const needs = [
      r.ticket.code === "ticketMissing" ? "채팅 인증" : "",
      r.chat.code === "modelMissing" ? "AI 모델" : "",
    ].filter(Boolean);
    if (needs.length)
      return {
        tone: "warn",
        title: "업무 대화를 시작할 수 없습니다",
        guidance:
          "관리자에게 진단 요약을 보내 " +
          needs.join("과 ") +
          " 설정을 요청하세요.",
      };
    return {
      tone: "warn",
      title: "채팅 설정을 확인할 수 없습니다",
      guidance:
        "관리자에게 진단 요약을 전달해 채팅 서버의 상태 응답을 확인하세요.",
    };
  }
  if (!r.login.ok)
    return {
      tone: "warn",
      title: "서한 게이트웨이를 확인해 주세요",
      guidance:
        "보고서 API와 채팅 서버는 응답했습니다. 게이트웨이 상태를 다시 확인하세요.",
    };
  return {
    tone: "ok",
    title: "서버 상태 확인을 마쳤습니다",
    guidance: authenticated
      ? "공개 상태만 확인했습니다. 로그인한 계정의 보고서 조회와 채팅 인증은 실제 요청할 때 확인합니다."
      : "공개 상태만 확인했습니다. 보고서 조회와 채팅 인증은 사번 로그인 후 실제 요청할 때 확인합니다.",
  };
}

export function siteStatus(
  profile: Profile,
  diagnostic: DiagnosticState,
  authenticated: boolean,
  opening: boolean,
  access: boolean,
): SiteStatusModel {
  const { report, busy, error } = diagnostic;
  const local =
    profile.site &&
    profile.api === "http://127.0.0.1:8765/rapi" &&
    profile.chat === "http://127.0.0.1:8765/chat-api";
  const rows = checksFor(true).map(({ key, title }) =>
    statusRow(key, title.replace(/ 설정$/, ""), diagnostic),
  );
  if (local) {
    rows[0].label = "현장 리포트";
    if (rows[0].tone === "ok")
      rows[0].detail = "이 PC의 리포트가 응답했습니다.";
    else if (rows[0].tone === "warn")
      rows[0].detail = "이 PC에서 실행 중인 리포트를 확인하세요.";
  }
  const date = report?.date ?? "";
  const r = report?.results;
  const chatUnavailable = r && (!r.report.ok || !r.ticket.ok || !r.chat.ok);
  const passed = rows.filter((r) => r.tone === "ok").length;
  const status = overview(diagnostic, authenticated);
  if (local && !busy && !error) {
    if (!r) {
      status.title = "현장 리포트 연결을 확인해 주세요";
      status.guidance =
        "이 PC에서 실행 중인 리포트만 진단합니다. 사번으로 로그인한 뒤 질문할 수 있습니다.";
    } else if (!r.methods.ok && !r.login.ok) {
      status.title = "현장 리포트를 확인해 주세요";
      status.guidance =
        "이 PC에서 리포트가 실행 중인지 확인하고 다시 진단하세요.";
    } else if (r.methods.ok && !r.report.ok && r.report.status === 404) {
      status.title = "채팅 상태를 확인할 수 없습니다";
      status.guidance =
        "현장 리포트가 채팅 상태 확인 경로를 제공하지 않습니다. 로그인 후 업무 대화에서 응답을 확인하세요.";
    } else if (status.title.includes("게이트웨이")) {
      status.title = "현장 리포트 화면을 확인해 주세요";
      status.guidance =
        "보고서 API와 채팅 서버가 응답했습니다. 이 PC의 리포트 시작 화면을 확인하세요.";
    }
  }
  return {
    ...status,
    route:
      r && !r.methods.ok
        ? undefined
        : local && r?.report.status === 404
          ? "chat"
          : chatUnavailable
            ? "history"
            : "chat",
    authenticated,
    busy,
    opening,
    error,
    date,
    time: date
      ? new Date(date).toLocaleTimeString("en-GB", { hour12: false })
      : "",
    score: report ? rows.length + "개 중 " + passed + "개 통과" : "",
    support:
      report && !busy
        ? supportText(report, profile.verification, Boolean(local))
        : "",
    endpoints: [
      { label: "보고서 API", value: profile.api || "미설정" },
      { label: "채팅 API", value: profile.chat || "미설정" },
      { label: "파일 스토리지", value: profile.storage || "미설정" },
    ],
    rows,
    mcp: local
      ? {
          tone: "idle",
          state: "현장 전용",
          detail:
            "표와 차트는 리포트 대화를 거칩니다. LMS·SPC 직접 검산은 현장 수집기 승인이 필요합니다.",
        }
      : policy(profile, access),
  };
}

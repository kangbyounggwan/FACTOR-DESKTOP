import { reactive, watch, type Ref } from "vue";
import {
  diagnose,
  type Check,
  type Diagnostics,
  type DiagnosticKey,
  type Finding,
  type Profile,
} from "./api";
import { version } from "../package.json";

export const checks: {
  key: DiagnosticKey;
  title: string;
  path: string;
  method: "POST" | "GET";
  headers: string;
  verified: string;
}[] = [
  {
    key: "methods",
    title: "로그인 방식",
    path: "/api/reports/v1/auth/methods",
    method: "GET",
    headers: "Content-Type",
    verified: "사번 로그인을 지원합니다.",
  },
  {
    key: "login",
    title: "사번 로그인",
    path: "/api/reports/v1/auth/login",
    method: "POST",
    headers: "Content-Type",
    verified: "로그인 요청을 허용합니다.",
  },
  {
    key: "report",
    title: "보고서 이력",
    path: "/api/reports/v1/runs",
    method: "GET",
    headers: "Authorization, Content-Type",
    verified: "이력 조회 요청을 허용합니다.",
  },
  {
    key: "ticket",
    title: "채팅 통행증",
    path: "/api/reports/v1/auth/chat-token",
    method: "GET",
    headers: "Authorization",
    verified: "통행증 발급 요청을 허용합니다.",
  },
  {
    key: "chat",
    title: "채팅 전송",
    path: "/api/chat/v2/stream",
    method: "POST",
    headers: "Authorization, Content-Type",
    verified: "채팅 전송 요청을 허용합니다.",
  },
];

const siteChecks: typeof checks = [
  {
    key: "login",
    title: "서한 게이트웨이",
    path: "/report/healthz",
    method: "GET",
    headers: "",
    verified: "보고서 게이트웨이가 응답했습니다.",
  },
  {
    key: "methods",
    title: "보고서 API",
    path: "/report/rapi/api/reports/v1/auth/methods",
    method: "GET",
    headers: "",
    verified: "사번 로그인을 지원합니다.",
  },
  {
    key: "report",
    title: "채팅 서버",
    path: "/report/chat-api/healthz",
    method: "GET",
    headers: "",
    verified: "채팅 서버가 응답했습니다.",
  },
  {
    key: "ticket",
    title: "채팅 인증 설정",
    path: "/report/chat-api/healthz",
    method: "GET",
    headers: "",
    verified: "서버에 통행증 검증 키가 설정돼 있습니다.",
  },
  {
    key: "chat",
    title: "AI 모델 설정",
    path: "/report/chat-api/healthz",
    method: "GET",
    headers: "",
    verified: "서버에 모델 키가 설정돼 있습니다.",
  },
];
export const checksFor = (site?: boolean) => (site ? siteChecks : checks);
const findings: Record<Finding, string> = {
  ok: "통과",
  modelMissing:
    "채팅 서버에 모델 키가 적용되지 않았습니다. 관리자에게 ANTHROPIC_API_KEY 설정 확인을 요청하세요.",
  ticketMissing:
    "채팅 서버에 통행증 검증 키가 적용되지 않았습니다. 관리자에게 CHAT_SSO_SECRET 설정 확인을 요청하세요.",
  serviceUnavailable:
    "채팅 서버가 준비되지 않았습니다. 잠시 후 다시 진단하세요.",
  timeout: "8초 안에 응답이 없었습니다. 사내망에 연결한 뒤 다시 진단하세요.",
  network: "서버에 연결하지 못했습니다. 사내망, DNS와 인증서를 확인하세요.",
  redirect:
    "다른 주소로 이동하는 응답입니다. 관리자가 안내한 최종 HTTPS 주소를 사용하세요.",
  http: "서버 응답 코드와 접근 정책을 확인하세요.",
  origin:
    "서버의 CORS 허용 목록에 https://tauri.localhost가 있는지 확인하세요.",
  wildcard:
    "모든 출처(*)를 허용하고 있습니다. 앱 출처를 명시하도록 관리자에게 요청하세요.",
  method: "서버가 요청 방식을 명시적으로 허용하지 않습니다.",
  headers: "필요한 요청 헤더를 허용하지 않습니다.",
  transfer: "응답이 중간에 끊겼습니다. 연결 상태를 확인하고 다시 진단하세요.",
  size: "응답이 진단 한도인 16 KiB를 넘었습니다. 프록시 경로를 확인하세요.",
  format:
    "로그인 설정을 읽지 못했습니다. 보고서 API 경로와 응답 형식을 확인하세요.",
  groupware:
    "그룹웨어만 사용할 수 있습니다. 사번 로그인 제공 여부를 관리자에게 문의하세요.",
  disabled: "사번 로그인이 꺼져 있습니다. 관리자에게 문의하세요.",
};
export function explanation(check: Check, item: (typeof checks)[number]) {
  if (check.ok) return item.verified;
  if (check.code === "format" && item.path.endsWith("/healthz"))
    return "예상한 상태 응답을 받지 못했습니다. 서비스 경로와 배포 버전을 확인하세요.";
  if (check.code === "http") {
    if (check.status === 401 || check.status === 403)
      return check.preflight
        ? "사전 요청이 거부됐습니다. 프록시의 OPTIONS 허용 여부를 확인하세요."
        : "공개 로그인 정보 조회가 거부됐습니다. 사내망 접근 권한을 확인하세요.";
    if (check.status === 404 || check.status === 405)
      return "요청 경로가 없거나 지원되지 않습니다. 주소와 프록시 경로를 확인하세요.";
    if (check.status === 429)
      return "요청이 많습니다. 잠시 후 다시 진단하세요.";
    if (check.status && check.status >= 500)
      return "서버가 요청을 처리하지 못했습니다. 서비스 상태를 관리자에게 문의하세요.";
  }
  const reason = findings[check.code] || "다시 진단하세요.";
  if (check.code === "method") return reason + " (" + item.method + ")";
  if (check.code === "headers") return reason + " (" + item.headers + ")";
  return reason;
}
export type Inspection = { results: Diagnostics; date: string };

function validNumber(v: unknown, min: number, max: number) {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}
function validResults(data: Diagnostics) {
  return (
    !!data &&
    (data.site === undefined || typeof data.site === "boolean") &&
    checks.every(({ key }) => {
      const item = data[key];
      return (
        item &&
        typeof item.code === "string" &&
        Object.hasOwn(findings, item.code) &&
        item.ok === (item.code === "ok") &&
        (!item.ok ||
          (validNumber(item.status, 200, 299) &&
            item.preflight === (!data.site && key !== "methods"))) &&
        typeof item.preflight === "boolean" &&
        validNumber(item.elapsedMs, 0, 86400000) &&
        (item.status === null || validNumber(item.status, 100, 599))
      );
    })
  );
}
// The support text is built from fixed names, a closed set of codes and numbers.
// Neither raw server replies nor profile addresses are included.
export function supportText(
  inspection: Inspection,
  verification: boolean,
  local = false,
) {
  const { date, results } = inspection;
  if (!validResults(results)) throw Error("진단 형식 오류");
  const checkedAt = new Date(date).toISOString();
  return [
    "FACTOR " +
      version +
      " / Windows / " +
      (verification ? "서한 검증판" : "서한 사내망"),
    checkedAt,
    results.site
      ? local
        ? "서한 현장 PC · 로컬 리포트 공개 상태 조회"
        : "서한 전용 HTTPS · 공개 상태 조회"
      : "리포트 앱 출처 https://tauri.localhost",
    ...checksFor(results.site).map((item) => {
      const r = results[item.key];
      if (results.site && (item.key === "ticket" || item.key === "chat")) {
        const flag = item.key === "ticket" ? "chat_token" : "model_key";
        const missing =
          item.key === "ticket" ? "ticketMissing" : "modelMissing";
        const config =
          item.key === "ticket" ? "CHAT_SSO_SECRET" : "ANTHROPIC_API_KEY";
        const value = !results.report.ok
          ? "unknown"
          : r.ok
            ? "true"
            : r.code === missing
              ? "false"
              : "unknown";
        return [
          item.title,
          flag + "=" + value,
          r.code,
          ...(value === "false" ? [config + " 적용 확인"] : []),
        ].join(" | ");
      }
      return [
        local && item.key === "login" ? "현장 리포트" : item.title,
        r.preflight ? "OPTIONS (" + item.method + ")" : item.method,
        local
          ? item.key === "login"
            ? "/"
            : item.path.replace(/^\/report\//, "/")
          : item.path,
        r.status === null ? "응답 없음" : "HTTP " + r.status,
        r.code,
        r.elapsedMs + " ms",
      ].join(" | ");
    }),
    results.site
      ? "공개 상태를 조회했습니다. 실제 로그인 권한, 채팅 응답, 파일 저장소와 사내 MCP 연결은 별도 확인이 필요합니다."
      : "인증 전 연결 진단입니다. 계정 권한, 실제 전송과 스토리지는 별도 확인이 필요합니다.",
  ].join("\n");
}
export function useDiagnostics(profile: Ref<Profile | undefined>) {
  let generation = 0;
  const state = reactive({
    busy: false,
    report: null as Inspection | null,
    error: "",
    async run() {
      const p = profile.value;
      if (state.busy || p?.track !== "seohan" || !p.api || !p.chat) return;
      const own = ++generation;
      state.busy = true;
      state.error = "";
      // Keep only the last result for the same fixed site while refreshing.
      if (!p.site) state.report = null;
      try {
        const data = await diagnose();
        if (own !== generation) return;
        if (
          !validResults(data) ||
          Boolean(data.site) !== Boolean(profile.value?.site)
        )
          throw new Error("형식 오류");
        state.report = { results: data, date: new Date().toISOString() };
      } catch {
        if (own === generation) {
          state.report = null;
          state.error =
            p.site && p.api === "http://127.0.0.1:8765/rapi"
              ? "서한 현장 PC에서 리포트가 실행 중인지 확인하세요. 리포트를 다시 시작했다면 데스크톱을 닫고 다시 로그인하세요."
              : p.site
                ? "진단 결과를 받지 못했습니다. 문제가 계속되면 관리자에게 알려 주세요."
                : "진단 결과를 가져오지 못했습니다. 주소를 확인하고 다시 시도하세요.";
        }
      } finally {
        if (own === generation) state.busy = false;
      }
    },
  });
  watch(
    () =>
      JSON.stringify([
        profile.value?.identifier,
        profile.value?.site,
        profile.value?.api,
        profile.value?.chat,
        profile.value?.storage,
      ]),
    () => {
      generation++;
      state.busy = false;
      state.error = "";
      state.report = null;
    },
    { flush: "sync" },
  );
  return state;
}
export type DiagnosticState = ReturnType<typeof useDiagnostics>;

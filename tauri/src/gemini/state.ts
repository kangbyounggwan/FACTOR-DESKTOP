export interface Snapshot {
  cycle: number;
  remaining: number;
  extend: boolean;
  connecting: boolean;
  microphone: boolean;
  caption: string;
}
export const initial: Snapshot = {
  cycle: 0,
  remaining: 0,
  extend: false,
  connecting: true,
  microphone: false,
  caption: "",
};
export function clockLabel(seconds: number) {
  const s = Math.max(0, Math.min(900, Math.ceil(seconds)));
  return (
    String(Math.floor(s / 60)).padStart(2, "0") +
    ":" +
    String(s % 60).padStart(2, "0")
  );
}
export function warning(s: Snapshot) {
  return !s.connecting && s.remaining > 0 && s.remaining <= 60;
}
export const statusMessages: Record<string, string> = {
  NO_KEY:
    "저장한 키를 열지 못했습니다. 이 계정에 Gemini API 키를 다시 등록하세요.",
  KEY: "Gemini API 키를 확인하세요. Google AI Studio에서 발급한 키를 입력해 주세요.",
  ACCESS:
    "Google이 연결을 거부했습니다. 프로젝트의 Gemini API 사용 권한과 키 제한을 확인하세요.",
  NETWORK:
    "Google에 연결할 수 없습니다. 네트워크 상태를 확인한 뒤 다시 시도하세요.",
  SETUP:
    "Google이 세션 설정을 거부했습니다. 키와 Gemini Live 1 사용 가능 여부를 확인하세요.",
  MODEL: "이 프로젝트에서 Gemini Live 1을 사용할 수 없습니다.",
  PROTOCOL: "Gemini Live 응답을 읽지 못해 연결을 종료했습니다.",
  QUOTA: "Google 프로젝트의 사용 한도 또는 동시 접속 한도를 확인하세요.",
  TIMEOUT: "Google 연결 시간이 초과됐습니다. 잠시 후 다시 시도하세요.",
  NO_REPLY:
    "Google에 연결했지만 테스트 답변을 받지 못했습니다. 잠시 후 다시 시도하세요.",
  FACTOR_SESSION_EXPIRED: "FACTOR에 다시 로그인하세요.",
  TICKET: "라이브 상태 창을 열 수 없어 화면을 공유하지 않았습니다.",
  BUSY: "다른 연결을 정리하고 있습니다. 잠시 후 다시 시도하세요.",
  CLOSED: "Google이 라이브 연결을 종료했습니다. 다시 시작할 수 있습니다.",
  WINDOW:
    "공유할 앱 창 하나만 선택하세요. 전체 화면과 브라우저 탭은 공유하지 않습니다.",
  CAPTURE:
    "화면을 계속 받을 수 없어 공유를 중지했습니다. 앱 창을 열고 다시 시작하세요.",
  MIC: "마이크를 사용할 수 없습니다. 권한을 확인하거나 마이크를 끄고 다시 시작하세요.",
  UNSUPPORTED:
    "이 PC에서 창 공유를 지원하지 않습니다. WebView2를 업데이트해 주세요.",
  API_FILES:
    "Windows에 키를 저장하거나 삭제하지 못했습니다. PC의 저장 권한을 확인하세요.",
  BROWSER: "기본 브라우저에서 Google AI Studio의 API 키 페이지를 열어 주세요.",
};
export function problem(code: unknown) {
  return typeof code === "string" && Object.hasOwn(statusMessages, code)
    ? statusMessages[code]
    : "Gemini Live 연결을 확인하지 못했습니다. 다시 시도해 주세요.";
}

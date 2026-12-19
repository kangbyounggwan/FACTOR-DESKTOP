import {
  SlidersHorizontal,
  CircleUserRound,
  Monitor,
  Plug,
  Bot,
  ChartNoAxesColumn,
  ScanText,
  ShieldCheck,
} from "@lucide/vue";

export const settingsItems = [
  { id: "general", title: "일반", icon: SlidersHorizontal },
  { id: "account", title: "계정", icon: CircleUserRound },
  { id: "appearance", title: "화면 및 알림", icon: Monitor },
  { id: "plugins", title: "MCP 및 플러그인", icon: Plug },
  { id: "usage", title: "사용량", icon: ChartNoAxesColumn },
  { id: "privacy", title: "데이터 관리", icon: ShieldCheck },
] as const;
// Only builds that can open Claude Code or Codex list this page, after
// MCP 및 플러그인.
export const agentSettings = {
  id: "agents",
  title: "AI 공급자 계정",
  icon: Bot,
} as const;
// Only builds that may read the screen for advice list this page, after
// MCP 및 플러그인 and AI 공급자 계정.
export const adviceSettings = {
  id: "advice",
  title: "메티스라이브",
  icon: ScanText,
} as const;
export type SettingsSection =
  | (typeof settingsItems)[number]["id"]
  | typeof agentSettings.id
  | typeof adviceSettings.id;

const keywords: Record<SettingsSection, string> = {
  general: "서버 연결 진단 설정 주소 API 스토리지 네트워크 general server",
  account:
    "리포트 로그인 로그아웃 사번 세션 종료 인증 소속 부서 직무 맥락 기억 보관 질문 맞춤 업무 기준 account login memory",
  appearance:
    "화면 모드 글꼴 글자 크기 폰트 말풍선 색상 테마 답변 타이핑 효과 알림 제목 오늘 할 일 appearance font notifications",
  plugins: "연동 연결 도구 커넥터 승인 권한 플러그인 plugins tools connector",
  agents:
    "AI 계정 Claude Code Codex 클로드 코덱스 ChatGPT 로그인 공급자 모델 터미널 provider accounts",
  advice: "메티스라이브 metis live Gemini 제미나이 재미나이 Google 구글 음성 마이크 자막 창 공유 화면 조언 Claude 클로드 실시간 검토 클릭 드래그 위험 피싱 사기 메일 계좌 검토 advice phishing",
  usage: "도구 호출 요청 횟수 활동 통계 usage",
  privacy: "대화 지우기 보관 초안 기록 삭제 개인정보 보호 privacy data",
};

type SettingsItem = {
  readonly id: SettingsSection;
  readonly title: string;
  readonly icon: typeof Bot;
};
/** The settings pages of this build, in menu order. */
export function settingsList(agents = false, advice = false) {
  const list: SettingsItem[] = [];
  for (const item of settingsItems) {
    list.push(item);
    if (agents && item.id === "plugins") list.push(agentSettings);
    if (advice && item.id === "plugins") list.push(adviceSettings);
  }
  return list;
}

/** The heading of a settings page. */
export function settingsTitle(section: SettingsSection) {
  return settingsList(true, true).find((item) => item.id === section)?.title;
}

// Search only local navigation labels. No account data or queries leave the shell.
export function filterSettings(query: string, agents = false, advice = false) {
  const terms = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
  return settingsList(agents, advice).filter(({ id, title }) => {
    const label = (title + " " + keywords[id])
      .toLowerCase()
      .replace(/\s+/g, "");
    return terms.every((term) => label.includes(term));
  });
}

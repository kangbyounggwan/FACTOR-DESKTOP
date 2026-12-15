import {
  SlidersHorizontal,
  CircleUserRound,
  Monitor,
  Plug,
  ChartNoAxesColumn,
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
export type SettingsSection = (typeof settingsItems)[number]["id"];

const keywords: Record<SettingsSection, string> = {
  general: "서버 연결 진단 설정 주소 API 스토리지 네트워크 general server",
  account: "리포트 로그인 로그아웃 사번 세션 종료 인증 account login",
  appearance:
    "화면 모드 글꼴 글자 크기 폰트 말풍선 색상 테마 답변 타이핑 효과 알림 제목 오늘 할 일 appearance font notifications",
  plugins: "연동 연결 도구 커넥터 승인 권한 플러그인 plugins tools connector",
  usage: "도구 호출 요청 횟수 활동 통계 usage",
  privacy: "대화 지우기 보관 초안 기록 삭제 개인정보 보호 privacy data",
};

// Search only local navigation labels. No account data or queries leave the shell.
export function filterSettings(query: string) {
  const terms = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
  return settingsItems.filter(({ id, title }) => {
    const label = (title + " " + keywords[id])
      .toLowerCase()
      .replace(/\s+/g, "");
    return terms.every((term) => label.includes(term));
  });
}

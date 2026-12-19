// Metadata for exact matches and search. Presence here never authorizes a connection.
const accountServices = new Set([
  "drive",
  "sheets",
  "docs",
  "slides",
  "gmail",
  "calendar",
  "chat",
  "tasks",
  "people",
  "figma",
]);
export const managed = (id) => accountServices.has(id);
export const groups = [
  "FACTOR",
  "Google",
  "디자인",
  "업무·협업",
  "개발·데이터",
];
export const authNames = {
  local: "로그인 없이 사용",
  bearer: "Bearer 토큰",
  public: "로그인 불필요",
  oauth: "OAuth 연동 필요",
  client: "앱 등록 필요",
  tenant: "조직별 설정",
  factor: "서버 확인 필요",
};
const card = (
  id,
  group,
  name,
  summary,
  keywords,
  auth,
  endpoint,
  reference,
  requirement,
) =>
  Object.freeze({
    id,
    group: groups[group],
    name,
    summary,
    keywords,
    auth,
    endpoint,
    reference,
    requirement,
  });
const google = (id, name, summary, keywords) =>
  card(
    id,
    1,
    name,
    summary,
    "구글 워크스페이스 " + keywords,
    "oauth",
    "https://" + id + (id === "people" ? "" : "mcp") + ".googleapis.com/mcp/v1",
    "https://developers.google.com/workspace/guides/configure-mcp-servers/",
    "Google Cloud 프로젝트에서 해당 MCP 서비스와 API를 사용 설정하고, 사용자 동의 및 OAuth 클라이언트를 구성해야 합니다.",
  );
export const catalog = Object.freeze([
  card(
    "production",
    0,
    "생산 계산기",
    "목표와 생산 수량으로 달성률·잔여 수량 계산",
    "내장 로컬 생산율 생산량 실적 초과 production_rate",
    "local",
    null,
    null,
    "이 PC에서 계산합니다. 외부 서버나 사내 로그인이 필요하지 않습니다.",
  ),
  card(
    "factory",
    0,
    "FACTOR 제조 조회",
    "공장 지표 질의와 라인 진단",
    "팩터 서한 MES EIS 백엔드 ask_factory diagnose_line",
    "factor",
    "https://api.factor.io.kr/api/chat/mcp",
    "https://github.com/kangbyounggwan/factor-backend/blob/bff708e3a2445cb9ca85cb019372dc1d34f4d870/llm-backend/app/mcp_server.py",
    "저장소에 명시된 기본 주소입니다. 사내 주소와 인증 방식은 운영 담당자에게 확인하세요. ask_factory는 결과를 모아 반환합니다. 라인 진단과 보고서 도구는 서버 설정과 버전에 따라 달라집니다.",
  ),
  google(
    "drive",
    "Google Drive",
    "파일·폴더 검색과 공유 정보 확인",
    "드라이브 파일 저장소",
  ),
  card(
    "figma",
    2,
    "Figma",
    "디자인 구조·컴포넌트·화면 확인",
    "피그마 figjam 디자인 시안 개발",
    "client",
    "https://mcp.figma.com/mcp",
    "https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/",
    "Figma가 허용한 MCP 클라이언트와 계정 인증이 필요합니다. 이 앱의 클라이언트 승인은 확인되지 않았습니다.",
  ),
  google(
    "sheets",
    "Google Sheets",
    "스프레드시트 셀·범위와 표 데이터 조회",
    "시트 스프레드시트 엑셀 표",
  ),
  google("docs", "Google Docs", "문서 본문과 구조 확인", "문서 독스 보고서"),
  google(
    "slides",
    "Google Slides",
    "프레젠테이션과 슬라이드 확인",
    "슬라이드 발표 PPT 파워포인트",
  ),
  google(
    "gmail",
    "Gmail",
    "메일 검색과 대화 내용 확인",
    "지메일 이메일 메일 편지함",
  ),
  google(
    "calendar",
    "Google Calendar",
    "일정 검색과 회의 시간 확인",
    "달력 캘린더 회의 일정",
  ),
  google(
    "chat",
    "Google Chat",
    "스페이스와 메시지 확인",
    "채팅 챗 대화 메신저",
  ),
  google(
    "tasks",
    "Google Tasks",
    "할 일 목록과 작업 진행 상태 조회",
    "태스크 할일 할 일 업무",
  ),
  google(
    "people",
    "Google 연락처",
    "People API로 연락처와 프로필 조회",
    "people api 주소록 contacts 인물",
  ),
  card(
    "canva",
    2,
    "Canva",
    "디자인 검색과 시각 자료 작업",
    "캔바 이미지 템플릿 디자인",
    "client",
    "https://api.canva.com/connect/v1/mcp",
    "https://www.canva.dev/docs/apps/mcp/verify-app/",
    "Canva에 등록된 MCP 클라이언트와 OAuth 승인이 필요합니다. 서비스에서 허용한 기능을 확인하세요.",
  ),
  card(
    "slack",
    3,
    "Slack",
    "업무 메시지와 채널 대화 검색",
    "슬랙 채팅 커뮤니케이션",
    "client",
    "https://mcp.slack.com/mcp",
    "https://docs.slack.dev/ai/slack-mcp-server/",
    "Slack Marketplace 앱 또는 조직 내부 앱 등록, 워크스페이스 권한과 OAuth 승인이 필요합니다.",
  ),
  card(
    "notion",
    3,
    "Notion",
    "워크스페이스 페이지 검색과 문서 조회",
    "노션 위키 문서 데이터베이스",
    "oauth",
    "https://mcp.notion.com/mcp",
    "https://developers.notion.com/guides/mcp/get-started-with-mcp",
    "사용자가 해당 워크스페이스에 로그인하고 OAuth 연결을 허용해야 합니다.",
  ),
  card(
    "office",
    3,
    "Microsoft 365",
    "Teams·OneDrive·SharePoint·메일 등 조직 도구",
    "마이크로소프트 MS 오피스 아웃룩 outlook 팀즈 원드라이브 셰어포인트 agent 365",
    "tenant",
    null,
    "https://learn.microsoft.com/en-us/microsoft-agent-365/tooling-servers-overview",
    "Agent 365의 서비스별 MCP 서버를 묶어 소개합니다. 일부 기능은 미리 보기입니다. 조직별 서비스 주소, Entra 인증 및 관리자 승인이 필요합니다.",
  ),
  card(
    "atlassian",
    3,
    "Atlassian",
    "Jira 이슈와 Confluence 문서 검색",
    "아틀라시안 지라 컨플루언스 Rovo 티켓",
    "oauth",
    "https://mcp.atlassian.com/v2/mcp",
    "https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/",
    "대상 사이트의 사용자 권한과 Atlassian OAuth 설정을 확인하세요.",
  ),
  card(
    "linear",
    3,
    "Linear",
    "이슈·프로젝트·작업 현황 조회",
    "리니어 업무 티켓 읽기 전용",
    "bearer",
    "https://mcp.linear.app/mcp/readonly",
    "https://linear.app/docs/mcp",
    "읽기 전용 주소입니다. 조직이 허용한 읽기 범위 토큰과 워크스페이스 권한이 필요합니다.",
  ),
  card(
    "asana",
    3,
    "Asana",
    "프로젝트와 담당 업무 검색",
    "아사나 작업 할일",
    "oauth",
    "https://mcp.asana.com/v2/mcp",
    "https://developers.asana.com/docs/using-asanas-mcp-server",
    "Asana V2 연결과 OAuth 인증이 가능한 클라이언트가 필요합니다.",
  ),
  card(
    "github",
    4,
    "GitHub",
    "저장소·이슈·풀 리퀘스트 조회",
    "깃허브 깃헙 개발 코드 PR",
    "bearer",
    "https://api.githubcopilot.com/mcp/",
    "https://github.com/github/github-mcp-server",
    "조직에서 허용한 개인 액세스 토큰을 사용합니다. 작업에 필요한 저장소와 읽기 권한만 지정하세요.",
  ),
  card(
    "supabase",
    4,
    "Supabase",
    "개발 프로젝트의 스키마와 데이터베이스 점검",
    "슈파베이스 수파베이스 DB SQL 개발",
    "oauth",
    "https://mcp.supabase.com/mcp",
    "https://supabase.com/docs/guides/ai-tools/mcp",
    "데이터베이스 관리용입니다. 보고서 이력 조회는 기존 보고서 메뉴를 사용하세요. 운영 DB와 분리된 개발 프로젝트로 범위를 제한하고 읽기 전용 설정을 검토하세요. 이 앱은 URL 쿼리 옵션을 받지 않습니다.",
  ),
  card(
    "sentry",
    4,
    "Sentry",
    "프로젝트 오류와 이슈 원인 조사",
    "센트리 개발 모니터링 에러",
    "oauth",
    "https://mcp.sentry.dev/mcp",
    "https://docs.sentry.io/product/sentry-mcp/",
    "Sentry OAuth 인증과 대상 조직 및 프로젝트 접근 권한이 필요합니다.",
  ),
  card(
    "learn",
    4,
    "Microsoft Learn",
    "Microsoft 기술 문서와 코드 예제 검색",
    "마이크로소프트 문서 윈도우 Azure 애저 공개",
    "public",
    "https://learn.microsoft.com/api/mcp",
    "https://learn.microsoft.com/en-us/training/support/mcp",
    "로그인 없이 공개 기술 문서를 검색합니다. 검색 문구는 외부 서비스로 전송됩니다.",
  ),
  card(
    "cloudflare",
    4,
    "Cloudflare Docs",
    "Cloudflare 공식 개발 문서 검색",
    "클라우드플레어 문서 공개",
    "public",
    "https://docs.mcp.cloudflare.com/mcp",
    "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
    "공개 문서 검색용 주소입니다. 계정 관리용 API와 별개이며 검색 문구가 외부로 전송됩니다.",
  ),
]);
const norm = (s) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s·_-]+/g, "");
export function filterCatalog(query = "", group = "", rows = catalog) {
  const terms = query.trim().split(/\s+/).map(norm);
  return rows.filter(
    (item) =>
      (!group || item.group === group) &&
      terms.every((term) =>
        norm(
          [
            item.name,
            item.group,
            item.summary,
            item.keywords,
            authNames[item.auth],
          ].join(" "),
        ).includes(term),
      ),
  );
}
// Only point at an existing entry by its exact endpoint, never by a name or a hostname.
export function catalogAction(item, entries, enterprise, policyStatus) {
  const index =
    item.auth === "local"
      ? entries.findIndex((e) => e.server.type === "builtin")
      : !item.endpoint || (enterprise && policyStatus !== "valid")
        ? -1
        : entries.findIndex(
            (e) => e.server.type === "http" && e.server.url === item.endpoint,
          );
  if (index >= 0)
    return {
      kind: "select",
      index,
      label:
        item.auth === "local"
          ? "이 PC에서 사용"
          : enterprise
            ? "승인 목록에 있음"
            : "내 서버에 등록",
    };
  if (enterprise) return { kind: "info", label: "관리자 승인 필요" };
  if (item.endpoint && ["public", "bearer"].includes(item.auth))
    return { kind: "form", label: "주소 입력 가능" };
  return { kind: "info", label: authNames[item.auth] };
}
// Never infer a grant from a provider name, an OAuth-only URL, or an old session.
// Even a matching signed direct endpoint is not an OAuth account grant.
export function validAccount(link) {
  return (
    !!link &&
    managed(link.service) &&
    (link.state === "ready" ||
      (["connected", "reauth"].includes(link.state) &&
        typeof link.account === "string" &&
        !!link.account.trim()))
  );
}
export function approvalCatalog(entries, enterprise, policyStatus, links = []) {
  const rows = [];
  for (const item of catalog) {
    if (managed(item.id)) {
      if (
        enterprise &&
        links.some((link) => validAccount(link) && link.service === item.id)
      )
        rows.push({ item, action: { kind: "account" } });
      continue;
    }
    if (!["bearer", "public", "factor"].includes(item.auth)) continue;
    if (item.auth === "factor" && !enterprise) continue;
    const action = catalogAction(item, entries, enterprise, policyStatus);
    if (action.kind !== "info") rows.push({ item, action });
  }
  // A signed private service may have no public listing. Never copy its
  // arguments, credentials or executable path into the search index.
  if (enterprise && policyStatus === "valid") {
    const known = new Set(catalog.map((item) => item.endpoint).filter(Boolean));
    entries.forEach(({ name, server, seohanOAuth }, index) => {
      if (server.type !== "stdio" && server.type !== "http") return;
      if (server.type === "http" && known.has(server.url)) return;
      const program = server.type === "stdio";
      rows.push({
        item: {
          id: "direct-" + index,
          group: "사내 서버",
          name,
          auth: "tenant",
          summary: seohanOAuth
            ? "업무 대화에서 서한 월별 지표와 계산 근거 조회"
            : program
              ? "승인된 로컬 프로그램"
              : "관리자가 등록한 서버",
          keywords: program ? "로컬 프로그램 stdio" : "서버 https",
          endpoint: null,
          reference: null,
          requirement: seohanOAuth
            ? "업무 대화에서 조회를 승인한 뒤 브라우저에서 본인 계정으로 로그인하세요."
            : "내 연결에서 도구를 조회하고 Windows 확인 창에서 대상과 요청 내용을 확인하세요.",
        },
        action: { kind: "select", index, label: "회사 승인" },
      });
    });
  }
  return rows;
}

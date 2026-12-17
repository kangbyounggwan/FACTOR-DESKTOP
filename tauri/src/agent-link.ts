// AI 공급자 계정: Claude Code and Codex that the user installed and signs
// into with the vendor's own sign-in. FACTOR reads their state and opens
// them in their own window. Claude Code also answers FACTOR's chat box when
// the user picks it there: only `createClaudeChat`, from the user's send,
// passes the question it is given.
import { Channel, invoke } from "@tauri-apps/api/core";
import { projectTrace, type ActivityEvent } from "./tool-activity.mjs";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";

export type AgentTool = "claude" | "codex";
export type ClaudePlan =
  "pro" | "max" | "max5x" | "max20x" | "team" | "enterprise";
/** The models a Claude answer may ask for, by Claude Code's own aliases. */
/** The models a Claude answer may ask for, by their full names: the same
 * closed list the Rust side takes. */
export type ClaudeModel =
  | "claude-opus-5-5"
  | "claude-fable-5-2"
  | "claude-sonnet-5-5"
  | "claude-haiku-5-5"
  | "claude-fable-5-1"
  | "claude-haiku-4-5";
export type ClaudeModelInfo = {
  id: ClaudeModel;
  label: string;
  detail: string;
  /** Takes an effort level; Haiku 4.5 does not. */
  effort: boolean;
};
export const claudeModels: ClaudeModelInfo[] = [
  {
    id: "claude-opus-5-5",
    label: "Opus 5.5",
    detail: "깊은 분석 · 기본",
    effort: true,
  },
  {
    id: "claude-fable-5-2",
    label: "Fable 5.2",
    detail: "가장 강한 모델 · 사용 한도 작음",
    effort: true,
  },
  {
    id: "claude-sonnet-5-5",
    label: "Sonnet 5.5",
    detail: "빠른 업무 답변",
    effort: true,
  },
  {
    id: "claude-haiku-5-5",
    label: "Haiku 5.5",
    detail: "짧은 답변 · 가장 빠름",
    effort: true,
  },
  {
    id: "claude-fable-5-1",
    label: "Fable 5.1",
    detail: "이전 Fable",
    effort: true,
  },
  {
    id: "claude-haiku-4-5",
    label: "Haiku 4.5",
    detail: "이전 Haiku · 생각 수준 없음",
    effort: false,
  },
];
/** How much Claude thinks before it answers, as Claude Code's --effort
 * names the levels. */
export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";
export const claudeEfforts: { id: ClaudeEffort; label: string }[] = [
  { id: "low", label: "낮음" },
  { id: "medium", label: "중간" },
  { id: "high", label: "높음" },
  { id: "xhigh", label: "매우 높음" },
  { id: "max", label: "최대" },
];
export type AgentState =
  "off" | "missing" | "untrusted" | "signed_out" | "ready" | "unknown";
export type AgentInfo = {
  state: AgentState;
  version: string | null;
  tested: string;
  outdated: boolean;
  install: "native" | "winget" | "npm" | "standalone" | null;
  account: "claude" | "chatgpt" | "api_key" | "other" | null;
  /** The signed-in Claude account and its plan, for this screen only. */
  email?: string | null;
  plan?: ClaudePlan | null;
  reason: "node" | "signature" | "certificate" | null;
  folder: string | null;
  publisher: string | null;
  signingIn: boolean;
  /** The last sign-in window closed without signing in. */
  signInFailed?: boolean;
  checkedAt: number;
};
// What the user shares with a session. FACTOR checks it again field by
// field, blacks out login values read from screens and refuses any other.
export type SharedStep = {
  n: number;
  action: string;
  reason: string;
  role?: string;
  name?: string;
};
export type SkillItem = {
  kind: "skill";
  skillId: string;
  revision: string;
  title: string;
  purpose: string;
  steps: SharedStep[];
};
export type RunTable = {
  caption: string;
  head: string[];
  rows: string[][];
  more: number;
};
export type RunPage = {
  title: string;
  address: string;
  headings: string[];
  tables: RunTable[];
  text: string;
};
export type RunItem = {
  kind: "run";
  sessionId: string;
  skillId: string;
  revision: string;
  title: string;
  labels: string[];
  log: string[];
  pages: RunPage[];
};
export type AgentItem = SkillItem | RunItem;
export type AgentSession = {
  id: string;
  tool: AgentTool;
  title: string;
  tools: boolean;
  connected: boolean;
  startedAt: number;
};
export type ProposalSource =
  { kind: "skill" } | { kind: "run"; sessionId: string };
export type ProposalSummary = {
  id: string;
  session: string;
  tool: AgentTool;
  skillId: string;
  source: ProposalSource;
  title: string;
  added: number;
  edited: number;
  receivedAt: number;
};
export type ProposalRole =
  "button" | "link" | "menu" | "tab" | "check" | "radio";
export type ProposalAdd = {
  action: string;
  role: ProposalRole;
  name: string;
  reason: string;
};
export type ProposalEdit = { n: number; action?: string; reason?: string };
export type Proposal = Omit<ProposalSummary, "added" | "edited"> & {
  revision: string;
  after: number | null;
  add: ProposalAdd[];
  edits: ProposalEdit[];
  note: string;
};
export type AgentStatus = {
  tools: Record<AgentTool, AgentInfo>;
  acknowledged: boolean;
  sessions: AgentSession[];
  inbox: ProposalSummary[];
};
export type AgentRequest =
  | { kind: "status"; refresh: boolean; tool?: AgentTool }
  | { kind: "guide"; tool: AgentTool }
  | { kind: "sign_in"; tool: AgentTool }
  | { kind: "acknowledge"; on: boolean }
  | { kind: "open"; tool: AgentTool; item?: AgentItem }
  | { kind: "peek"; proposal: string }
  | { kind: "take"; proposal: string }
  | { kind: "discard"; proposal: string };

export const agentLink = <T = AgentStatus>(
  generation: number,
  request: AgentRequest,
) => invoke<T>("agent_link", { generation, request });

export const toolName: Record<AgentTool, string> = {
  claude: "Claude Code",
  codex: "Codex",
};
/** Every phrase the AI 공급자 계정 screens show, in one place. */
export const agentCopy = {
  menu: "AI 공급자 계정",
  page: "AI 공급자 계정",
  // The page's two lists: what is in use, then what can be connected.
  applied: "사용 중인 공급자",
  available: "연결할 수 있는 공급자",
  refresh: "새로고침",
  refreshTitle: "내 PC의 Claude Code · Codex 상태 다시 확인",
  providerHint:
    "로그인은 공급자 로그인 화면에서 진행 · FACTOR는 계정 정보 미보관",
  pickerGroup: "AI 공급자 계정",
  // Only the accounts of this PC are listed, so the names stand alone.
  picker: { claude: "Claude", codex: "Codex" },
  pickerDetail: {
    claude: "내 PC의 Claude Code로 답변",
    codex: "내 PC의 Codex · 별도 창에서 사용",
  },
  // The composer menu's way to the Claude Code window for terminal use.
  terminal: {
    label: "Claude Code 창 열기",
    title: "내 PC의 Claude Code를 별도 창에서 사용",
    current: "Claude Code 창",
  },
  state: {
    connected: "연결됨",
    unconfirmed: "본인 확인 필요",
    ready: "사용 가능",
    signed_out: "로그인 필요",
    missing: "설치 필요",
    untrusted: "확인 필요",
    unknown: "확인 실패",
    off: "사용 중지",
    checking: "확인 중",
    signing: "로그인 진행 중",
  },
  account: {
    claude: "Claude 구독",
    chatgpt: "ChatGPT 계정",
    api_key: "API 키",
    other: "기타",
  },
  plan: {
    pro: "Claude Pro",
    max: "Claude Max",
    max5x: "Claude Max 5x",
    max20x: "Claude Max 20x",
    team: "Claude Team",
    enterprise: "Claude Enterprise",
  } satisfies Record<ClaudePlan, string>,
  install: {
    native: "설치 스크립트",
    winget: "WinGet",
    npm: "npm 전역 설치",
    standalone: "단독 설치",
  },
  signIn: { claude: "Claude Code에서 로그인", codex: "Codex에서 로그인" },
  open: { claude: "Claude Code 열기", codex: "Codex 열기" },
  openTitle: {
    claude: "내 PC의 Claude Code 열기",
    codex: "내 PC의 Codex 열기",
  },
  recheck: "다시 확인",
  // A row's menu button, by its program.
  more: (name: string) => name + " 더보기",
  guide: "설치 안내",
  toSettings: "AI 공급자 계정 열기",
  checking: "내 PC의 프로그램 확인 중",
  ready: "열린 창에서 FACTOR 지시 확인 후 진행",
  opened: {
    claude: "Claude Code 창 열림 · 열린 창에서 FACTOR 지시 확인 후 진행",
    codex: "Codex 창 열림 · 열린 창에서 FACTOR 지시 확인 후 진행",
  },
  signedOut: {
    claude: "계정 연결 시 브라우저에 Claude 로그인 화면 열림",
    codex: "Codex에서 로그인 시 브라우저에 로그인 화면 열림",
  },
  signing: "브라우저 로그인 화면에서 진행 · 완료 시 자동 반영",
  signInFailed: "로그인 미완료 · 다시 시도",
  missing: {
    claude: "이 PC에서 Claude Code 찾지 못함 · 설치 후 다시 확인",
    codex: "이 PC에서 Codex 찾지 못함 · 설치 후 다시 확인",
  },
  noNode: "Node.js 찾지 못함 · Node.js 설치 후 다시 확인",
  signature: "게시자 서명 확인 실패 · 실행 중지 · 설치 안내대로 다시 설치",
  certificate: "회사 인증서 설정으로 서명 확인 불가 · 전산 담당자 확인",
  unknown: "로그인 상태 확인 실패 · 다시 확인",
  off: "이 FACTOR 버전에서 사용 중지",
  ack: "이 PC의 Claude Code · Codex 로그인은 본인 계정",
  ackNeeded: "본인 계정 확인 후 열기",
  factor: {
    name: "FACTOR",
    pill: "기본",
    summary: "FACTOR 서버 모델 · 입력창 기본 선택 · 별도 로그인 없음",
  },
  // A program older than the version FACTOR was tried with.
  outdated: "업데이트 권장",
  // Connecting Claude Code in AI 공급자 계정: the program's own sign-in on
  // claude.ai; one that ends well is the acknowledgement that the sign-in is
  // the user's own.
  connect: {
    button: "계정 연결",
    title: "브라우저에 Claude 로그인 화면 열림 · 로그인 완료 시 연결",
    again: "다른 계정으로 로그인",
    // What to do once connected: ask Claude in the chat box.
    start: "대화 시작",
    startTitle: "업무 대화로 이동 · 입력창에서 Claude 선택",
    // Withdrawing the acknowledgement: FACTOR stops using this PC's sign-in.
    withdraw: "연결 해제",
    withdrawTitle: (names: string) =>
      "FACTOR에서 이 PC의 " +
      names +
      " 로그인 사용 중지 · 다시 쓰려면 계정 연결",
  },
  // Claude in FACTOR's chat box.
  chat: {
    source: "Claude",
    prompt: "Claude에 질문 · 내 PC의 Claude Code 계정으로 답변",
    hint: "질문은 내 PC의 Claude Code로 전송 · 답변은 이 대화에 표시",
    said: (said: string) => "Claude · " + said,
    failed: "Claude 답변 수신 실패 · 다시 시도",
    // This switch is a preference. Only the native session can grant access.
    reads: "회사 데이터 조회",
    readsDetail: (company: string, allowed: boolean) =>
      company + (allowed ? " · 연결 중 허용됨" : " · 첫 조회 때 한 번 허용"),
    readsHint: (company: string, allowed: boolean) =>
      company +
      (allowed ? " · 읽기 허용 중" : " · 첫 조회 때 한 번 허용") +
      " · 조회 결과는 Claude에 전달",
    // Claude Code's usage limit, in Korean.
    limit: (reset: string) => "Claude 사용 한도 도달 · " + reset + "에 초기화",
    modelLimit: (model: string, reset: string) =>
      "Claude " +
      model +
      " 사용 한도 도달 · " +
      reset +
      "에 초기화 · 입력창에서 다른 모델 선택 후 다시 질문",
  },
  proposal: {
    heading: (tool: AgentTool, added: number, edited: number) =>
      [
        toolName[tool] + " 제안",
        added ? "단계 " + added + "개 추가" : "",
        edited ? (added ? "" : "단계 ") + edited + "개 수정" : "",
      ]
        .filter(Boolean)
        .join(" · "),
    skill: (title: string) => "업무 스킬 · " + title,
    run: (title: string) => "자동화 실행 · " + title,
    added: "추가",
    edited: "수정",
    note: "메모",
    apply: "적용",
    cancel: "취소",
    next: "적용하면 다음 실행부터 사용",
    changed: "공유 뒤 스킬 변경 · 다시 열어 요청",
    invalid: "적용할 수 없는 제안 · 단계 형식 확인",
    other: "다른 스킬의 제안",
    checking: "제안 확인 중",
    applied: "다음 실행부터 사용",
    done: (tool: AgentTool, added: number, edited: number) =>
      [
        toolName[tool] + " 제안 적용",
        added ? "단계 " + added + "개 추가" : "",
        edited ? (added ? "" : "단계 ") + edited + "개 수정" : "",
        "다음 실행부터 사용",
      ]
        .filter(Boolean)
        .join(" · "),
    // A skill that plans use is not changed in place: its copy opens in
    // review, as editing it would.
    planned: "예약에서 사용 중 · 사본으로 검토 후 저장",
    copy: "사본으로 검토",
    copied: {
      claude: "Claude Code 제안 반영 사본 · 예약은 원래 스킬 사용",
      codex: "Codex 제안 반영 사본 · 예약은 원래 스킬 사용",
    },
    recording: "동작 기록 중 · 기록 마친 뒤 사본 검토",
    reviewing: "검토 중인 스킬 있음 · 저장하거나 닫은 뒤 사본 검토",
    gone: "스킬 없음 · 적용 안 함",
    failed: "적용 실패 · 다시 시도",
    list: "받은 제안",
  },
  // The open actions of a run session and of a skill page.
  share: {
    heading: "단계 추가",
    open: { claude: "Claude Code로 열기", codex: "Codex로 열기" },
    hint: {
      run: "열린 창에서 단계 추가 요청 · 제안은 이 화면에 확인 카드로 도착",
      skill: "열린 창에서 단계 추가 요청 · 제안은 이 화면에 확인 카드로 도착",
    },
    opened: { claude: "Claude Code 창 열림", codex: "Codex 창 열림" },
    fix: "AI 공급자 계정에서 상태 확인 후 열기",
    check: "AI 공급자 계정에서 확인",
    stalled: "도구 연결 안 됨 · 폴더 신뢰 · 회사 설정 · 보안 프로그램 확인",
    unshared: "공유 항목 준비 실패 · 다시 시도",
  },
};

// The fields FACTOR names when it refuses an item, in the user's words.
const fields: Record<string, string> = {
  format: "공유 항목 형식",
  skillId: "스킬",
  revision: "스킬 버전",
  title: "제목",
  purpose: "목적",
  steps: "단계 목록",
  sessionId: "실행",
  labels: "단계 이름 목록",
  log: "실행 기록",
  pages: "읽은 화면 목록",
};
const parts: Record<string, string> = {
  n: "번호",
  action: "동작",
  reason: "이유",
  role: "대상",
  name: "대상 이름",
  title: "제목",
  address: "주소",
  headings: "소제목",
  tables: "표",
  text: "글",
};
/** `steps.3.action` as "단계 3 동작"; an unknown path as one plain word. */
export function fieldName(path: string) {
  const [head, n, part] = path.split(".");
  if (!n) return fields[head] ?? "공유 항목";
  const at = /^\d{1,3}$/.test(n) ? n : "";
  const where =
    head === "steps"
      ? "단계 " + at
      : head === "labels"
        ? "단계 " + at + " 이름"
        : head === "log"
          ? "실행 기록 " + at + "번째 줄"
          : head === "pages"
            ? "읽은 화면 " + at
            : "공유 항목";
  return part ? where + " " + (parts[part] ?? "") : where;
}
const errors: Record<string, string> = {
  AGENT_OFF: "이 FACTOR 버전에서 사용 중지",
  AGENT_NOT_READY: "프로그램 찾지 못함 · 설치 후 다시 확인",
  AGENT_UNTRUSTED: "게시자 서명 확인 실패 · 실행 중지",
  AGENT_ACK: "본인 계정 확인 후 열기",
  AGENT_BUSY: "로그인 창 이미 열림 · 열린 창에서 진행",
  AGENT_LIMIT: "열린 창 3개 · 사용하지 않는 창을 닫은 뒤 다시 열기",
  AGENT_START: "프로그램 시작 실패 · 다시 시도",
  AGENT_FILES: "세션 폴더 준비 실패 · 폴더 상태 확인",
  AGENT_GUIDE: "설치 안내를 열지 못함 · 기본 브라우저 확인",
  AGENT_STATE: "상태 확인 실패 · 다시 시도",
  FACTOR_SESSION_EXPIRED: "FACTOR 로그인 확인 필요 · 다시 시도",
  TODAY_IDENTITY: "FACTOR 로그인 확인 필요 · 다시 시도",
  AGENT_ITEM_SIZE: "공유 항목이 너무 큼 · 읽은 화면 줄이기",
  AGENT_DECLINED: "공유 허용 안 함 · 창 열지 않음",
  AGENT_GONE: "제안 없음 · 이미 처리됨",
  AGENT_PIPE: "FACTOR 도구 연결 준비 실패 · 다시 시도",
};
/** Only known codes are shown; anything else gets one general line. A
 * refused item names its field, never a value. */
export function agentError(e: unknown) {
  if (typeof e === "string") {
    const [code, field] = e.split(":");
    if (field && /^[A-Za-z0-9.]{1,40}$/.test(field)) {
      if (code === "AGENT_ITEM")
        return fieldName(field) + " 형식 확인 · 공유 안 함";
      if (code === "AGENT_SECRET")
        return fieldName(field) + "에 로그인 정보 · 공유 안 함";
    }
  }
  return (
    (typeof e === "string" && Object.hasOwn(errors, e) && errors[e]) ||
    "AI 공급자 계정 확인 실패 · 다시 확인"
  );
}

/** Below FACTOR's own byte limit for an item, with room for masking. */
export const itemBudget = 88 * 1024;
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
/** Origin and path of a screen's address: no user, query or fragment, and
 * nothing for an address that is not http or https. */
export function placeOf(address: string) {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  const place = url.origin + url.pathname;
  return place.length <= 300 ? place : url.origin;
}
/** A run's record within the limits FACTOR checks: at most 50 step names,
 * the last 200 record lines and 10 screens with their fields only and the
 * address cut to origin and path, then within the byte budget, dropping
 * table rows from the end, whole lines of screen text from its end, then
 * whole screens and the oldest record lines. FACTOR blacks out login values
 * in what a screen showed, which the renderer never knows: text is never
 * cut inside a line, where it could end inside such a value. */
export function runItem(
  run: Omit<RunItem, "kind" | "skillId" | "revision">,
  skillId: string,
  revision: string,
  budget = itemBudget,
): RunItem {
  const item: RunItem = {
    kind: "run",
    sessionId: run.sessionId,
    skillId,
    revision,
    title: run.title,
    labels: run.labels.slice(0, 50),
    log: run.log.slice(-200),
    pages: run.pages.slice(0, 10).map((page) => ({
      title: page.title,
      address: placeOf(page.address),
      headings: [...page.headings],
      tables: page.tables.map((table) => ({
        caption: table.caption,
        head: [...table.head],
        rows: table.rows.map((row) => [...row]),
        more: table.more,
      })),
      text: page.text,
    })),
  };
  let size = bytes(item);
  // Bytes an element takes in its array, with the comma before the next.
  const drop = (list: unknown[], index: number) => {
    const gone = bytes(list[index]) + (list.length > 1 ? 1 : 0);
    list.splice(index, 1);
    return gone;
  };
  for (const page of [...item.pages].reverse())
    for (const table of [...page.tables].reverse())
      while (size > budget && table.rows.length) {
        size -= drop(table.rows, table.rows.length - 1);
        size += String(table.more + 1).length - String(table.more).length;
        table.more += 1;
      }
  for (const page of [...item.pages].reverse()) {
    if (size <= budget) break;
    const whole = bytes(page.text);
    const target = Math.max(0, whole - (size - budget));
    // The longest run of whole lines from the start that fits.
    let keep = 0;
    for (
      let end = page.text.indexOf("\n");
      end >= 0 && bytes(page.text.slice(0, end)) <= target;
      end = page.text.indexOf("\n", end + 1)
    )
      keep = end;
    const text = page.text.slice(0, keep);
    size -= whole - bytes(text);
    page.text = text;
  }
  while (size > budget && item.pages.length)
    size -= drop(item.pages, item.pages.length - 1);
  while (size > budget && item.log.length) size -= drop(item.log, 0);
  // The count above is exact; this only guards against a mistake in it.
  while (bytes(item) > budget && (item.pages.length || item.log.length))
    if (item.pages.length) item.pages.pop();
    else item.log.shift();
  return item;
}

/** The programs this build may open, in menu order. */
export function agentTools(
  profile?: { agentLink?: { claude: boolean; codex: boolean } } | null,
): AgentTool[] {
  const gate = profile?.agentLink;
  return (["claude", "codex"] as const).filter((tool) => gate?.[tool]);
}
export const pickerId = (tool: AgentTool) => "agent:" + tool;
export function pickedTool(id: string): AgentTool | null {
  return id === "agent:claude"
    ? "claude"
    : id === "agent:codex"
      ? "codex"
      : null;
}
/** The acknowledgement in the words of this build: only the programs it
 * offers are named. */
export function ackLine(status: AgentStatus | null | undefined) {
  const names = (["claude", "codex"] as const)
    .filter((tool) => status?.tools[tool] && status.tools[tool].state !== "off")
    .map((tool) => toolName[tool]);
  return (
    "이 PC의 " + (names.join(" · ") || toolName.claude) + " 로그인은 본인 계정"
  );
}

// ── Claude in FACTOR's chat box ──
// Each send of the user is one answer of the user's own Claude Code. The
// text goes in, its pieces come back through a channel and the whole answer
// is the reply. Nothing else calls `agent_chat`: no automation, schedule,
// reminder or skill run imports this (tests/agent-link.test.mjs).
const chatLines: Record<string, string> = {
  AGENT_CHAT_SIGNED_OUT: "Claude 계정 연결 필요 · AI 공급자 계정에서 계정 연결",
  AGENT_ACK: "본인 계정 확인 필요 · AI 공급자 계정에서 계정 연결",
  AGENT_NOT_READY:
    "이 PC에서 Claude Code 찾지 못함 · AI 공급자 계정에서 설치 안내",
  AGENT_UNTRUSTED:
    "Claude Code 게시자 서명 확인 실패 · AI 공급자 계정에서 확인",
  AGENT_OFF: "이 FACTOR 버전에서 사용 중지",
  AGENT_CHAT_BUSY: "이전 답변 대기 중 · 끝난 뒤 다시 질문",
  AGENT_CHAT_TIMEOUT: "Claude 답변 시간 초과 · 다시 시도",
  AGENT_CHAT_LONG: "답변 길이 한도 도달 · 범위를 줄여 다시 질문",
  AGENT_CHAT_INPUT: "질문 형식 확인 · 4,000자까지",
  AGENT_CHAT_RESTART:
    "이전 Claude 대화를 이어가지 못함 · 다시 보내면 새 대화로 시작",
  AGENT_CHAT_BROKEN: "Claude 답변 수신 실패 · 다시 시도",
  AGENT_CHAT_DATA:
    "회사 데이터 연결 확인 필요 · 기업 MCP 다시 연결 또는 회사 데이터 조회 끄기",
  AGENT_CHAT_CANCELLED: "답변 생성 중단",
  AGENT_START: "Claude Code 시작 실패 · 다시 시도",
  AGENT_FILES: "대화 폴더 준비 실패 · 폴더 상태 확인",
  AGENT_STATE: "상태 확인 실패 · 다시 시도",
  FACTOR_SESSION_EXPIRED: "FACTOR 로그인 확인 필요 · 다시 시도",
  TODAY_IDENTITY: "FACTOR 로그인 확인 필요 · 다시 시도",
};
/** Refusals that AI 공급자 계정 settles. */
const chatSetup = new Set([
  "AGENT_CHAT_SIGNED_OUT",
  "AGENT_ACK",
  "AGENT_NOT_READY",
  "AGENT_UNTRUSTED",
]);
/** Claude Code's own words as one plain line: no control or invisible
 * character, at most 300 characters. Rust cleans them first. */
export function cleanLine(text: string) {
  const line = text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...line].length > 300 ? [...line].slice(0, 299).join("") + "…" : line;
}
export type ChatProblem = { line: string; setup: boolean; cancelled: boolean };
const months = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
/** A reset time as Claude Code writes it, "Dec 22, 3pm" or "3:30pm", in
 * Korean; anything else as it came. */
export function resetTime(text: string) {
  const at = text.trim();
  const m =
    /^(?:([a-z]{3})[a-z]*\.? (\d{1,2}),? )?(\d{1,2})(?::(\d{2}))? ?(am|pm)$/i.exec(
      at,
    );
  if (!m) return at;
  const [, month, day, hour, minute, half] = m;
  const index = month ? months.indexOf(month.toLowerCase()) : -1;
  const h = Number(hour);
  if ((month && index < 0) || h < 1 || h > 12) return at;
  const date = month ? index + 1 + "월 " + Number(day) + "일 " : "";
  const time =
    (half.toLowerCase() === "am" ? "오전 " : "오후 ") +
    h +
    "시" +
    (minute && minute !== "00" ? " " + Number(minute) + "분" : "");
  return date + time;
}
/** Claude Code's usage limit in Korean, when its words are the known ones:
 * "You've hit your Fable limit · resets Dec 22, 3pm (Asia/Seoul). …". A
 * limit of one model says to pick another. */
function usageLimit(said: string) {
  const m =
    /hit your (?:(\w+) )?limit\s*[·,.-]?\s*resets\s+(.+?)(?:\s*\([^)]*\))?(?:\.(?:\s|$)|$)/i.exec(
      said,
    );
  if (!m) return "";
  const name = m[1]?.toLowerCase() ?? "";
  const reset = resetTime(m[2]);
  const family = ["opus", "fable", "sonnet", "haiku"].includes(name)
    ? name[0].toUpperCase() + name.slice(1)
    : "";
  return family
    ? agentCopy.chat.modelLimit(family, reset)
    : agentCopy.chat.limit(reset);
}
/** A failed answer as one line, and whether AI 공급자 계정 settles it. Only
 * known codes and Claude Code's own cleaned words are shown. */
export function chatProblem(e: unknown): ChatProblem {
  if (typeof e === "string" && e.startsWith("AGENT_CHAT_CLAUDE:")) {
    const said = cleanLine(e.slice("AGENT_CHAT_CLAUDE:".length));
    if (said)
      return {
        line: usageLimit(said) || agentCopy.chat.said(said),
        setup: false,
        cancelled: false,
      };
  }
  const code = typeof e === "string" && Object.hasOwn(chatLines, e) ? e : "";
  return {
    line: code ? chatLines[code] : agentCopy.chat.failed,
    setup: chatSetup.has(code),
    cancelled: code === "AGENT_CHAT_CANCELLED",
  };
}
/** The model and effort of the next Claude answer, picked in the composer
 * or in AI 공급자 계정 and kept for the next start: Opus 5.5 at 높음 until
 * the user picks another. An alias kept by an earlier version reads as the
 * model it stood for. */
const modelKey = "factor.claude-model";
const effortKey = "factor.claude-effort";
const earlier: Record<string, ClaudeModel> = {
  opus: "claude-opus-5-5",
  fable: "claude-fable-5-2",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};
const isModel = (id: string): id is ClaudeModel =>
  claudeModels.some((m) => m.id === id);
const isEffort = (id: string): id is ClaudeEffort =>
  claudeEfforts.some((e) => e.id === id);
function saved<T extends string>(
  key: string,
  read: (v: string) => T | undefined,
  fallback: T,
) {
  try {
    return read(localStorage.getItem(key) ?? "") ?? fallback;
  } catch {
    return fallback;
  }
}
function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The pick holds for this start of FACTOR.
  }
}
export const claudeModel = ref<ClaudeModel>(
  saved(
    modelKey,
    (v) =>
      isModel(v) ? v : Object.hasOwn(earlier, v) ? earlier[v] : undefined,
    "claude-opus-5-5",
  ),
);
export const claudeEffort = ref<ClaudeEffort>(
  saved(effortKey, (v) => (isEffort(v) ? v : undefined), "high"),
);
export function pickModel(model: string) {
  if (!isModel(model)) return;
  claudeModel.value = model;
  keep(modelKey, model);
}
export function pickEffort(effort: string) {
  if (!isEffort(effort)) return;
  claudeEffort.value = effort;
  keep(effortKey, effort);
}
/** Company data for Claude's answers: on until the user turns it off, and
 * used only with a company that opens reads to Claude. */
const readsKey = "factor.claude-reads";
function savedReads() {
  try {
    return localStorage.getItem(readsKey) !== "off";
  } catch {
    return true;
  }
}
export const claudeReads = ref(savedReads());
export function pickReads(on: boolean) {
  claudeReads.value = on;
  keep(readsKey, on ? "on" : "off");
}
/** One company data read of an answer as Rust reports it: its number in the
 * answer, the tool's name and its state. Nothing else crosses. */
export function readEvent(value: unknown): ActivityEvent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const tool = (value as { tool?: unknown }).tool;
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return;
  const { id, name, state } = tool as Record<string, unknown>;
  if (typeof id !== "string" || !/^[1-8]$/.test(id)) return;
  if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name))
    return;
  return projectTrace({
    stage: "tool_activity",
    call_id: id,
    status: state,
    kind: "integration",
    name,
  });
}
/** The picked model, and its effort when it takes one. */
export function claudePick() {
  const model =
    claudeModels.find((m) => m.id === claudeModel.value) ?? claudeModels[0];
  return { model, effort: model.effort ? claudeEffort.value : null };
}
/** The composer's words for the pick: "Opus 5.5 · 높음". */
export function pickLabel() {
  const { model, effort } = claudePick();
  const level = claudeEfforts.find((e) => e.id === effort);
  return level ? model.label + " · " + level.label : model.label;
}
/** The chat client the harness gets: `ask` for the user's send, `stop` for
 * the stop button. */
export function createClaudeChat(generation: number) {
  return {
    stop: (id: string) =>
      invoke<void>("agent_chat_stop", { generation, id }).then(() => {}),
    async ask(
      turn: { id: string; question: string },
      conversation: string,
      delta: (text: string) => void,
      // `reads`: company data on for this answer; `read` gets each read.
      options: { reads?: boolean; read?: (event: ActivityEvent) => void } = {},
    ) {
      const sink = new Channel<unknown>();
      let active = true;
      sink.onmessage = (value) => {
        if (!active) return;
        if (typeof value === "string") {
          if (value.length <= 16384) delta(value);
          return;
        }
        const event = readEvent(value);
        if (event) options.read?.(event);
      };
      const pick = claudePick();
      try {
        const reply = await invoke<{
          text?: unknown;
          calls?: unknown;
          unread?: unknown;
        } | null>("agent_chat", {
          generation,
          input: {
            id: turn.id,
            conversation,
            text: turn.question,
            model: pick.model.id,
            effort: pick.effort,
            ...(options.reads ? { data: true } : {}),
          },
          sink,
        });
        const text = reply?.text;
        if (typeof text !== "string" || !text.trim() || text.length > 131072)
          throw "AGENT_CHAT_BROKEN";
        // The last state of each read, for one whose message came late.
        if (Array.isArray(reply?.calls))
          for (const tool of reply.calls.slice(0, 8)) {
            const event = readEvent({ tool });
            if (event) options.read?.(event);
          }
        // Claude Code could not start FACTOR's server: nothing was read.
        return reply?.unread === true ? { text, unread: true } : { text };
      } finally {
        active = false;
      }
    },
    problem: chatProblem,
  };
}
export type ClaudeChat = ReturnType<typeof createClaudeChat>;

export type AgentView = AgentState | "checking" | "signing";
/** What the pill shows for a program. */
export function viewOf(info: AgentInfo | undefined): AgentView {
  if (!info) return "checking";
  if (info.signingIn && info.state !== "off") return "signing";
  return info.state;
}
/** The pill colour, in account-design.css terms. */
export function toneOf(view: AgentView) {
  return view === "ready"
    ? "connected"
    : view === "checking" || view === "signing"
      ? "pending"
      : view === "untrusted" || view === "unknown"
        ? "error"
        : "idle";
}
/** How the program is signed in: the Claude plan when the status names one,
 * else the kind of sign-in. */
function signedInAs(info: AgentInfo) {
  if (info.plan && Object.hasOwn(agentCopy.plan, info.plan))
    return agentCopy.plan[info.plan];
  return info.account ? agentCopy.account[info.account] : "";
}
/** One line under a program's name. */
export function summaryOf(tool: AgentTool, info: AgentInfo | undefined) {
  const view = viewOf(info);
  if (!info || view === "checking") return agentCopy.checking;
  switch (view) {
    case "ready":
      // Which account: its address and plan, as Claude Code's status says,
      // and the version, with a word when it is older than FACTOR tried.
      return [
        info.email,
        signedInAs(info),
        info.version,
        info.outdated ? agentCopy.outdated : "",
      ]
        .filter(Boolean)
        .join(" · ");
    case "signing":
      return agentCopy.signing;
    case "signed_out":
      return agentCopy.signedOut[tool];
    case "missing":
      return info.reason === "node"
        ? agentCopy.noNode
        : agentCopy.missing[tool];
    case "untrusted":
      return info.reason === "certificate"
        ? agentCopy.certificate
        : agentCopy.signature;
    case "off":
      return agentCopy.off;
    default:
      return agentCopy.unknown;
  }
}

type Action = "guide" | "sign_in" | "open" | "acknowledge" | "discard";
/** The status of both programs for one FACTOR login, and its actions. Each
 * screen that shows it asks when it opens and again when the user comes back
 * to FACTOR from a sign-in window. A screen that is `enabled` only at times
 * asks nothing before, and stops reading while it is not. */
export function useAgentLink(
  generation: () => number,
  enabled: () => boolean = () => true,
) {
  const state = reactive({
    status: null as AgentStatus | null,
    checking: null as AgentTool | "all" | null,
    pending: null as { action: Action; tool: AgentTool | null } | null,
    opened: null as AgentTool | null,
    error: "",
  });
  let seq = 0;
  let alive = true;
  async function send(request: AgentRequest) {
    const at = ++seq;
    const next = await agentLink<AgentStatus | null>(generation(), request);
    if (alive && at === seq && next) state.status = next;
  }
  async function load(refresh = false, tool?: AgentTool) {
    if (state.checking) return;
    state.checking = tool ?? "all";
    state.error = "";
    try {
      await send({ kind: "status", refresh, ...(tool ? { tool } : {}) });
    } catch (e) {
      if (alive) state.error = agentError(e);
    } finally {
      if (alive) state.checking = null;
    }
  }
  async function act(
    action: Action,
    tool: AgentTool | null,
    run: () => Promise<void>,
  ) {
    if (state.pending) return;
    state.pending = { action, tool };
    state.error = "";
    if (action !== "guide") state.opened = null;
    try {
      await run();
      if (alive && action === "open") state.opened = tool;
    } catch (e) {
      if (alive) state.error = agentError(e);
    } finally {
      if (alive) state.pending = null;
    }
  }
  const guide = (tool: AgentTool) =>
    act("guide", tool, () =>
      agentLink<null>(generation(), { kind: "guide", tool }).then(() => {}),
    );
  const signIn = (tool: AgentTool) =>
    act("sign_in", tool, () => send({ kind: "sign_in", tool }));
  const open = (tool: AgentTool, item?: AgentItem) =>
    act("open", tool, () =>
      send({ kind: "open", tool, ...(item ? { item } : {}) }),
    );
  const acknowledge = (on: boolean) =>
    act("acknowledge", null, () => send({ kind: "acknowledge", on }));
  /** The whole proposal, out of the inbox; the next status leaves it out. */
  async function take(id: string) {
    state.error = "";
    try {
      const proposal = await agentLink<Proposal>(generation(), {
        kind: "take",
        proposal: id,
      });
      if (alive && state.status)
        state.status.inbox = state.status.inbox.filter((p) => p.id !== id);
      return proposal;
    } catch (e) {
      if (alive) state.error = agentError(e);
      return null;
    }
  }
  const discard = (id: string) =>
    act("discard", null, async () => {
      await agentLink<null>(generation(), { kind: "discard", proposal: id });
      if (alive && state.status)
        state.status.inbox = state.status.inbox.filter((p) => p.id !== id);
    });
  // While a session with tools runs, proposals are read every few seconds.
  // A quiet read: no button waits on it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const live = () =>
    enabled() && (state.status?.sessions.some((s) => s.tools) ?? false);
  function poll() {
    clearTimeout(timer);
    if (!alive || !live()) return;
    timer = setTimeout(async () => {
      if (!alive) return;
      if (!state.pending && !state.checking && enabled())
        await send({ kind: "status", refresh: false }).catch(() => {});
      poll();
    }, pollEvery);
  }
  watch(live, (on) => (on ? poll() : clearTimeout(timer)));
  // While a sign-in window is open the state is read again every few
  // seconds, quietly, so the row changes once the window closes.
  let follow: ReturnType<typeof setTimeout> | undefined;
  const signing = () =>
    enabled() &&
    Object.values(state.status?.tools ?? {}).some((info) => info.signingIn);
  function followUp() {
    clearTimeout(follow);
    if (!alive || !signing()) return;
    follow = setTimeout(async () => {
      if (!alive) return;
      if (
        !state.pending &&
        !state.checking &&
        document.visibilityState === "visible"
      )
        await send({ kind: "status", refresh: false }).catch(() => {});
      followUp();
    }, followEvery);
  }
  watch(signing, (on) => (on ? followUp() : clearTimeout(follow)));
  let mounted = false;
  watch(enabled, (on) => {
    if (on && mounted && alive) void load(false);
  });
  function returned() {
    if (document.visibilityState !== "visible" || !enabled()) return;
    const tools = state.status?.tools;
    if (tools && Object.values(tools).some((info) => info.signingIn))
      void load(false);
  }
  onMounted(() => {
    mounted = true;
    window.addEventListener("focus", returned);
    document.addEventListener("visibilitychange", returned);
    if (enabled()) void load(false);
  });
  onBeforeUnmount(() => {
    alive = false;
    clearTimeout(timer);
    clearTimeout(follow);
    window.removeEventListener("focus", returned);
    document.removeEventListener("visibilitychange", returned);
  });
  return { state, load, guide, signIn, open, acknowledge, take, discard };
}
/** How often proposals are read while a session with tools runs. */
export const pollEvery = 3000;
/** How often the state is read while a sign-in window is open. */
export const followEvery = 2500;
/** A session whose tools have not connected after this long is told to the
 * user, with the usual causes. */
export const stallAfter = 20_000;

export type ShareButton = {
  tool: AgentTool;
  view: AgentView;
  label: string;
  /** Open a session, go to AI 공급자 계정, or wait for the state. */
  act: "open" | "settings" | "wait";
  title: string;
};
/** The action for one program where a run or a skill is shared. */
export function shareButton(
  tool: AgentTool,
  info: AgentInfo | undefined,
): ShareButton {
  const view = viewOf(info);
  if (view === "ready" || view === "unknown")
    return {
      tool,
      view,
      label: agentCopy.share.open[tool],
      act: "open",
      title: agentCopy.openTitle[tool],
    };
  const wait = view === "checking" || view === "signing" || view === "off";
  // Where the button goes, said where it shows.
  return {
    tool,
    view,
    label: toolName[tool] + " " + agentCopy.state[view],
    act: wait ? "wait" : "settings",
    title: wait
      ? summaryOf(tool, info)
      : view === "signed_out"
        ? agentCopy.toSettings
        : summaryOf(tool, info) + " · " + agentCopy.share.check,
  };
}

/** A proposal the user applied, as a session and a skill page show it. */
export type Applied = {
  id: string;
  skillId: string;
  tool: AgentTool;
  added: number;
  edited: number;
  at: number;
};
export type FollowUp =
  | { type: "proposal"; key: string; at: number; proposal: Proposal }
  | { type: "applied"; key: string; at: number; applied: Applied };
/** The cards after a session's record or a skill's steps: each proposal that
 * waits for the user and each one applied, in the order they came. The
 * record itself stays as automation.ts tells it. */
export function followUps(
  proposals: readonly Proposal[],
  applied: readonly Applied[],
): FollowUp[] {
  const cards: FollowUp[] = [
    ...proposals.map((proposal) => ({
      type: "proposal" as const,
      key: "p" + proposal.id,
      at: proposal.receivedAt,
      proposal,
    })),
    ...applied.map((done) => ({
      type: "applied" as const,
      key: "a" + done.id,
      at: done.at,
      applied: done,
    })),
  ];
  return cards.sort((a, b) => a.at - b.at);
}

// What the open actions keep for the login in use while the app runs: the
// proposals read out of FACTOR's inbox for their card, those taken out of it
// by 적용 and those done with, the ones applied, the sessions each screen
// opened with the skill each shared, those whose tools ever connected and
// those whose shared skill changed since. A proposal stays in the inbox
// until it is applied or cancelled, so a reload reads it again.
const desk = reactive({
  generation: -1,
  held: [] as Proposal[],
  taken: [] as string[],
  done: [] as string[],
  applied: [] as Applied[],
  opened: {} as Record<string, string[]>,
  skillOf: {} as Record<string, string>,
  connected: [] as string[],
  stale: [] as string[],
});
const reading = new Set<string>();
function deskOf(generation: number) {
  if (desk.generation !== generation) {
    desk.generation = generation;
    desk.held = [];
    desk.taken = [];
    desk.done = [];
    desk.applied = [];
    desk.opened = {};
    desk.skillOf = {};
    desk.connected = [];
    desk.stale = [];
    reading.clear();
  }
  return desk;
}
const whole = (p: unknown): p is Proposal => {
  const v = p as Partial<Proposal> | null;
  return (
    !!v &&
    typeof v.id === "string" &&
    typeof v.skillId === "string" &&
    typeof v.revision === "string" &&
    (v.tool === "claude" || v.tool === "codex") &&
    !!v.source &&
    Array.isArray(v.add) &&
    Array.isArray(v.edits)
  );
};

export type ShareOptions = {
  generation: () => number;
  /** The programs this build may open; with none nothing is asked at all. */
  tools: () => AgentTool[];
  /** The skill whose proposals show here; empty for none. */
  skillId: () => string;
  /** Instead of the one skill: the skills whose proposals show here. */
  matches?: (skillId: string) => boolean;
  /** The screen is on show. */
  active: () => boolean;
  /** Where the sessions opened here are remembered, as "run:<id>". */
  place: () => string;
  /** What is shared, built when the user clicks. */
  item: () => Promise<AgentItem | null>;
};
/** The open actions of a run session or a skill page, and the proposals that
 * come back for its skill. The status is read while the screen is on show,
 * and every few seconds while a session with tools runs. A proposal for the
 * skill is read whole for its card and stays in FACTOR's inbox: 적용 takes
 * it out (`claim`), 취소 drops it. */
export function useAgentShare(options: ShareOptions) {
  const wanted = (skillId: string) =>
    options.matches ? options.matches(skillId) : skillId === options.skillId();
  const enabled = () =>
    options.tools().length > 0 &&
    (!!options.matches || !!options.skillId()) &&
    options.active();
  const link = useAgentLink(options.generation, enabled);
  const state = link.state;
  let alive = true;
  onBeforeUnmount(() => (alive = false));
  deskOf(options.generation());
  // For reading only: another login's desk counts as empty.
  const mine = () =>
    desk.generation === options.generation() ? desk : undefined;
  const buttons = computed(() =>
    options.tools().map((tool) => shareButton(tool, state.status?.tools[tool])),
  );
  const usable = computed(() => buttons.value.some((b) => b.act === "open"));
  const acknowledged = computed(() => !!state.status?.acknowledged);
  // Once asked, the box stays in view, ticked, while the screen is open.
  const asked = ref(false);
  watch(
    () => usable.value && !!state.status && !state.status.acknowledged,
    (missing) => missing && (asked.value = true),
    { immediate: true },
  );
  // One read per proposal, across every screen of the window. A card whose
  // proposal left the inbox (another window applied or dropped it) goes,
  // unless 적용 here took it out.
  async function collect() {
    const generation = options.generation();
    const box = deskOf(generation);
    if (!state.status) return;
    const inbox = state.status.inbox;
    box.held = box.held.filter(
      (p) =>
        !wanted(p.skillId) ||
        box.taken.includes(p.id) ||
        inbox.some((s) => s.id === p.id),
    );
    for (const summary of inbox) {
      if (
        !wanted(summary.skillId) ||
        reading.has(summary.id) ||
        box.done.includes(summary.id) ||
        box.held.some((p) => p.id === summary.id)
      )
        continue;
      reading.add(summary.id);
      try {
        const proposal = await agentLink<Proposal>(generation, {
          kind: "peek",
          proposal: summary.id,
        });
        if (
          desk.generation === generation &&
          whole(proposal) &&
          !desk.done.includes(proposal.id) &&
          !desk.held.some((p) => p.id === proposal.id)
        )
          desk.held.push(proposal);
      } catch {
        // Gone meanwhile: the next status leaves it out.
      } finally {
        reading.delete(summary.id);
      }
    }
  }
  watch(
    () => [state.status?.inbox, options.skillId(), enabled()] as const,
    () => {
      if (enabled()) void collect();
    },
  );
  // Tools that connected once are not reported as blocked.
  watch(
    () => state.status?.sessions,
    (sessions) => {
      const box = deskOf(options.generation());
      for (const s of sessions ?? [])
        if (s.connected && !box.connected.includes(s.id))
          box.connected.push(s.id);
    },
  );
  const stalled = computed(() => {
    const box = mine();
    const opened = box?.opened[options.place()] ?? [];
    const now = Date.now();
    return (state.status?.sessions ?? []).some(
      (s) =>
        opened.includes(s.id) &&
        s.tools &&
        !s.connected &&
        !box?.connected.includes(s.id) &&
        now - s.startedAt >= stallAfter,
    );
  });
  // The session opened here last holds a skill that has changed since: what
  // it proposes now is refused, so more is asked in a session opened again.
  const changed = computed(() => {
    const box = mine();
    const last = box?.opened[options.place()]?.at(-1);
    return (
      !!last &&
      !!box?.stale.includes(last) &&
      (state.status?.sessions ?? []).some((s) => s.id === last)
    );
  });
  async function open(tool: AgentTool) {
    if (state.pending) return;
    let item: AgentItem | null = null;
    try {
      item = await options.item();
    } catch {
      item = null;
    }
    if (!alive) return;
    if (!item) {
      state.error = agentCopy.share.unshared;
      return;
    }
    const generation = options.generation();
    const place = options.place();
    const before = new Set((state.status?.sessions ?? []).map((s) => s.id));
    await link.open(tool, item);
    if (!alive || state.opened !== tool || desk.generation !== generation)
      return;
    const fresh = (state.status?.sessions ?? [])
      .filter((s) => s.tools && !before.has(s.id))
      .map((s) => s.id);
    desk.opened[place] = [...(desk.opened[place] ?? []), ...fresh];
    for (const id of fresh) desk.skillOf[id] = item.skillId;
  }
  // The card goes and stays gone, also from a status read before.
  function forget(id: string) {
    const box = deskOf(options.generation());
    box.held = box.held.filter((p) => p.id !== id);
    if (!box.done.includes(id)) box.done.push(id);
  }
  /** 적용: the proposal comes out of FACTOR's inbox before anything is saved.
   * False when another window took it first, or FACTOR could not tell. One
   * taken here before stays taken: a failed save may be tried again. */
  async function claim(proposal: Proposal) {
    const generation = options.generation();
    if (deskOf(generation).taken.includes(proposal.id)) return true;
    state.error = "";
    try {
      await agentLink<Proposal>(generation, {
        kind: "take",
        proposal: proposal.id,
      });
    } catch (e) {
      if (!alive) return false;
      state.error = agentError(e);
      if (e === "AGENT_GONE") forget(proposal.id);
      return false;
    }
    if (desk.generation !== generation) return false;
    desk.taken.push(proposal.id);
    if (alive && state.status)
      state.status.inbox = state.status.inbox.filter(
        (p) => p.id !== proposal.id,
      );
    return true;
  }
  /** 취소: the card goes, and FACTOR drops the proposal too. */
  function drop(id: string) {
    forget(id);
    void agentLink<null>(options.generation(), {
      kind: "discard",
      proposal: id,
    }).catch(() => {});
  }
  /** 적용 went through: the card gives way to one line, and the sessions
   * that shared the skill before hold an old version of it. */
  function done(proposal: Proposal) {
    const box = deskOf(options.generation());
    forget(proposal.id);
    box.applied.push({
      id: proposal.id,
      skillId: proposal.skillId,
      tool: proposal.tool,
      added: proposal.add.length,
      edited: proposal.edits.length,
      at: Date.now(),
    });
    for (const [session, skill] of Object.entries(box.skillOf))
      if (skill === proposal.skillId && !box.stale.includes(session))
        box.stale.push(session);
  }
  /** A copy of the skill took the proposal into review. */
  function handed(id: string) {
    forget(id);
  }
  // The box shows what FACTOR stored, also when the change was refused.
  async function ack(event: Event) {
    const box = event.target as HTMLInputElement;
    await link.acknowledge(box.checked);
    box.checked = acknowledged.value;
  }
  /** The status could not be read at all: the programs wait on 다시 확인. */
  const failed = computed(() => !state.status && !!state.error);
  const retry = () => link.load(true);
  /** The line under the actions: what to do next, or why nothing opens.
   * Empty while the status could not be read. `stale` is said once the
   * skill changed after the session opened here last shared it. */
  function line(hint: string, stale?: string) {
    if (failed.value) return "";
    if (stale && changed.value) return stale;
    if (state.opened)
      return agentCopy.share.opened[state.opened] + " · " + hint;
    if (usable.value) return hint;
    return buttons.value.some((b) => b.view === "checking")
      ? agentCopy.checking
      : agentCopy.share.fix;
  }
  const proposals = computed(() =>
    (mine()?.held ?? [])
      .filter((p) => wanted(p.skillId))
      .sort((a, b) => a.receivedAt - b.receivedAt),
  );
  const applied = computed(() =>
    (mine()?.applied ?? []).filter((a) => wanted(a.skillId)),
  );
  return reactive({
    state,
    buttons,
    usable,
    acknowledged,
    asked,
    busy: computed(() => !!state.pending || !!state.checking),
    proposals,
    cards: computed(() => followUps(proposals.value, applied.value)),
    stalled,
    changed,
    failed,
    open,
    claim,
    drop,
    done,
    handed,
    ack,
    retry,
    line,
  });
}

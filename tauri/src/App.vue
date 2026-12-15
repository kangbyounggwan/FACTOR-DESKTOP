<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  ArrowDown,
  ArrowUp,
  ArrowLeft,
  PanelRight,
  FileText,
  MessagesSquare,
  Settings,
  ListChecks,
  Search,
  SquarePen,
  Calculator as CalcIcon,
  ListPlus,
  Building2,
  ChevronRight,
  Files,
  FilePenLine,
  FilePlus2,
  LogOut,
  MessageSquare,
  PanelLeft,
  Plug,
  Plus,
  Settings2,
  ShieldCheck,
  Square,
  Workflow,
  X,
} from "@lucide/vue";
import { load, type Profile } from "./api";
import { useHarness } from "./harness";
import { seohanEntry } from "./seohan";
import { useDiagnostics } from "./diagnostics";
import type { Phase, Turn } from "./harness-contract";
import { version as appVersion } from "../package.json";
import ServerSettings from "./ServerSettings.vue";
import SettingsRail from "./SettingsRail.vue";
import SettingsAccount from "./SettingsAccount.vue";
import SettingsAppearance from "./SettingsAppearance.vue";
import { usePreferences } from "./preferences";
import SessionUsage from "./SessionUsage.vue";
import { settingsItems, type SettingsSection } from "./settings";
import { emptyUsage, recordUse, type CountUse } from "./session-usage";
import { fieldPC, localReportPC } from "./planner";
import CopyText from "./CopyText.vue";
import LiveReply from "./LiveReply.vue";
import ToolActivity from "./ToolActivity.vue";
import TurnSteps from "./TurnSteps.vue";
import GraphPreview from "./GraphPreview.vue";
import AnswerText from "./AnswerText.vue";
import { MAX_REVEAL_MS } from "../scripts/live-typing.mjs";
import AnswerInsights from "./AnswerInsights.vue";
import { reviewLabel } from "./answer-insights";
import { waitingForAnswer, liveServerReply } from "./chat-timing";
import ConversationRail from "./ConversationRail.vue";
import WindowControls from "./WindowControls.vue";
import ReportDraft from "./ReportDraft.vue";
import ReportSources from "./ReportSources.vue";
import {
  useReportDrafts,
  answerForExport,
  canInclude,
  draftTitle,
  type DraftReport,
} from "./report-drafts";
import { useReportPane } from "./report-pane";
import Calculator from "./Calculator.vue";
import TodayTasks from "./TodayTasks.vue";
import TodayReminder from "./TodayReminder.vue";
import { useToday } from "./today";
import { todayNative } from "./today-native";
import McpPanel from "./McpPanel.vue";
import mark from "../favicon.png";
declare const __FIELD_QUESTIONS__: string[];
declare const __REPORT_QUESTIONS__: string[];
const reportQuestions =
  typeof __REPORT_QUESTIONS__ === "undefined" ? [] : __REPORT_QUESTIONS__;
const questionNames = [
  "생산 목표량",
  "검사 항목",
  "공정 불량",
  "등록 내역 대조",
  "대화 보고서",
  "오픈이슈 사진",
];
const previousQuestions =
  typeof __FIELD_QUESTIONS__ === "undefined" ? [] : __FIELD_QUESTIONS__;
const profile = ref<Profile>();
const {
  model: preferences,
  style: chatStyle,
  unsaved: unsavedPreferences,
  changed: changedPreferences,
  update: updatePreferences,
  reset: resetPreferences,
} = usePreferences(() => profile.value?.identifier);
const cloud = computed(() => profile.value?.track === "cloud");
const onSite = computed(() => fieldPC(profile.value));
const hasReportExamples = computed(
  () =>
    localReportPC(profile.value) &&
    reportQuestions.length === questionNames.length,
);
const reportExamples = ref(false);
const seohanTools = ref<string[]>([]);
const seohanSetup = ref(false);
let policyTimer: ReturnType<typeof setTimeout> | undefined;
function refreshReadAccess() {
  clearTimeout(policyTimer);
  const entry = seohanEntry(profile.value);
  seohanTools.value = entry?.readOnlyTools ?? [];
  const end = profile.value?.policyExpiresAt;
  if (entry && end)
    policyTimer = setTimeout(
      refreshReadAccess,
      Math.max(1, Math.min(2147483647, end * 1000 - Date.now())),
    );
}
watch(profile, refreshReadAccess, { immediate: true });
window.addEventListener("focus", refreshReadAccess);
onUnmounted(() => {
  window.removeEventListener("focus", refreshReadAccess);
  clearTimeout(policyTimer);
});
const usage = reactive(emptyUsage());
const hasUsage = computed(() => Object.values(usage.counts).some((n) => n > 0));
const countUse: CountUse = (kind, timing) => recordUse(usage, kind, timing);
const resetUsage = () => Object.assign(usage, emptyUsage());
const harness = useHarness(profile, () => openReport("chat", true), countUse);
watch(() => [harness.authenticated, harness.generation] as const, resetUsage, {
  flush: "sync",
});
const diagnostic = useDiagnostics(profile);
const today = useToday(todayNative);
const { alerts: reminders } = today;
const todayPanel = ref<InstanceType<typeof TodayTasks>>();
const calculatorPrompt = ref<HTMLDialogElement>();
function openCalculator() {
  calculatorPrompt.value?.showModal();
  calculatorPrompt.value
    ?.querySelector<HTMLInputElement>("input:not(:disabled)")
    ?.focus();
}
const applying = ref(false);
const endPrompt = ref<HTMLDialogElement>();
const ending = ref(false);
const endError = ref("");
const phaseOf = (t?: Turn | null) => t?.phase ?? "";
// A completed report has one disclosure at the end of the reply. Approval
// prompts, live calls and non-report tools keep their own interaction states.
const reportProcess = (t: Turn) =>
  t.source === "server" &&
  !!t.activity?.items.length &&
  ["done", "failed", "cancelled", "uncertain"].includes(t.phase);
const sourceOf = (t: Turn) => t.source;
// "send": the harness asks again before sending a question that waited for login.
const sendApproval = (t: Turn) => t.approval?.kind === "send";
const introOf = (t: Turn) => t.intro || "";
const {
  surface,
  route: reportRoute,
  opening,
  failure: reportFailure,
  open: openPage,
  pause: pausePage,
} = useReportPane();
const {
  entries,
  current: report,
  selected: reportId,
  ...sheets
} = useReportDrafts();
const bookmarks = reactive(new Set<string>());
const search = ref("");
const viewport = ref(window.innerWidth);
const tool = ref<"tasks" | "report">("tasks");
const pluginLogin = ref(false);
const showExamples = ref(false);
const view = ref<"chat" | "settings" | "mcp" | "report" | "history">("chat");
const inSettings = computed(
  () => view.value === "settings" || view.value === "mcp",
);
const section = ref<SettingsSection>("general");
const sectionTitle = computed(
  () => settingsItems.find((item) => item.id === section.value)?.title,
);
const settingsOpen = ref(true);
const settingsStatus = computed(() =>
  cloud.value
    ? "클라우드 검증판"
    : harness.authenticated
      ? "리포트 로그인됨"
      : profile.value?.api
        ? "로그인 필요"
        : "서버 설정 필요",
);
const hideLeft = ref(false);
const preferRight = ref<boolean>();
const extraRight = ref(false);
const showRight = computed(() =>
  view.value === "chat"
    ? (preferRight.value ?? viewport.value >= 1060)
    : !inSettings.value && extraRight.value,
);
const showPaper = computed(
  () => view.value === "chat" && tool.value === "report" && !!report.value,
);
const constrained = computed(
  () => viewport.value < (showPaper.value ? 1110 : 950),
);
// Settings replace the workspace navigation. Opening or folding them must
// leave both the conversation sidebar and the task panel as the user left them.
const collapsed = computed(() =>
  inSettings.value
    ? !settingsOpen.value
    : hideLeft.value || (showRight.value && constrained.value),
);
const navLabel = computed(() =>
  inSettings.value
    ? collapsed.value
      ? "설정 메뉴 펼치기"
      : "설정 메뉴 접기"
    : collapsed.value
      ? "왼쪽 메뉴 열기"
      : "왼쪽 메뉴 닫기",
);
const localeDate = (created: number) =>
  new Date(created).toLocaleString("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const error = ref(""),
  notice = ref(""),
  mcpBusy = ref(false),
  sessionEpoch = ref(0),
  confirmClear = ref(false);
function resizeShell() {
  viewport.value = window.innerWidth;
}
function toggleBookmark(id: string) {
  if (bookmarks.has(id)) bookmarks.delete(id);
  else bookmarks.add(id);
}
function toggleLeft() {
  if (inSettings.value) {
    settingsOpen.value = !settingsOpen.value;
    if (settingsOpen.value) void nextTick(focusSettingsLink);
    return;
  }
  const open = collapsed.value;
  hideLeft.value = !open;
  if (open && showRight.value && constrained.value) setRight(false);
}
function setRight(open: boolean) {
  if (view.value === "chat") preferRight.value = open;
  else if (!inSettings.value) extraRight.value = open;
}
function showTool(next: "tasks" | "report") {
  tool.value = next;
  setRight(true);
}
function includeTurn(t: Turn) {
  sheets.include(harness.current.id, t);
  showTool("report");
}
function previewReportQuestion(question: string) {
  reportExamples.value = false;
  void editQuestion(question);
}
function openPriorDraft(t: Turn) {
  const thread = harness.current;
  if (
    thread.turns.some((turn) => turn.id === t.id) &&
    sheets.collect(thread.id, t, thread.turns)
  )
    showTool("report");
}
const linkedAnswers = computed(
  () => new Set(report.value?.sections.map((s) => s.id)),
);
async function addTodo(q: string) {
  showTool("tasks");
  await nextTick();
  todayPanel.value?.fromQuestion(q);
}
async function openReminder(id: string) {
  if (inSettings.value) {
    if (held()) return;
    await go("chat");
    if (view.value !== "chat") return;
  }
  showTool("tasks");
  await nextTick();
  if (!todayPanel.value) return;
  today.dismiss(id);
  await todayPanel.value?.focusTask(id);
}
async function startDraft() {
  if (held()) return;
  await go("chat");
  sheets.start(harness.current.id);
  showTool("report");
  await nextTick();
  document.querySelector<HTMLInputElement>(".paper input")?.focus();
}
async function resumeDraft(doc: DraftReport) {
  if (held() || harness.busy) return;
  if (harness.threads.some((t) => t.id === doc.thread))
    harness.select(doc.thread);
  else if (harness.current.id !== doc.thread) harness.newChat();
  await go("chat");
  reportId.value = doc.id;
  // The source conversation may already have dropped off the recents list.
  if (doc.thread !== harness.current.id) doc.thread = harness.current.id;
  showTool("report");
}
function restoreConversation() {
  sheets.restore(harness.current.id);
  if (report.value) showTool("report");
  else tool.value = "tasks";
}
function removeDraft(id: string) {
  sheets.remove(id);
  tool.value = "tasks";
}
function returnToChat() {
  void go("chat").then(() => composer.value?.focus());
}
async function openSeohanChat() {
  if (held()) return;
  await go("chat");
  if (view.value !== "chat" || harness.busy) return;
  if (seohanTools.value.includes("seohan_catalog"))
    await send("서한 MCP 지표 목록");
  else await editQuestion("서한 MCP ");
}
window.addEventListener("resize", resizeShell);
window.addEventListener("factor:workspace", returnToChat);
onUnmounted(() => {
  window.removeEventListener("resize", resizeShell);
  window.removeEventListener("factor:workspace", returnToChat);
  clearTimeout(noticeTimer);
});

const draft = computed({
  get: () => harness.current.draft,
  set: (value: string) => {
    harness.current.draft = value;
  },
});
const composer = ref<HTMLTextAreaElement>(),
  transcript = ref<HTMLElement>(),
  heading = ref<HTMLElement>(),
  clearPrompt = ref<HTMLElement>();
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
const title = computed(() =>
  view.value === "chat"
    ? latest.value
      ? harness.current.title
      : "업무 대화"
    : view.value === "report"
      ? modules.value.find((item) => item.route === reportRoute.value)?.name ||
        "리포트 대화"
      : view.value === "history"
        ? profile.value?.api
          ? "이 창의 초안"
          : "보고서 이력"
        : "환경설정",
);
const inspected = ref<string>();
const latest = computed(() => harness.current.turns.at(-1));
const selected = computed(() =>
  harness.busy
    ? harness.active
    : harness.current.turns.find((t) => t.id === inspected.value) ||
      latest.value,
);
const awayFromEnd = ref(false);
const recent = computed(() =>
  harness.threads.filter((t) => t.turns.length || t.draft.trim()),
);
const phases: Record<Phase, string> = {
  planning: "요청 확인 중",
  setup: "설정 필요",
  login: "사내 로그인 대기",
  approval: "실행 승인 대기",
  confirming: "Windows 확인 대기",
  running: "도구 실행 중",
  streaming: "답변 수신 중",
  done: "완료",
  failed: "실패",
  cancelled: "취소됨",
  uncertain: "실행 여부 미확정",
};
const phaseLabel = (turn: Turn) =>
  reviewLabel(turn.workdayNote) ??
  (waitingForAnswer(turn) ? "응답 대기" : phases[turn.phase]);
const visiblePrefix = new WeakMap<Turn, string>();
function onReplyPaint(id: string, visible: string) {
  if (latest.value?.id === id) visiblePrefix.set(latest.value, visible);
  if (id === latest.value?.id && !awayFromEnd.value) followLatest();
}
function typingPrefix(turn: Turn) {
  const timing = turn.timing;
  if (
    !preferences.value.typing ||
    turn !== latest.value ||
    turn.reattached ||
    !timing ||
    timing.text === undefined ||
    performance.now() - timing.start - timing.text > MAX_REVEAL_MS
  )
    return;
  return visiblePrefix.get(turn) ?? "";
}
function onReplyOpening(id: string, at: number) {
  const turn = latest.value;
  if (turn?.id === id && turn.timing && waitingForAnswer(turn))
    turn.timing.opening ??= at;
}
const sources: Record<Turn["source"], string> = {
  local: "이 PC · 로컬 계산",
  server: "사내 서버",
  claude: "Claude · 개별 질문",
  mcp: "MCP 도구",
  none: "실행 안 함",
};
// Announce prompts that need the user (approval, login, native confirmation)
// instead of holding them back until the turn ends.
const working = computed(() =>
  ["planning", "running", "streaming"].includes(phaseOf(harness.active)),
);
const threadCount = computed(
  () =>
    recent.value.length +
    Number(
      !!draft.value.trim() &&
        !recent.value.some((t) => t.id === harness.current.id),
    ),
);
const hasHistory = computed(
  () => threadCount.value > 0 || entries.value.length > 0,
);
const usageOnly = computed(() => hasUsage.value && !hasHistory.value);
const searchOpen = ref(false);
const searchInput = ref<HTMLInputElement>();
async function toggleSearch() {
  searchOpen.value = !searchOpen.value;
  search.value = "";
  await nextTick();
  searchInput.value?.focus();
}
const visibleThreads = computed(() => {
  const q = search.value.trim().toLocaleLowerCase();
  return !q
    ? recent.value
    : recent.value.filter((t) =>
        [
          t.title,
          t.draft,
          ...t.turns.flatMap((a) => [a.question, a.answer]),
        ].some((s) => s.toLocaleLowerCase().includes(q)),
      );
});
const modules = computed(() => [
  { name: "보고서 생성", route: "generate", icon: FilePlus2 },
  { name: "보고서 이력", route: "history", icon: Files },
  ...(profile.value?.api
    ? [
        { name: "공정·설비 탐색", route: "ontology", icon: Workflow },
        { name: "리포트 대화", route: "chat", icon: MessagesSquare },
      ]
    : []),
]);
const starters = [
  {
    title: "생산 달성률 계산",
    detail: "목표와 실적을 비교합니다",
    prompt: "목표 1000개, 생산 783개 달성률 계산해 줘",
  },
  {
    title: "생산 현황 질문",
    detail: "사내 데이터 조회 · 로그인 필요",
    prompt: "오늘 생산 현황을 요약해 줘",
    server: true,
  },
  {
    title: "사용 가능한 도구",
    detail: "연결된 업무 도구를 확인합니다",
    prompt: "사용 가능한 도구를 알려 줘",
  },
];
const fieldStarters: typeof starters = [
  {
    title: "LMS·SPC 검산",
    detail: "외부 전송 없이 최근 7일 중 자료가 있는 최신 하루를 확인합니다",
    prompt: "LMS·SPC 실데이터 확인",
  },
  {
    title: "LMS 생산 목표량",
    detail: "중복 순번을 제외한 생산 계획을 확인합니다",
    prompt: "최근 LMS 생산 목표량",
  },
  {
    title: "SPC 자주검사",
    detail: "대상 라인의 검사 상세 건수를 확인합니다",
    prompt: "최근 SPC 자주검사",
  },
  {
    title: "Claude 응답 확인",
    detail: "외부 AI에 OK 문구만 요청합니다",
    prompt: "Claude 응답 확인",
  },
  ...(previousQuestions.length === 3
    ? [
        {
          title: "이전 질문 3개",
          detail:
            "11월 P91A 생산 목표와 P91A·P92C 자주검사 NG를 한 번에 확인합니다",
          prompt: previousQuestions.join("\n"),
        },
      ]
    : []),
  {
    title: "오늘 불량 라인",
    detail: "사번으로 로그인한 서한 리포트에 질문합니다",
    prompt: "오늘 불량라인정리",
  },
];
let fetchSequence = 0;
async function refresh() {
  const seq = ++fetchSequence;
  error.value = "";
  // Never display a policy cached from an earlier visit while the native check runs.
  if (profile.value?.track === "seohan" && profile.value.approved.length) {
    profile.value = {
      ...profile.value,
      approved: [],
      policyStatus: undefined,
      policyExpiresAt: null,
    };
  }
  try {
    const current = await load();
    if (seq !== fetchSequence) return;
    profile.value = current;
    document.title = `${current.name} 업무 공간 · FACTOR`;
  } catch (e) {
    if (seq === fetchSequence) error.value = String(e);
  }
}
onMounted(refresh);
function setNotice(text: string, seconds = 0) {
  clearTimeout(noticeTimer);
  notice.value = text;
  if (seconds)
    noticeTimer = setTimeout(() => (notice.value = ""), seconds * 1000);
}
// Clear controls outside the conversation store on shared-PC session changes.
function clearPrivateInputs(keepToday = false) {
  resetUsage();
  showExamples.value = false;
  if (!keepToday) {
    today.reset();
    void today.activate(harness.authenticated ? harness.generation : null);
  }
  calculatorPrompt.value?.close();
  draft.value = "";
  inspected.value = undefined;
  awayFromEnd.value = false;
  error.value = "";
  setNotice("");
  sheets.reset();
  bookmarks.clear();
  tool.value = "tasks";
  search.value = "";
  searchOpen.value = false;
  confirmClear.value = false;
  pluginLogin.value = false;
  sessionEpoch.value++;
}
watch(
  () => harness.authenticated,
  (active, previous) => {
    if (active && !previous) void today.activate(harness.generation);
    if (active && !previous && view.value === "report" && pluginLogin.value) {
      pluginLogin.value = false;
      void go("mcp");
    }
    if (previous && !active) {
      endPrompt.value?.close();
      clearPrivateInputs();
    }
  },
  { flush: "sync" },
);
watch(
  () => [profile.value?.api, profile.value?.chat, profile.value?.storage],
  (next, old) => {
    if (old[0] && old.some((value, i) => value !== next[i]))
      clearPrivateInputs();
  },
);
function dismissNotice() {
  setNotice("");
}
// A manual MCP call in flight, or one whose outcome is still unconfirmed,
// would be lost with its panel. Stay on the screen and say why.
function held() {
  if (applying.value) return true;
  if (view.value !== "mcp" || !mcpBusy.value) return false;
  setNotice(
    "MCP 도구 요청이 아직 정리되지 않았습니다. 응답을 기다리거나, 실행 여부 확인 안내를 마친 뒤 이동하세요.",
  );
  return true;
}
async function go(
  to: typeof view.value,
  keepNotice = false,
  target?: SettingsSection,
) {
  if (applying.value || (to !== "mcp" && held())) return;
  if (to === "settings" || to === "mcp") {
    if (!inSettings.value) settingsOpen.value = true;
    section.value = to === "mcp" ? "plugins" : (target ?? "general");
  }
  if (to !== "report") pluginLogin.value = false;
  // Check the current local policy when re-entering settings, including after login.
  if (to === "mcp" && view.value !== "mcp" && profile.value?.track === "seohan")
    void refresh();
  if (to !== "mcp") {
    mcpBusy.value = false;
    seohanSetup.value = false;
  }
  if (!keepNotice) setNotice("");
  if (to !== view.value) extraRight.value = false;
  confirmClear.value = false;
  view.value = to;
  await nextTick();
  heading.value?.focus();
}
// Switching settings keeps keyboard focus on the active command in the rail.
const settingsPane = ref<HTMLElement>();
const settingsRail = ref<HTMLElement>();
const pluginPanel = ref<InstanceType<typeof McpPanel>>();
async function managePlugin(service: string) {
  const generation = harness.generation;
  await openSettings("plugins");
  if (harness.authenticated && generation === harness.generation)
    pluginPanel.value?.openAccount(service);
}
function focusSettingsLink() {
  settingsRail.value?.querySelector<HTMLElement>("nav [aria-current]")?.focus();
}
async function showSeohanSetup() {
  if (held()) return;
  seohanSetup.value = true;
  await openSettings("mcp");
  settingsPane.value
    ?.querySelector<HTMLElement>('[data-testid="reload-policy"]')
    ?.focus();
}
async function openSettings(target: SettingsSection | "settings" | "mcp") {
  const next =
    target === "settings" ? "general" : target === "mcp" ? "plugins" : target;
  if (held()) return;
  const to = next === "plugins" ? "mcp" : "settings";
  await go(to, false, next);
  if (view.value !== to || section.value !== next) return;
  if (settingsPane.value) settingsPane.value.scrollTop = 0;
  focusSettingsLink();
}
async function newChat() {
  if (held()) return;
  harness.newChat();
  restoreConversation();
  await go("chat");
  composer.value?.focus();
}
async function selectThread(id: string) {
  if (held()) return;
  harness.select(id);
  restoreConversation();
  await go("chat");
}
async function send(value?: string) {
  const typed = value === undefined;
  const text = (typed ? draft.value : value).trim();
  if (!text || harness.busy) return;
  const before = harness.current.turns.at(-1)?.id;
  const thread = harness.current.id;
  if (typed) draft.value = "";
  const sent = harness.send(text).catch((e) => {
    error.value = String(e);
  });
  // The harness records an accepted question synchronously. Anything it
  // refused goes back to the input instead of being lost.
  if (
    typed &&
    harness.current.id === thread &&
    harness.current.turns.at(-1)?.id === before
  )
    draft.value = text;
  await sent;
}
async function editQuestion(q: string) {
  if (harness.busy) return;
  showExamples.value = false;
  if (draft.value.trim() && draft.value !== q) {
    setNotice(
      "작성 중인 초안을 유지했습니다. 입력창을 비운 뒤 다시 편집하세요.",
      6,
    );
  } else {
    draft.value = q;
    setNotice("");
  }
  await nextTick();
  composer.value?.focus();
}
async function useStarter(starter: (typeof starters)[number]) {
  showExamples.value = false;
  if (starter.server && !profile.value?.api) {
    // Hold the question; it is sent only when the user presses send later.
    if (!draft.value.trim()) draft.value = starter.prompt;
    setNotice(
      "이 질문은 사내 서버 연결이 필요합니다. 주소를 적용하고 로그인한 뒤 업무 대화에서 직접 전송하세요. 질문은 입력창에 남겨 두었습니다.",
    );
    await go("settings", true);
    return;
  }
  await send(starter.prompt);
}
function keydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void send();
  }
}
async function loginForPlugin() {
  if (held() || opening.value) return;
  pluginLogin.value = true;
  try {
    await openReport("chat", true);
  } catch {
    pluginLogin.value = false;
    await go("mcp");
    setNotice(
      "로그인 화면을 열지 못했습니다. 일반 설정에서 연결을 확인하세요.",
      8,
    );
  }
}
const returnAfterSignIn = ref<"chat" | "account" | false>(false);
async function signIn() {
  if (held() || opening.value || harness.busy || !profile.value?.api) return;
  returnAfterSignIn.value =
    inSettings.value && section.value === "account" ? "account" : "chat";
  try {
    await openReport("chat", true);
  } catch (e) {
    returnAfterSignIn.value = false;
    setNotice(String(e));
  }
}
watch(
  () => harness.authenticated,
  (ready) => {
    if (ready && returnAfterSignIn.value && view.value === "report") {
      const target = returnAfterSignIn.value;
      returnAfterSignIn.value = false;
      if (target === "account") void openSettings("account");
      else void returnToChat();
    }
  },
);
watch(view, (to) => {
  if (to !== "report") returnAfterSignIn.value = false;
});
async function openReport(
  route: string,
  forLogin = false,
  documentId?: string,
) {
  const document = documentId
    ? { id: documentId, generation: harness.generation }
    : undefined;
  if (document && (!harness.authenticated || harness.busy)) return;
  if (opening.value || held()) {
    if (forLogin)
      throw Error("보고서를 여는 중입니다. 잠시 후 다시 시도하세요.");
    return;
  }
  if (!profile.value?.api) {
    if (route === "generate") return startDraft();
    if (route === "history") return go("history");
    setNotice(
      "사내 조회는 환경설정에서 서버 주소를 적용하면 사용할 수 있습니다.",
      6,
    );
    return;
  }
  await go("report");
  try {
    await openPage(route, document);
  } catch (e) {
    if (forLogin) {
      await go("chat");
      throw e;
    }
  }
}
watch(
  () => harness.active?.phase,
  (phase, old) => {
    if (
      old === "login" &&
      view.value === "report" &&
      (phase === "approval" || !phase)
    )
      returnToChat();
  },
);
async function askEndSession() {
  if (held() || !harness.authenticated) return;
  if (harness.busy || opening.value) {
    setNotice("진행 중인 작업을 마치거나 취소한 뒤 세션을 종료하세요.", 8);
    return;
  }
  endError.value = "";
  await pausePage(true);
  if (harness.authenticated) endPrompt.value?.showModal();
  else await pausePage(false);
}
async function endSession() {
  if (ending.value || !harness.authenticated || held()) return;
  ending.value = true;
  try {
    await harness.endSession();
    endPrompt.value?.close();
    await go("chat");
    composer.value?.focus();
  } catch (e) {
    endError.value = String(e);
  } finally {
    ending.value = false;
  }
}
async function askClear() {
  confirmClear.value = true;
  await nextTick();
  clearPrompt.value?.focus();
}
async function clearAll() {
  if (harness.busy) return;
  if (usageOnly.value) {
    resetUsage();
    confirmClear.value = false;
    setNotice("이 창의 사용량을 초기화했습니다.", 5);
  } else {
    harness.clear();
    clearPrivateInputs(true);
  }
  await nextTick();
  heading.value?.focus();
}
// Controls that disappear with a finished step must not drop keyboard focus.
watch(
  () => harness.busy,
  async (busy) => {
    if (busy) return;
    await nextTick();
    if (view.value === "chat" && document.activeElement === document.body)
      composer.value?.focus();
  },
);
watch(
  () => phaseOf(selected.value),
  async (phase) => {
    if (view.value !== "chat") return;
    await nextTick();
    if (phase !== "approval") return;
    const at = document.activeElement;
    if (at === document.body || (at === composer.value && !draft.value))
      transcript.value
        ?.querySelector<HTMLElement>("[data-approval-title]")
        ?.focus({ preventScroll: true });
    if (!awayFromEnd.value) followLatest();
  },
);
function recordScroll() {
  const el = transcript.value;
  if (el)
    awayFromEnd.value = el.scrollHeight - el.clientHeight - el.scrollTop > 54;
}
function followLatest() {
  awayFromEnd.value = false;
  const el = transcript.value;
  if (el) el.scrollTop = latest.value ? el.scrollHeight : 0;
}
watch(
  [() => harness.current.id, () => latest.value?.id, view],
  () => {
    inspected.value = undefined;
    followLatest();
  },
  { flush: "post" },
);
watch(
  [
    () =>
      latest.value?.source === "server" ? undefined : latest.value?.answer,
    () => latest.value?.phase,
  ],
  ([, phase], [, previous]) => {
    if (awayFromEnd.value) return;
    // For a long card, keep the first evidence visible instead of jumping
    // straight past it. Never move a reader who has scrolled up.
    const pane = transcript.value;
    if (
      pane &&
      phase === "done" &&
      previous === "streaming" &&
      latest.value?.source === "server" &&
      (latest.value.preview || latest.value.workdayNote)
    ) {
      const answer = pane.querySelector<HTMLElement>(
        ".turn:last-of-type .answer",
      );
      if (answer && answer.offsetHeight > pane.clientHeight - 24) {
        pane.scrollTop +=
          answer.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          12;
        recordScroll();
        return;
      }
    }
    followLatest();
  },
  { flush: "post" },
);
async function showDetails(turn: Turn) {
  if (harness.busy) return;
  inspected.value = turn.id === latest.value?.id ? undefined : turn.id;
  await nextTick();
  const panel = transcript.value?.querySelector<HTMLElement>(".turn-details");
  const target = reportProcess(turn)
    ? panel?.closest(".turn")?.querySelector<HTMLElement>(".calls summary")
    : panel?.querySelector<HTMLElement>("summary,button");
  target?.focus({ preventScroll: true });
  (target || panel)?.scrollIntoView({ block: "nearest" });
}
function json(value: unknown) {
  return JSON.stringify(value, null, 2);
}
const production = computed(() => {
  const turn = selected.value;
  if (
    turn?.source !== "local" ||
    !turn.result ||
    typeof turn.result !== "object"
  )
    return null;
  const { rate, target, actual } = turn.result as Record<string, unknown>;
  if (
    typeof rate !== "number" ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    typeof target !== "number" ||
    !Number.isSafeInteger(target) ||
    target <= 0 ||
    typeof actual !== "number" ||
    !Number.isSafeInteger(actual) ||
    actual < 0
  )
    return null;
  const delta = actual - target;
  return {
    rate:
      rate.toLocaleString("ko-KR", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }) + "%",
    target: target.toLocaleString("ko-KR"),
    actual: actual.toLocaleString("ko-KR"),
    gap:
      delta === 0
        ? "목표 수량 달성"
        : (delta > 0 ? "목표 초과 " : "잔여 수량 ") +
          Math.abs(delta).toLocaleString("ko-KR") +
          "개",
    achieved: delta >= 0,
    // Relative lengths compare production with the actual target before rounding.
    filled: (100 * actual) / Math.max(target, actual) + "%",
    marker: (100 * target) / Math.max(target, actual) + "%",
  };
});
</script>
<template>
  <div
    class="shell minimal"
    :class="{ collapsed }"
    :style="chatStyle"
    :data-track="profile?.track"
    :data-verification="!!profile?.verification"
    :data-signed-in="harness.authenticated"
  >
    <aside
      v-if="!collapsed && inSettings"
      id="workspace-nav"
      ref="settingsRail"
      class="settings-side"
      aria-label="환경설정 탐색"
    >
      <SettingsRail
        :active="section"
        :compact="viewport <= 600"
        :name="profile?.name || 'FACTOR'"
        :status="settingsStatus"
        :applying="applying"
        @select="openSettings"
        @close="returnToChat"
      />
    </aside>
    <aside
      v-else-if="!collapsed"
      id="workspace-nav"
      class="sidebar"
      aria-label="업무 탐색"
    >
      <button
        class="brand"
        aria-label="FACTOR 업무 대화 홈"
        @click="go('chat')"
      >
        <img :src="mark" alt="" />FACTOR <span>Desktop</span>
      </button>
      <button
        class="new-chat"
        data-testid="new-chat"
        :disabled="harness.busy"
        @click="newChat"
        title="새 대화"
      >
        <SquarePen /><span>새 대화</span>
      </button>
      <nav aria-label="주 메뉴">
        <button
          title="업무 대화"
          @click="go('chat')"
          :aria-current="view === 'chat' ? 'page' : undefined"
        >
          <MessageSquare />업무 대화
        </button>
        <button
          v-for="item in cloud ? [] : modules"
          :key="item.route"
          :title="item.name"
          :disabled="opening"
          :aria-current="
            (view === 'report' && reportRoute === item.route) ||
            (view === 'history' && !profile?.api && item.route === 'history')
              ? 'page'
              : undefined
          "
          @click="openReport(item.route)"
        >
          <component :is="item.icon" />{{ item.name }}
        </button>
        <button
          v-if="!cloud && profile?.api && entries.length"
          title="이 창의 초안"
          @click="go('history')"
          :aria-current="view === 'history' ? 'page' : undefined"
        >
          <FilePenLine />이 창의 초안
        </button>
      </nav>
      <section class="recents" aria-label="최근 대화">
        <div class="nav-label">
          최근 대화
          <button
            aria-label="대화 검색"
            title="대화 검색"
            @click="toggleSearch"
            v-if="recent.length || searchOpen"
          >
            <Search v-if="!searchOpen" /><X v-else />
          </button>
        </div>
        <input
          v-if="searchOpen"
          ref="searchInput"
          v-model="search"
          type="search"
          placeholder="이 창에서 검색"
          aria-label="최근 대화 검색"
          @keydown.esc="toggleSearch"
        />
        <div class="recent-list">
          <p v-if="!visibleThreads.length">
            {{ search ? "검색 결과가 없습니다." : "아직 대화가 없습니다." }}
          </p>
          <button
            v-for="thread in visibleThreads"
            :key="thread.id"
            :aria-current="
              view === 'chat' && harness.current.id === thread.id
                ? 'true'
                : undefined
            "
            :disabled="harness.busy"
            :title="thread.title"
            @click="selectThread(thread.id)"
          >
            <FilePenLine
              v-if="thread.draft.trim()"
              :size="15"
              aria-hidden="true"
            />
            <span
              ><b v-if="thread.draft.trim()" class="draft-flag">초안 </b
              >{{ thread.title }}</span
            >
          </button>
        </div>
      </section>
      <div class="sidebar-bottom">
        <button
          type="button"
          title="환경설정"
          data-testid="settings"
          @click="go('settings')"
        >
          <Settings /><span>환경설정</span>
        </button>
        <div class="tenant">
          <Building2 :size="17" /><b>{{ profile?.name || "서한" }}</b
          ><small>{{
            onSite
              ? "현장 PC"
              : profile?.site
                ? "서한 서버"
                : profile?.verification
                  ? "검증판"
                  : cloud
                    ? "클라우드"
                    : "사내망"
          }}</small>
        </div>
      </div>
    </aside>
    <main class="workspace">
      <header class="top row" data-tauri-drag-region>
        <button
          class="icon"
          data-testid="toggle-nav"
          :title="navLabel"
          :aria-label="navLabel"
          :aria-expanded="!collapsed"
          aria-controls="workspace-nav"
          @click="toggleLeft"
        >
          <PanelLeft :size="19" />
        </button>
        <button
          v-if="view !== 'chat' && (!inSettings || collapsed)"
          class="icon"
          data-testid="back-chat"
          title="업무 대화로 돌아가기"
          aria-label="업무 대화로 돌아가기"
          @click="returnToChat"
        >
          <ArrowLeft :size="18" />
        </button>
        <button
          v-else-if="collapsed && view === 'chat'"
          class="icon"
          title="새 대화"
          data-testid="new-chat"
          :disabled="harness.busy"
          @click="newChat"
        >
          <SquarePen :size="18" />
        </button>
        <button
          v-if="collapsed && !inSettings"
          type="button"
          title="환경설정"
          aria-label="환경설정"
          class="icon"
          data-testid="settings"
          @click="go('settings')"
        >
          <Settings :size="18" />
        </button>
        <h1 ref="heading" tabindex="-1" data-tauri-drag-region>{{ title }}</h1>
        <span
          class="title-drag"
          data-testid="window-drag"
          data-tauri-drag-region
          aria-hidden="true"
        ></span>
        <button
          v-if="onSite && !harness.authenticated && view !== 'report'"
          data-testid="field-login"
          class="employee-login"
          :disabled="opening || harness.busy"
          @click="signIn"
        >
          서한 로그인
        </button>
        <button
          v-if="harness.authenticated && !cloud"
          data-testid="end-session"
          class="icon end-session"
          title="이 PC에서 세션 종료"
          aria-label="이 PC에서 세션 종료"
          @click="askEndSession"
        >
          <LogOut :size="18" />
        </button>
        <button
          v-if="report && view === 'chat' && !(showPaper && showRight)"
          class="icon"
          title="보고서 초안 열기"
          aria-label="보고서 초안 열기"
          @click="showTool('report')"
        >
          <FileText :size="18" />
        </button>
        <button
          v-if="showPaper && showRight"
          class="icon"
          title="오늘 할 일"
          aria-label="오늘 할 일"
          @click="showTool('tasks')"
        >
          <ListChecks :size="19" />
        </button>
        <button
          v-if="!inSettings"
          class="icon"
          data-testid="toggle-right"
          :title="
            showRight
              ? '오른쪽 패널 닫기'
              : showPaper
                ? '보고서 초안 열기'
                : '오늘 할 일 열기'
          "
          :aria-label="showRight ? '오른쪽 패널 닫기' : '오른쪽 패널 열기'"
          :aria-expanded="showRight"
          aria-controls="workspace-panel"
          @click="setRight(!showRight)"
        >
          <PanelRight :size="19" />
        </button>
        <WindowControls @failure="setNotice($event, 8)" />
      </header>
      <dialog
        ref="endPrompt"
        @close="pausePage(false)"
        class="end-prompt"
        aria-labelledby="end-title"
        aria-describedby="end-detail"
        @cancel="ending && $event.preventDefault()"
      >
        <h2 id="end-title">이 PC에서 세션을 종료할까요?</h2>
        <p id="end-detail">
          리포트 세션과 문서 창을 닫고 이 창의 일회성 할 일, 대화, 초안과 도구
          입력값을 지웁니다. 계정의 반복 일정은 이 PC에 남으며 같은 계정으로
          다시 로그인하면 표시됩니다. 설정한 서버 주소와 사내 대화 기록도
          유지됩니다.
        </p>
        <p v-if="endError" role="alert">{{ endError }}</p>
        <div class="row actions">
          <button
            class="secondary"
            data-testid="end-session-cancel"
            autofocus
            :disabled="ending"
            @click="endPrompt?.close()"
          >
            취소
          </button>
          <button
            class="danger"
            data-testid="end-session-confirm"
            :disabled="ending"
            @click="endSession"
          >
            {{ ending ? "종료 중" : "세션 종료" }}
          </button>
        </div>
      </dialog>
      <div v-if="error" class="shell-error" role="alert">
        설정을 불러오거나 요청을 처리하지 못했습니다. {{ error
        }}<button class="secondary" @click="refresh">설정 다시 불러오기</button>
      </div>
      <div class="shell-status" role="status">
        <TodayReminder
          v-if="reminders.length"
          :key="reminders[0].id"
          :item="reminders[0]"
          :show-title="preferences.showTitle"
          :count="reminders.length"
          @open="openReminder(reminders[0].id)"
          @done="today.completeAlert(reminders[0].id)"
          @later="today.dismiss(reminders[0].id, true)"
          @dismiss="today.dismiss(reminders[0].id)"
        />
        <span v-if="latest?.phase === 'streaming'" class="sr-only">{{
          latest.steps.at(-1)?.label
        }}</span>
        <div
          v-if="harness.notice"
          class="shell-notice"
          data-testid="harness-notice"
        >
          <span>{{ harness.notice }}</span><button
            class="icon"
            aria-label="안내 닫기"
            @click="harness.notice = ''"
          >
            <X :size="16" />
          </button>
        </div>
        <div v-if="notice" class="shell-notice" data-testid="shell-notice">
          <span>{{ notice }}</span><button
            class="icon"
            aria-label="안내 닫기"
            @click="dismissNotice"
          >
            <X :size="16" />
          </button>
        </div>
      </div>
      <div
        class="workspace-body"
        :class="{
          'with-panel': showRight,
          'with-paper': showPaper && showRight,
        }"
      >
        <section
          v-if="view === 'report'"
          ref="surface"
          class="report-surface"
          data-testid="report-viewport"
          :aria-label="title"
        >
          <div v-if="reportFailure" role="alert">
            <h2>보고서를 표시할 수 없습니다</h2>
            <p>{{ reportFailure }}</p>
            <button class="secondary" @click="openReport(reportRoute)">
              다시 시도
            </button>
          </div>
          <span v-else-if="opening" role="status">불러오는 중…</span>
        </section>
        <section
          v-if="view === 'history'"
          class="content drafts"
          data-testid="draft-history"
        >
          <header>
            <h2>이 창의 초안</h2>
            <button class="secondary" @click="startDraft">
              <Plus :size="16" />새 초안
            </button>
          </header>
          <p>초안은 앱을 닫거나 세션을 종료하면 사라집니다.</p>
          <div v-if="!entries.length" class="no-history">
            <Files :size="28" />
            <h3>작성한 보고서가 없습니다</h3>
            <p>대화의 답변을 선택하거나 직접 작성해 보세요.</p>
          </div>
          <button
            class="draft-row"
            v-for="item in entries"
            :key="item.id"
            @click="resumeDraft(item)"
            :disabled="harness.busy"
          >
            <FileText :size="19" /><b>{{ draftTitle(item) }}</b
            ><time>{{ localeDate(item.created) }}</time
            ><ChevronRight :size="16" />
          </button>
          <p class="history-info" v-if="!profile?.api">
            사내 보고서 이력은 서버 주소를 적용하면 열 수 있습니다.
            <button @click="go('settings')">환경설정</button>
          </p>
        </section>
        <div v-if="view === 'chat'" class="conversation-layout">
          <section
            class="conversation"
            :class="{ welcome: !latest }"
            aria-label="업무 대화"
          >
            <h2 v-if="!latest" class="greeting">
              {{ cloud ? "무엇을 계산할까요?" : "무엇을 도와드릴까요?" }}
            </h2>
            <div
              v-show="latest"
              class="reading"
              :class="{ 'has-rail': harness.current.turns.length > 1 }"
            >
              <ConversationRail
                v-if="harness.current.turns.length > 1"
                :key="harness.current.id"
                :turns="harness.current.turns"
                :target="transcript"
                :saved="bookmarks"
                :streaming="working"
                @jump="recordScroll"
                @pin="toggleBookmark"
              />

              <div
                ref="transcript"
                class="transcript"
                role="log"
                aria-label="대화 내용"
                @scroll.passive="recordScroll"
                aria-live="polite"
                :aria-busy="working"
              >
                <article
                  v-for="turn in harness.current.turns"
                  :key="turn.id"
                  class="turn"
                  :data-turn="turn.id"
                  tabindex="-1"
                >
                  <div class="question">
                    <span class="speaker">나</span>
                    <p>{{ turn.question }}</p>
                  </div>
                  <div class="answer">
                    <div class="answer-heading">
                      <img :src="mark" alt="" /><b>FACTOR</b
                      ><span
                        class="phase"
                        :class="{ 'sr-only': liveServerReply(turn) }"
                        :data-phase="
                          reviewLabel(turn.workdayNote)
                            ? 'uncertain'
                            : turn.phase
                        "
                        >{{ phaseLabel(turn) }}</span
                      >
                    </div>
                    <ToolActivity
                      v-if="
                        turn.activity &&
                        !liveServerReply(turn) &&
                        !reportProcess(turn)
                      "
                      :log="turn.activity"
                      :live="
                        ['running', 'streaming', 'confirming'].includes(
                          turn.phase,
                        )
                      "
                    />
                    <p
                      v-if="!turn.workdayNote?.scopeMismatch && introOf(turn)"
                      class="answer-text answer-intro"
                    >
                      {{ introOf(turn) }}
                    </p>
                    <AnswerInsights
                      v-if="turn.workdayNote"
                      data-workday-evidence
                      part="context"
                      :insight="turn.workdayNote"
                      :busy="harness.busy"
                      :latest="turn.id === latest?.id"
                      @choose="editQuestion"
                    />
                    <details
                      v-if="turn.workdayNote?.scopeMismatch"
                      class="scope-original"
                      data-testid="scope-original"
                    >
                      <summary>다른 라인이 포함된 원문 확인</summary>
                      <p v-if="introOf(turn)" class="answer-text">
                        {{ introOf(turn) }}
                      </p>
                      <p class="answer-text">
                        {{ turn.preview?.plain || turn.answer }}
                      </p>
                    </details>
                    <GraphPreview
                      v-else-if="turn.phase === 'done' && turn.preview"
                      :value="turn.preview"
                      :typing-prefix="typingPrefix(turn)"
                      :review="turn.workdayNote?.review"
                      :qualify-prose="turn.workdayNote?.qualifyProse"
                      :photo-generation="
                        profile?.site && harness.authenticated
                          ? harness.generation
                          : undefined
                      "
                      :question="turn.question"
                      :draft="turn.id === latest?.id ? draft : ''"
                      :busy="harness.busy"
                      :latest="turn.id === latest?.id"
                      @choose="editQuestion"
                      @open="openReport('chat', false, $event)"
                    />
                    <AnswerText
                      v-else-if="
                        turn.phase === 'done' && turn.workdayNote?.qualifyProse
                      "
                      :text="turn.answer"
                      :question="turn.question"
                      qualify
                    />
                    <LiveReply
                      v-else-if="
                        turn.source === 'server' &&
                        turn.timing &&
                        (turn.phase === 'streaming' || turn.phase === 'done')
                      "
                      :turn="turn"
                      :instant="!preferences.typing"
                      @paint="onReplyPaint"
                      @opening="onReplyOpening"
                    />
                    <p v-else-if="turn.answer" class="answer-text">
                      {{ turn.answer }}
                    </p>
                    <p v-else>
                      {{
                        phaseOf(turn) === "login"
                          ? "사내 로그인 후 질문을 보낼 수 있습니다."
                          : phaseOf(turn) === "approval"
                            ? sendApproval(turn)
                              ? "아래에서 질문과 로그인한 계정을 확인하고 전송하세요."
                              : "아래에서 실행 위치와 입력값을 확인하고 승인하세요."
                            : phaseOf(turn) === "confirming"
                              ? "Windows 확인 창에서 예 또는 아니오를 선택하세요."
                              : phases[turn.phase]
                      }}
                    </p>
                    <ReportSources
                      v-if="
                        turn.reportInputs?.length && turn.phase !== 'cancelled'
                      "
                      :request="turn"
                      :turns="harness.current.turns"
                      @open="openPriorDraft(turn)"
                    />
                    <button
                      v-if="phaseOf(turn) === 'setup' && !cloud"
                      class="secondary turn-action"
                      @click="turn.seohan ? showSeohanSetup() : go('settings')"
                    >
                      <Settings2 :size="16" />{{
                        turn.seohan ? "플러그인 설정 열기" : "환경설정 열기"
                      }}
                    </button>
                    <template v-if="turn.seohan && turn.phase === 'done'">
                      <p class="result-note">
                        서한 MCP에서 직접 조회했습니다. 결과는 AI 서버로
                        전송하지 않았습니다.
                      </p>
                      <button
                        v-if="
                          turn.followup &&
                          latest?.id === turn.id &&
                          !harness.busy
                        "
                        type="button"
                        class="secondary turn-action"
                        data-testid="seohan-followup"
                        @click="editQuestion(turn.followup)"
                      >
                        {{
                          turn.seohan === "seohan_catalog"
                            ? "조회 예시 입력"
                            : "계산 근거 질문하기"
                        }}
                      </button>
                    </template>
                    <section
                      v-if="
                        selected &&
                        turn.id === selected.id &&
                        !liveServerReply(turn)
                      "
                      :key="turn.id"
                      class="turn-details"
                      aria-label="답변 세부 정보"
                      data-testid="turn-details"
                    >
                      <section
                        v-if="
                          selected.phase === 'approval' && selected.approval
                        "
                        class="approval"
                        :class="{ 'send-approval': sendApproval(selected) }"
                        data-testid="approval"
                      >
                        <ShieldCheck :size="23" />
                        <h3 data-approval-title tabindex="-1">
                          {{ selected.approval.title }}
                        </h3>
                        <p>{{ selected.approval.detail }}</p>
                        <template v-if="sendApproval(selected)">
                          <h4>전송할 질문</h4>
                          <blockquote>{{ selected.question }}</blockquote>
                        </template>
                        <dl>
                          <dt>
                            {{
                              sendApproval(selected) ? "전송 대상" : "실행 대상"
                            }}
                          </dt>
                          <dd>{{ selected.approval.destination }}</dd>
                          <template v-if="selected.approval.login">
                            <dt>계정 인증</dt>
                            <dd>{{ selected.approval.login }}</dd>
                          </template>
                        </dl>
                        <dl
                          v-if="selected.source === 'local'"
                          class="local-quantities"
                        >
                          <dt>목표 수량</dt>
                          <dd>
                            {{
                              Number(
                                selected.approval.arguments.target,
                              ).toLocaleString()
                            }}개
                          </dd>
                          <dt>생산 수량</dt>
                          <dd>
                            {{
                              Number(
                                selected.approval.arguments.actual,
                              ).toLocaleString()
                            }}개
                          </dd>
                        </dl>
                        <dl
                          v-else-if="onSite && !sendApproval(selected)"
                          class="local-quantities"
                        >
                          <template
                            v-for="(value, key) in selected.approval.arguments"
                            :key="key"
                          >
                            <dt>{{ key }}</dt>
                            <dd
                              style="
                                white-space: pre-wrap;
                                overflow-wrap: anywhere;
                              "
                            >
                              {{ value }}
                            </dd>
                          </template>
                        </dl>
                        <dl
                          v-else-if="selected.seohan"
                          class="local-quantities"
                          data-testid="seohan-conditions"
                        >
                          <dt>조회 범위</dt>
                          <dd>
                            {{
                              selected.approval.arguments.scope_ref ??
                              "계정에 허용된 월별 지표"
                            }}
                          </dd>
                          <template v-if="selected.approval.arguments.month">
                            <dt>기준 월</dt>
                            <dd>{{ selected.approval.arguments.month }}</dd>
                          </template>
                          <template
                            v-if="selected.approval.arguments.compare_month"
                          >
                            <dt>비교 월</dt>
                            <dd>
                              {{ selected.approval.arguments.compare_month }}
                            </dd>
                          </template>
                          <template v-if="selected.seohan === 'seohan_detail'">
                            <dt>조회 대상</dt>
                            <dd>이 대화의 직전 조회</dd>
                          </template>
                        </dl>
                        <template v-else-if="!sendApproval(selected)">
                          <h4>전달할 입력값</h4>
                          <pre>{{ json(selected.approval.arguments) }}</pre>
                        </template>
                        <div class="approval-actions">
                          <button
                            class="primary full"
                            @click="harness.decide(true)"
                          >
                            {{
                              sendApproval(selected)
                                ? "질문 전송 확인"
                                : "확인하고 실행 승인"
                            }}</button><button
                            class="secondary full"
                            @click="harness.decide(false)"
                          >
                            {{
                              sendApproval(selected) ? "전송 취소" : "승인 거부"
                            }}
                          </button>
                        </div>
                        <p class="deadline">
                          2분 안에 결정하지 않으면
                          {{ sendApproval(selected) ? "전송" : "실행" }}하지
                          않고 취소합니다.
                        </p>
                      </section>
                      <section
                        v-if="production"
                        class="result-summary"
                        data-testid="result-summary"
                        :class="{ achieved: production.achieved }"
                        aria-label="생산 달성률 계산 결과"
                      >
                        <div class="rate-title">
                          달성률 <strong>{{ production.rate }}</strong>
                        </div>
                        <div class="quantity-line" aria-hidden="true">
                          <span :style="{ width: production.filled }"></span
                          ><i :style="{ left: production.marker }"></i>
                        </div>
                        <div class="quantities">
                          <span>생산 {{ production.actual }}개</span
                          ><span>목표 {{ production.target }}개</span>
                        </div>
                        <p>{{ production.gap }}</p>
                      </section>
                      <p v-if="phaseOf(selected) === 'login'" class="message">
                        2분 안에 로그인한 뒤 질문 전송을 확인해 주세요.
                        <button
                          type="button"
                          class="secondary"
                          @click="openReport('chat')"
                        >
                          로그인 계속하기
                        </button>
                      </p>
                      <p
                        v-if="phaseOf(selected) === 'confirming'"
                        class="message"
                      >
                        Windows 확인 창에서 예 또는 아니오를 선택하세요. 2분
                        동안 응답이 없으면 도구를 실행하지 않고 창을 닫습니다.
                      </p>
                      <p
                        v-if="phaseOf(selected) === 'setup' && !selected.seohan"
                        class="message"
                      >
                        {{
                          cloud
                            ? "이 버전에서는 사내 AI 질문을 지원하지 않습니다."
                            : "사내 서버 주소를 적용한 뒤 다시 질문하세요."
                        }}
                        이 질문은 전송하지 않았습니다.
                      </p>
                      <p
                        v-if="phaseOf(selected) === 'uncertain'"
                        class="message"
                      >
                        실행 결과를 확인하지 못했습니다. 중복 실행 전에 대상
                        시스템의 상태를 확인하세요.
                      </p>
                      <template v-if="selected.result !== undefined">
                        <p
                          v-if="sourceOf(selected) === 'mcp'"
                          class="result-note"
                        >
                          이 결과는 AI 서버로 자동 전송되지 않습니다.
                        </p>
                        <details class="task-result" :open="!production">
                          <summary>결과 상세</summary>
                          <pre>{{ json(selected.result) }}</pre>
                        </details>
                      </template>
                      <details
                        class="process-details"
                        v-if="
                          selected.phase !== 'approval' &&
                          !reportProcess(selected)
                        "
                      >
                        <summary>
                          처리 과정
                          <span>{{
                            sources[sourceOf(selected)] || "처리 위치 미확인"
                          }}</span>
                        </summary>
                        <TurnSteps :turn="selected" />
                      </details>
                      <button
                        v-if="inspected && latest"
                        class="back-latest"
                        @click="showDetails(latest)"
                      >
                        최근 작업으로 돌아가기<ChevronRight :size="15" />
                      </button>
                    </section>
                    <ToolActivity
                      v-if="turn.activity && reportProcess(turn)"
                      :log="turn.activity"
                      :live="false"
                      process
                    >
                      <TurnSteps :turn="turn" />
                    </ToolActivity>
                    <div
                      v-if="
                        [
                          'done',
                          'cancelled',
                          'failed',
                          'setup',
                          'uncertain',
                        ].includes(turn.phase)
                      "
                      class="turn-actions"
                    >
                      <CopyText
                        v-if="
                          turn.phase === 'done' &&
                          turn.answer &&
                          !turn.workdayNote?.scopeMismatch
                        "
                        :text="answerForExport(turn)"
                        label="답변 복사"
                      />
                      <button
                        v-if="turn.phase !== 'uncertain'"
                        :disabled="harness.busy"
                        type="button"
                        title="질문 편집"
                        @click="editQuestion(turn.question)"
                      >
                        <FilePenLine :size="15" /><span class="sr-only"
                          >질문 편집</span
                        >
                      </button>
                      <button
                        v-if="turn.phase === 'done'"
                        type="button"
                        @click="addTodo(turn.question)"
                        title="질문을 할 일 입력란에 넣기"
                      >
                        <ListPlus :size="16" /><span class="sr-only"
                          >할 일로 추가</span
                        >
                      </button>
                      <button
                        v-if="!cloud && canInclude(turn)"
                        type="button"
                        data-testid="include-answer"
                        :class="{
                          'report-attachment': linkedAnswers.has(turn.id),
                        }"
                        :title="
                          report && linkedAnswers.has(turn.id)
                            ? draftTitle(report) + ' 열기'
                            : undefined
                        "
                        @click="includeTurn(turn)"
                      >
                        <FileText :size="15" />
                        <template v-if="report && linkedAnswers.has(turn.id)">
                          <span class="file-label">{{
                            draftTitle(report)
                          }}</span><ChevronRight :size="13" />
                        </template>
                        <template v-else>{{
                          report ? "보고서에 추가" : "보고서로 만들기"
                        }}</template>
                      </button>
                      <button
                        v-if="
                          harness.current.turns.length > 1 &&
                          !reportProcess(turn)
                        "
                        :disabled="harness.busy"
                        :aria-pressed="selected?.id === turn.id"
                        type="button"
                        title="작업 보기"
                        @click="showDetails(turn)"
                      >
                        <Workflow :size="15" /><span class="sr-only"
                          >작업 보기</span
                        >
                      </button>
                    </div>
                  </div>
                </article>
              </div>
            </div>
            <div class="composer-wrap">
              <button
                type="button"
                class="jump-latest"
                v-if="latest && awayFromEnd"
                @click="followLatest"
              >
                <ArrowDown :size="15" />최신 답변으로
              </button>
              <p v-if="harness.error" class="failure" role="alert">
                {{ harness.error }}
              </p>
              <form
                class="composer"
                aria-label="질문 입력"
                @submit.prevent="send()"
              >
                <label class="sr-only" for="question">업무 질문</label
                ><textarea
                  id="question"
                  ref="composer"
                  v-model="draft"
                  data-testid="composer"
                  maxlength="4000"
                  rows="2"
                  :placeholder="
                    onSite
                      ? '불량 라인이나 생산 실적을 물어보세요'
                      : cloud
                        ? '목표와 생산 수량을 입력하거나 도구 목록을 물어보세요'
                        : 'FACTOR에 질문하세요'
                  "
                  @keydown="keydown"
                ></textarea>
                <div class="composer-bottom">
                  <button
                    type="button"
                    class="quick-tools"
                    title="설정에서 플러그인 열기"
                    aria-label="플러그인"
                    data-testid="composer-plugins"
                    @click="go('mcp')"
                  >
                    <Plug :size="17" />도구
                  </button>
                  <button
                    type="button"
                    class="calc-trigger"
                    aria-haspopup="dialog"
                    aria-label="생산 달성률 계산기 열기"
                    title="생산 달성률 계산기"
                    data-testid="open-calculator"
                    @click="openCalculator"
                  >
                    <CalcIcon :size="17" /><span>계산기</span>
                  </button>
                  <button
                    v-if="onSite && latest"
                    type="button"
                    class="quick-tools example-toggle"
                    data-testid="toggle-examples"
                    :aria-expanded="showExamples"
                    title="예시 질문"
                    aria-label="예시 질문"
                    @click="showExamples = !showExamples"
                  >
                    <MessageSquare :size="16" /><span>예시</span>
                  </button>
                  <button
                    v-if="seohanTools.includes('seohan_catalog')"
                    type="button"
                    class="quick-tools"
                    title="서한 MCP에서 조회 가능한 월별 지표 확인"
                    data-testid="seohan-catalog"
                    :disabled="harness.busy"
                    @click="send('서한 MCP 지표 목록')"
                  >
                    <Building2 :size="17" />서한 지표
                  </button>
                  <span class="fill"></span>
                  <button
                    v-if="harness.busy"
                    class="stop-button"
                    type="button"
                    @click="harness.cancel()"
                    aria-label="현재 요청 취소"
                  >
                    <Square :size="14" />취소</button
                  ><button
                    v-else
                    class="send-button"
                    :disabled="!draft.trim()"
                    aria-label="질문 보내기"
                    type="submit"
                  >
                    <ArrowUp :size="19" />
                  </button>
                </div>
              </form>
              <div
                v-if="!latest || (onSite && showExamples)"
                class="quick-asks"
                aria-label="예시 질문"
              >
                <button
                  v-for="(starter, i) in hasReportExamples && reportExamples
                    ? []
                    : onSite
                      ? fieldStarters
                      : starters"
                  v-show="!cloud || i !== 1"
                  :key="starter.title"
                  :data-testid="'starter-' + i"
                  :title="
                    starter.server && !profile?.api
                      ? '사내 서버 설정 필요'
                      : starter.detail
                  "
                  :disabled="harness.busy"
                  @click="useStarter(starter)"
                >
                  {{ starter.title }}
                </button>
                <template v-if="hasReportExamples">
                  <template v-if="reportExamples">
                    <button
                      v-for="(q, i) in reportQuestions"
                      :key="q"
                      type="button"
                      :disabled="harness.busy"
                      :title="q"
                      :data-testid="'report-example-' + i"
                      @click="previewReportQuestion(q)"
                    >
                      {{ questionNames[i] }}
                    </button>
                  </template>
                  <button
                    type="button"
                    :disabled="harness.busy"
                    data-testid="report-examples"
                    :aria-pressed="reportExamples"
                    @click="reportExamples = !reportExamples"
                  >
                    {{ reportExamples ? "현장 도구 보기" : "리포트 예시 보기" }}
                  </button>
                </template>
              </div>
              <p v-if="latest || draft.length >= 3600" class="composer-hint">
                <b v-if="draft.length >= 3600" class="count"
                  >{{ draft.length.toLocaleString() }} / 4,000자</b
                ><span>{{
                  onSite
                    ? "업무 질문은 서한 리포트로 보내고, 현장 MCP 결과는 이 PC에만 표시합니다."
                    : cloud
                      ? "로컬 도구만 사용할 수 있습니다."
                      : "이 창의 대화 목록은 앱을 닫으면 사라집니다."
                }}</span>
              </p>
            </div>
          </section>
          <dialog
            ref="calculatorPrompt"
            class="calc-prompt"
            aria-label="생산 달성률 계산기"
          >
            <button
              type="button"
              class="icon close-calc"
              aria-label="계산기 닫기"
              @click="calculatorPrompt?.close()"
            >
              <X :size="18" />
            </button>
            <Calculator
              :key="sessionEpoch + '-' + harness.generation"
              @used="countUse('builtin')"
            />
          </dialog>
        </div>
        <div
          v-if="inSettings"
          ref="settingsPane"
          id="settings-pane"
          class="content settings-content"
          :data-section="section"
          aria-labelledby="section-title"
        >
          <header class="settings-heading">
            <h2 id="section-title">{{ sectionTitle }}</h2>
            <button
              v-if="collapsed"
              class="secondary"
              type="button"
              data-testid="restore-settings-menu"
              @click="toggleLeft"
            >
              <PanelLeft :size="15" />설정 메뉴
            </button>
          </header>
          <SettingsAccount
            v-if="section === 'account'"
            :profile="profile"
            :authenticated="harness.authenticated"
            :generation="harness.generation"
            :busy="harness.busy || opening || ending"
            @login="signIn"
            @logout="askEndSession"
            @general="openSettings('general')"
            @plugins="openSettings('plugins')"
            @manage="managePlugin"
          />
          <SettingsAppearance
            v-if="section === 'appearance'"
            :model="preferences"
            :unsaved="unsavedPreferences"
            :changed="changedPreferences"
            @update="updatePreferences"
            @reset="resetPreferences"
          />
          <SessionUsage
            v-if="section === 'usage'"
            :usage="usage"
            :field="onSite"
            :cloud="cloud"
            @chat="returnToChat"
          />
          <template v-if="view === 'mcp'">
            <McpPanel
              v-if="profile"
              ref="pluginPanel"
              :profile="profile"
              :seohan-setup="seohanSetup"
              :session-epoch="sessionEpoch"
              :generation="harness.generation"
              :authenticated="harness.authenticated"
              @login="loginForPlugin"
              @seohan="openSeohanChat"
              @settings="openSettings('settings')"
              @reload="refresh"
              @busy="mcpBusy = $event"
              @used="countUse"
            />
            <div v-else class="panel">
              <h2>연결 설정을 불러오지 못했습니다</h2>
              <p>
                설정을 다시 불러오세요. 업무 대화의 로컬 계산은 계속 사용할 수
                있습니다.
              </p>
              <button class="secondary" @click="refresh">다시 불러오기</button>
            </div>
          </template>
          <template
            v-if="
              section === 'general' ||
              (profile?.verification && !profile.site && !cloud)
            "
          >
            <div v-if="cloud" class="page-heading">
              <h2>업무 환경 연결</h2>
              <p>로컬 계산과 직접 연결한 MCP 도구를 사용할 수 있습니다.</p>
            </div>
            <section
              v-if="!cloud"
              v-show="section === 'general'"
              class="panel settings connection"
            >
              <!-- Keep the manual editor only while navigating this settings
                   session. Opening tools must not mount the site's diagnosis. -->
              <KeepAlive :key="harness.generation">
                <ServerSettings
                  v-if="section === 'general' && profile?.track === 'seohan'"
                  :profile="profile"
                  :seohan-approved="seohanTools.length > 0"
                  :authenticated="harness.authenticated"
                  :has-history="
                    entries.length > 0 ||
                    threadCount > 0 ||
                    !!draft.trim() ||
                    today.items.value.length > 0 ||
                    !!today.draft.value.trim()
                  "
                  :diagnostic="diagnostic"
                  :opening="opening"
                  @saving="applying = $event"
                  @applied="profile = $event"
                  @open="openReport($event ?? 'chat')"
                  @plugins="showSeohanSetup"
                  @reload-policy="refresh"
                />
              </KeepAlive>
              <button v-if="!profile" class="secondary" @click="refresh">
                설정 다시 불러오기
              </button>
              <details v-if="onSite" class="field-how">
                <summary>서한 리포트와 현장 조회 사용법</summary>
                <p>
                  기존 사번으로 로그인하면 일반 업무 질문은 리포트와 같은 채팅
                  서버에서 처리합니다. 이전 질문 3개는 한 번 승인해 작업일별로
                  확인할 수 있습니다.
                </p>
                <p>
                  현장 조회는 FACTOR Seohan Link를 열고 수집기에서 직접 잠금을
                  해제하세요. 조회한 결과를 채팅 서버로 보내지 않습니다.
                </p>
                <p>
                  ‘Claude:’로 시작한 일반 문장은 승인한 뒤에만 Anthropic으로
                  보냅니다. 회사 정보나 계정 정보를 넣지 마세요.
                </p>
              </details>
            </section>
            <p v-if="section === 'general'" class="version">
              FACTOR 데스크톱 {{ appVersion }}
              <template v-if="profile?.verification">· 내부 검증판</template>
            </p>
          </template>
          <template v-if="section === 'privacy'">
            <section class="panel settings privacy">
              <div class="row">
                <ShieldCheck :size="20" />
                <h3>
                  이 창에 보관된 대화 {{ threadCount }}개와 초안
                  {{ entries.length }}개
                </h3>
              </div>
              <p>
                대화와 보고서 초안은 창을 닫으면 사라집니다. 지금 지우면
                사용량도 초기화됩니다. 오늘 할 일과 서버에 저장된 이력은
                유지됩니다.
              </p>
              <div class="row actions">
                <button
                  v-if="!confirmClear"
                  class="secondary"
                  data-testid="clear-chats"
                  :disabled="harness.busy || (!hasHistory && !hasUsage)"
                  @click="askClear"
                >
                  {{ usageOnly ? "사용량 지우기" : "대화와 초안 모두 지우기" }}
                </button>
              </div>
              <div
                v-if="confirmClear"
                class="confirm-inline"
                role="group"
                aria-labelledby="clear-prompt"
              >
                <p id="clear-prompt" ref="clearPrompt" tabindex="-1">
                  <template v-if="usageOnly">
                    이 창의 사용량 집계를 초기화합니다. 되돌릴 수 없습니다.
                  </template>
                  <template v-else>
                    이 창에서 대화 {{ threadCount }}개, 보고서 초안
                    {{ entries.length }}개, 작성 중인 내용과 사용량을 지웁니다.
                    되돌릴 수 없습니다.
                  </template>
                </p>
                <div class="row actions">
                  <button
                    class="danger"
                    data-testid="clear-chats-confirm"
                    :disabled="harness.busy"
                    @click="clearAll"
                  >
                    {{
                      usageOnly ? "사용량 지우기" : "대화 지우기"
                    }}</button><button
                    class="secondary"
                    @click="confirmClear = false"
                  >
                    취소
                  </button>
                </div>
              </div>
            </section>
          </template>
        </div>
        <aside
          v-if="showRight"
          id="workspace-panel"
          class="side-panel"
          :aria-label="showPaper ? '보고서' : '오늘 할 일'"
        >
          <ReportDraft
            v-if="showPaper && report"
            :doc="report"
            :key="report.id"
            :turns="harness.current.turns"
            :name="profile?.name || 'FACTOR'"
            @include="includeTurn"
            @discard="removeDraft"
            @history="go('history')"
            @create="startDraft"
          />
          <TodayTasks
            v-else
            ref="todayPanel"
            :state="today"
            :cloud="cloud"
            :key="sessionEpoch + '-' + harness.authenticated"
          />
        </aside>
      </div>
    </main>
  </div>
</template>
<style scoped>
.scope-original summary {
  cursor: pointer;
  width: fit-content;
  font-size: 13px;
  padding: 8px 0;
  color: #70500e;
}
.scope-original .answer-text {
  border-left: 2px solid #ddd8cd;
  padding-left: 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>

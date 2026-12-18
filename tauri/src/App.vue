<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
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
  ListPlus,
  Building2,
  Bookmark,
  Blocks,
  ChevronRight,
  Cloud,
  Files,
  FilePenLine,
  FilePlus2,
  LogOut,
  MessageSquare,
  PanelLeft,
  Play,
  Plus,
  Settings2,
  ShieldCheck,
  Square,
  Workflow,
  X,
  Zap,
} from "@lucide/vue";
import { invoke } from "@tauri-apps/api/core";
import { load, type Profile } from "./api";
import { useHarness } from "./harness";
import { providerName, type FactorAccount } from "./factor-auth";
import ChatSource from "./ChatSource.vue";
import ClarificationChoices from "./ClarificationChoices.vue";
import SettingsContext from "./SettingsContext.vue";
import RuleSuggestion from "./RuleSuggestion.vue";
import { useWorkContext } from "./use-work-context";
import {
  authoredSkills,
  rememberableTurns,
  recall,
  recentPrompts,
  type RecallForTurn,
} from "./work-context";
import { pendingQuestion } from "./clarification";
import McpConnections from "./McpConnections.vue";
import { createFactorChat, type ChatTarget } from "./factor-chat";
import { useCompanyChat } from "./company-chat";
import { useGatewayRegistration } from "./gateway-registration";
import FactorAccountRow from "./FactorAccount.vue";
import { displayName } from "./factor-profile";
import { seohanEntry } from "./seohan";
import { useDiagnostics } from "./diagnostics";
import type { Phase, Thread, Turn } from "./harness-contract";
import { version as appVersion } from "../package.json";
import ServerSettings from "./ServerSettings.vue";
import SettingsRail from "./SettingsRail.vue";
import SettingsAccount from "./SettingsAccount.vue";
import SettingsAppearance from "./SettingsAppearance.vue";
import { usePreferences } from "./preferences";
import SessionUsage from "./SessionUsage.vue";
import { settingsTitle, type SettingsSection } from "./settings";
import AgentPanel from "./AgentPanel.vue";
import SettingsAgents from "./SettingsAgents.vue";
import SettingsAdvice from "./SettingsAdvice.vue";
import { beginAdvice, clearAdvice } from "./advice";
import { useLiveReview } from "./gemini/review";
import { clockLabel } from "./gemini/state";
import LiveSettings from "./gemini/LiveSettings.vue";
import {
  agentCopy,
  agentTools,
  claudeEffort,
  claudeEfforts,
  claudeModel,
  claudeModels,
  claudeReads,
  pickEffort,
  pickModel,
  pickReads,
  pickedTool,
  pickerId,
  type AgentTool,
} from "./agent-link";
import { apiIcon, providerIcons } from "./provider-icons";
import {
  apiCopy,
  apiList,
  apiPick,
  createAccountChat,
  loadApis,
  pickApi,
  pickedApi,
  type ApiPick,
} from "./api-providers";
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
import TodayTasks from "./TodayTasks.vue";
import TaskSyncPanel from "./TaskSyncPanel.vue";
import { useTaskSync } from "./task-sync";
import TodayReminder from "./TodayReminder.vue";
import { useToday } from "./today";
import { useSkills } from "./skills/store";
import { useCapture } from "./skills/capture";
import SkillBar from "./skills/SkillBar.vue";
import BrowserPane from "./skills/BrowserPane.vue";
import {
  live,
  liveState,
  sessionState,
  sessionStates,
  shortWhen,
  stamp,
  useSessions,
  type Head,
} from "./skills/automation";
import type { Automation } from "./skills/model";
import SkillResponse from "./skills/SkillResponse.vue";
import RunTurn from "./skills/RunTurn.vue";
import { useRunChats } from "./skills/conversation";
import { conditionText, type Saved } from "./skills/conditions";
import { nextRun, scheduleOf } from "./skills/automation";
import { copy } from "./skills/model";
const SkillStudio = defineAsyncComponent(
  () => import("./skills/SkillStudio.vue"),
);
const RunSession = defineAsyncComponent(
  () => import("./skills/RunSession.vue"),
);
import { chatTasks } from "./chat-tasks";
import TaskAction from "./TaskAction.vue";
import { closeCalls, startLocal } from "./tool-activity.mjs";
import { todayNative, syncToday } from "./today-native";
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
const props = defineProps<{
  account: FactorAccount;
  loggingOut: boolean;
  logoutError: string;
}>();
const emit = defineEmits<{ logout: [] }>();
const profile = ref<Profile>();
const gateway = useGatewayRegistration(profile);
const company = useCompanyChat(profile, props.account.generation);
const {
  model: preferences,
  style: chatStyle,
  unsaved: unsavedPreferences,
  changed: changedPreferences,
  update: updatePreferences,
  reset: resetPreferences,
} = usePreferences(() => profile.value?.identifier);
const cloud = computed(() => profile.value?.track === "cloud");
const liveReview = useLiveReview(() =>
  cloud.value && !props.loggingOut ? props.account.generation : 0,
);
// MCP 및 플러그인 on the cloud track lists the built-in tools and the
// approval policy; the other tracks keep the plugin panel below.
const mcpCommon = computed(
  () =>
    cloud.value &&
    !!(profile.value?.policyKey || profile.value?.managedCompanies),
);
// Resume only the signed-in user's own opt-in and discard late replies.
watch(
  [cloud, () => props.account.generation],
  ([on, generation], _, onCleanup) => {
    if (!on) return;
    void beginAdvice(generation, "startup");
    onCleanup(() => clearAdvice(generation));
  },
  { immediate: true },
);
const onSite = computed(
  () => target.value === "report" && fieldPC(profile.value),
);
const hasReportExamples = computed(
  () =>
    onSite.value &&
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
  if (
    end &&
    profile.value?.policyStatus === "valid" &&
    end * 1000 <= Date.now()
  ) {
    profile.value = { ...profile.value, approved: [], policyStatus: "expired" };
    return;
  }
  if (end && profile.value?.policyStatus === "valid")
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
const today = useToday(todayNative, props.account.generation, (action) => {
  const names = {
    add: "오늘 할 일 등록",
    edit: "할 일 수정",
    done: "할 일 완료",
    restore: "할 일 완료 취소",
    remove: "할 일 삭제",
  };
  capture.add(names[action]);
});
const skills = useSkills(
  props.account.generation,
  today.now,
  todayNative.attention,
);
// Each automation run is a session among the recent conversations. The
// journal says once that it could not be read or written; the line stays.
const journalFault = ref(false);
const sessions = useSessions(async (request) => {
  try {
    const reply = await invoke<{ error?: unknown } | null>("run_sessions", {
      generation: props.account.generation,
      request,
    });
    if (reply?.error === "RUNS_STORAGE") journalFault.value = true;
    return reply;
  } catch (e) {
    if (e === "RUNS_STORAGE") journalFault.value = true;
    throw e;
  }
});
onMounted(() => {
  void sessions.list();
  // A reloaded page never leaves the FACTOR browser docked over nothing.
  skills.runs.dock(null);
});
onUnmounted(() => sessions.dispose());
// One conversation per automation: its runs and what was said about them.
// A question in it asks Claude first where this build has Claude.
const runChats = useRunChats({
  studio: skills,
  sessions,
  target: () =>
    agentTools(profile.value).includes("claude") ? "claude" : "factor",
});
const capture = useCapture(({ skill, url, note }) => {
  skills.edit(skill, "", skill.steps, url, note);
  void go("skills");
});
const taskSync = useTaskSync(
  today,
  "desktop",
  () => props.account.generation,
  syncToday,
);
let leaving = false;
async function canLeaveWithTasks() {
  if (!taskSync.model.pending) return true;
  if (leaving) return false;
  leaving = true;
  try {
    return (
      (await taskSync.flushPending()) ||
      window.confirm(
        "동기화하지 못한 할 일이 있습니다. 이대로 나가면 변경 사항이 사라집니다. 계속할까요?",
      )
    );
  } finally {
    leaving = false;
  }
}
async function logoutWithTasks() {
  if (await canLeaveWithTasks()) emit("logout");
}
const tasks = chatTasks(
  today,
  (id) => showScheduled(id),
  () => showTool("tasks"),
);
const work = useWorkContext(props.account.generation);
const recallForTurn: RecallForTurn = (question, history, resuming) => {
  if (!work.ready() || !work.data || !work.profile) return;
  return recall({
    question,
    history,
    resuming,
    data: work.data,
    profile: work.profile,
    others: harness.threads.filter(
      (thread) => thread.id !== harness.current.id,
    ),
    skills: skills.db.skills,
    graph: skills.graph,
  });
};
const harness = useHarness(profile, () => openSettings("plugins"), countUse, {
  tasks,
  skills: skills.ask,
  recorded: capture.add,
  runs: runChats.harness,
  registrationOnly: true,
  registered: gateway.check,
  company,
  factor: createFactorChat(props.account.generation, recallForTurn, work),
  // The user's own AI account: Claude Code, or a model of an API they added.
  // Claude Code reads company data when it is on and the connected company
  // opens reads to Claude.
  claude: createAccountChat(
    props.account.generation,
    () => claudeReads.value && !!company.claude.value,
  ),
});
// The company whose data Claude's answers may read, and the composer
// switch's words for it.
const claudeCompany = computed(() =>
  company.claude.value
    ? {
        company: company.claude.value.name,
        label: agentCopy.chat.reads,
        allowed: company.claude.value.allowed,
        detail: agentCopy.chat.readsDetail(
          company.claude.value.name,
          company.claude.value.allowed,
        ),
      }
    : null,
);
const changingReads = ref(false);
async function changeReads(on: boolean) {
  if (changingReads.value || harness.busy) return;
  pickReads(on);
  if (on) return;
  changingReads.value = true;
  try {
    await company.readClaude(true);
  } finally {
    changingReads.value = false;
  }
}
watch(
  () => harness.busy,
  (busy, before) => {
    if (
      before &&
      !busy &&
      harness.active?.source === "account" &&
      company.claude.value
    )
      void company.readClaude();
  },
);
const target = computed<ChatTarget>(() => harness.current.target ?? "factor");
const targets = computed(() => {
  const list: { id: ChatTarget; label: string; detail: string }[] = [
    { id: "factor", label: "FACTOR", detail: "일반 대화 · 글쓰기와 요약" },
  ];
  const connected = company.connected.value;
  if (connected)
    list.push({
      id: "company",
      label: connected.name,
      detail: "기업 MCP · 연결 중 읽기 전용 조회",
    });
  if (gateway.connected.value)
    list.push({
      id: "gateway",
      label: "서한 지표",
      detail: "지표 MCP · 허용된 월별 집계",
    });
  if (!cloud.value && harness.authenticated && profile.value?.api)
    list.push({
      id: "report",
      label: "서한 리포트",
      detail: "기존 리포트 대화와 보고서",
    });
  return list;
});
// Claude picked in the composer answers in this chat box from the user's
// own Claude Code ("claude"). Codex, or the Claude Code window, is a program
// that opens in its own window: the draft is not sent to it.
const agentPick = ref<AgentTool | null>(null);
const enabledAgents = computed(() => agentTools(profile.value));
const agentChoices = computed(() =>
  enabledAgents.value.map((tool) =>
    tool === "claude"
      ? {
          id: "claude",
          label: agentCopy.picker.claude,
          detail: agentCopy.pickerDetail.claude,
          link: { id: pickerId(tool), ...agentCopy.terminal },
          icon: providerIcons.claude,
        }
      : {
          id: pickerId(tool),
          label: agentCopy.picker[tool],
          detail: agentCopy.pickerDetail[tool],
          icon: providerIcons[tool],
        },
  ),
);
// A Claude model picked in the composer's menu: Claude answers, with it.
function chooseModel(id: string) {
  pickApi(null);
  pickModel(id);
  chooseSource("claude");
}
// A model of an API added in AI 공급자 계정: that API answers instead.
const apiGroups = computed(() =>
  enabledAgents.value.length
    ? apiList.value.map((p) => ({
        id: p.id,
        label: apiCopy.group(p.name),
        detail: apiCopy.groupDetail,
        models: p.models,
        icon: apiIcon(p.base),
      }))
    : [],
);
// The mark of who answered an "account" turn: Claude, or the API whose
// name heads the turn's label, when FACTOR knows its mark.
function answeredBy(turn: Turn) {
  if (!turn.via) return providerIcons.claude;
  const api = apiList.value.find((p) => turn.via?.startsWith(p.name + " · "));
  return api ? apiIcon(api.base) : "";
}
function chooseApi(pick: ApiPick) {
  pickApi(pick);
  chooseSource("claude");
}
// The API model that answers now: a pick whose provider and model are
// still listed.
const activeApi = computed(() => {
  const picked = apiPick.value && pickedApi();
  return picked ? { provider: picked.provider.id, model: picked.model } : null;
});
watch(
  [enabledAgents, () => props.account.generation],
  ([tools, generation]) => {
    if (tools.length) void loadApis(generation);
  },
  { immediate: true },
);
function chooseSource(id: string) {
  if (held() || harness.busy) return;
  const tool = pickedTool(id);
  if (tool) {
    if (enabledAgents.value.includes(tool)) agentPick.value = tool;
    return;
  }
  const leaving = agentPick.value !== null;
  agentPick.value = null;
  if (leaving && id === target.value) {
    void nextTick(() => composer.value?.focus());
    return;
  }
  chooseTarget(id);
}
function chooseTarget(id: string) {
  if (held() || harness.busy) return;
  const next =
    targets.value.find((item) => item.id === id) ??
    (id === "claude" && enabledAgents.value.includes("claude")
      ? { id: "claude" as const }
      : undefined);
  if (!next) return;
  harness.changeTarget(next.id);
  showExamples.value = false;
  reportExamples.value = false;
  setNotice("");
  void nextTick(() => composer.value?.focus());
}
const promptHint = computed(() =>
  harness.current.automation
    ? "‘실행해’ · ‘금일 작업자 박가상 실적 확인’처럼 입력"
    : promptHints.value,
);
const promptHints = computed(
  () =>
    ({
      factor: "FACTOR에 질문하거나 ‘내일 9시 회의 일정 추가’처럼 입력하세요",
      company: "연결한 기업의 데이터를 질문하세요",
      gateway: "조회할 지표와 월을 입력하세요",
      report: "서한 리포트에 질문하세요",
      claude: pickedApi()
        ? apiCopy.prompt(pickedApi()!.provider.name)
        : agentCopy.chat.prompt,
    })[target.value],
);
const sourceHint = computed(
  () =>
    ({
      factor: today.shared.value
        ? "일반 대화는 FACTOR에서 처리하고, 할 일은 리포트 웹과 동기화합니다."
        : "일반 대화는 FACTOR에서, 일정 등록과 계산은 이 PC에서 처리합니다.",
      company:
        "질문은 연결한 기업 MCP로 바로 보냅니다. 일반 대화와 할 일은 공유하지 않습니다.",
      gateway: "승인한 지표와 조회 조건만 서한 지표 MCP로 보냅니다.",
      report: "이 대화의 리포트 질문은 서한 리포트 서버에서 처리합니다.",
      claude: pickedApi()
        ? apiCopy.composerHint(pickedApi()!.provider.name)
        : claudeReads.value && claudeCompany.value
          ? agentCopy.chat.readsHint(
              claudeCompany.value.company,
              claudeCompany.value.allowed,
            )
          : agentCopy.chat.hint,
    })[target.value],
);
const diagnostic = useDiagnostics(profile);
const { alerts: reminders } = today;
const todayPanel = ref<InstanceType<typeof TodayTasks>>();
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
const view = ref<
  "chat" | "settings" | "mcp" | "report" | "history" | "skills" | "run"
>("chat");
// The run record on show, and the run whose browser pane was closed.
const shown = reactive({ session: "", closed: "" });
// The run whose browser the pane shows: the one on show in its record, or
// in the conversation of its automation.
const paneSession = computed(() => {
  const runs = skills.runs.state,
    now = runs.live;
  if (view.value === "run") return shown.session;
  const automation = harness.current.automation;
  if (view.value !== "chat" || !automation) return "";
  if (live(now)) return now.run?.id === automation ? (now.session ?? "") : "";
  return runChats.ownerOf(runs.browser) === automation ? runs.browser : "";
});
// The FACTOR browser docked on the right: beside the session of the browser
// run going on, or for 미리 로그인 beside the automation dialog.
const pane = computed<"" | "run" | "open">(() => {
  const runs = skills.runs.state,
    now = runs.live;
  if (view.value === "skills")
    return runs.preview && runs.preview.opened !== false ? "open" : "";
  const session = paneSession.value;
  if (!session || shown.closed === session) return "";
  // Once the run is over its browser stays as long as it is docked.
  const mine = live(now)
    ? now.run?.kind === "browser" && now.session === session
    : runs.browser === session && now.docked;
  return mine ? "run" : "";
});
const inSettings = computed(
  () => view.value === "settings" || view.value === "mcp",
);
const section = ref<SettingsSection>("general");
const sectionTitle = computed(() => settingsTitle(section.value));
const settingsOpen = ref(true);
const settingsStatus = computed(
  () => providerName(props.account.provider) + " 로그인",
);
const hideLeft = ref(false);
const preferRight = ref<boolean>();
const extraRight = ref(false);
const showRight = computed(
  () =>
    !pane.value &&
    (view.value === "chat"
      ? (preferRight.value ?? viewport.value >= 1060)
      : !inSettings.value && extraRight.value),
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
    : hideLeft.value ||
      (showRight.value && constrained.value) ||
      (!!pane.value && viewport.value < 1100),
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
  if (open && pane.value && viewport.value < 1100) closePane();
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
const addingTask = ref("");
function showScheduled(id: string, focus = false) {
  showTool("tasks");
  if (focus) void nextTick(() => todayPanel.value?.focusTask(id));
}
function taskView(turn: Turn) {
  const action = turn.taskAction!;
  if (!action.id) return action;
  const item = today.items.value.find((item) => item.id === action.id);
  if (!item) return { ...action, status: "removed" as const };
  return {
    ...action,
    task: {
      title: item.title,
      date: item.firstOn,
      time: item.time,
      daily: item.daily,
      record:
        action.task.record && item.completedOn && !item.daily
          ? (true as const)
          : undefined,
    },
  };
}
async function registerTask(turn: Turn) {
  const action = turn.taskAction;
  if (
    !action ||
    action.status !== "proposed" ||
    addingTask.value ||
    harness.busy
  )
    return;
  const epoch = sessionEpoch.value;
  const alive = () =>
    sessionEpoch.value === epoch &&
    harness.current.turns.includes(turn) &&
    turn.taskAction === action &&
    addingTask.value === turn.id &&
    !harness.busy;
  addingTask.value = turn.id;
  action.error = "";
  try {
    const result = await tasks.confirm(action.task, alive);
    if (!alive()) return;
    if (result.ran) {
      turn.activity = closeCalls(
        startLocal(turn.activity, "builtin", "add_today_task"),
        result.action?.error ? "failed" : "done",
      );
      if (!result.action?.error) countUse("schedule");
    }
    if (result.action) {
      turn.taskAction = result.action;
      if (turn.scheduling) turn.answer = result.message;
    } else action.error = result.message;
  } catch {
    if (alive())
      action.error =
        "할 일을 추가하지 못했습니다. 오른쪽 목록을 확인해 주세요.";
  } finally {
    if (addingTask.value === turn.id) addingTask.value = "";
  }
}
function dismissTask(turn: Turn) {
  if (turn.taskAction?.status !== "proposed" || addingTask.value) return;
  delete turn.taskAction;
  if (turn.scheduling) turn.answer = "할 일에 추가하지 않았습니다.";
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
async function openCompanyChat(question?: string) {
  const server = company.connected.value?.url;
  if (!server || held() || harness.busy) return;
  if (view.value !== "chat") await go("chat");
  if (view.value !== "chat" || server !== company.connected.value?.url) return;
  chooseTarget("company");
  if (question && target.value === "company") await editQuestion(question);
}
// AI 공급자 계정's '대화 시작': back to the chat, Claude picked.
async function chatWithClaude() {
  await go("chat");
  if (view.value !== "chat") return;
  chooseSource("claude");
  await nextTick();
  composer.value?.focus();
}
// The 서한 지표 MCP row: its connection, or the chat that reads it.
function gatewayAction(action: "register" | "disconnect" | "cancel" | "chat") {
  if (action === "cancel") return gateway.cancel();
  if (action === "chat") return void openSeohanChat();
  if (!held() && !harness.busy) void gateway.change(action);
}
async function openSeohanChat() {
  if (held()) return;
  await go("chat");
  if (view.value !== "chat" || harness.busy) return;
  if (!gateway.connected.value) return;
  chooseTarget("gateway");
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
      ? reportRoute.value === "register"
        ? "서한 리포트 연결"
        : modules.value.find((item) => item.route === reportRoute.value)
            ?.name || "리포트 대화"
      : view.value === "history"
        ? profile.value?.api
          ? "이 창의 초안"
          : "보고서 이력"
        : view.value === "skills"
          ? "업무 스킬"
          : view.value === "run"
            ? sessionName.value || "자동화 실행"
            : "환경설정",
);
const inspected = ref<string>();
const latest = computed(() => harness.current.turns.at(-1));
const clarifying = computed(() =>
  target.value === "factor"
    ? pendingQuestion(harness.current.turns, work.scope)
    : undefined,
);
const replying = computed(
  () => clarifying.value?.clarification?.status === "waiting",
);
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
  (turn.clarification
    ? turn.clarification.status === "answered"
      ? "답변 확인"
      : turn.id === clarifying.value?.id && replying.value
        ? "확인 질문"
        : ""
    : undefined) ??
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
  factor: "FACTOR 일반 대화",
  local: "이 PC",
  server: "사내 서버",
  claude: "Claude · 개별 질문",
  account: agentCopy.chat.source,
  mcp: "MCP 도구",
  run: "이 PC · 자동화",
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
// When each conversation was last used, so that run sessions take their
// place among them. A conversation in use moves to the front of the list.
const touched = reactive(new Map<string, number>());
watch(
  () => {
    const first = harness.threads[0];
    return first ? first.id + " " + first.turns.length : "";
  },
  () => {
    if (harness.threads[0]) touched.set(harness.threads[0].id, Date.now());
  },
  { immediate: true },
);
type Recent =
  | { type: "chat"; thread: (typeof harness.threads)[number]; at: number }
  | { type: "run"; thread: Thread; head?: Head; at: number };
// Conversations keep their own order; the conversation of an automation
// goes in by its latest run or what was said in it last.
const recents = computed(() => {
  const q = search.value.trim().toLocaleLowerCase();
  const runs: Recent[] = [...runChats.threads.values()]
    .filter(
      (thread) =>
        (thread.turns.length || thread === harness.current) &&
        (!q ||
          [thread.title, ...thread.turns.flatMap((t) => [t.question, t.answer])]
            .join("\n")
            .toLocaleLowerCase()
            .includes(q)),
    )
    .map((thread): Recent => {
      const head = sessions.state.list.find(
        (h) => h.automationId === thread.automation,
      );
      const said = thread.turns.at(-1)?.created ?? 0;
      return {
        type: "run",
        thread,
        head,
        at: Math.max(head?.started ?? 0, said, touched.get(thread.id) ?? 0),
      };
    })
    .sort((a, b) => b.at - a.at);
  const list: Recent[] = [];
  let r = 0;
  for (const thread of visibleThreads.value) {
    const at = touched.get(thread.id) ?? 0;
    while (r < runs.length && runs[r].at > at) list.push(runs[r++]);
    list.push({ type: "chat", thread, at });
  }
  return [...list, ...runs.slice(r)];
});
const liveSession = computed(() =>
  live(skills.runs.state.live) ? (skills.runs.state.live.session ?? "") : "",
);
// The run going on says whether it waits for an allow or an answer.
const runStatus = (head: Head) =>
  head.id === liveSession.value
    ? liveState(skills.runs.state.live)
    : sessionState(head);
const runLabel = (head: Head) =>
  [head.name, sessionStates[runStatus(head)], shortWhen(head.started)].join(
    " · ",
  );
// The line on top of the conversation of an automation: when it runs and
// what it looks for.
const runAutomation = computed(() =>
  skills.db.automations?.find((a) => a.id === harness.current.automation),
);
const runChatLine = computed(() => {
  const a = runAutomation.value;
  if (!harness.current.automation) return "";
  if (!a) return "자동화 삭제됨 · 실행 기록만 남음";
  return [
    scheduleOf(a),
    a.repeat === "manual" ? "" : nextRun(a, today.now.value),
    a.conditions?.length
      ? "조건 " + a.conditions.map(conditionText).join(" · ")
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
});
// The newest run of the conversation on show opens on its result.
const lastRunTurn = computed(() => {
  const turns = harness.current.turns;
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].run) return turns[i];
  return undefined;
});
// The run whose session the conversation on show tells of, for the run
// bar: it says nothing of what is on show.
const viewing = computed(() => {
  if (view.value === "run") return shown.session;
  const t = harness.current;
  if (view.value !== "chat" || !t.automation) return "";
  const now = skills.runs.state.live;
  if (live(now) && now.run?.id === t.automation) return now.session ?? "";
  for (let i = t.turns.length - 1; i >= 0; i--)
    if (t.turns[i].run?.session) return t.turns[i].run!.session;
  return "";
});
// What the conversation on show last ran is seen.
watch(
  viewing,
  (session) => {
    const automation = harness.current.automation;
    if (session && automation && view.value === "chat")
      runChats.markSeen(automation, session);
  },
  { immediate: true },
);
const sessionName = computed(
  () =>
    sessions.state.list.find((s) => s.id === shown.session)?.name ??
    (liveSession.value === shown.session
      ? skills.runs.state.live.run?.name
      : ""),
);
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
type Starter = {
  title: string;
  detail: string;
  prompt: string;
  server?: boolean;
  edit?: boolean;
};
const personalStarters = computed<Starter[]>(() => {
  if (!work.scope || !work.data?.enabled || !work.data.history) return [];
  return recentPrompts(harness.threads, work.scope, work.bookmarks).map(
    (prompt) => ({
      title: prompt,
      detail: prompt,
      prompt,
      edit: true,
    }),
  );
});
const quickTasks = computed(() => {
  if (
    !work.data?.enabled ||
    !work.skillsEnabled ||
    !work.profile?.department ||
    target.value !== "factor"
  )
    return [];
  return [
    ...new Set(
      authoredSkills(skills.db.skills, work.profile.department).map(
        (s) => s.name,
      ),
    ),
  ];
});
const gatewayStarters: Starter[] = [
  {
    title: "서한 지표 목록",
    detail: "조회 가능한 지표를 확인합니다",
    prompt: "서한 MCP 지표 목록",
  },
];
const currentStarters = computed(() =>
  target.value === "factor" || target.value === "claude"
    ? personalStarters.value
    : target.value === "gateway"
      ? gatewayStarters
      : [],
);
const fieldStarters: Starter[] = [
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
    detail: "서한 리포트에 질문합니다",
    prompt: "오늘 불량라인정리",
  },
];
const loadingPolicy = ref(false);
let fetchSequence = 0;
async function refresh() {
  const seq = ++fetchSequence;
  error.value = "";
  // Disable use while checking. Publishing an intermediate empty policy
  // would look like a revocation and erase a valid connection's drafts.
  loadingPolicy.value = true;
  try {
    const current = await load();
    if (seq !== fetchSequence) return;
    profile.value = current;
    document.title = "FACTOR Desktop";
    if (
      current.track === "cloud" &&
      current.managedCompanies &&
      current.policyKey
    ) {
      // The local shell is already usable while account discovery runs.
      const resolved = await load(props.account.generation);
      if (seq === fetchSequence) profile.value = resolved;
    }
  } catch (e) {
    if (seq === fetchSequence) {
      if (profile.value?.policyKey)
        profile.value = {
          ...profile.value,
          approved: [],
          policyStatus: "missing",
          policyExpiresAt: null,
        };
      error.value = "설정을 불러올 수 없습니다. 정책을 다시 확인하세요.";
    }
  } finally {
    if (seq === fetchSequence) loadingPolicy.value = false;
  }
}
onMounted(refresh);
const rememberable = computed(() =>
  rememberableTurns(harness.current, work.scope),
);
function canSaveQuestion(turn: Turn) {
  return (
    target.value === "factor" &&
    work.data?.enabled &&
    work.data.history &&
    rememberable.value.has(turn)
  );
}
function questionAction(turn: Turn) {
  return work.remembered(turn.question)
    ? "질문 보관 해제"
    : "다음 대화를 위해 내 질문만 보관";
}
async function saveQuestion(turn: Turn) {
  if (
    !canSaveQuestion(turn) ||
    !turn.contextScope ||
    work.saving ||
    harness.busy
  )
    return;
  const ok = await work.toggleQuestion(turn.question, turn.contextScope);
  setNotice(
    ok
      ? work.remembered(turn.question)
        ? "이 PC에 질문만 보관했습니다. 같은 계정과 소속으로 로그인하면 다시 사용할 수 있습니다."
        : "질문 보관을 해제했습니다."
      : work.error,
    5,
  );
}
function setNotice(text: string, seconds = 0) {
  clearTimeout(noticeTimer);
  notice.value = text;
  if (seconds)
    noticeTimer = setTimeout(() => (notice.value = ""), seconds * 1000);
}
// Clear controls outside the conversation store on shared-PC session changes.
function clearPrivateInputs() {
  resetUsage();
  showExamples.value = false;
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
function revoke(target: "company" | "gateway" | "report") {
  harness.forgetCompany(target);
  sheets.forget(target);
  const keep = new Set(
    harness.threads.flatMap((thread) => thread.turns.map((t) => t.id)),
  );
  for (const id of bookmarks) if (!keep.has(id)) bookmarks.delete(id);
  if (inspected.value && !keep.has(inspected.value))
    inspected.value = undefined;
  if (tool.value !== "tasks" && !report.value) tool.value = "tasks";
  search.value = "";
  showExamples.value = false;
}
watch(
  () => company.connected.value?.url,
  (next, previous) => {
    if (previous && previous !== next) {
      revoke("company");
      // Revocation also clears the last enterprise turn, including its error.
      if (!next && company.error.value && !company.busy.value)
        setNotice(company.error.value, 10);
    }
  },
  { flush: "sync" },
);
watch(
  gateway.connected,
  (next, previous) => {
    if (previous && !next) revoke("gateway");
  },
  { flush: "sync" },
);
watch(
  () => harness.generation,
  (next, previous) => {
    if (previous && next && previous !== next && harness.authenticated) {
      revoke("report");
      sessionEpoch.value++;
    }
  },
  { flush: "sync" },
);
watch(
  () => harness.authenticated,
  (active, previous) => {
    if (active && !previous && view.value === "report" && pluginLogin.value) {
      pluginLogin.value = false;
      void go("mcp");
      setNotice(
        "서한 리포트를 연결했습니다. 입력창에서 ‘서한 리포트’를 선택해 질문하세요.",
        6,
      );
    }
    if (previous && !active) {
      endPrompt.value?.close();
      revoke("report");
      pluginLogin.value = false;
      sessionEpoch.value++;
      if (view.value === "report") void go("mcp");
    }
  },
  { flush: "sync" },
);
watch(
  () => [profile.value?.api, profile.value?.chat, profile.value?.storage],
  (next, old) => {
    if (old[0] && old.some((value, i) => value !== next[i])) revoke("report");
  },
);
function dismissNotice() {
  setNotice("");
}
// A manual MCP call in flight, or one whose outcome is still unconfirmed,
// would be lost with its panel. Stay on the screen and say why.
function held() {
  if (applying.value || props.loggingOut) return true;
  if (company.busy.value) {
    setNotice(
      "기업 MCP 연결을 확인하고 있습니다. 완료를 기다리거나 취소하세요.",
    );
    return true;
  }
  if (gateway.busy.value) {
    setNotice("브라우저에서 지표 MCP 인증을 마치거나 등록을 취소하세요.");
    return true;
  }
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
  if (to === "skills") skills.state.started = true;
  if (
    ["settings", "mcp", "report"].includes(to) &&
    capture.state.phase === "recording"
  )
    capture.pause();
  if (to === "chat" && to !== view.value) capture.add("업무 대화 열기");
  if (to === "settings" || to === "mcp") {
    if (!inSettings.value) settingsOpen.value = true;
    section.value = to === "mcp" ? "plugins" : (target ?? "general");
  }
  if (to !== "report") pluginLogin.value = false;
  // Check the current local policy when re-entering settings, including after login.
  if (
    to === "mcp" &&
    view.value !== "mcp" &&
    (profile.value?.track === "seohan" || profile.value?.policyKey)
  )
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
async function openWork(id?: string, turn?: Turn) {
  if (held()) return;
  if (id) {
    if (skills.state.page === "review" || skills.state.dirty) {
      await go("skills");
      skills.state.alert =
        "작성 중인 내용을 먼저 저장하거나 닫은 뒤 다시 열어 주세요.";
      return;
    }
    const s = skills.all.find((s) => s.id === id);
    if (!s) {
      setNotice("해당 스킬이 없습니다. 업무 스킬에서 다시 검색해 주세요.", 5);
      return;
    }
    skills.run(
      s,
      turn?.skill?.kind === "draft" ? turn.skill.values : undefined,
    );
  }
  await go("skills");
}
// 할 일 추가 on a run's result: the check goes on today's list, which the
// session says it did or why not.
function addRunTask(title: string, told: (issue: string) => void) {
  told(today.add(title));
}
function addWorkCheck(name: string) {
  const issue = today.add(name);
  if (issue) {
    skills.state.alert = issue;
    return;
  }
  showTool("tasks");
  skills.state.notice = "오늘 할 일에 검토를 추가했습니다.";
}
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
// A run opens in the conversation of its automation.
async function openSession(id: string) {
  const automation = runChats.ownerOf(id);
  if (automation) return openRuns(automation, id);
  await openRecord(id);
}
// The record of one run, step by step.
async function openRecord(id: string) {
  if (held()) return;
  shown.session = id;
  await go("run");
}
async function openRuns(automation: string, session = "") {
  if (held()) return;
  const t = runChats.thread(automation);
  if (harness.busy && harness.current !== t) {
    setNotice("진행 중인 답변을 마치거나 취소한 뒤 열기", 6);
    return;
  }
  harness.open(t);
  restoreConversation();
  await go("chat");
  if (harness.current !== t) return;
  await runChats.open(automation);
  await nextTick();
  if (session)
    transcript.value
      ?.querySelector<HTMLElement>('[data-session="' + session + '"]')
      ?.scrollIntoView({ block: "start" });
}
// A run by hand goes into the conversation of its automation, which opens
// unless another run is still in front of it.
function runNow(a: Automation) {
  const idle = !skills.runs.state.run && !live(skills.runs.state.live);
  if (!skills.launch(a)) return;
  runChats.expect(a.id);
  if (idle || harness.current.automation === a.id) void openRuns(a.id);
}
// The conditions of a run kept for each run of its automation.
async function pinConditions(automation: string, conditions: Saved[]) {
  const library = copy(skills.db);
  const a = library.automations?.find((x) => x.id === automation);
  if (!a) return;
  a.conditions = conditions;
  if (await skills.save(library))
    setNotice(
      "다음 실행부터 사용 · " + conditions.map(conditionText).join(" · "),
      6,
    );
}
// FACTOR's own chat does not read a run: the question goes to the user's
// AI account instead, back in the composer.
async function askWithAccount(turn: Turn) {
  chooseSource("claude");
  if (target.value === "claude") await editQuestion(turn.question);
}
// The list follows the runs: a new one shows at once, one that ended with
// how it ended, once more a moment later for a record still being written.
let relist: ReturnType<typeof setTimeout> | undefined;
watch(liveSession, (session, before) => {
  if (session && !sessions.state.list.some((s) => s.id === session))
    void sessions.list();
  if (!before || before === session) return;
  void sessions.list();
  clearTimeout(relist);
  relist = setTimeout(() => void sessions.list(), 1500);
});
onUnmounted(() => clearTimeout(relist));
function closePane() {
  if (pane.value === "open") skills.runs.closePreview();
  else shown.closed = paneSession.value;
  void nextTick(() =>
    (
      document.querySelector<HTMLElement>('[data-testid="session-browser"]') ??
      heading.value
    )?.focus(),
  );
}
// The width of the pane, as the divider left it, for the next time.
const paneKey = "factor.browser-pane";
const paneWidth = ref(0);
try {
  paneWidth.value = Number(localStorage.getItem(paneKey)) || 0;
} catch {
  // The default width.
}
const paneSize = reactive({ pane: 0, body: 0 });
const paneStyle = computed(() =>
  paneWidth.value ? { "--pane": paneWidth.value + "px" } : {},
);
function setPane(px: number, body: HTMLElement) {
  const most = Math.max(320, body.clientWidth - 366);
  paneWidth.value = Math.round(Math.min(most, Math.max(320, px)));
}
function keepPane() {
  try {
    localStorage.setItem(paneKey, String(paneWidth.value));
  } catch {
    // Kept for this window only.
  }
}
function dragPane(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement,
    body = handle.parentElement;
  if (e.button !== 0 || !body) return;
  e.preventDefault();
  handle.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) =>
    setPane(
      body.getBoundingClientRect().right - ev.clientX - handle.offsetWidth / 2,
      body,
    );
  const end = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("pointercancel", end);
    keepPane();
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}
// The divider moves left and right, widening and narrowing the browser;
// Home takes it to the narrowest browser, End to the widest.
function nudgePane(e: KeyboardEvent) {
  const body = (e.currentTarget as HTMLElement).parentElement;
  const now = paneSize.pane;
  const to = {
    ArrowLeft: now + 32,
    ArrowRight: now - 32,
    Home: 0,
    End: Infinity,
  }[e.key];
  if (!body || to === undefined) return;
  e.preventDefault();
  setPane(to, body);
  keepPane();
}
// The divider tells the browser's share of the width, between the least
// and the most the layout gives it (setPane and the pane's grid column).
const share = (px: number) =>
  paneSize.body ? Math.round((100 * px) / paneSize.body) : 0;
const paneRange = computed(() => {
  const least = share(320);
  return { least, most: Math.max(least, share(paneSize.body - 367)) };
});
const panePosition = computed(() =>
  paneSize.body ? share(paneSize.pane) : undefined,
);
async function send(value?: string) {
  if (agentPick.value) return;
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
async function editQuestion(q: string, turn?: Turn) {
  if (harness.busy) return;
  // Editing a question returns to the FACTOR question box.
  agentPick.value = null;
  if (turn) {
    const source =
      turn.enterprise ??
      (turn.source === "server"
        ? "report"
        : turn.source === "factor"
          ? "factor"
          : turn.source === "account"
            ? "claude"
            : undefined);
    if (source && source !== target.value) {
      chooseTarget(source);
      if (target.value !== source) {
        setNotice("이 질문에 사용한 연결을 먼저 확인하세요.", 6);
        return;
      }
    }
  }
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
function undoChoice(text: string, turn: Turn) {
  if (
    !harness.busy &&
    turn.id === latest.value?.id &&
    text &&
    draft.value === text
  ) {
    draft.value = "";
    setNotice("");
  }
}
watch(
  clarifying,
  async (turn) => {
    if (!turn || turn.clarification?.spec.kind !== "detail" || !replying.value)
      return;
    await nextTick();
    if (
      view.value !== "chat" ||
      turn.id !== clarifying.value?.id ||
      draft.value.trim()
    )
      return;
    const focused = document.activeElement;
    if (
      focused === document.body ||
      focused === composer.value ||
      focused?.closest(".composer")
    )
      composer.value?.focus({ preventScroll: true });
  },
  { flush: "post" },
);
const chosen = new WeakMap<Turn, string>();
function answerClarification(turn: Turn, label: string) {
  if (harness.busy || clarifying.value?.id !== turn.id || !replying.value)
    return;
  if (draft.value === chosen.get(turn)) draft.value = "";
  chosen.delete(turn);
  if (!label) {
    setNotice("");
    composer.value?.focus();
    return;
  }
  if (!draft.value.trim()) chosen.set(turn, label);
  void editQuestion(label, turn);
}
function toggleClarification(turn: Turn) {
  if (harness.busy || clarifying.value?.id !== turn.id || !turn.clarification)
    return;
  if (replying.value) answerClarification(turn, "");
  turn.clarification.status = replying.value ? "skipped" : "waiting";
  void nextTick(() => composer.value?.focus());
}
async function localExample(id: "task" | "rate") {
  if (held() || harness.busy) return;
  await go("chat");
  if (view.value !== "chat" || harness.busy) return;
  chooseTarget("factor");
  await editQuestion(
    id === "task"
      ? "내일 오전 9시에 보고서 확인 추가해 줘"
      : "목표 1,000개 실적 783개 달성률과 잔여 수량 계산해 줘",
  );
}
async function useStarter(starter: Starter) {
  showExamples.value = false;
  if (starter.edit) return editQuestion(starter.prompt);
  if (starter.server && !profile.value?.api) {
    // Hold the question; it is sent only when the user presses send later.
    if (!draft.value.trim()) draft.value = starter.prompt;
    setNotice(
      "서버 주소를 적용하고 서한 리포트를 연결한 뒤 대화 대상을 선택해 직접 전송하세요. 질문은 입력창에 남겨 두었습니다.",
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
function focusConnector() {
  settingsPane.value
    ?.querySelector<HTMLElement>('[data-testid="register-report"]')
    ?.focus();
}
async function loginForPlugin() {
  if (
    held() ||
    opening.value ||
    harness.busy ||
    harness.authenticated ||
    !profile.value?.api ||
    view.value !== "mcp"
  )
    return;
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
  if (!harness.authenticated && !forLogin) {
    await openSettings("plugins");
    setNotice("플러그인에서 서한 리포트를 연결해 주세요.");
    return;
  }
  if (forLogin && !pluginLogin.value) return;
  await go("report");
  try {
    await openPage(forLogin ? "register" : route, document);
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
    await go("mcp");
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
    clearPrivateInputs();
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
// The composer and transcript change height independently when the panel
// opens or the window shrinks. Keep bottom-aligned interactive replies in
// reach without moving a reader who scrolled back.
watch(
  [
    transcript,
    () => latest.value?.id,
    () => !!latest.value?.clarification || !!latest.value?.learning,
  ],
  ([pane, , interactive], _, onCleanup) => {
    if (!pane || !interactive) return;
    const resize = new ResizeObserver(() => {
      if (
        awayFromEnd.value ||
        view.value !== "chat" ||
        transcript.value !== pane
      )
        return;
      const answer = pane.querySelector<HTMLElement>(
        ".turn:last-of-type .answer",
      );
      if (answer && answer.offsetHeight > pane.clientHeight - 16) {
        pane.scrollTop +=
          answer.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          8;
        recordScroll();
      } else followLatest();
    });
    resize.observe(pane);
    onCleanup(() => resize.disconnect());
  },
  { flush: "post" },
);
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
      latest.value &&
      ["server", "factor", "account"].includes(latest.value.source)
        ? undefined
        : latest.value?.answer,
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
      ((previous === "streaming" && latest.value?.source === "server") ||
        (latest.value?.enterprise === "company" &&
          (previous === "confirming" || previous === "running"))) &&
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
        :agents="enabledAgents.length > 0"
        :advice="cloud"
        :compact="viewport <= 600"
        :name="displayName(account)"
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
          title="업무 스킬"
          data-testid="nav-skills"
          :aria-current="view === 'skills' ? 'page' : undefined"
          @click="openWork()"
        >
          <Blocks />업무 스킬<span
            v-if="skills.state.newCount"
            class="skill-count"
            >{{ skills.state.newCount }}</span
          >
        </button>
        <button
          v-for="item in cloud || !harness.authenticated ? [] : modules"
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
          v-if="entries.length"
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
            v-if="recent.length || sessions.state.list.length || searchOpen"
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
          <p
            v-if="journalFault"
            class="recent-fault"
            data-testid="recent-fault"
          >
            실행 세션 목록을 읽지 못함 · 이 PC 저장 공간 확인
          </p>
          <p v-if="!recents.length">
            {{ search ? "검색 결과가 없습니다." : "아직 대화가 없습니다." }}
          </p>
          <template v-for="item in recents" :key="item.thread.id">
            <button
              v-if="item.type === 'run'"
              class="recent-run"
              data-testid="recent-run"
              :data-state="item.head ? runStatus(item.head) : 'idle'"
              :data-unread="
                item.thread.automation &&
                runChats.unread(item.thread.automation)
                  ? 'true'
                  : undefined
              "
              :aria-current="
                (view === 'chat' && harness.current === item.thread) ||
                (view === 'run' &&
                  !!item.head &&
                  runChats.ownerOf(shown.session) === item.thread.automation)
                  ? 'true'
                  : undefined
              "
              :disabled="harness.busy && harness.current !== item.thread"
              :title="
                item.head
                  ? [
                      item.thread.title,
                      sessionStates[runStatus(item.head)],
                      stamp(item.head.started),
                    ].join(' · ')
                  : item.thread.title
              "
              :aria-label="
                item.head
                  ? runLabel({ ...item.head, name: item.thread.title }) +
                    (item.thread.automation &&
                    runChats.unread(item.thread.automation)
                      ? ' · 새 결과'
                      : '')
                  : item.thread.title
              "
              @click="openRuns(item.thread.automation!)"
            >
              <Zap :size="15" aria-hidden="true" /><span>{{
                item.thread.title
              }}</span
              ><small v-if="item.head"
                ><b
                  v-if="
                    item.thread.automation &&
                    runChats.unread(item.thread.automation)
                  "
                  class="new-result"
                  >새 결과 · </b
                >{{ sessionStates[runStatus(item.head)] }} ·
                {{ shortWhen(item.head.started) }}</small
              >
            </button>
            <button
              v-else
              :aria-current="
                view === 'chat' && harness.current.id === item.thread.id
                  ? 'true'
                  : undefined
              "
              :disabled="harness.busy"
              :title="item.thread.title"
              @click="selectThread(item.thread.id)"
            >
              <FilePenLine
                v-if="item.thread.draft.trim()"
                :size="15"
                aria-hidden="true"
              />
              <span
                ><b v-if="item.thread.draft.trim()" class="draft-flag">초안 </b
                >{{ item.thread.title }}</span
              >
            </button>
          </template>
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
        <button
          type="button"
          class="tenant account-link"
          data-testid="open-factor-account"
          :title="account.email"
          @click="openSettings('account')"
        >
          <Building2 :size="17" /><b>{{ displayName(account) }}</b>
          <small>계정</small>
        </button>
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
        <h1
          ref="heading"
          tabindex="-1"
          data-tauri-drag-region
          :title="view === 'chat' && latest ? title : undefined"
        >
          {{ title }}
        </h1>
        <span
          class="title-drag"
          data-testid="window-drag"
          data-tauri-drag-region
          aria-hidden="true"
        ></span>
        <div
          v-if="liveReview.active()"
          class="live-review-bar"
          data-testid="live-review-bar"
        >
          <button
            type="button"
            @click="openSettings('advice')"
            aria-label="메티스라이브 열기"
          >
            Gemini Live
            <span v-if="liveReview.state.phase === 'live'">{{
              clockLabel(liveReview.state.snapshot.remaining)
            }}</span>
          </button>
          <button
            type="button"
            data-testid="live-review-stop"
            @click="liveReview.stop()"
          >
            종료
          </button>
        </div>
        <button
          v-if="harness.authenticated && !cloud"
          data-testid="end-session"
          class="icon end-session"
          title="서한 리포트 연결 해제"
          aria-label="서한 리포트 연결 해제"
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
          v-if="!inSettings && !pane"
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
        <WindowControls
          :before-close="canLeaveWithTasks"
          @failure="setNotice($event, 8)"
        />
      </header>
      <dialog
        v-if="!cloud"
        ref="endPrompt"
        @close="pausePage(false)"
        class="end-prompt"
        aria-labelledby="end-title"
        aria-describedby="end-detail"
        @cancel="ending && $event.preventDefault()"
      >
        <h2 id="end-title">서한 리포트 연결을 해제할까요?</h2>
        <p id="end-detail">
          서한 리포트 창을 닫고 이 연결의 대화와 관련 초안을 지웁니다. FACTOR
          일반 대화와 오늘 할 일, 서버에 저장한 보고서는 유지됩니다.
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
        <SkillBar
          :capture="capture"
          :studio="skills"
          :can-resume="
            view === 'chat' || view === 'skills' || view === 'history'
          "
          :viewing="viewing"
          @open="openWork()"
          @session="openSession"
          @away="heading?.focus()"
        />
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
          'with-browser': !!pane,
        }"
        :style="pane ? paneStyle : undefined"
      >
        <SkillStudio
          v-if="skills.state.started"
          v-show="view === 'skills'"
          :active="view === 'skills'"
          :studio="skills"
          :capture="capture"
          :department="
            () =>
              work.ready() && work.data?.profile
                ? work.profile?.department
                : undefined
          "
          :shared="today.shared.value"
          @check="addWorkCheck"
          :sessions="sessions.state.list"
          @session="openSession"
          @launch="runNow"
          :agents="enabledAgents"
          @settings="openSettings('agents')"
        />
        <RunSession
          v-if="view === 'run' && shown.session"
          :id="shown.session"
          :key="shown.session"
          :studio="skills"
          :sessions="sessions"
          :pane="pane === 'run'"
          :agents="enabledAgents"
          :recording="capture.state.phase !== 'idle'"
          @browser="shown.closed = ''"
          @again="runNow"
          @removed="returnToChat"
          @settings="openSettings('agents')"
          @review="go('skills')"
          @task="addRunTask"
        />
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
            <div
              v-if="harness.current.automation"
              class="run-chat-bar"
              data-testid="run-chat-bar"
            >
              <Zap :size="16" aria-hidden="true" />
              <span data-testid="run-chat-line">{{ runChatLine }}</span>
              <button
                v-if="runAutomation"
                type="button"
                class="secondary"
                data-testid="run-chat-run"
                :disabled="skills.runs.pending(runAutomation.id)"
                @click="runNow(runAutomation)"
              >
                <Play :size="15" />{{
                  skills.runs.pending(runAutomation.id)
                    ? "실행 중"
                    : "지금 실행"
                }}
              </button>
            </div>
            <h2 v-if="!latest" class="greeting">
              {{
                target === "factor" || target === "claude"
                  ? "무엇을 도와드릴까요?"
                  : "어떤 자료가 필요하세요?"
              }}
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
                  <div v-if="turn.question" class="question">
                    <span class="speaker">나</span>
                    <p>{{ turn.question }}</p>
                  </div>
                  <div class="answer">
                    <div class="answer-heading">
                      <img
                        v-if="turn.source === 'account' && answeredBy(turn)"
                        class="account-brand"
                        :src="answeredBy(turn)"
                        alt=""
                      /><Cloud
                        v-else-if="turn.source === 'account'"
                        class="account-mark"
                        :size="18"
                        aria-hidden="true"
                      /><img v-else :src="mark" alt="" /><b
                        :data-testid="
                          turn.source === 'account'
                            ? 'turn-source-account'
                            : undefined
                        "
                        >{{
                          turn.source === "account"
                            ? (turn.via ?? agentCopy.chat.source)
                            : "FACTOR"
                        }}</b
                      ><span
                        v-if="
                          !(
                            turn.run &&
                            turn.source === 'run' &&
                            turn.phase === 'done'
                          )
                        "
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
                    <RunTurn
                      v-if="turn.run"
                      :turn="turn"
                      :studio="skills"
                      :sessions="sessions"
                      :chats="runChats"
                      :latest="turn === lastRunTurn"
                      :pane="pane === 'run' && paneSession === turn.run.session"
                      @record="openRecord"
                      @again="runAutomation && runNow(runAutomation)"
                      @browser="shown.closed = ''"
                      @task="addRunTask"
                      @pin="(c) => pinConditions(turn.run!.automation, c)"
                    />
                    <ToolActivity
                      v-if="
                        turn.activity &&
                        !turn.clarification &&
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
                      @choose="editQuestion($event, turn)"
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
                      :company="turn.enterprise === 'company'"
                      :typing-prefix="typingPrefix(turn)"
                      :review="turn.workdayNote?.review"
                      :qualify-prose="turn.workdayNote?.qualifyProse"
                      :photo-generation="
                        turn.source === 'server' &&
                        profile?.site &&
                        harness.authenticated
                          ? harness.generation
                          : undefined
                      "
                      :question="turn.question"
                      :draft="turn.id === latest?.id ? draft : ''"
                      :busy="harness.busy"
                      :latest="turn.id === latest?.id"
                      @choose="editQuestion($event, turn)"
                      @undo="undoChoice($event, turn)"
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
                    <AnswerText
                      v-else-if="turn.clarification"
                      :text="turn.answer"
                      :question="turn.question"
                    />
                    <LiveReply
                      v-else-if="
                        (turn.source === 'server' ||
                          turn.source === 'factor' ||
                          turn.source === 'account') &&
                        turn.timing &&
                        (turn.phase === 'streaming' || turn.phase === 'done')
                      "
                      :turn="turn"
                      :instant="!preferences.typing"
                      @paint="onReplyPaint"
                      @opening="onReplyOpening"
                    />
                    <p
                      v-else-if="
                        turn.answer &&
                        !(turn.source === 'run' && turn.phase === 'done')
                      "
                      v-show="
                        !turn.scheduling ||
                        !turn.taskAction ||
                        turn.taskAction.status === 'proposed'
                      "
                      class="answer-text"
                    >
                      {{ turn.answer }}
                    </p>
                    <p
                      v-else-if="
                        !(turn.source === 'run' && turn.phase === 'done')
                      "
                    >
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
                    <SkillResponse
                      v-if="turn.phase === 'done' && turn.skill"
                      :result="turn.skill"
                      :skills="skills.all"
                      @open="(id) => openWork(id, turn)"
                    />
                    <TaskAction
                      v-if="turn.phase === 'done' && turn.taskAction"
                      :task="taskView(turn).task"
                      :local="!today.shared.value"
                      :status="taskView(turn).status"
                      :error="turn.taskAction.error || ''"
                      :busy="!!addingTask || harness.busy"
                      :adding="addingTask === turn.id"
                      @add="registerTask(turn)"
                      @open="showScheduled(turn.taskAction.id!, true)"
                      @dismiss="dismissTask(turn)"
                    />
                    <ReportSources
                      v-if="
                        turn.reportInputs?.length && turn.phase !== 'cancelled'
                      "
                      :request="turn"
                      :turns="harness.current.turns"
                      @open="openPriorDraft(turn)"
                    />
                    <button
                      v-if="turn.askAccount && latest?.id === turn.id"
                      type="button"
                      class="secondary turn-action"
                      data-testid="ask-account"
                      :disabled="harness.busy"
                      @click="askWithAccount(turn)"
                    >
                      {{ agentCopy.picker.claude }}로 질문
                    </button>
                    <button
                      v-else-if="
                        phaseOf(turn) === 'setup' &&
                        turn.needsConnector &&
                        !turn.seohan &&
                        !turn.enterprise &&
                        company.connected.value
                      "
                      class="secondary turn-action"
                      data-testid="company-retry"
                      :disabled="harness.busy"
                      @click="openCompanyChat(turn.question)"
                    >
                      {{ company.connected.value.name }}에 질문 입력
                    </button>
                    <button
                      v-else-if="
                        phaseOf(turn) === 'setup' &&
                        (!cloud || turn.needsConnector || turn.needsAccount)
                      "
                      class="secondary turn-action"
                      :data-testid="
                        turn.needsAccount ? 'turn-account-settings' : undefined
                      "
                      @click="
                        turn.needsAccount
                          ? openSettings('agents')
                          : turn.needsConnector
                            ? openSettings('plugins')
                            : turn.seohan
                              ? showSeohanSetup()
                              : go('settings')
                      "
                    >
                      <Settings2 :size="16" />{{
                        turn.needsAccount
                          ? agentCopy.toSettings
                          : turn.needsConnector || turn.seohan
                            ? "플러그인 설정 열기"
                            : "환경설정 열기"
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
                        @click="editQuestion(turn.followup, turn)"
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
                        !turn.clarification &&
                        turn.source !== 'run' &&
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
                        <template v-else-if="selected.enterprise === 'company'">
                          <h4>조회할 질문</h4>
                          <blockquote>{{ selected.question }}</blockquote>
                        </template>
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
                                : selected.enterprise === "company"
                                  ? "연결 중 자동 조회 허용"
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
                        v-if="
                          phaseOf(selected) === 'setup' &&
                          !selected.seohan &&
                          !selected.needsConnector &&
                          !selected.needsAccount
                        "
                        class="message"
                      >
                        등록된 기업 연결을 확인하세요. 이 질문은 전송하지
                        않았습니다.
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
                            selected.skill
                              ? "이 PC · 업무 스킬"
                              : selected.scheduling
                                ? "이 PC · 오늘 할 일"
                                : selected.source === "local" && selected.result
                                  ? "이 PC · 로컬 계산"
                                  : (sourceOf(selected) === "account" &&
                                      selected.via) ||
                                    sources[sourceOf(selected)] ||
                                    "처리 위치 미확인"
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
                    <ClarificationChoices
                      v-if="turn.clarification"
                      :ask="turn.clarification"
                      :answer="turn.answer"
                      :active="clarifying?.id === turn.id"
                      :draft="clarifying?.id === turn.id ? draft : ''"
                      :busy="harness.busy"
                      @choose="answerClarification(turn, $event)"
                      @toggle="toggleClarification(turn)"
                    />
                    <RuleSuggestion
                      v-if="
                        turn.learning &&
                        target === 'factor' &&
                        work.data?.enabled &&
                        turn.learning.scope === work.scope &&
                        turn.learning.status !== 'dismissed'
                      "
                      :candidate="turn.learning"
                      :busy="harness.busy || work.saving || work.loading"
                      :error="work.error"
                      @remember="work.remember(turn.learning)"
                      @dismiss="turn.learning.status = 'dismissed'"
                      @manage="openSettings('account')"
                    />
                    <div
                      v-if="
                        !turn.clarification &&
                        turn.source !== 'run' &&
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
                          !turn.scheduling &&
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
                        @click="editQuestion(turn.question, turn)"
                      >
                        <FilePenLine :size="15" /><span class="sr-only"
                          >질문 편집</span
                        >
                      </button>
                      <button
                        v-if="
                          turn.phase === 'done' &&
                          !turn.taskAction &&
                          !turn.skill &&
                          !turn.scheduling
                        "
                        type="button"
                        @click="addTodo(turn.question)"
                        title="질문을 할 일 입력란에 넣기"
                      >
                        <ListPlus :size="16" /><span class="sr-only"
                          >할 일로 추가</span
                        >
                      </button>
                      <button
                        v-if="canSaveQuestion(turn)"
                        type="button"
                        data-testid="remember-question"
                        :disabled="harness.busy || work.saving || work.loading"
                        :aria-pressed="work.remembered(turn.question)"
                        :aria-label="questionAction(turn)"
                        :title="questionAction(turn)"
                        @click="saveQuestion(turn)"
                      >
                        <Bookmark
                          :size="15"
                          :fill="
                            work.remembered(turn.question)
                              ? 'currentColor'
                              : 'none'
                          "
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        v-if="canInclude(turn)"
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
              <label
                v-if="
                  harness.current.automation &&
                  target === 'claude' &&
                  !agentPick
                "
                class="run-share"
                data-testid="run-share"
              >
                <input
                  type="checkbox"
                  :checked="harness.current.share !== false"
                  :disabled="harness.busy"
                  @change="
                    harness.current.share = (
                      $event.target as HTMLInputElement
                    ).checked
                  "
                />
                <span
                  >최근 실행 결과 함께 전달 · 대화마다 처음 한 번 Windows
                  확인</span
                >
              </label>
              <form
                class="composer"
                aria-label="질문 입력"
                @submit.prevent="send()"
              >
                <AgentPanel
                  v-if="agentPick"
                  :key="agentPick"
                  :tool="agentPick"
                  :generation="account.generation"
                  @settings="openSettings('agents')"
                />
                <label class="sr-only" for="question">업무 질문</label
                ><textarea
                  id="question"
                  v-show="!agentPick"
                  ref="composer"
                  v-model="draft"
                  data-testid="composer"
                  maxlength="4000"
                  rows="2"
                  :placeholder="replying ? '답변을 입력하세요' : promptHint"
                  @keydown="keydown"
                ></textarea>
                <div class="composer-bottom">
                  <ChatSource
                    :model-value="agentPick ? pickerId(agentPick) : target"
                    :options="targets"
                    :tools="agentChoices"
                    :tools-title="agentCopy.pickerGroup"
                    :disabled="harness.busy"
                    :models="
                      enabledAgents.includes('claude') ? claudeModels : []
                    "
                    :model="claudeModel"
                    :efforts="claudeEfforts"
                    :effort="claudeEffort"
                    :apis="apiGroups"
                    :api="activeApi"
                    :reads="claudeCompany"
                    :reads-on="claudeReads"
                    @update:model-value="chooseSource"
                    @update:model="chooseModel"
                    @update:effort="pickEffort"
                    @update:api="chooseApi"
                    @update:reads-on="changeReads"
                    @manage="go('mcp')"
                  />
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
                    v-if="
                      target === 'gateway' &&
                      gateway.connected.value &&
                      seohanTools.includes('seohan_catalog')
                    "
                    type="button"
                    class="quick-tools"
                    title="서한 MCP에서 조회 가능한 월별 지표 확인"
                    data-testid="seohan-catalog"
                    :disabled="harness.busy"
                    @click="send('서한 MCP 지표 목록')"
                  >
                    <Building2 :size="17" /><span>지표 목록</span>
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
                    v-else-if="!agentPick"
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
                v-if="
                  (!latest && (onSite || currentStarters.length)) ||
                  (onSite && showExamples)
                "
                class="quick-asks"
                aria-label="예시 질문"
                v-show="!agentPick"
              >
                <button
                  v-for="(starter, i) in hasReportExamples && reportExamples
                    ? []
                    : onSite
                      ? fieldStarters
                      : currentStarters"
                  :key="starter.title"
                  :class="{ personal: target === 'factor' && !onSite }"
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
              <p
                v-if="latest || draft.length >= 3600 || company.connected.value"
                class="composer-hint"
              >
                <b v-if="draft.length >= 3600" class="count"
                  >{{ draft.length.toLocaleString() }} / 4,000자</b
                >
                <template
                  v-if="
                    !replying && target === 'factor' && company.connected.value
                  "
                >
                  <button
                    type="button"
                    data-testid="company-shortcut"
                    :disabled="harness.busy || company.busy.value"
                    @click="openCompanyChat()"
                  >
                    {{ company.connected.value.name }}로 질문
                  </button>
                  <button
                    v-if="harness.autoCompany"
                    type="button"
                    data-testid="company-auto-stop"
                    @click="harness.stopCompanyRouting()"
                  >
                    사내 자료 자동 조회 끄기
                  </button>
                  <span v-else
                    >사내 자료는 첫 조회 때 연결 대상을 확인합니다.</span
                  >
                </template>
                <span v-else>{{
                  replying
                    ? "답변을 보내면 앞선 요청에 이어서 진행합니다."
                    : sourceHint
                }}</span>
              </p>
            </div>
          </section>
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
          <FactorAccountRow
            v-if="section === 'account'"
            :email="account.email"
            :generation="account.generation"
            :provider="providerName(account.provider)"
            :busy="
              loggingOut ||
              harness.busy ||
              opening ||
              ending ||
              today.saving.value
            "
            @logout="logoutWithTasks"
          />
          <p v-if="logoutError" role="alert">{{ logoutError }}</p>
          <SettingsContext
            v-if="section === 'account'"
            :work="work"
            :busy="harness.busy || loggingOut"
          />
          <SettingsAccount
            :company-name="company.connected.value?.name"
            :gateway="gateway.connected.value"
            v-if="section === 'account'"
            :profile="profile"
            :authenticated="harness.authenticated"
            :generation="harness.generation"
            :busy="harness.busy || opening || ending"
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
          <SettingsAgents
            v-if="section === 'agents' && enabledAgents.length"
            :generation="account.generation"
            @chat="chatWithClaude"
          />
          <SettingsAdvice
            v-if="section === 'advice' && cloud"
            :agents="enabledAgents.includes('claude')"
            :generation="account.generation"
            @agents="openSettings('agents')"
          >
            <template #live>
              <LiveSettings :key="account.generation" :review="liveReview" />
            </template>
          </SettingsAdvice>
          <SessionUsage
            v-if="section === 'usage'"
            :usage="usage"
            :field="fieldPC(profile)"
            :cloud="cloud"
            @chat="returnToChat"
          />
          <template v-if="view === 'mcp'">
            <McpConnections
              v-if="
                mcpCommon ||
                company.options.value.length ||
                company.connected.value ||
                (profile?.api && !cloud) ||
                gateway.entry.value
              "
              :account="account"
              :claude-enabled="enabledAgents.includes('claude')"
              :claude-data="company.claude.value"
              :reads-on="claudeReads"
              @disable-reads="changeReads(false)"
              :companies="company.options.value"
              :connected="company.connected.value"
              :last-read="company.lastRead.value"
              :company-busy="company.busy.value"
              :company-error="company.error.value"
              :gateway="
                gateway.entry.value
                  ? {
                      connected: gateway.connected.value,
                      busy: gateway.busy.value,
                      error: gateway.error.value,
                    }
                  : undefined
              "
              :report="
                profile?.api && !cloud
                  ? { connected: harness.authenticated }
                  : undefined
              "
              :common="
                mcpCommon
                  ? {
                      shared: today.shared.value,
                      noKey: !profile?.policyKey,
                      status: profile?.policyStatus,
                    }
                  : undefined
              "
              :reloading="loadingPolicy"
              :locked="
                loadingPolicy || mcpBusy || opening || ending || harness.busy
              "
              @register="company.register"
              @cancel="company.cancel"
              @disconnect="company.disconnect"
              @chat="openCompanyChat()"
              @gateway="gatewayAction"
              @report="
                $event === 'register' ? loginForPlugin() : askEndSession()
              "
              @reload="refresh"
              @example="localExample"
            />
            <McpPanel
              v-if="!mcpCommon && profile"
              ref="pluginPanel"
              :inert="loadingPolicy || gateway.busy.value || company.busy.value"
              :gateway-connected="gateway.connected.value"
              :profile="profile"
              :seohan-setup="seohanSetup"
              :session-epoch="sessionEpoch"
              :generation="harness.generation"
              :authenticated="harness.authenticated"
              @login="focusConnector"
              @seohan="openSeohanChat"
              @settings="openSettings('settings')"
              @reload="refresh"
              @busy="mcpBusy = $event"
              @used="countUse"
            />
            <div v-else-if="!profile" class="panel">
              <h2>연결 설정을 불러오지 못했습니다</h2>
              <p>
                설정을 다시 불러오세요. 일반 대화와 로컬 계산은 계속 사용할 수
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
              <p>
                FACTOR로 일반 대화와 일정 관리를 시작하세요. 기업 데이터는
                승인된 MCP를 연결한 뒤 조회할 수 있습니다.
              </p>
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
              <details v-if="fieldPC(profile)" class="field-how">
                <summary>서한 리포트와 현장 조회 사용법</summary>
                <p>
                  플러그인에서 사번으로 서한 리포트를 연결하세요. 입력창에서
                  서한 리포트를 선택한 질문은 기존 채팅 서버에서 처리합니다.
                  이전 질문 3개는 한 번 승인해 작업일별로 확인할 수 있습니다.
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
                사용량도 초기화됩니다. 오늘 할 일과 서버 이력은 유지됩니다. 따로
                보관한 질문과 업무 기준은 계정 설정에서 관리할 수 있습니다.
              </p>
              <div class="row actions">
                <button
                  v-if="
                    (work.data?.rules.length || work.data?.bookmarks.length) &&
                    !confirmClear
                  "
                  type="button"
                  class="secondary"
                  data-testid="privacy-memory"
                  @click="openSettings('account')"
                >
                  기억 관리
                </button>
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
            :suggestions="quickTasks"
          >
            <template #sync>
              <TaskSyncPanel
                :key="account.generation"
                :model="taskSync.model"
                @action="taskSync.action"
              />
            </template>
          </TodayTasks>
        </aside>
        <div
          v-if="pane"
          class="pane-divider"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          aria-controls="browser-pane"
          aria-label="브라우저 너비 조절"
          :aria-valuemin="paneRange.least"
          :aria-valuemax="paneRange.most"
          :aria-valuenow="panePosition"
          :aria-valuetext="
            panePosition === undefined
              ? undefined
              : '브라우저 너비 ' + panePosition + '%'
          "
          data-testid="pane-divider"
          @pointerdown="dragPane"
          @keydown="nudgePane"
        ></div>
        <BrowserPane
          v-if="pane"
          id="browser-pane"
          :runs="skills.runs"
          :mode="pane"
          @close="closePane"
          @size="(p, b) => Object.assign(paneSize, { pane: p, body: b })"
        />
      </div>
    </main>
  </div>
</template>
<style scoped>
.skill-count {
  margin-left: auto;
  color: #1952bd;
  font-variant-numeric: tabular-nums;
}
@container (max-width: 560px) {
  .composer-bottom .work-trigger span {
    display: none;
  }
}
@container (max-width: 402px) {
  .composer-bottom .work-trigger {
    display: none;
  }
}
.account-link {
  width: 100%;
  text-align: left;
  cursor: pointer;
}
.account-link b {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.account-link svg,
.account-link small {
  flex-shrink: 0;
}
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
/* An automation run among the recent conversations, with how it stands. */
.recent-run small {
  flex: none;
  margin-left: auto;
  font-size: 11.5px;
  font-weight: 560;
  color: #6a6d75;
}
.recent-run[data-state="running"] small,
.recent-run[data-state="running"] svg {
  color: #1d4fb0;
}
.recent-run:is(
    [data-state="check"],
    [data-state="interrupted"],
    [data-state="approval"],
    [data-state="asking"]
  )
  small {
  color: #8d5100;
}
.recent-run[data-state="stopped"] small {
  color: #9a2f21;
}
.recent-run[data-unread] span {
  font-weight: 650;
}
.recent-run small .new-result {
  color: #1d4fb0;
  font-weight: 650;
}
/* The conversation of an automation: when it runs and what it looks for,
   above its runs. */
.run-chat-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 820px;
  width: calc(100% - 32px);
  margin: 10px auto 0;
  padding: 8px 10px 8px 14px;
  border: 1px solid var(--panel-line);
  border-radius: 10px;
  background: white;
  font-size: 13px;
  color: #43464d;
}
.run-chat-bar > svg {
  flex: none;
  color: #2156bd;
}
.run-chat-bar span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.run-chat-bar button {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.run-share {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 7px;
  width: 100%;
  margin: 0 0 7px;
  padding: 0 14px;
  font-size: 12.5px;
  color: #5d6068;
  text-align: left;
}
.run-share input {
  flex: none;
  width: 15px;
  height: 15px;
  margin: 0;
  padding: 0;
}
.run-share span {
  flex: 1;
  min-width: 0;
}
.recent-list .recent-fault {
  color: #8d5100;
  word-break: keep-all;
}
/* The docked browser: the page narrows to its left, the divider sets the
   pane's width and the page keeps 360px at least. */
.workspace-body.with-browser {
  grid-template-columns:
    minmax(0, 1fr) 7px
    clamp(320px, var(--pane, 50%), calc(100% - 367px));
}
.pane-divider {
  cursor: col-resize;
  touch-action: none;
  background: white;
  border-right: 1px solid var(--panel-line);
  outline: none;
  transition: background-color 0.15s;
}
.pane-divider:hover,
.pane-divider:active {
  background: #e3e9f5;
}
.pane-divider:focus-visible {
  background: #e3e9f5;
  box-shadow: inset 0 0 0 2px #2156bd;
}
/* A reply of the user's own Claude Code: a plain mark, no vendor logo. */
.answer-heading .account-mark {
  flex: none;
  color: #43464d;
}
.answer-heading .account-brand {
  flex: none;
  width: 18px;
  height: 18px;
  object-fit: contain;
}
</style>

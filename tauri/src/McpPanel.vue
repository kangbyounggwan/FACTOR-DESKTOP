<script setup lang="ts">
import { computed, ref, watch, nextTick, onBeforeUnmount } from "vue";
import McpCatalog from "./McpCatalog.vue";
import ServerEditor from "./ServerEditor.vue";
import PluginDialog from "./PluginDialog.vue";
import type { PluginPrompt } from "./plugin-dialog";
import { usePluginAccounts } from "./plugin-accounts";
import { serviceIcons } from "./service-icons";
import { approvalCatalog } from "./mcp-catalog.mjs";
import {
  LayoutGrid,
  Cable,
  Plus,
  Trash2,
  ChevronRight,
  ServerCog,
  Terminal,
  ShieldCheck,
  RefreshCw,
} from "@lucide/vue";
import {
  request,
  checkSeohanGateway,
  cancelRequest,
  local,
  destination,
  type Entry,
  type Profile,
  type Tool,
  type Reply,
} from "./api";
import {
  simpleFields,
  fieldArguments,
  toolTitle,
  policyMessage,
  outcomeUnknown,
  errorText,
  cancellationText,
} from "./mcp-input";
const props = defineProps<{
  profile: Profile;
  seohanSetup?: boolean;
  sessionEpoch?: number;
  generation?: number;
  authenticated?: boolean;
  gatewayConnected?: boolean;
}>();
const emit = defineEmits<{
  used: [kind: "mcp" | "builtin" | "account"];
  reload: [];
  busy: [value: boolean];
  login: [];
  seohan: [];
  settings: [];
}>();
const enterprise =
  props.profile.track === "seohan" || !!props.profile.policyKey;
// Connection paths and arguments can contain secrets; keep new connections in memory only.
try {
  localStorage.removeItem(props.profile.identifier + ".servers.v1");
} catch {
  /* Storage may be disabled. */
}
const own = ref<Entry[]>([]);
const browsing = ref(enterprise && !props.seohanSetup);
let pendingSeohan = !!props.seohanSetup;
const openService = ref<string>();
const accounts = usePluginAccounts(
  () => ({
    configured: enterprise && !!props.profile.api,
    authenticated: !!props.authenticated,
    generation: props.generation ?? 0,
  }),
  () => emit("used", "account"),
);
function openAccount(id: string) {
  if (busy.value || uncertain.value || !enterprise || !props.authenticated)
    return;
  openService.value = id;
  token.value = "";
  browsing.value = true;
}
defineExpose({ openAccount });
watch(
  [() => props.authenticated, () => props.generation],
  () => {
    openService.value = undefined;
  },
  { flush: "sync" },
);
const browser = ref<InstanceType<typeof McpCatalog>>();
const tabs = ref<HTMLElement>();
// Native policy verification is authoritative. Stop advertising a signed server
// at the same expiry even if this settings view is left open all day.
const expired = ref(false);
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
function checkExpiry() {
  clearTimeout(expiryTimer);
  if (!enterprise || props.profile.policyStatus !== "valid") {
    expired.value = false;
    return;
  }
  const expires = props.profile.policyExpiresAt;
  const remaining =
    expires && Number.isSafeInteger(expires) ? expires * 1000 - Date.now() : 0;
  expired.value = remaining <= 0;
  if (!expired.value)
    expiryTimer = setTimeout(checkExpiry, Math.min(remaining, 2147483647));
}
watch(() => props.profile, checkExpiry, { immediate: true });
window.addEventListener("focus", checkExpiry);
onBeforeUnmount(() => {
  clearTimeout(expiryTimer);
  window.removeEventListener("focus", checkExpiry);
});
const policyStatus = computed(() =>
  expired.value ? "expired" : props.profile.policyStatus,
);
const approved = computed(() =>
  enterprise && policyStatus.value === "valid"
    ? props.profile.approved.filter(
        (e) => !e.readOnlyTools?.includes("ask_factory"),
      )
    : [],
);
const entries = computed(() => [local, ...approved.value, ...own.value]);
const plugins = computed(() =>
  approvalCatalog(
    entries.value,
    enterprise,
    policyStatus.value,
    accounts.access.configured &&
      accounts.access.authenticated &&
      accounts.access.generation &&
      !accounts.loading &&
      !accounts.error
      ? accounts.links
      : [],
  ),
);
const index = ref(0);
const entry = computed(() => entries.value[index.value] || local);
const busy = ref(false),
  error = ref(""),
  token = ref(""),
  tools = ref<Tool[]>(),
  chosen = ref<Tool>(),
  input = ref("{}"),
  output = ref<Reply>();
const fields = computed(() => simpleFields(chosen.value?.inputSchema));
const values = ref<Record<string, string>>(Object.create(null));
const advanced = ref(false);
const requestId = ref("");
const cancellation = ref("");
const errorElement = ref<HTMLElement>();
const inputsElement = ref<HTMLElement>();
const jsonElement = ref<HTMLElement>();

const connectElement = ref<HTMLElement>();
const resultElement = ref<HTMLElement>();
const lockElement = ref<HTMLElement>();
// Where an error came from decides where focus returns; a connection error has no input to revisit.
const errorKind = ref<"input" | "other">("other");
// A call whose outcome is unknown blocks further execution until the person confirms
// the server records. Choosing another tool or server must not release it.
const uncertain = ref<{ server: string; tool: string; text: string }>();
// A readiness check has no credentials or tools. Discard any late result if
// the operator navigates away or the signed entry expires during the check.
const gatewayChecking = ref(false);
const gatewayStatus = ref("");
let checkNumber = 0;
function forgetGateway() {
  checkNumber++;
  gatewayChecking.value = false;
  gatewayStatus.value = "";
}
watch([entry, browsing, () => props.sessionEpoch], forgetGateway, {
  flush: "sync",
});
onBeforeUnmount(forgetGateway);
async function checkGateway() {
  checkExpiry();
  const target = entry.value;
  if (
    !target.seohanOAuth ||
    gatewayChecking.value ||
    busy.value ||
    uncertain.value
  )
    return;
  const check = ++checkNumber;
  gatewayChecking.value = true;
  gatewayStatus.value =
    "계정 정보 없이 MCP 경로와 인증 서버를 확인하고 있습니다.";
  try {
    await checkSeohanGateway(target.server, target.seohanOAuth);
    if (check === checkNumber)
      gatewayStatus.value =
        "MCP 경로와 인증 서버를 확인했습니다. 계정 권한은 업무 대화에서 조회할 때 확인합니다.";
  } catch (e) {
    if (check === checkNumber)
      gatewayStatus.value =
        typeof e === "string"
          ? e
          : "연결 점검을 마치지 못했습니다. 다시 시도하세요.";
  } finally {
    if (check === checkNumber) gatewayChecking.value = false;
  }
}
watch(
  () => busy.value || !!uncertain.value,
  (value) => emit("busy", value),
);
function fail(message: string, kind: "input" | "other") {
  error.value = errorText(message);
  errorKind.value = kind;
  void nextTick(() => errorElement.value?.focus());
}
function dismiss() {
  const kind = errorKind.value;
  error.value = "";
  void nextTick(() =>
    (kind === "input"
      ? (inputsElement.value?.querySelector<HTMLElement>("input, select") ??
        jsonElement.value)
      : connectElement.value
    )?.focus(),
  );
}
function acknowledge() {
  uncertain.value = undefined;
  void nextTick(() => connectElement.value?.focus());
}
async function stop() {
  const id = requestId.value;
  if (!id) return;
  try {
    const accepted = await cancelRequest(id);
    if (requestId.value === id) cancellation.value = cancellationText(accepted);
  } catch {
    if (requestId.value === id)
      cancellation.value =
        "취소 요청을 전달하지 못했습니다. Windows 승인 창이 열려 있으면 아니오를 선택하거나 결과를 기다리세요.";
  }
}
onBeforeUnmount(() => {
  if (requestId.value) void cancelRequest(requestId.value).catch(() => {});
  token.value = "";
  emit("busy", false);
});
function toggleAdvanced() {
  if (!advanced.value && fields.value) {
    const raw: Record<string, unknown> = Object.create(null);
    for (const field of fields.value)
      if (
        values.value[field.key] !== undefined &&
        values.value[field.key] !== ""
      ) {
        const v = values.value[field.key];
        raw[field.key] =
          field.type === "boolean"
            ? v === "true"
            : ["integer", "number"].includes(field.type)
              ? Number(v)
              : v;
      }
    input.value = JSON.stringify(raw, null, 2);
  } else if (advanced.value && fields.value) {
    try {
      const parsed: unknown = JSON.parse(input.value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error();
      const next = Object.create(null) as Record<string, string>;
      for (const [key, value] of Object.entries(parsed)) {
        if (
          !fields.value.some((f) => f.key === key) ||
          !["string", "number", "boolean"].includes(typeof value)
        )
          throw new Error();
        next[key] = String(value);
      }
      values.value = next;
    } catch {
      fail(
        "간편 입력으로 옮길 수 없는 JSON입니다. 입력값을 확인하거나 고급 입력에서 계속하세요.",
        "input",
      );
      return;
    }
  }
  advanced.value = !advanced.value;
}
const editor = ref<{ name: string; endpoint: string; service?: string }>();
const manual = ref<PluginPrompt>();
const removing = ref<Entry>();
function select(i: number) {
  pendingSeohan = false;
  index.value = i;
  editor.value = undefined;
  manual.value = undefined;
  removing.value = undefined;
  values.value = Object.create(null);
  input.value = "{}";
  advanced.value = false;
  tools.value = undefined;
  chosen.value = undefined;
  output.value = undefined;
  error.value = "";
  token.value = "";
  cancellation.value = "";
}
watch(
  () => props.sessionEpoch,
  () => {
    browsing.value = false;
    if (busy.value) void stop();
    select(0);
    own.value = [];
    // An uncertain execution stays locked, but the previous operator's
    // server response and tool arguments must not cross the session boundary.
    if (uncertain.value)
      uncertain.value.text =
        "이전 사용자의 실행 여부를 서버 기록에서 확인하세요.";
  },
);
// Revoked entries must not leave a bearer token or tool form on the next server.
watch(
  [approved, busy],
  () => {
    if (enterprise && !busy.value && index.value > approved.value.length)
      select(0);
  },
  { flush: "sync" },
);

function addServer() {
  if (enterprise || busy.value || uncertain.value || manual.value) return;
  editor.value = { name: "", endpoint: "" };
}
async function changeView(list: boolean) {
  if (busy.value || uncertain.value || list === browsing.value) return;
  openService.value = undefined;
  token.value = "";
  browsing.value = list;
  await nextTick();
  const scroll = tabs.value?.closest(".content");
  if (scroll) scroll.scrollTop = 0;
  if (list) browser.value?.focus();
}
async function chooseCatalog(id: string) {
  if (!browsing.value || busy.value || uncertain.value || editor.value) return;
  checkExpiry();
  const selected = plugins.value.find((row) => row.item.id === id);
  if (!selected) return;
  const { item, action } = selected;
  if (action.kind === "select") {
    select(action.index);
    await changeView(false);
    connectElement.value?.focus();
  } else if (action.kind === "form" && !enterprise && item.endpoint) {
    const names = new Set(entries.value.map((e) => e.name));
    let n = item.name;
    for (let i = 2; names.has(n); i++) n = item.name + " " + i;
    editor.value = { name: n, endpoint: item.endpoint, service: id };
  }
}
async function openLocal() {
  select(0);
  await changeView(false);
  connectElement.value?.focus();
}
watch(
  approved,
  (list) => {
    if (!pendingSeohan || browsing.value || busy.value || uncertain.value)
      return;
    const selected = list.findIndex((e) => !!e.seohanOAuth);
    if (selected >= 0) select(selected + 1);
  },
  { immediate: true },
);
function reload() {
  select(0);
  pendingSeohan = !!props.seohanSetup && !browsing.value;
  emit("reload");
}
// Attach a brand to the real catalog address only, never to a user-entered name.
function serviceFor(target: Entry) {
  const server = target.server;
  if (server.type === "builtin") return "production";
  if (server.type === "http")
    return plugins.value.find(({ item }) => item.endpoint === server.url)?.item
      .id;
}
function save(item: Entry) {
  if (enterprise || !editor.value || busy.value || uncertain.value) return;
  own.value = [...own.value, item];
  select(entries.value.length - 1);
  void changeView(false);
  manual.value = {
    step: "server-added",
    tone: "success",
    service: serviceFor(item),
    title: item.name + " 서버 추가 완료",
    description:
      "내 연결에 추가했습니다. 도구를 조회할 때 Windows에서 연결 대상을 확인하세요.",
    primary: "확인",
  };
}
function remove() {
  if (
    enterprise ||
    busy.value ||
    uncertain.value ||
    !own.value.includes(entry.value)
  )
    return;
  removing.value = entry.value;
  manual.value = {
    step: "server-delete",
    tone: "danger",
    service: serviceFor(entry.value),
    title: entry.value.name + " 연결을 삭제할까요?",
    description:
      "이 화면의 연결 설정과 입력한 토큰을 지웁니다. 서버의 데이터는 유지됩니다.",
    primary: "연결 삭제",
    secondary: "취소",
  };
}
function closeManual() {
  const step = manual.value?.step;
  manual.value = undefined;
  removing.value = undefined;
  void nextTick(() => {
    if (step === "unknown") lockElement.value?.focus();
    else if (step === "tool-error") resultElement.value?.focus();
    else if (step !== "server-delete") connectElement.value?.focus();
  });
}
function confirmManual() {
  if (busy.value || !manual.value) return;
  const step = manual.value.step;
  const toDelete = removing.value;
  if (
    step === "server-delete" &&
    !enterprise &&
    !uncertain.value &&
    toDelete &&
    toDelete === entry.value &&
    own.value.includes(toDelete)
  ) {
    const service = manual.value.service;
    own.value = own.value.filter((candidate) => candidate !== toDelete);
    select(0);
    manual.value = {
      step: "server-deleted",
      tone: "success",
      service,
      title: "연결 삭제 완료",
      description: toDelete.name + " 서버를 내 연결에서 삭제했습니다.",
      primary: "확인",
    };
    return;
  }
  closeManual();
  if (step === "connection-error") void run(false);
}
function choose(tool: Tool) {
  chosen.value = tool;
  output.value = undefined;
  error.value = "";
  input.value =
    entry.value.server.type === "builtin"
      ? '{\n  "target": 100,\n  "actual": 75\n}'
      : "{}";
  values.value =
    entry.value.server.type === "builtin"
      ? { target: "100", actual: "75" }
      : Object.create(null);
  advanced.value = false;
}
async function run(call: boolean) {
  if (busy.value || entry.value.seohanOAuth || (call && uncertain.value))
    return;
  const targetBeforeCheck = entry.value;
  checkExpiry();
  if (targetBeforeCheck !== entry.value) return;
  error.value = "";
  cancellation.value = "";
  output.value = undefined;
  let data: Record<string, unknown> = {};
  if (call) {
    try {
      const parsed: unknown =
        !advanced.value && fields.value
          ? fieldArguments(fields.value, values.value)
          : JSON.parse(input.value);
      if (
        parsed === null ||
        Array.isArray(parsed) ||
        typeof parsed !== "object"
      )
        throw "JSON 객체로 입력하세요.";
      data = parsed as Record<string, unknown>;
    } catch (e) {
      fail(
        e instanceof SyntaxError
          ? "입력한 JSON 형식을 확인하세요."
          : e instanceof Error
            ? e.message
            : String(e),
        "input",
      );
      return;
    }
  } else {
    tools.value = undefined;
    chosen.value = undefined;
  }
  busy.value = true;
  const epoch = props.sessionEpoch;
  const target = entry.value,
    tool = chosen.value;
  try {
    requestId.value = crypto.randomUUID();
    const r = await request(
      target.server,
      call ? { name: tool!.name, arguments: data } : undefined,
      token.value,
      requestId.value,
    );
    if (props.sessionEpoch !== epoch) return;
    if (call) {
      if (!r.isError)
        emit("used", target.server.type === "builtin" ? "builtin" : "mcp");
      output.value = r;
      if (r.isError)
        manual.value = {
          step: "tool-error",
          tone: "error",
          service: serviceFor(target),
          title: target.name + " 도구가 오류를 반환함",
          description: "응답 내용과 입력값을 확인하세요.",
          primary: "응답 보기",
        };
      else void nextTick(() => resultElement.value?.focus());
    } else {
      tools.value = r.tools || [];
      if (tools.value.length === 1) choose(tools.value[0]);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (call && outcomeUnknown(message)) {
      uncertain.value = {
        server: target.name,
        tool: toolTitle(tool!),
        text:
          props.sessionEpoch === epoch
            ? errorText(message)
            : "이전 사용자의 실행 여부를 서버 기록에서 확인하세요.",
      };
      if (props.sessionEpoch === epoch) {
        manual.value = {
          step: "unknown",
          tone: "error",
          service: serviceFor(target),
          title: "실행 여부 확인 필요",
          description:
            "응답을 받지 못했습니다. 중복 실행을 막기 위해 서버 기록을 확인할 때까지 도구 실행을 잠갔습니다.",
          primary: "확인 방법 보기",
        };
      } else void nextTick(() => lockElement.value?.focus());
    } else if (props.sessionEpoch === epoch && target === entry.value) {
      if (
        message.startsWith("MCP_CANCELLED:") ||
        message === "실행을 취소했습니다."
      ) {
        fail(message, "other");
      } else {
        manual.value = call
          ? {
              step: "call-error",
              tone: "error",
              service: serviceFor(target),
              title: target.name + " 도구 실행 실패",
              description: errorText(message),
              primary: "확인",
            }
          : {
              step: "connection-error",
              tone: "error",
              service: serviceFor(target),
              title: target.name + "에 연결하지 못함",
              description: errorText(message),
              primary: "다시 시도",
              secondary: "닫기",
            };
      }
    }
  } finally {
    requestId.value = "";
    busy.value = false;
  }
}
</script>
<template>
  <header class="row connection-header">
    <h2 class="sr-only">MCP 연결</h2>
    <div ref="tabs" class="connection-tabs" role="group" aria-label="MCP 보기">
      <button
        type="button"
        data-testid="my-servers"
        :aria-pressed="!browsing"
        :disabled="busy || !!uncertain"
        @click="changeView(false)"
      >
        <Cable :size="16" /> 내 연결
        <span>{{ entries.length + accounts.mine.length }}</span>
      </button>
      <button
        type="button"
        data-testid="browse-catalog"
        :aria-pressed="browsing"
        :disabled="busy || !!uncertain"
        @click="changeView(true)"
      >
        <LayoutGrid :size="16" /> 플러그인 목록
        <span>{{ plugins.length }}</span>
      </button>
    </div>
    <button
      v-if="!browsing && !enterprise"
      class="primary push"
      :disabled="busy || !!uncertain"
      aria-haspopup="dialog"
      @click="addServer"
    >
      <Plus :size="17" />서버 추가
    </button>
    <button
      v-else-if="!browsing"
      class="secondary push"
      data-testid="reload-policy"
      :disabled="busy"
      @click="reload"
    >
      <RefreshCw :size="15" />정책 새로고침
    </button>
  </header>
  <McpCatalog
    v-if="browsing"
    ref="browser"
    :plugins="plugins"
    :enterprise="enterprise"
    :accounts="accounts"
    :open-service="openService"
    @opened="openService = undefined"
    @login="emit('login')"
    @reload="reload"
    @connections="openLocal"
    @settings="emit('settings')"
    @choose="chooseCatalog"
  />
  <div
    v-if="!browsing && accounts.mine.length"
    class="account-actions"
    aria-label="FACTOR에 연결한 계정"
  >
    <button
      v-for="item in accounts.mine"
      :key="item.id"
      class="account-secondary"
      type="button"
      :disabled="busy || !!uncertain"
      @click="openAccount(item.id)"
    >
      <img :src="serviceIcons[item.id]" width="18" height="18" alt="" />{{
        item.name
      }}
      · {{ accounts.label(item.id) }}<ChevronRight :size="15" />
    </button>
  </div>
  <p
    v-if="!browsing && seohanSetup && !approved.some((e) => e.seohanOAuth)"
    class="sub"
    role="status"
    data-testid="seohan-policy-help"
  >
    관리자에게 서한 MCP 승인 정책을 요청하세요. 정책을 적용한 뒤 ‘정책
    새로고침’을 누르면 서한 MCP를 선택할 수 있습니다.
  </p>
  <p v-else-if="!browsing" class="sub">
    {{
      enterprise
        ? "관리자가 승인한 서버와 기본 도구를 사용합니다."
        : "서버를 등록하고 필요한 도구를 직접 실행합니다."
    }}
  </p>
  <div v-show="!browsing" class="mcp-layout">
    <div class="server-list">
      <button
        v-for="(e, i) in entries"
        :key="i"
        :class="{ active: i === index }"
        :aria-current="i === index ? 'true' : undefined"
        :disabled="busy"
        @click="select(i)"
      >
        <component
          :is="e.server.type === 'http' ? ServerCog : Terminal"
          :size="18"
        /><span>{{ e.name }}</span
        ><ChevronRight class="push" :size="15" />
      </button>
      <p v-if="enterprise" class="policy">
        <ShieldCheck :size="18" />승인된 외부 서버 {{ approved.length }}개
      </p>
      <p v-if="policyMessage(policyStatus)" role="status">
        {{ policyMessage(policyStatus) }}
      </p>
    </div>
    <section class="panel">
      <div class="row">
        <h3>{{ entry.name }}</h3>
        <button
          class="icon push"
          v-if="!enterprise && own.includes(entry)"
          aria-label="연결 삭제"
          :disabled="busy || !!uncertain"
          aria-haspopup="dialog"
          @click="remove"
        >
          <Trash2 :size="18" />
        </button>
      </div>
      <p class="endpoint">{{ destination(entry.server) }}</p>
      <template v-if="entry.seohanOAuth">
        <p>
          {{
            gatewayConnected
              ? "등록한 계정으로 월별 지표를 조회할 수 있습니다. 조회 전 Windows에서 실행을 확인하세요."
              : "위의 서한 지표 MCP를 등록하고 브라우저 인증을 마치세요."
          }}
        </p>
        <p class="endpoint">인증 서버 · {{ entry.seohanOAuth.issuer }}</p>
        <button
          type="button"
          class="primary"
          ref="connectElement"
          data-testid="open-seohan-chat"
          :disabled="busy || !!uncertain || !gatewayConnected"
          @click="emit('seohan')"
        >
          <Cable :size="17" />업무 대화에서 조회
        </button>
        <button
          type="button"
          class="secondary"
          data-testid="check-seohan-gateway"
          :disabled="busy || !!uncertain || gatewayChecking"
          @click="checkGateway"
        >
          <RefreshCw :size="16" />{{
            gatewayChecking ? "점검 중…" : "연결 점검"
          }}
        </button>
        <p
          role="status"
          data-testid="seohan-gateway-status"
          v-if="gatewayStatus"
        >
          {{ gatewayStatus }}
        </p>
      </template>
      <label v-else-if="entry.server.type === 'http'"
        >Bearer 토큰 (선택)<input
          type="password"
          autocomplete="off"
          :disabled="busy"
          placeholder="현재 화면에서만 사용"
          v-model="token"
      /></label>
      <button
        v-if="!entry.seohanOAuth"
        ref="connectElement"
        :class="tools ? 'secondary' : 'primary'"
        :disabled="busy"
        @click="run(false)"
      >
        <Cable :size="17" />{{
          busy
            ? "응답 대기 중…"
            : tools
              ? "도구 다시 조회"
              : "연결하고 도구 조회"
        }}
      </button>
      <button v-if="busy" class="secondary" @click="stop">
        응답 대기 취소
      </button>
      <p v-if="busy || cancellation" role="status">
        {{
          cancellation ||
          "요청 처리 중입니다. 외부 연결은 Windows 승인 창에서 2분 안에 확인하세요."
        }}
      </p>
      <div v-if="tools" class="tools stack">
        <p role="status">조회한 도구 {{ tools.length }}개</p>
        <button
          v-for="tool in tools"
          :key="tool.name"
          :disabled="busy"
          :class="['tool', { active: chosen === tool }]"
          :aria-pressed="chosen === tool"
          @click="choose(tool)"
        >
          {{ toolTitle(tool) }}
        </button>
        <template v-if="chosen">
          <p>{{ chosen.description }}</p>
          <details>
            <summary>입력 형식 보기</summary>
            <pre>{{ JSON.stringify(chosen.inputSchema, null, 2) }}</pre>
          </details>
          <div
            v-if="fields && !advanced"
            ref="inputsElement"
            class="mcp-fields"
          >
            <label v-for="field in fields" :key="field.key">
              {{ field.label }}{{ field.required ? " (필수)" : " (선택)" }}
              <select
                v-if="field.enum || field.type === 'boolean'"
                v-model="values[field.key]"
                :disabled="busy"
                :aria-required="field.required"
              >
                <option value="">선택하세요</option>
                <template v-if="field.enum"
                  ><option
                    v-for="(option, n) in field.enum"
                    :key="n"
                    :value="String(option)"
                  >
                    {{ option }}
                  </option></template
                >
                <template v-else
                  ><option value="true">예</option>
                  <option value="false">아니오</option></template
                >
              </select>
              <input
                v-else
                v-model="values[field.key]"
                :type="
                  ['number', 'integer'].includes(field.type) ? 'number' : 'text'
                "
                :step="field.type === 'integer' ? 1 : 'any'"
                :min="field.minimum"
                :max="field.maximum"
                :disabled="busy"
                :aria-required="field.required"
                autocomplete="off"
                @input="output = undefined"
              />
              <small v-if="field.description">{{ field.description }}</small>
            </label>
          </div>
          <button
            v-if="fields"
            class="secondary"
            :disabled="busy"
            :aria-expanded="advanced"
            @click="toggleAdvanced"
          >
            {{ advanced ? "간편 입력으로 전환" : "고급 JSON 입력" }}
          </button>
          <label v-if="advanced || !fields"
            >입력값 (JSON)<textarea
              ref="jsonElement"
              v-model="input"
              rows="5"
              :disabled="busy"
              @input="output = undefined"
            ></textarea>
          </label>
          <p class="mcp-transfer">
            {{ entry.name }} · {{ destination(entry.server) }}<br />{{
              entry.server.type === "builtin"
                ? "입력값은 이 PC에서만 계산됩니다."
                : "선택한 도구 이름과 입력값을 이 서버에 전달합니다. 아래 실행 후 Windows 승인 창에서 내용을 확인하세요."
            }}
          </p>
          <button
            class="primary"
            :disabled="busy || !!uncertain"
            :aria-describedby="uncertain ? 'mcp-lock' : undefined"
            @click="run(true)"
          >
            도구 실행
          </button>
          <section
            v-if="output"
            ref="resultElement"
            class="mcp-result"
            aria-label="도구 실행 결과"
            tabindex="-1"
          >
            <p :role="output.isError ? 'alert' : 'status'">
              {{
                output.isError
                  ? "도구가 오류를 반환했습니다. 아래 내용을 확인하고 입력값을 수정하세요."
                  : "도구 응답을 받았습니다."
              }}
            </p>
            <template v-for="(content, n) in output.content || []" :key="n">
              <pre v-if="typeof content.text === 'string'">{{
                content.text
              }}</pre>
              <details
                v-if="
                  content.type !== 'text' ||
                  Object.keys(content).some(
                    (k) => !['type', 'text'].includes(k),
                  )
                "
              >
                <summary>
                  첨부 또는 추가 콘텐츠 {{ n + 1 }} ·
                  {{ content.type || "유형 미상" }} (자동 열기 안 함)
                </summary>
                <pre>{{ JSON.stringify(content, null, 2) }}</pre>
              </details>
            </template>
            <details v-if="output.structuredContent !== undefined" open>
              <summary>상세 데이터</summary>
              <pre>{{ JSON.stringify(output.structuredContent, null, 2) }}</pre>
            </details>
            <details>
              <summary>전체 응답 보기</summary>
              <pre>{{ JSON.stringify(output, null, 2) }}</pre>
            </details>
          </section>
        </template>
      </div>
      <div
        v-if="uncertain"
        id="mcp-lock"
        ref="lockElement"
        class="mcp-error mcp-lock"
        role="alert"
        tabindex="-1"
      >
        <h3>실행 여부 확인 필요</h3>
        <p>{{ uncertain.server }} · {{ uncertain.tool }}</p>
        <p>{{ uncertain.text }}</p>
        <p>
          중복 실행을 막기 위해 도구 실행을 잠갔습니다. 서버 기록을 확인한 뒤
          아래 버튼을 누르세요. 다른 도구나 서버를 선택해도 잠금은 유지됩니다.
        </p>
        <button class="secondary" :disabled="busy" @click="acknowledge">
          서버 기록 확인 완료
        </button>
      </div>
      <div
        v-if="error"
        ref="errorElement"
        class="mcp-error"
        role="alert"
        tabindex="-1"
      >
        <p>{{ error }}</p>
        <button class="secondary" :disabled="busy" @click="dismiss">
          {{ errorKind === "input" ? "입력 내용 다시 확인" : "확인" }}
        </button>
      </div>
    </section>
  </div>
  <ServerEditor
    v-if="editor && !enterprise"
    :names="entries.map((e) => e.name)"
    :initial="editor"
    @save="save"
    @dismiss="editor = undefined"
  />
  <PluginDialog
    v-if="manual"
    :view="manual"
    @primary="confirmManual"
    @dismiss="closeManual"
  />
</template>
<style scoped>
/* Root nodes are centred by the settings pane: set block margins only. */
.connection-header {
  margin-bottom: 14px;
  flex-wrap: wrap;
  gap: 10px;
}
.connection-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  max-width: 100%;
  padding: 3px;
  background: var(--subtle, #f5f5f6);
  border-radius: 10px;
}
.connection-tabs button {
  min-height: 34px;
  padding: 0 12px;
  gap: 6px;
  border-radius: 8px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 560;
  white-space: nowrap;
}
.connection-tabs button:hover {
  color: #18191d;
}
.connection-tabs button[aria-pressed="true"] {
  background: #fff;
  color: #18191d;
  box-shadow:
    0 0 0 1px #e3e4e7,
    0 1px 2px #11111114;
}
.connection-tabs button:focus-visible {
  outline-offset: 1px;
}
.connection-tabs span {
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
}
.connection-tabs button[aria-pressed="true"] span {
  color: var(--blue);
  font-weight: 600;
}
.connection-header > .push {
  min-height: 36px;
  border-radius: 9px;
}
.sub {
  font-size: 13px;
  margin-block: 0 16px;
}
.mcp-layout {
  grid-template-columns: minmax(190px, 240px) minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}
.server-list {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.server-list button {
  min-height: 40px;
  padding: 8px 10px;
  gap: 10px;
  border-radius: 9px;
  color: #3b3d43;
  font-size: 14px;
  font-weight: 500;
}
.server-list button svg:first-child {
  color: var(--muted);
}
.server-list button .push {
  color: #a5a8ae;
}
.server-list button:hover {
  background: var(--subtle, #f5f5f6);
  color: #18191d;
}
.server-list button.active {
  background: #eeeff1;
  color: #18191d;
  font-weight: 600;
}
.server-list button.active svg:first-child {
  color: var(--blue);
}
.server-list button:focus-visible {
  outline-offset: -2px;
}
.server-list p {
  font-size: 12px;
  line-height: 1.6;
  padding: 12px 10px 0;
}
.server-list .policy {
  padding: 14px 10px 0;
}
.panel {
  border-radius: 12px;
}
.panel h3 {
  font-size: 16px;
  font-weight: 640;
  letter-spacing: -0.3px;
  overflow-wrap: anywhere;
}
.panel .row:first-child {
  min-height: 30px;
}
.panel input,
.panel select,
.panel textarea {
  border-color: #d9dbe0;
  border-radius: 9px;
}
.endpoint {
  font-size: 13px;
  margin: 2px 0 18px;
}
.panel > button + button {
  margin-top: 8px;
}
.panel > p[role="status"] {
  font-size: 13px;
  margin-top: 10px;
}
.tools {
  margin-top: 22px;
  padding-top: 20px;
}
.tools > p {
  font-size: 13px;
}
.tool {
  min-height: 40px;
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: 9px;
  color: #2c2e33;
}
.tool:hover {
  background: var(--subtle, #f5f5f6);
  color: #18191d;
}
.tool.active {
  background: var(--pale);
  border-color: #b9cdf0;
  color: var(--blue);
}
.mcp-fields {
  display: grid;
  gap: 16px;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
}
.mcp-fields small {
  display: block;
  font-weight: normal;
}
.mcp-result,
.mcp-error,
.mcp-transfer {
  min-width: 0;
  overflow-wrap: anywhere;
}
.mcp-transfer {
  margin: 0;
  padding: 10px 12px;
  background: var(--subtle, #f5f5f6);
  border-radius: 9px;
  font-size: 12.5px;
  line-height: 1.7;
}
.mcp-result {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fafafb;
}
.mcp-result > p {
  font-size: 13px;
  margin-bottom: 8px;
}
.mcp-result pre,
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 420px;
  overflow: auto;
}
.mcp-result pre {
  background: #fff;
  border: 1px solid var(--line);
}
.mcp-result details {
  margin-top: 12px;
}
.mcp-error {
  display: grid;
  justify-items: start;
  gap: 8px;
  margin-top: 16px;
  padding: 14px 16px;
  border: 1px solid #efd3ce;
  border-radius: 10px;
  background: #fdf6f5;
}
.mcp-error h3,
.mcp-error p {
  margin: 0;
  color: #7c2d26;
  font-size: 13px;
}
.mcp-error h3 {
  font-size: 14px;
}
.mcp-lock {
  border-color: #ecd9b0;
  background: #fffaf0;
}
.mcp-lock h3,
.mcp-lock p {
  color: #6b450c;
}
.mcp-result:focus,
.mcp-error:focus {
  outline: 2px solid #5790e7;
  outline-offset: 2px;
}
@container settings (max-width: 700px) {
  .mcp-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .server-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .server-list button {
    width: auto;
    max-width: 100%;
    min-height: 36px;
    padding: 6px 12px;
    border: 1px solid var(--line);
    border-radius: 18px;
    font-size: 13px;
  }
  .server-list button.active {
    border-color: #d5d7dc;
  }
  .server-list button .push {
    display: none;
  }
  .server-list p,
  .server-list .policy {
    flex-basis: 100%;
    padding: 4px 2px 0;
  }
}
@container settings (max-width: 460px) {
  .connection-tabs button {
    padding: 0 9px;
    gap: 5px;
  }
  .connection-header > .push {
    margin-left: 0;
  }
}
</style>

<script setup lang="ts">
// 설정 › MCP 및 플러그인: what is in use above what can still be connected,
// in the rows of 설정 › AI 공급자 계정. Each row is two lines, its state and
// what it is about, with at most one button; disconnecting waits in the
// row's menu and asks once more in the row itself. A company connects with
// the FACTOR account or with a work token typed into its own row: the token
// is read from the field when sent and wiped at once, never kept here, and
// a field opened for one company never sends to another. One company at a
// time.
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import {
  Building2,
  Calculator,
  ChartNoAxesColumn,
  FileText,
  ListTodo,
  RefreshCw,
} from "@lucide/vue";
import RowMenu, { type RowAction } from "./RowMenu.vue";
import type { FactorAccount } from "./factor-auth";
import type { ClaudeData } from "./company-chat";
import ReportAuthorization from "./ReportAuthorization.vue";
import "./account-design.css";

export type McpCompany = {
  id: string;
  name: string;
  url: string;
  factorLogin?: boolean;
  clientId?: string;
  expiresAt?: number;
  sharesReads?: boolean;
  readScope?: readonly string[];
};
type Link = { connected: boolean; busy?: boolean; error?: string };
const props = defineProps<{
  account: FactorAccount;
  claudeEnabled?: boolean;
  claudeData?: ClaudeData | null;
  readsOn?: boolean;
  companies: McpCompany[];
  connected?: McpCompany;
  lastRead?: "none" | "received" | "failed";
  companyBusy: boolean;
  companyError: string;
  /** 서한 지표 MCP, when the policy offers it. */
  gateway?: Link;
  /** 서한 리포트, on the Seohan track. */
  report?: Link;
  /** The cloud page: the built-in tools and the approval policy. */
  common?: { shared: boolean; noKey: boolean; status?: string };
  reloading: boolean;
  /** Something else is in flight: no row may start anything. */
  locked: boolean;
}>();
const emit = defineEmits<{
  disableReads: [];
  register: [id: string, token?: string];
  cancel: [];
  disconnect: [];
  chat: [];
  gateway: [action: "register" | "disconnect" | "cancel" | "chat"];
  report: [action: "register" | "disconnect"];
  reload: [];
  example: [id: "task" | "rate"];
}>();

const copy = {
  lead: "관리자가 승인한 MCP만 연결할 수 있습니다. 같은 연결에서는 읽기 전용 조회 권한이 유지됩니다.",
  applied: "사용 중인 MCP",
  appliedTools: "사용 중인 MCP · 도구",
  available: "연결할 수 있는 MCP",
  appliedEmpty: "연결된 MCP 없음",
  availableEmpty: "더 연결할 MCP 없음 · 승인이 바뀌면 정책 새로고침",
  reload: "정책 새로고침",
  reloadTitle: "관리자가 승인한 MCP 목록 다시 읽기",
  connected: "연결됨",
  checking: "연결 확인 중",
  leaving: "해제 중",
  builtIn: "기본 제공",
  chat: "대화에서 조회",
  chatTitle: (name: string) =>
    "업무 대화로 이동 · 입력창에서 " + name + " 선택",
  connect: "연결",
  account: "FACTOR 계정으로 연결",
  register: "연결 확인",
  cancel: "취소",
  disconnect: "연결 해제",
  one: "한 번에 한 회사 · 연결 중인 회사를 해제한 뒤 연결",
  more: (name: string) => name + " 더보기",
  company: {
    token: "업무용 접근 토큰",
    tokenHelp: "로그아웃하거나 연결을 해제하면 삭제",
    tokenMissing: "토큰 입력 필요",
    byToken: (url: string) => "업무용 접근 토큰으로 연결 · " + url,
    byAccount: "FACTOR 계정의 조회 권한으로 연결 · 별도 비밀번호 없음",
    checkingAccount: "FACTOR 로그인과 회사 조회 권한 확인 중",
    checkingToken: "토큰과 데이터 조회 권한 확인 중",
    read: {
      none: "첫 조회 전",
      received: "최근 응답 수신",
      failed: "최근 조회 실패",
    },
    ask: (c: McpCompany) =>
      c.name +
      " 연결 해제 · 이 창의 회사 대화 · 초안" +
      (c.factorLogin ? "" : " · 토큰") +
      "도 삭제",
  },
  gateway: {
    name: "서한 지표 MCP",
    about: "읽기 범위 확인 후 브라우저에서 계정 인증",
    waiting: "인증 대기",
    waitingAbout: "조회 허용 후 브라우저에서 인증을 마치면 연결",
    connectedAbout: "연결 중 승인된 월별 지표를 추가 확인 없이 조회",
    connect: "브라우저에서 연결",
    chatTitle: "업무 대화로 이동 · 서한 지표 조회",
    ask: "서한 지표 MCP 연결 해제 · 다시 쓰려면 브라우저 인증 필요",
  },
  report: {
    name: "서한 리포트",
    about: "사번으로 인증 · 기존 보고서와 리포트 대화 사용",
    connectedAbout: "기존 보고서와 리포트 대화 사용",
    connect: "리포트 연결",
  },
  policy: "기업 데이터 MCP",
  example: "대화에 넣기",
  exampleTitle: (example: string) => "입력창에 예시 넣기 · “" + example + "”",
};
const tools = [
  {
    id: "task",
    icon: ListTodo,
    name: "오늘 할 일",
    example: "내일 오전 9시에 보고서 확인 추가해 줘",
  },
  {
    id: "rate",
    icon: Calculator,
    name: "생산 달성률 계산기",
    example: "목표 1,000개 실적 783개 달성률과 잔여 수량 계산해 줘",
  },
] as const;
function toolAbout(tool: (typeof tools)[number]["id"]) {
  if (tool === "rate")
    return "목표 대비 달성률 · 잔여 수량 · 입력값 승인 후 이 PC에서 계산";
  return props.common?.shared
    ? "할 일 추가 · 조회 · 리포트 웹과 동기화"
    : "할 일 추가 · 조회 · 이 PC에서 처리";
}

const id = useId();
const root = ref<HTMLElement>();
// Another connection in flight holds every row but its own.
const gatewayBusy = computed(() => !!props.gateway?.busy);
const companyLocked = computed(
  () => props.locked || gatewayBusy.value || props.companyBusy,
);
const gatewayLocked = computed(
  () => props.locked || props.companyBusy || gatewayBusy.value,
);
const reportLocked = computed(
  () => props.locked || props.companyBusy || gatewayBusy.value,
);
const free = computed(() =>
  props.companies.filter((c) => c.id !== props.connected?.id),
);
// The cloud page's approval: shown while no company or gateway is offered.
const policy = computed(() => {
  const common = props.common;
  if (!common || props.companies.length || props.connected || props.gateway)
    return null;
  if (props.reloading)
    return {
      tone: "pending",
      state: "확인 중",
      about: "승인된 기업 MCP 확인 중",
    };
  switch (common.status) {
    case "accountUnavailable":
      return {
        tone: "error",
        state: "확인 실패",
        about: "계정의 승인 설정을 불러오지 못함 · 잠시 후 정책 새로고침",
      };
    case "accountExpired":
      return {
        tone: "error",
        state: "로그인 확인 필요",
        about: "FACTOR 로그인 상태 확인 필요 · 다시 로그인한 뒤 정책 새로고침",
      };
    case "accountInvalid":
      return {
        tone: "error",
        state: "검증 실패",
        about: "기업 MCP 승인 서명 검증 실패 · 관리자 확인 필요",
      };
    case "expired":
      return {
        tone: "error",
        state: "승인 만료",
        about: "기업 MCP 승인 기간 종료 · 관리자에게 다시 승인 요청",
      };
  }
  return {
    tone: "idle",
    state: "승인 없음",
    about: common.noKey
      ? "기업 연결용 설치본 필요 · 관리자에게 요청"
      : "승인된 기업 MCP 없음 · 승인 후 정책 새로고침",
  };
});
const appliedCount = computed(
  () =>
    (props.connected ? 1 : 0) +
    (props.gateway?.connected ? 1 : 0) +
    (props.report?.connected ? 1 : 0) +
    (props.common ? tools.length : 0),
);
const availableCount = computed(
  () =>
    free.value.length +
    (props.gateway && !props.gateway.connected ? 1 : 0) +
    (props.report && !props.report.connected ? 1 : 0) +
    (policy.value ? 1 : 0),
);

// The company last acted on carries the company's error line.
const chosen = ref("");
const server = computed(() =>
  props.companies.find((c) => c.id === chosen.value),
);
const review = ref("");
const expired = ref(false);
// Old dialog events cannot authorize a different account, scope or endpoint.
const identity = computed(() => {
  const s = server.value;
  if (
    !s?.factorLogin ||
    !props.account.email ||
    !s.expiresAt ||
    props.connected ||
    companyLocked.value ||
    props.reloading
  )
    return "";
  return JSON.stringify([
    props.account.generation,
    props.account.email,
    props.account.provider,
    s.id,
    s.name,
    s.url,
    s.clientId,
    s.expiresAt,
    !!s.sharesReads,
    s.readScope,
  ]);
});
watch(
  identity,
  () => {
    review.value = "";
    expired.value = false;
  },
  { flush: "sync" },
);
async function stopReview() {
  const at = chosen.value;
  review.value = "";
  await nextTick();
  find(rowOf(at) + ' [data-testid="company-register"]')?.focus();
}
function authorize() {
  const s = server.value;
  if (!s?.factorLogin || !review.value || review.value !== identity.value)
    return;
  if (!s.expiresAt || s.expiresAt * 1000 <= Date.now()) {
    expired.value = true;
    void stopReview();
    return;
  }
  review.value = "";
  emit("register", s.id);
}
const availableReads = computed(() => {
  const c = props.connected;
  const data = props.claudeData;
  return props.claudeEnabled &&
    c?.sharesReads &&
    data?.name === c.name &&
    data.tools.length
    ? data
    : null;
});
const readStatus = computed(() => {
  if (!props.connected?.sharesReads)
    return "직접 조회만 가능 · Claude에 공유할 도구 미승인";
  const data = availableReads.value;
  if (!data) return "Claude에 연결할 읽기 도구가 없습니다";
  const status = !props.readsOn
    ? "조회 꺼짐"
    : data.allowed
      ? "연결 중 허용됨"
      : "첫 조회 때 한 번 허용";
  return "Claude · 읽기 도구 " + data.tools.length + "개 · " + status;
});
const errorAt = computed(() => {
  if (!props.companyError) return "";
  const rows = [props.connected, ...free.value].filter(
    (c): c is McpCompany => !!c,
  );
  return (
    rows.find((c) => c.id === chosen.value)?.id ??
    props.connected?.id ??
    rows[0]?.id ??
    ""
  );
});
const working = (c: McpCompany) => props.companyBusy && chosen.value === c.id;

// The token field: open under one company's row at a time, uncontrolled,
// and read only from the row of the company it is sent to.
const sheet = ref("");
const missing = ref(false);
function field(company: string) {
  return find(
    rowOf(company) + ' [data-testid="company-token"]',
  ) as HTMLInputElement | null;
}
function wipe() {
  root.value
    ?.querySelectorAll<HTMLInputElement>('[data-testid="company-token"]')
    .forEach((input) => (input.value = ""));
  missing.value = false;
}
async function openSheet(c: McpCompany) {
  if (companyLocked.value || props.connected) return;
  wipe();
  chosen.value = c.id;
  sheet.value = c.id;
  await nextTick();
  field(c.id)?.focus();
}
async function closeSheet() {
  const at = sheet.value;
  wipe();
  sheet.value = "";
  await nextTick();
  find(rowOf(at) + ' [data-testid="company-connect"]')?.focus();
}
function submit(c: McpCompany) {
  if (companyLocked.value || props.connected) return;
  chosen.value = c.id;
  if (c.factorLogin) {
    wipe();
    sheet.value = "";
    if (identity.value && !review.value) review.value = identity.value;
    return;
  }
  const input = field(c.id);
  if (!input || sheet.value !== c.id) return;
  const value = input.value.trim();
  input.value = "";
  missing.value = !value;
  if (!value) return input.focus();
  emit("register", c.id, value);
}
// A field opened for one company closes when that company changes or
// leaves the list: what was typed for it may never reach another.
watch(
  () => props.companies.map((c) => c.id + (c.factorLogin ? "+" : "")),
  () => {
    if (
      sheet.value &&
      !props.companies.some((c) => c.id === sheet.value && !c.factorLogin)
    ) {
      wipe();
      sheet.value = "";
    }
  },
  { flush: "sync" },
);

// Disconnecting asks once more in the row, its safe answer first. After
// the answer the question stays put for a moment, so a second press cannot
// land on whatever would slide into its place.
const asking = ref<"" | "company" | "gateway">("");
const sent = ref(false);
let settle: ReturnType<typeof setTimeout> | undefined;
async function ask(kind: "company" | "gateway") {
  if (kind === "company" ? companyLocked.value : gatewayLocked.value) return;
  if (kind === "company") chosen.value = props.connected?.id ?? "";
  asking.value = kind;
  sent.value = false;
  await nextTick();
  find('[data-testid="' + kind + '-keep"]')?.focus();
}
async function closeAsk() {
  clearTimeout(settle);
  const kind = asking.value;
  const inside = !!root.value
    ?.querySelector(".confirm")
    ?.contains(document.activeElement);
  asking.value = "";
  sent.value = false;
  await nextTick();
  if (inside && kind) find('[data-testid="' + kind + '-menu"]')?.focus();
}
function answer(kind: "company" | "gateway") {
  if (asking.value !== kind || sent.value) return;
  sent.value = true;
  if (kind === "company") emit("disconnect");
  else emit("gateway", "disconnect");
  settle = setTimeout(() => {
    if (!(kind === "company" ? props.companyBusy : gatewayBusy.value))
      void closeAsk();
  }, 700);
}
watch(
  () => [props.companyBusy, !!props.connected] as const,
  ([busy, on], [wasBusy, was]) => {
    if (busy === wasBusy && on === was) return;
    if (asking.value === "company" && (on !== was || busy !== sent.value))
      void closeAsk();
  },
);
watch(
  () => [gatewayBusy.value, !!props.gateway?.connected] as const,
  ([busy, on], [wasBusy, was]) => {
    if (busy === wasBusy && on === was) return;
    if (asking.value === "gateway" && (on !== was || busy !== sent.value))
      void closeAsk();
  },
);
onBeforeUnmount(() => clearTimeout(settle));
function companyActions(): RowAction[] {
  return [
    ...(availableReads.value && props.readsOn
      ? [
          {
            id: "disable-reads",
            label: "Claude 회사 데이터 조회 끄기",
            testid: "company-disable-reads",
            disabled: companyLocked.value,
          },
        ]
      : []),
    {
      id: "disconnect",
      label: copy.disconnect,
      testid: "company-disconnect",
      danger: true,
      disabled: companyLocked.value,
    },
  ];
}
const gatewayActions = computed<RowAction[]>(() => [
  {
    id: "disconnect",
    label: copy.disconnect,
    testid: "disconnect-gateway",
    danger: true,
    disabled: gatewayLocked.value,
  },
]);
const reportActions = computed<RowAction[]>(() => [
  {
    id: "disconnect",
    label: copy.disconnect,
    testid: "disconnect-report",
    danger: true,
    disabled: reportLocked.value,
  },
]);

// A row that moves between the lists, or whose one button changes, takes
// the focus along when it was on the row and would otherwise fall to the
// page.
function find(selector: string) {
  return root.value?.querySelector<HTMLElement>(selector) ?? null;
}
function rowOf(company: string) {
  return '[data-company-id="' + CSS.escape(company) + '"]';
}
function land(selector: string) {
  if (!root.value?.contains(document.activeElement)) return;
  void nextTick(() => {
    // A button that turned disabled holds the focus no longer.
    const active = document.activeElement as HTMLButtonElement | null;
    if (
      active &&
      active !== document.body &&
      active.isConnected &&
      !active.disabled
    )
      return;
    find(selector)?.focus();
  });
}
watch(
  () => props.connected?.id,
  (now, before) => {
    wipe();
    sheet.value = "";
    if (now) land(rowOf(now) + ' [data-testid="company-chat"]');
    else if (before)
      land(
        rowOf(before) +
          ' [data-testid="company-connect"], ' +
          rowOf(before) +
          ' [data-testid="company-register"]',
      );
  },
);
// A company still to be connected: its cancel while it is checked, then
// its token field for another try, or its one button.
watch(
  () => props.companyBusy,
  (busy) => {
    const at = chosen.value;
    if (!at || props.connected) return;
    const row = rowOf(at);
    land(
      busy
        ? row + ' [data-testid="company-cancel"]'
        : row +
            ' [data-testid="company-token"], ' +
            row +
            ' [data-testid="company-register"]',
    );
  },
);
watch(
  () => [gatewayBusy.value, !!props.gateway?.connected] as const,
  ([busy, on], [wasBusy, was]) => {
    if (busy === wasBusy && on === was) return;
    land(
      on
        ? '[data-testid="gateway-chat"]'
        : busy
          ? '[data-testid="cancel-gateway"]'
          : '[data-testid="register-gateway"]',
    );
  },
);
</script>
<template>
  <div
    ref="root"
    class="mcp"
    data-testid="mcp-connections"
    :aria-busy="companyBusy || gatewayBusy || reloading"
  >
    <p v-if="common" class="lead">{{ copy.lead }}</p>

    <section
      class="part"
      :aria-labelledby="id + '-applied'"
      data-testid="mcp-applied"
    >
      <header class="part-head">
        <h3 :id="id + '-applied'">
          {{ common ? copy.appliedTools : copy.applied }}
        </h3>
      </header>
      <ul class="card">
        <li
          v-if="connected"
          class="row"
          data-testid="company-row"
          data-connected="true"
          :data-company="connected.name"
          :data-company-id="connected.id"
        >
          <span class="mark" aria-hidden="true"><Building2 :size="18" /></span>
          <div class="about">
            <h4>{{ connected.name }}</h4>
            <p class="meta">
              <span
                class="account-status"
                :data-state="sent && companyBusy ? 'pending' : 'connected'"
                data-testid="company-connected"
                >{{ sent && companyBusy ? copy.leaving : copy.connected }}</span
              >
              <span class="summary"
                ><template v-if="lastRead"
                  ><span
                    class="last-read"
                    :class="{ failed: lastRead === 'failed' }"
                    data-testid="company-last-read"
                    >{{ copy.company.read[lastRead] }}</span
                  >
                  · </template
                >{{ connected.url }}</span
              >
            </p>
            <p v-if="connected.factorLogin" class="meta">
              <span class="summary" data-testid="company-account">{{
                account.email
              }}</span>
            </p>
            <p
              v-if="claudeEnabled"
              class="meta"
              data-testid="company-claude-state"
            >
              <span class="summary">{{ readStatus }}</span>
            </p>
          </div>
          <div class="actions">
            <button
              type="button"
              class="account-tonal"
              data-testid="company-chat"
              :title="copy.chatTitle(connected.name)"
              :disabled="companyLocked"
              @click="emit('chat')"
            >
              {{ copy.chat }}
            </button>
            <RowMenu
              :actions="companyActions()"
              :label="copy.more(connected.name)"
              testid="company-menu"
              :disabled="companyLocked"
              @pick="
                $event === 'disable-reads'
                  ? emit('disableReads')
                  : ask('company')
              "
            />
          </div>
          <div
            v-if="asking === 'company'"
            class="below confirm"
            role="group"
            :aria-label="copy.company.ask(connected)"
            data-testid="company-confirm"
            @keydown.esc.stop.prevent="!sent && closeAsk()"
          >
            <p>{{ copy.company.ask(connected) }}</p>
            <button
              type="button"
              class="account-tonal"
              data-testid="company-keep"
              :disabled="sent"
              @click="closeAsk"
            >
              {{ copy.cancel }}
            </button>
            <button
              type="button"
              class="remove"
              data-testid="company-confirm-disconnect"
              :aria-disabled="sent"
              @click="answer('company')"
            >
              {{ copy.disconnect }}
            </button>
          </div>
          <p
            v-if="errorAt === connected.id"
            class="below row-error"
            role="alert"
          >
            {{ companyError }}
          </p>
        </li>

        <li
          v-if="report?.connected"
          class="row"
          data-testid="connector-report"
          data-connected="true"
        >
          <span class="mark" aria-hidden="true"><FileText :size="18" /></span>
          <div class="about">
            <h4>{{ copy.report.name }}</h4>
            <p class="meta">
              <span
                class="account-status"
                data-state="connected"
                data-testid="connected-report"
                >{{ copy.connected }}</span
              >
              <span class="summary">{{ copy.report.connectedAbout }}</span>
            </p>
          </div>
          <div class="actions">
            <RowMenu
              :actions="reportActions"
              :label="copy.more(copy.report.name)"
              testid="report-menu"
              :disabled="reportLocked"
              @pick="!reportLocked && emit('report', 'disconnect')"
            />
          </div>
        </li>

        <li
          v-if="gateway?.connected"
          class="row"
          data-testid="connector-gateway"
          data-connected="true"
        >
          <span class="mark" aria-hidden="true"
            ><ChartNoAxesColumn :size="18"
          /></span>
          <div class="about">
            <h4>{{ copy.gateway.name }}</h4>
            <p class="meta">
              <span
                class="account-status"
                :data-state="gateway.busy ? 'pending' : 'connected'"
                data-testid="connected-gateway"
                >{{ gateway.busy ? copy.leaving : copy.connected }}</span
              >
              <span class="summary">{{ copy.gateway.connectedAbout }}</span>
            </p>
          </div>
          <div class="actions">
            <button
              type="button"
              class="account-tonal"
              data-testid="gateway-chat"
              :title="copy.gateway.chatTitle"
              :disabled="gatewayLocked"
              @click="emit('gateway', 'chat')"
            >
              {{ copy.chat }}
            </button>
            <RowMenu
              :actions="gatewayActions"
              :label="copy.more(copy.gateway.name)"
              testid="gateway-menu"
              :disabled="gatewayLocked"
              @pick="ask('gateway')"
            />
          </div>
          <div
            v-if="asking === 'gateway'"
            class="below confirm"
            role="group"
            :aria-label="copy.gateway.ask"
            @keydown.esc.stop.prevent="!sent && closeAsk()"
          >
            <p>{{ copy.gateway.ask }}</p>
            <button
              type="button"
              class="account-tonal"
              data-testid="gateway-keep"
              :disabled="sent"
              @click="closeAsk"
            >
              {{ copy.cancel }}
            </button>
            <button
              type="button"
              class="remove"
              data-testid="disconnect-gateway-confirm"
              :aria-disabled="sent"
              @click="answer('gateway')"
            >
              {{ copy.disconnect }}
            </button>
          </div>
          <p v-if="gateway.error" class="below row-error" role="alert">
            {{ gateway.error }}
          </p>
        </li>

        <template v-if="common">
          <li
            v-for="tool in tools"
            :key="tool.id"
            class="row"
            :data-testid="'tool-row-' + tool.id"
          >
            <span class="mark" aria-hidden="true"
              ><component :is="tool.icon" :size="18"
            /></span>
            <div class="about">
              <h4>{{ tool.name }}</h4>
              <p class="meta">
                <span class="account-status" data-state="connected">{{
                  copy.builtIn
                }}</span>
                <span class="summary">{{ toolAbout(tool.id) }}</span>
              </p>
            </div>
            <div class="actions">
              <button
                type="button"
                class="account-tonal"
                :data-testid="'example-' + tool.id"
                :aria-label="tool.name + ' 예시 ' + copy.example"
                :title="copy.exampleTitle(tool.example)"
                :disabled="locked || companyBusy || gatewayBusy"
                @click="emit('example', tool.id)"
              >
                {{ copy.example }}
              </button>
            </div>
          </li>
        </template>

        <li v-if="!appliedCount" class="empty" data-testid="mcp-applied-empty">
          {{ copy.appliedEmpty }}
        </li>
      </ul>
    </section>

    <section
      v-if="common || availableCount"
      class="part"
      :aria-labelledby="id + '-available'"
      data-testid="mcp-available"
    >
      <header class="part-head">
        <h3 :id="id + '-available'">{{ copy.available }}</h3>
        <button
          v-if="common && !common.noKey"
          type="button"
          class="refresh"
          data-testid="reload-policy"
          :title="copy.reloadTitle"
          :disabled="locked || companyBusy || gatewayBusy"
          @click="emit('reload')"
        >
          <RefreshCw
            :size="14"
            aria-hidden="true"
            :class="{ turning: reloading }"
          />{{ copy.reload }}
        </button>
      </header>
      <ul class="card">
        <li
          v-for="c in free"
          :key="c.id"
          class="row"
          data-testid="company-row"
          data-connected="false"
          :data-company="c.name"
          :data-company-id="c.id"
        >
          <span class="mark" aria-hidden="true"><Building2 :size="18" /></span>
          <div class="about">
            <h4>{{ c.name }}</h4>
            <p class="meta">
              <span
                v-if="working(c)"
                class="account-status"
                data-state="pending"
                >{{ copy.checking }}</span
              >
              <span
                v-if="working(c) && c.factorLogin"
                class="summary"
                role="status"
                data-testid="company-employee-guide"
                >{{ copy.company.checkingAccount }}</span
              >
              <span v-else-if="working(c)" class="summary" role="status">{{
                copy.company.checkingToken
              }}</span>
              <span v-else-if="connected" class="summary">{{ copy.one }}</span>
              <span v-else class="summary">{{
                c.factorLogin
                  ? copy.company.byAccount
                  : copy.company.byToken(c.url)
              }}</span>
            </p>
          </div>
          <div v-if="sheet !== c.id" class="actions">
            <button
              v-if="working(c)"
              type="button"
              class="account-tonal"
              data-testid="company-cancel"
              @click="emit('cancel')"
            >
              {{ copy.cancel }}
            </button>
            <button
              v-else-if="c.factorLogin"
              type="button"
              :class="connected ? 'account-tonal' : 'account-primary'"
              data-testid="company-register"
              :disabled="
                companyLocked || !!connected || !account.email || !c.expiresAt
              "
              @click="submit(c)"
            >
              {{ copy.account }}
            </button>
            <button
              v-else
              type="button"
              :class="connected ? 'account-tonal' : 'account-primary'"
              data-testid="company-connect"
              :disabled="companyLocked || !!connected"
              @click="openSheet(c)"
            >
              {{ copy.connect }}
            </button>
          </div>
          <form
            v-if="sheet === c.id"
            class="below sheet"
            data-testid="company-sheet"
            novalidate
            :aria-label="c.name + ' ' + copy.company.token"
            @submit.prevent="submit(c)"
            @keydown.esc.stop.prevent="!companyBusy && closeSheet()"
          >
            <label :for="id + '-token'">{{ copy.company.token }}</label>
            <div class="line">
              <input
                :id="id + '-token'"
                type="password"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                data-testid="company-token"
                :disabled="companyLocked"
                :aria-invalid="missing"
                :aria-describedby="id + '-token-help'"
                @input="missing = false"
              />
              <button
                v-if="companyBusy"
                type="button"
                class="account-tonal"
                data-testid="company-cancel"
                @click="emit('cancel')"
              >
                {{ copy.cancel }}
              </button>
              <button
                v-else
                type="button"
                class="account-tonal"
                data-testid="company-sheet-close"
                @click="closeSheet"
              >
                {{ copy.cancel }}
              </button>
              <button
                type="submit"
                class="account-primary"
                data-testid="company-register"
                :disabled="companyLocked"
              >
                <i v-if="companyBusy" class="spin" aria-hidden="true"></i
                >{{ companyBusy ? copy.checking : copy.register }}
              </button>
            </div>
            <p
              :id="id + '-token-help'"
              class="help"
              :class="{ error: missing }"
            >
              {{ missing ? copy.company.tokenMissing : copy.company.tokenHelp }}
            </p>
          </form>
          <p v-if="errorAt === c.id" class="below row-error" role="alert">
            {{ companyError }}
          </p>
          <p
            v-if="expired && c.id === chosen"
            class="below row-error"
            data-testid="company-expired"
            role="alert"
          >
            승인 기간이 끝났습니다. 정책을 새로고침하세요.
          </p>
        </li>

        <li
          v-if="report && !report.connected"
          class="row"
          data-testid="connector-report"
          data-connected="false"
        >
          <span class="mark" aria-hidden="true"><FileText :size="18" /></span>
          <div class="about">
            <h4>{{ copy.report.name }}</h4>
            <p class="meta">
              <span class="summary">{{ copy.report.about }}</span>
            </p>
          </div>
          <div class="actions">
            <button
              type="button"
              class="account-primary"
              data-testid="register-report"
              :disabled="reportLocked"
              @click="!reportLocked && emit('report', 'register')"
            >
              {{ copy.report.connect }}
            </button>
          </div>
        </li>

        <li
          v-if="gateway && !gateway.connected"
          class="row"
          data-testid="connector-gateway"
          data-connected="false"
        >
          <span class="mark" aria-hidden="true"
            ><ChartNoAxesColumn :size="18"
          /></span>
          <div class="about">
            <h4>{{ copy.gateway.name }}</h4>
            <p class="meta">
              <span
                v-if="gateway.busy"
                class="account-status"
                data-state="pending"
                >{{ copy.gateway.waiting }}</span
              >
              <span
                class="summary"
                :role="gateway.busy ? 'status' : undefined"
                >{{
                  gateway.busy ? copy.gateway.waitingAbout : copy.gateway.about
                }}</span
              >
            </p>
          </div>
          <div class="actions">
            <button
              v-if="gateway.busy"
              type="button"
              class="account-tonal"
              data-testid="cancel-gateway"
              @click="emit('gateway', 'cancel')"
            >
              {{ copy.cancel }}
            </button>
            <button
              v-else
              type="button"
              class="account-primary"
              data-testid="register-gateway"
              :disabled="gatewayLocked"
              @click="!gatewayLocked && emit('gateway', 'register')"
            >
              {{ copy.gateway.connect }}
            </button>
          </div>
          <p v-if="gateway.error" class="below row-error" role="alert">
            {{ gateway.error }}
          </p>
        </li>

        <li v-if="policy" class="row" data-testid="company-policy-help">
          <span class="mark" aria-hidden="true"><Building2 :size="18" /></span>
          <div class="about">
            <h4>{{ copy.policy }}</h4>
            <p class="meta">
              <span class="account-status" :data-state="policy.tone">{{
                policy.state
              }}</span>
              <span class="summary">{{ policy.about }}</span>
            </p>
          </div>
          <p v-if="companyError" class="below row-error" role="alert">
            {{ companyError }}
          </p>
        </li>

        <li
          v-if="!availableCount"
          class="empty"
          data-testid="mcp-available-empty"
        >
          {{ copy.availableEmpty }}
        </li>
      </ul>
    </section>
    <ReportAuthorization
      v-if="review && review === identity && server"
      :name="server.name"
      :url="server.url"
      :shares-reads="!!server.sharesReads"
      :account="account"
      @authorize="authorize"
      @cancel="stopReview"
    />
  </div>
</template>
<style scoped>
.mcp {
  --account-line: var(--line, #e8e9ec);
  --account-muted: var(--muted, #666a72);
  --account-blue: var(--blue, #2156bd);
  --account-subtle: var(--subtle, #f5f5f6);
  display: grid;
  gap: 26px;
  color: #25262a;
}
.lead {
  margin: 0;
  color: var(--account-muted);
  font-size: 13.5px;
  line-height: 1.6;
}
.part {
  display: grid;
  gap: 10px;
  min-width: 0;
}
/* A list's name above it, and what reads the whole list again. */
.part-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 30px;
  padding: 0 2px;
}
h3 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
  letter-spacing: -0.2px;
}
.refresh {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 8px;
  border: 0;
  border-radius: 8px;
  background: none;
  color: #3b3d43;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.refresh:hover:not(:disabled) {
  background: #f0f0f2;
  color: #1b1c20;
}
.refresh:disabled {
  color: #9a9ca3;
  cursor: default;
}
.refresh:focus-visible {
  outline: 3px solid #5790e7;
  outline-offset: 1px;
}
.turning {
  animation: turn 0.9s linear infinite;
}
@keyframes turn {
  to {
    transform: rotate(360deg);
  }
}
.card {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--account-line);
  border-radius: 12px;
  background: #fff;
  container: mcp-rows / inline-size;
}
.card > li + li {
  border-top: 1px solid var(--account-line);
}
/* One row: the mark, the name over its state and what it is about, the
   actions; a question, a field or an error opens under the name. */
.row {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px 14px;
  min-height: 68px;
  padding: 12px 16px 12px 20px;
}
.mark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 1px solid #ececef;
  border-radius: 9px;
  background: #fff;
  color: #43464d;
}
.about {
  min-width: 0;
}
h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
/* The state, then what it is about. */
.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 1px 10px;
  margin: 3px 0 0;
  color: var(--account-muted);
  font-size: 13px;
  line-height: 1.55;
}
.meta .account-status {
  align-self: center;
}
.summary {
  min-width: 0;
  overflow-wrap: anywhere;
}
.last-read.failed {
  color: #8f5a06;
}
.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.actions .account-primary,
.sheet .account-primary {
  gap: 6px;
  min-height: 32px;
  padding: 5px 12px;
  border-radius: 8px;
}
.below {
  grid-column: 2 / -1;
  margin: 0;
}
/* Disconnecting asks in the row itself, its safe answer first. */
.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 9px 10px 9px 12px;
  border-radius: 9px;
  background: #fdf4f2;
}
.confirm p {
  flex: 1 1 220px;
  margin: 0;
  color: #7c2d26;
  font-size: 13px;
  line-height: 1.55;
}
.remove {
  min-height: 32px;
  padding: 5px 12px;
  border: 0;
  border-radius: 8px;
  background: #b03a2e;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.remove:hover:not([aria-disabled="true"]) {
  background: #962f25;
}
.remove[aria-disabled="true"] {
  opacity: 0.5;
  cursor: default;
}
.remove:focus-visible {
  outline: 3px solid #5790e7;
  outline-offset: 2px;
}
/* The token is typed under its company's row, once. */
.sheet {
  display: grid;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid #ececef;
  border-radius: 10px;
  background: #fafafb;
}
.sheet label {
  color: #43464d;
  font-size: 12.5px;
  font-weight: 600;
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.line input {
  flex: 1 1 220px;
  min-width: 0;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid #d5d7dc;
  border-radius: 8px;
  background: #fff;
  color: #1b1c20;
  font: inherit;
  font-size: 13.5px;
}
.line input:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: -1px;
}
.line input:disabled {
  background: var(--account-subtle);
  color: #74777f;
}
.line input[aria-invalid="true"] {
  border-color: #c2473d;
}
/* The token is never shown, not even by the browser's eye. */
.line input::-ms-reveal,
.line input::-ms-clear {
  display: none;
}
.help {
  margin: 0;
  color: var(--account-muted);
  font-size: 12.5px;
  line-height: 1.55;
}
.help.error,
.row-error {
  color: #a3332d;
  font-size: 13px;
  line-height: 1.6;
}
.empty {
  padding: 16px 20px;
  color: var(--account-muted);
  font-size: 13px;
  line-height: 1.55;
}
.spin {
  flex: none;
  box-sizing: border-box;
  width: 13px;
  height: 13px;
  border: 1.5px solid rgb(255 255 255 / 45%);
  border-top-color: #fff;
  border-radius: 50%;
  animation: turn 1.1s linear infinite;
}
@container mcp-rows (max-width: 440px) {
  .row {
    grid-template-columns: 36px minmax(0, 1fr);
    padding-inline: 16px;
  }
  .actions {
    grid-column: 2;
    justify-content: flex-start;
  }
}
@media (prefers-reduced-motion: reduce) {
  .turning,
  .spin {
    animation: none;
  }
}
</style>

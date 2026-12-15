<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { ExternalLink } from "@lucide/vue";
import PluginDialog from "./PluginDialog.vue";
import type { PluginPrompt } from "./plugin-dialog";
import type { CatalogItem } from "./mcp-catalog.mjs";
import { message, readTitles, type PluginAccounts } from "./plugin-accounts";
import { fieldArguments, simpleFields } from "./mcp-input";
import type { Tool } from "./api";
import "./account-design.css";

const props = defineProps<{ item: CatalogItem; accounts: PluginAccounts }>();
// Rechecking permissions removes the row. Its parent owns that final dialog.
const emit = defineEmits<{ recheck: [prompt: PluginPrompt] }>();
const id = props.item.id;
const service = props.item.name;
const name = id === "figma" ? "Figma" : "Google";
const link = computed(() => props.accounts.account(id));
const connected = computed(() => link.value?.state === "connected");
const flow = ref(""),
  review = ref(""),
  proof = ref("");
const pending = ref(""),
  notice = ref(""),
  failure = ref("");
const tools = ref<Tool[]>(),
  chosen = ref("");
const tool = computed(() => tools.value?.find((t) => t.name === chosen.value));
const fields = computed(() => simpleFields(tool.value?.inputSchema));
const advanced = ref("{}"),
  values = ref<Record<string, string>>(Object.create(null));
const result = ref(""),
  output = ref<HTMLElement>(),
  section = ref<HTMLElement>();
const screen = ref<PluginPrompt>();
const prompt = computed<PluginPrompt | undefined>(() => {
  const dialog = screen.value;
  if (!dialog) return;
  if (dialog.step === "proof")
    return {
      ...dialog,
      primaryDisabled: !/^\d{6}$/.test(proof.value) || !!pending.value,
    };
  if (dialog.step === "waiting")
    return { ...dialog, primaryDisabled: !!pending.value };
  return dialog;
});
type Operation =
  "start" | "poll" | "finish" | "disconnect" | "tools" | "call" | "cancel";
let retry: Operation | undefined;
let timer: ReturnType<typeof setTimeout> | undefined,
  active = true,
  deadline = 0,
  seq = 0;
const state = computed(() =>
  failure.value || screen.value?.tone === "error"
    ? "error"
    : flow.value || pending.value
      ? "pending"
      : connected.value
        ? "connected"
        : "idle",
);
const permission =
  id === "figma"
    ? "파일 이름과 페이지 목록을 읽을 권한을 요청합니다."
    : props.item.summary + "에 필요한 읽기 권한을 요청합니다.";
const summary = computed(() => {
  if (connected.value) return link.value?.account;
  if (link.value?.state === "reauth")
    return "연결한 계정의 인증이 만료됐습니다. 다시 로그인하세요.";
  return permission;
});
const run = (action: Operation | "open_login", body: object = {}) =>
  props.accounts.request({ action, service: id, ...body });
function clearRead() {
  result.value = "";
  advanced.value = "{}";
  values.value = Object.create(null);
}
function end() {
  clearTimeout(timer);
  flow.value = proof.value = review.value = "";
  deadline = 0;
}
function show(view: PluginPrompt) {
  screen.value = { ...view, service: id };
}
function restoreAction() {
  void nextTick(() => {
    if (active && !screen.value && document.activeElement === document.body)
      section.value
        ?.querySelector<HTMLElement>(".account-actions button:not(:disabled)")
        ?.focus();
  });
}
function close() {
  screen.value = undefined;
  retry = undefined;
  restoreAction();
}
function problem(op: Operation, e: unknown) {
  const code = typeof e === "string" ? e : "unavailable";
  const login = op === "start" || op === "poll" || op === "finish";
  const title = login
    ? service + "에 로그인하지 못함"
    : op === "disconnect"
      ? service + " 연결을 해제하지 못함"
      : op === "cancel"
        ? "연결 취소를 확인하지 못함"
        : op === "tools"
          ? service + " 도구를 불러오지 못함"
          : service + "에서 조회하지 못함";
  const current = flow.value;
  end();
  // A failed finish may already have committed. Never replay a proof or unlink.
  const unknown =
    (op === "finish" || op === "disconnect") &&
    ["unavailable", "upstream", "busy", "invalid"].includes(code);
  const restricted = [
    "permission",
    "disabled",
    "client_config",
    "unsupported",
    "unsupported_app",
    "unsupported_client",
    "unsupported_provider",
  ].includes(code);
  if (
    current &&
    (op === "poll" || op === "start") &&
    !restricted &&
    !["changed", "expired"].includes(code)
  ) {
    void run("cancel", { flow: current }).catch(() => {});
  }
  if (restricted || unknown || code === "reauth" || code === "changed") {
    clearRead();
    tools.value = undefined;
    const unsupported = code.startsWith("unsupported");
    screen.value = undefined;
    emit("recheck", {
      service: id,
      step: "account-access",
      tone: "error",
      title: unknown ? service + " 연결 상태 확인 필요" : title,
      description: unknown
        ? "서버의 처리 결과를 받지 못했습니다. 현재 연결 상태를 다시 확인하세요."
        : message(code),
      primary: unsupported ? "다시 시도" : "다시 확인",
      secondary: "닫기",
    });
    void props.accounts.reload(restricted ? id : undefined);
    return;
  }
  // Only start a fresh browser flow or repeat an explicitly read-only request.
  retry = login
    ? "start"
    : (op === "call" || op === "tools") &&
        !["invalid", "too_large", "tool"].includes(code)
      ? op
      : undefined;
  show({
    step: "account-error",
    tone: "error",
    title,
    description:
      op === "cancel"
        ? "브라우저를 닫고 연결을 다시 시작하세요. 기존 요청에서는 확인번호를 입력하지 마세요."
        : message(code),
    primary: retry ? "다시 시도" : "확인",
    secondary: retry ? "닫기" : undefined,
  });
}
const progress = {
  start: "브라우저 여는 중",
  poll: "상태 확인 중",
  finish: "연결 확인 중",
  cancel: "취소 중",
  disconnect: "연결 해제 중",
  tools: "도구 확인 중",
  call: "조회 중",
};
async function execute(
  op: Operation,
  action: (valid: () => boolean) => Promise<void>,
) {
  if (!active || pending.value || !link.value) return;
  const at = ++seq;
  const valid = () => active && seq === at;
  pending.value = progress[op];
  failure.value = notice.value = "";
  try {
    await action(valid);
  } catch (e) {
    if (valid()) problem(op, e);
  } finally {
    if (valid()) {
      pending.value = "";
      if (op === "cancel" || op === "tools") restoreAction();
    }
  }
}
function watchFlow(wait = 1500) {
  clearTimeout(timer);
  timer = setTimeout(
    () => {
      if (active && flow.value && !pending.value) void poll();
    },
    Math.max(1, Math.min(wait, deadline - Date.now())),
  );
}
function poll() {
  if (!flow.value || pending.value || screen.value?.step !== "waiting") return;
  const current = flow.value;
  clearTimeout(timer);
  return execute("poll", async (valid) => {
    if (Date.now() >= deadline) throw "expired";
    const answer = await run("poll", { flow: current });
    if (!valid() || current !== flow.value) return;
    if (Date.now() >= deadline) throw "expired";
    if (
      answer.state === "review" &&
      typeof answer.account === "string" &&
      answer.account.trim()
    ) {
      review.value = answer.account;
      show({
        step: "proof",
        tone: "question",
        title: "연결 확인번호 입력",
        description: "브라우저에 표시된 숫자 6자리를 입력하세요.",
        primary: "연결 확인",
        secondary: "연결 취소",
      });
      timer = setTimeout(
        () => {
          if (valid() && current === flow.value) problem("poll", "expired");
        },
        Math.max(1, deadline - Date.now()),
      );
    } else if (answer.state === "pending") watchFlow();
    else throw "changed";
  });
}
function consent() {
  if (pending.value || !link.value || connected.value) return;
  failure.value = notice.value = "";
  show({
    step: "consent",
    tone: "question",
    title: service + " 계정 연결",
    description:
      "기본 브라우저에서 " +
      name +
      "에 로그인한 뒤 FACTOR에 읽기 권한을 허용하세요.",
    primary: "브라우저에서 로그인",
    secondary: "취소",
  });
}
function start() {
  if (flow.value || connected.value) return;
  void execute("start", async (valid) => {
    show({
      step: "opening",
      tone: "busy",
      title: name + " 로그인 준비 중",
      description: "기본 브라우저를 열고 있습니다.",
      secondary: "연결 취소",
    });
    const answer = await run("start");
    if (!valid()) {
      if (answer.flow)
        void run("cancel", { flow: answer.flow }).catch(() => {});
      return;
    }
    if (!answer.flow) throw "unavailable";
    flow.value = answer.flow;
    deadline = Date.now() + 300000;
    // The native session holds the one-use launch ticket until this still-active
    // modal acknowledges the start. A late start can only be cancelled.
    const opened = await run("open_login", { flow: answer.flow });
    if (!valid()) return;
    if (opened.state !== "opened") throw "browser";
    show({
      step: "waiting",
      tone: "busy",
      title: name + " 로그인 대기 중",
      description:
        "브라우저에서 로그인과 권한 승인을 마쳐 주세요. 연결 요청은 5분 동안 유효합니다.",
      primary: "로그인 상태 확인",
      secondary: "연결 취소",
    });
    watchFlow(900);
  });
}
function finish() {
  if (
    screen.value?.step !== "proof" ||
    !flow.value ||
    !review.value ||
    !/^\d{6}$/.test(proof.value)
  )
    return;
  void execute("finish", async (valid) => {
    clearTimeout(timer);
    if (Date.now() >= deadline) throw "expired";
    show({
      step: "finishing",
      tone: "busy",
      title: service + " 연결 중",
      description: "계정과 확인번호를 확인하고 있습니다.",
      locked: true,
    });
    const code = proof.value;
    proof.value = "";
    const answer = await run("finish", { flow: flow.value, proof: code });
    if (!valid()) return;
    if (answer.state !== "connected" || answer.account !== review.value)
      throw "changed";
    end();
    props.accounts.update({
      service: id,
      state: "connected",
      account: answer.account,
    });
    show({
      step: "connected",
      tone: "success",
      title: service + " 연결 완료",
      description: "FACTOR에 연결했습니다.",
      primary: "조회 도구 보기",
      secondary: "닫기",
    });
  });
}
function cancel() {
  const current = flow.value;
  ++seq;
  pending.value = "";
  end();
  close();
  if (!current) {
    notice.value = "연결 요청을 취소했습니다.";
    return;
  }
  void execute("cancel", async (valid) => {
    const answer = await run("cancel", { flow: current });
    if (!valid()) return;
    if (answer.state !== "cancelled") throw "unavailable";
    notice.value = "연결 요청을 취소했습니다.";
  });
}
function confirmDisconnect() {
  if (pending.value || !(connected.value || link.value?.state === "reauth"))
    return;
  show({
    step: "unlink",
    tone: "danger",
    title: service + " 연결 해제",
    description: "FACTOR에 저장된 " + service + " 연결을 삭제할까요?",
    primary: "연결 해제 확인",
    secondary: "취소",
  });
}
function disconnect() {
  if (!(connected.value || link.value?.state === "reauth")) return;
  void execute("disconnect", async (valid) => {
    show({
      step: "unlinking",
      tone: "busy",
      title: service + " 연결 해제 중",
      description: "FACTOR에서 계정 연결을 해제하고 있습니다.",
      locked: true,
    });
    const answer = await run("disconnect");
    if (!valid()) return;
    if (answer.state !== "ready") throw "unavailable";
    props.accounts.update({ service: id, state: "ready" });
    clearRead();
    tools.value = undefined;
    show({
      step: "disconnected",
      tone: "success",
      title: service + " 연결 해제 완료",
      description: "이제 FACTOR에서 이 계정의 자료를 조회할 수 없습니다.",
      primary: "확인",
    });
  });
}
function dismiss() {
  if (screen.value?.locked) return;
  if (flow.value || screen.value?.step === "opening") cancel();
  else close();
}
function primary() {
  if (!screen.value || pending.value || prompt.value?.primaryDisabled) return;
  switch (screen.value.step) {
    case "consent":
      return start();
    case "waiting":
      return poll();
    case "proof":
      return finish();
    case "connected":
      close();
      return list();
    case "unlink":
      return disconnect();
    case "account-error": {
      const again = retry;
      if (again === "start") return start();
      close();
      if (again === "tools") return list();
      if (again === "call") return read();
      return;
    }
    default:
      close();
  }
}
function list() {
  if (!connected.value || pending.value) return;
  void execute("tools", async (valid) => {
    clearRead();
    const answer = await run("tools");
    if (!valid()) return;
    if (!Array.isArray(answer.tools)) throw "tool";
    tools.value = answer.tools.filter(
      (t) => t && Object.hasOwn(readTitles, t.name),
    );
    chosen.value = tools.value[0]?.name || "";
    if (!tools.value.length)
      notice.value = "이 계정으로 조회할 수 있는 도구가 없습니다.";
  });
}
function read() {
  if (!connected.value || !chosen.value || pending.value) return;
  let args;
  result.value = "";
  try {
    args = fields.value
      ? fieldArguments(fields.value, values.value)
      : JSON.parse(advanced.value);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw Error();
    if (new TextEncoder().encode(JSON.stringify(args)).length > 8192) {
      failure.value = "입력 내용이 너무 깁니다. 조회 범위를 줄여 주세요.";
      return;
    }
  } catch (e) {
    failure.value =
      fields.value && e instanceof Error
        ? e.message
        : "JSON 객체 형식으로 입력하세요.";
    return;
  }
  void execute("call", async (valid) => {
    const answer = await run("call", { tool: chosen.value, arguments: args });
    if (!valid()) return;
    if (answer.result === undefined) throw "tool";
    result.value =
      typeof answer.result === "string"
        ? answer.result || "조회 결과가 없습니다."
        : JSON.stringify(answer.result, null, 2);
    await nextTick();
    output.value?.focus();
  });
}
onBeforeUnmount(() => {
  active = false;
  ++seq;
  if (
    flow.value &&
    props.accounts.access.authenticated &&
    pending.value !== "연결 확인 중"
  )
    void run("cancel", { flow: flow.value }).catch(() => {});
  end();
  clearRead();
});
</script>
<template>
  <section
    ref="section"
    class="account-connect"
    data-testid="account-link"
    :data-state="state"
    :aria-labelledby="'account-' + id"
  >
    <header class="account-head">
      <div>
        <h3 :id="'account-' + id" class="account-title">
          {{ id === "figma" ? "Figma 계정" : "Google 계정" }} ·
          {{ id === "figma" ? "파일 조회" : item.name }}
        </h3>
        <p class="account-copy">{{ summary }}</p>
      </div>
      <span class="account-status" role="status" :data-state="state">{{
        pending && pending !== "상태 확인 중"
          ? pending
          : review
            ? "확인 대기"
            : flow
              ? "로그인 대기"
              : accounts.label(id)
      }}</span>
    </header>
    <template v-if="connected && tools?.length">
      <div class="account-fields">
        <label class="wide"
          >읽기 도구
          <select
            v-model="chosen"
            :disabled="!!pending"
            @change="
              clearRead();
              failure = '';
            "
          >
            <option v-for="t in tools" :key="t.name" :value="t.name">
              {{ readTitles[t.name] }}
            </option>
          </select>
        </label>
        <template v-if="fields">
          <label
            v-for="f in fields"
            :key="f.key"
            :class="{ wide: id === 'figma' }"
          >
            {{ f.label }}{{ f.required ? " *" : "" }}
            <select
              v-if="f.enum || f.type === 'boolean'"
              v-model="values[f.key]"
              :disabled="!!pending"
            >
              <option value="">선택</option>
              <option
                v-for="choice in f.enum || [true, false]"
                :key="String(choice)"
                :value="String(choice)"
              >
                {{
                  choice === true ? "예" : choice === false ? "아니오" : choice
                }}
              </option>
            </select>
            <input
              v-else
              v-model="values[f.key]"
              :disabled="!!pending"
              :type="f.type === 'string' ? 'text' : 'number'"
              autocomplete="off"
              :required="f.required"
              :maxlength="Math.min(f.maxLength ?? 4096, 4096)"
              :placeholder="
                id === 'figma' ? 'https://www.figma.com/design/…' : ''
              "
              @keydown.enter.prevent="read"
            />
          </label>
        </template>
        <label v-else class="wide"
          >조회 조건 (JSON)
          <textarea
            v-model="advanced"
            :disabled="!!pending"
            maxlength="8192"
            spellcheck="false"
          ></textarea>
          <details>
            <summary>입력 형식 보기</summary>
            <pre>{{ JSON.stringify(tool?.inputSchema, null, 2) }}</pre>
          </details>
        </label>
      </div>
      <p class="account-copy">
        입력한 조건은 {{ name }}에 전송됩니다. 결과는 이 화면에서만 확인할 수
        있습니다.
      </p>
    </template>
    <p v-if="notice" class="account-copy" role="status">{{ notice }}</p>
    <p v-if="failure" class="account-error" role="alert">{{ failure }}</p>
    <div class="account-actions">
      <button
        v-if="!link"
        type="button"
        class="account-secondary"
        :disabled="accounts.loading"
        @click="accounts.reload()"
      >
        연결 상태 새로고침
      </button>
      <button
        v-else-if="!connected"
        type="button"
        class="account-primary"
        data-testid="account-start"
        :disabled="!!pending"
        aria-haspopup="dialog"
        @click="consent"
      >
        {{ id === "figma" ? "Figma로 로그인" : "Google로 로그인" }}
        <ExternalLink :size="15" aria-hidden="true" />
      </button>
      <button
        v-else-if="!tools?.length"
        type="button"
        class="account-primary"
        :disabled="!!pending"
        @click="list"
      >
        조회 도구 보기
      </button>
      <button
        v-else
        type="button"
        class="account-primary"
        :disabled="!!pending"
        @click="read"
      >
        조회하기
      </button>
      <button
        v-if="connected || link?.state === 'reauth'"
        type="button"
        class="account-danger"
        :disabled="!!pending"
        aria-haspopup="dialog"
        @click="confirmDisconnect"
      >
        연결 해제
      </button>
    </div>
    <div
      v-if="result"
      ref="output"
      class="account-result"
      data-testid="account-result"
      role="status"
      tabindex="-1"
    >
      <pre>{{ result }}</pre>
    </div>
    <PluginDialog
      v-if="prompt"
      :view="prompt"
      @dismiss="dismiss"
      @primary="primary"
    >
      <template v-if="prompt.step === 'consent'" #default>
        <div class="plugin-dialog-note">{{ permission }}</div>
      </template>
      <template v-else-if="prompt.step === 'proof'" #default>
        <div class="plugin-dialog-note">
          로그인한 계정이
          <strong
            ><bdi>{{ review }}</bdi></strong
          >인지 확인하세요.
        </div>
        <input
          class="plugin-dialog-code"
          data-initial-focus
          data-testid="account-code"
          v-model="proof"
          aria-label="연결 확인번호"
          :aria-describedby="'proof-hint-' + id"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="6"
          placeholder="숫자 6자리"
          :aria-invalid="!!proof && /\D/.test(proof)"
          @keydown.enter.prevent="
            !$event.isComposing && !$event.repeat && finish()
          "
        />
        <p :id="'proof-hint-' + id" class="plugin-dialog-hint">
          번호가 다르면 처음부터 다시 연결해야 합니다.
        </p>
      </template>
      <template v-else-if="prompt.step === 'unlink'" #default>
        <div class="plugin-dialog-note">
          <bdi>{{ link?.account }}</bdi> 계정의 원본 자료는 유지됩니다. 앱의
          접근 권한은 {{ name }} 계정에서도 관리할 수 있습니다.
        </div>
      </template>
    </PluginDialog>
  </section>
</template>

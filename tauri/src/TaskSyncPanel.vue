<script setup lang="ts">
/**
 * 할 일 자동 동기화 — 리포트 웹 ↔ FACTOR Desktop (본인의 두 계정을 한 번 연결).
 * 이 컴포넌트는 화면만 그린다: 오늘 할 일 패널 안의 한 줄 단추와, 그 단추로 여는 창.
 * 무엇을 그릴지는 model.phase 가 정하고, 누른 것은 action 으로만 알린다(스스로 보내는 것은 없다).
 * 여닫기만 여기서 한다 — X · 닫기 · Esc 는 창만 닫고 진행 중인 연결은 그대로 둔다.
 * 입력한 값은 ref 에 두지 않는다 — 누르는 순간 칸에서 읽고 바로 비운다.
 */
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { Check, CircleAlert, Info, Link2, LoaderCircle, X } from "@lucide/vue";

type Op =
  | "start"
  | "claim"
  | "confirm"
  | "cancel"
  | "retry"
  | "unlink"
  | "local"
  | "remote";

const props = defineProps<{
  model: {
    side: "desktop" | "web";
    phase: "off" | "invite" | "claim" | "linked" | "conflict" | "unavailable";
    busy: boolean;
    pending: boolean;
    failed: boolean;
    error: string;
    code: string;
    pin: string;
    count: number;
    overCapacity?: boolean;
    differences?: { local: string; remote: string }[];
  };
}>();
const emit = defineEmits<{ action: [op: Op, value?: string] }>();

const id = useId();
const opener = ref<HTMLButtonElement | null>(null);
const box = ref<HTMLDialogElement | null>(null);
const field = ref<HTMLInputElement | null>(null);
const shown = ref(false);

const m = computed(() => props.model);
const desk = computed(() => m.value.side === "desktop");
const other = computed(() => (desk.value ? "리포트 웹" : "데스크톱"));
const count = computed(() => Math.max(0, Math.trunc(m.value.count) || 0));
/** 연결됨의 세 모습 — 다시 시도 필요 · 저장 중 · 평상시 */
const tone = computed(() =>
  m.value.failed ? "failed" : m.value.pending ? "pending" : "ok",
);
const state = computed(
  () =>
    ({
      failed: "동기화 재시도 필요",
      pending: "저장 중",
      ok: "자동 동기화 중",
    })[tone.value],
);
const label = computed(() => {
  switch (m.value.phase) {
    case "invite":
    case "claim":
      return "연결 계속하기";
    case "linked":
      return state.value;
    case "conflict":
      return "일정 변경 확인";
    case "unavailable":
      return m.value.failed ? "동기화 설정 확인" : "동기화 안내";
    default:
      return `${other.value} 연결`;
  }
});
const title = computed(() => {
  switch (m.value.phase) {
    case "linked":
      return "자동 동기화";
    case "conflict":
      return "일정 변경 확인";
    case "unavailable":
      return m.value.failed ? "동기화 설정 확인" : "동기화 안내";
    default:
      return `${other.value} 연결`;
  }
});
const step = computed(() =>
  m.value.phase === "off"
    ? "1 / 2"
    : m.value.phase === "invite" || m.value.phase === "claim"
      ? "2 / 2"
      : "",
);
/** 네 자씩 끊어 읽기 쉽게 */
const code = computed(() => m.value.code.trim().replace(/(.{4})(?=.)/g, "$1 "));
const pin = computed(() => m.value.pin.trim().replace(/(.{3})(?=.)/g, "$1 "));

// 누름 중복 방지 — 한 번 보내면 부르는 쪽이 처리(busy)를 끝내거나 단계가 바뀔 때까지 잠근다
const sent = ref(false);
let timer = 0;
function act(op: Op, value?: string) {
  if (sent.value || (m.value.busy && op !== "cancel")) return;
  sent.value = true;
  window.clearTimeout(timer);
  // busy 를 올리지 않고 바로 끝내는 쪽도 있다 — 잠깐 뒤 스스로 푼다
  timer = window.setTimeout(() => {
    if (!m.value.busy) sent.value = false;
  }, 700);
  if (value === undefined) emit("action", op);
  else emit("action", op, value);
}
watch(
  () => m.value.busy,
  (on) => {
    if (!on) sent.value = false;
  },
);
const held = computed(() => m.value.busy || sent.value);

// ── 입력 칸(웹 1단계 = 연결 코드, 데스크톱 2단계 = 확인번호). 값은 들고 있지 않고 '비었는지'만 안다 ──
const filled = ref(false);
const hint = ref("");
function onType() {
  filled.value = !!field.value?.value.trim();
  hint.value = "";
}
function submit() {
  const el = field.value;
  const kind = m.value.phase;
  if (!el || held.value || (kind !== "off" && kind !== "invite")) return;
  const value = el.value.replace(/[\s-]/g, "").toUpperCase();
  el.value = ""; // 읽은 뒤에는 화면에 남기지 않는다
  filled.value = false;
  if (!value) return el.focus();
  const good =
    kind === "off" ? /^[A-Z0-9]{12}$/.test(value) : /^[0-9]{6}$/.test(value);
  if (!good) {
    hint.value =
      kind === "off"
        ? "연결 코드는 영문·숫자 12자리입니다. 다시 입력하세요."
        : "확인번호는 숫자 6자리입니다. 다시 입력하세요.";
    return el.focus();
  }
  hint.value = "";
  act(kind === "off" ? "claim" : "confirm", value);
}

// ── 연결 해제 — 한 번 더 묻는다 ──
const asking = ref(false);
const locked = computed(() => held.value || m.value.pending);
function ask(on: boolean) {
  asking.value = on;
  focus(on ? "[data-keep]" : '[data-testid="sync-unlink"]');
}
function unlink() {
  if (locked.value) return;
  act("unlink");
}

// ── 여닫기 · 포커스 ──
function focus(selector: string) {
  nextTick(() => {
    const el = box.value;
    if (!el?.open) return;
    (
      el.querySelector<HTMLElement>(selector + ":not(:disabled)") ??
      el.querySelector<HTMLElement>("[data-done]")
    )?.focus();
  });
}
function show() {
  if (shown.value) return;
  shown.value = true;
  nextTick(() => {
    const el = box.value;
    if (el && !el.open) el.showModal();
    focus("[data-first]");
  });
}
function close() {
  if (!shown.value) return;
  if (box.value?.open) box.value.close();
  shown.value = false;
  asking.value = false;
  filled.value = false;
  hint.value = "";
  nextTick(() => opener.value?.focus());
}
watch(
  () => m.value.phase,
  () => {
    sent.value = false;
    asking.value = false;
    filled.value = false;
    hint.value = "";
    if (field.value) field.value.value = "";
    if (shown.value) focus("[data-first]");
  },
);
onBeforeUnmount(() => {
  window.clearTimeout(timer);
  if (box.value?.open) box.value.close();
});
</script>

<template>
  <div class="sync">
    <button
      ref="opener"
      type="button"
      class="open"
      :class="m.phase === 'linked' ? tone : m.phase"
      data-testid="task-sync"
      aria-haspopup="dialog"
      @click="show"
    >
      <template v-if="m.phase === 'linked'">
        <LoaderCircle
          v-if="tone === 'pending'"
          class="spin"
          aria-hidden="true"
        />
        <CircleAlert v-else-if="tone === 'failed'" aria-hidden="true" />
        <span v-else class="dot"><Check aria-hidden="true" /></span>
      </template>
      <CircleAlert
        v-else-if="
          m.phase === 'conflict' || (m.phase === 'unavailable' && m.failed)
        "
        aria-hidden="true"
      />
      <Link2 v-else aria-hidden="true" />
      <span>{{ label }}</span>
    </button>

    <Teleport to="body">
      <dialog
        v-if="shown"
        ref="box"
        class="panel"
        data-testid="task-sync-dialog"
        :aria-labelledby="id + '-title'"
        :aria-busy="m.busy"
        @cancel.prevent.stop="close"
        @close="close"
      >
        <header class="head">
          <h2 :id="id + '-title'" class="title">{{ title }}</h2>
          <span
            v-if="step"
            class="step"
            :aria-label="step.replace(' / ', '단계, 전체 ') + '단계'"
            >{{ step }}</span
          >
          <button
            type="button"
            class="x"
            data-testid="sync-close"
            aria-label="닫기"
            title="닫기"
            @click="close"
          >
            <X aria-hidden="true" />
          </button>
        </header>

        <form class="body" novalidate @submit.prevent="submit">
          <p v-if="m.error" class="error" role="alert">{{ m.error }}</p>
          <p v-if="hint" class="error" role="alert">{{ hint }}</p>

          <!-- 연결 전 · 1단계 -->
          <template v-if="m.phase === 'off'">
            <p class="lead">
              로그인한 본인의 리포트 웹 계정과 FACTOR Desktop 계정만 연결합니다.
            </p>
            <ul class="facts">
              <li>
                처음 연결하면 양쪽 할 일을 합쳐 FACTOR에 보관합니다. 시간 없는
                오늘 할 일과 완료 항목도 포함되며, 이 기기에는
                <b>{{ count }}개</b>가 있습니다.
              </li>
              <li>이후 추가·수정·완료·삭제는 양쪽에 자동으로 반영됩니다.</li>
            </ul>
            <p v-if="desk" class="hint">
              다음 단계에서 리포트 웹에 입력할 연결 코드가 표시됩니다.
            </p>
            <template v-else>
              <div class="ask">
                <label :for="id + '-in'"
                  >FACTOR Desktop의 오늘 할 일 &gt; 리포트 웹 연결에서 만든
                  영문·숫자 12자리 코드를 입력하세요.</label
                >
                <input
                  :id="id + '-in'"
                  ref="field"
                  class="field"
                  data-testid="sync-code-input"
                  data-first
                  type="text"
                  maxlength="32"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="characters"
                  spellcheck="false"
                  placeholder="XXXX XXXX XXXX"
                  :aria-describedby="id + '-safe'"
                  :disabled="m.busy"
                  @input="onType"
                />
              </div>
              <p :id="id + '-safe'" class="safe">
                <Info aria-hidden="true" />비밀번호 같은 개인정보는 입력하지
                마세요.
              </p>
            </template>
          </template>

          <!-- 데스크톱 · 2단계 -->
          <template v-else-if="m.phase === 'invite'">
            <div class="show">
              <span class="cap">연결 코드</span>
              <output class="value" data-testid="sync-code">{{ code }}</output>
              <span class="hint"
                >5분 안에 리포트 웹 &gt; 오늘 할 일 &gt; 데스크톱 연결에
                입력하세요.</span
              >
            </div>
            <div class="ask">
              <label :for="id + '-in'"
                >리포트 웹에 표시된 확인번호 6자리를 이곳에 입력하세요.</label
              >
              <input
                :id="id + '-in'"
                ref="field"
                class="field pin"
                data-testid="sync-pin-input"
                data-first
                type="text"
                inputmode="numeric"
                maxlength="12"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="off"
                spellcheck="false"
                placeholder="000 000"
                :aria-describedby="id + '-safe'"
                :disabled="m.busy"
                @input="onType"
              />
            </div>
            <p :id="id + '-safe'" class="safe">
              <Info aria-hidden="true" />연결 코드와 확인번호는 본인 기기에서만
              사용하세요.
            </p>
          </template>

          <!-- 웹 · 2단계 -->
          <template v-else-if="m.phase === 'claim'">
            <div class="show">
              <span class="cap">확인번호</span>
              <output class="value" data-testid="sync-pin">{{ pin }}</output>
              <span class="hint"
                >본인의 FACTOR Desktop에 이 번호를 입력하면 자동으로
                연결됩니다.</span
              >
            </div>
            <p class="safe">
              <Info aria-hidden="true" />연결 코드와 확인번호는 본인 기기에서만
              사용하세요.
            </p>
          </template>

          <!-- 연결됨 -->
          <template v-else-if="m.phase === 'linked'">
            <p class="state" :class="tone" role="status">
              <LoaderCircle
                v-if="tone === 'pending'"
                class="spin"
                aria-hidden="true"
              />
              <CircleAlert v-else-if="tone === 'failed'" aria-hidden="true" />
              <span v-else class="dot"><Check aria-hidden="true" /></span>
              <b>{{ state }}</b>
              <span class="num">연결된 목록 {{ count }}개</span>
            </p>
            <p class="lead">
              제목·날짜·시간·반복·완료·알림이 함께 저장되며, 앱을 열 때 자동으로
              갱신됩니다.
            </p>
            <div
              v-if="asking"
              class="sure"
              role="group"
              :aria-labelledby="id + '-sure'"
            >
              <p :id="id + '-sure'">
                두 계정에서 자동 동기화가 중지되고 각 기기의 연결 전 목록으로
                돌아갑니다. 30일 안에 두 계정을 다시 연결하면 함께 쓰던 목록을
                복원할 수 있습니다.
              </p>
              <div class="row">
                <button
                  type="button"
                  class="plain"
                  data-keep
                  @click="ask(false)"
                >
                  취소
                </button>
                <button
                  type="button"
                  class="plain danger"
                  data-testid="sync-unlink-confirm"
                  :disabled="locked"
                  @click="unlink"
                >
                  연결 해제
                </button>
              </div>
            </div>
          </template>

          <!-- 양쪽 변경 -->
          <p v-else-if="m.phase === 'conflict' && m.overCapacity" class="lead">
            이 창을 닫고 필요 없는 할 일을 삭제하세요. 두 목록을 합쳐 100개
            이하가 되면 변경 사항을 다시 확인합니다.
          </p>
          <template v-else-if="m.phase === 'conflict'">
            <p class="lead strong">
              같은 일정이 양쪽에서 다르게 수정되었습니다. 어느 쪽 변경을 쓸지
              선택하세요.
            </p>
            <div
              v-for="(item, i) in m.differences"
              :key="i"
              class="sure"
              data-testid="sync-difference"
            >
              <p><b>이 기기</b> {{ item.local }}</p>
              <p><b>서버</b> {{ item.remote }}</p>
            </div>
            <p class="hint">다른 일정은 그대로 유지됩니다.</p>
            <div class="row wide">
              <button
                type="button"
                class="plain"
                data-testid="sync-local"
                :disabled="held"
                @click="act('local')"
              >
                이 기기 변경 사용
              </button>
              <button
                type="button"
                class="plain"
                data-testid="sync-remote"
                :disabled="held"
                @click="act('remote')"
              >
                서버 변경 사용
              </button>
            </div>
          </template>

          <!-- 사용 불가 -->
          <template v-else>
            <p class="lead strong">지금은 자동 동기화를 사용할 수 없습니다.</p>
            <p class="lead">
              관리자에게 서버 설정 확인을 요청하세요. 그동안 할 일은 각 기기에서
              따로 사용할 수 있습니다.
            </p>
          </template>
        </form>

        <footer class="foot">
          <button
            v-if="m.phase === 'invite' || m.phase === 'claim'"
            type="button"
            class="link"
            data-testid="sync-cancel"
            :disabled="sent"
            @click="act('cancel')"
          >
            연결 취소
          </button>
          <button
            v-else-if="m.phase === 'linked' && !asking"
            type="button"
            class="link"
            data-testid="sync-unlink"
            :disabled="locked"
            @click="ask(true)"
          >
            연결 해제
          </button>
          <span v-if="m.busy" class="wait" role="status"
            ><LoaderCircle class="spin" aria-hidden="true" />처리 중</span
          >
          <button type="button" class="plain" data-done @click="close">
            닫기
          </button>
          <button
            v-if="m.phase === 'off' && desk"
            type="button"
            class="go"
            data-testid="sync-start"
            data-first
            :disabled="held"
            @click="act('start')"
          >
            연결 코드 만들기
          </button>
          <button
            v-else-if="m.phase === 'off'"
            type="button"
            class="go"
            data-testid="sync-claim"
            :disabled="held || !filled"
            @click="submit"
          >
            확인번호 받기
          </button>
          <button
            v-else-if="m.phase === 'invite'"
            type="button"
            class="go"
            data-testid="sync-confirm"
            :disabled="held || !filled"
            @click="submit"
          >
            연결하기
          </button>
          <button
            v-else-if="m.phase === 'linked' || m.phase === 'unavailable'"
            type="button"
            :class="m.phase === 'unavailable' || m.failed ? 'go' : 'plain'"
            data-testid="sync-retry"
            :data-first="m.phase === 'unavailable' || m.failed ? '' : undefined"
            :disabled="held"
            @click="act('retry')"
          >
            {{ m.phase === "linked" ? "지금 동기화" : "다시 확인" }}
          </button>
        </footer>
      </dialog>
    </Teleport>
  </div>
</template>

<style scoped>
/* 두 앱(리포트 웹 · FACTOR Desktop)에 그대로 들어간다 — 전역 button / input / p / h2 / label 규칙에 기대지 않고 여기서 다 정한다. 크기는 px(두 앱의 루트 글자 크기가 다르다) */
.sync {
  display: block;
  min-width: 0;
}
.open {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  width: auto;
  max-width: 100%;
  min-width: 0;
  min-height: 32px;
  margin: 4px 0 0 -4px;
  padding: 4px 6px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #434852;
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.4;
  letter-spacing: -0.1px;
  text-align: left;
  box-shadow: none;
  cursor: pointer;
}
.open:hover {
  background: #e9eaec;
  color: #18191d;
}
.open:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
  box-shadow: none;
}
.open > svg {
  flex: none;
  width: 15px;
  height: 15px;
  stroke-width: 1.8;
}
.open:is(.failed, .conflict) > svg {
  color: #96600f;
}
.dot {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #1f8a4c;
  color: #fff;
}
.dot svg {
  width: 10px;
  height: 10px;
  stroke-width: 3;
}
.spin {
  flex: none;
  width: 14px;
  height: 14px;
  animation: sync-spin 0.9s linear infinite;
}
@keyframes sync-spin {
  to {
    transform: rotate(360deg);
  }
}

.panel {
  --ink: #18191d;
  --ink-2: #62656e;
  --line: #ececee;
  --edge: #d9d9dd;
  --focus: #2156bd;
  box-sizing: border-box;
  width: min(460px, calc(100vw - 24px));
  max-width: none;
  height: fit-content;
  max-height: min(680px, calc(100dvh - 24px));
  margin: auto;
  padding: 0;
  border: 0;
  border-radius: 16px;
  background: #fff;
  color: var(--ink);
  font-size: 14px;
  line-height: 1.55;
  letter-spacing: -0.1px;
  text-align: left;
  word-break: keep-all;
  overflow: hidden;
  box-shadow:
    0 24px 60px -20px rgba(17, 18, 22, 0.35),
    0 0 0 1px rgba(17, 18, 22, 0.06);
}
.panel[open] {
  display: flex;
  flex-direction: column;
}
.panel::backdrop {
  background: rgba(17, 18, 22, 0.32);
}
.panel *,
.panel *::before,
.panel *::after {
  box-sizing: border-box;
}
.panel :is(button, input):focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
  box-shadow: none;
}
.head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  padding: 14px 12px 12px 20px;
  border-bottom: 1px solid var(--line);
}
.title {
  flex: 0 1 auto;
  min-width: 0;
  margin: 0;
  padding: 0;
  color: var(--ink);
  font-size: 16px;
  font-weight: 650;
  line-height: 1.4;
  letter-spacing: -0.3px;
  overflow-wrap: anywhere;
}
.step {
  flex: none;
  color: var(--ink-2);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.x {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  min-width: 0;
  height: 32px;
  min-height: 0;
  margin: 0 0 0 auto;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ink-2);
  box-shadow: none;
  cursor: pointer;
}
.x:hover {
  background: #f1f1f2;
  color: var(--ink);
}
.x svg {
  width: 17px;
  height: 17px;
  stroke-width: 1.8;
}
.body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  margin: 0;
  padding: 16px 20px 18px;
  overflow: hidden auto;
  overscroll-behavior: contain;
}
.body > * {
  flex: none;
}
.panel p {
  margin: 0;
  padding: 0;
  font-size: 13.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.panel b {
  color: var(--ink);
  font-weight: 600;
}
.panel .lead {
  color: var(--ink-2);
}
.panel .lead.strong {
  color: var(--ink);
}
.panel .error {
  padding: 9px 12px;
  border-radius: 9px;
  background: #fbf0ef;
  color: #a3332d;
}
.facts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.facts > li {
  position: relative;
  margin: 0;
  padding: 0 0 0 14px;
  color: var(--ink);
  font-size: 13.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.facts > li::before {
  content: "";
  position: absolute;
  top: 9px;
  left: 2px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #a3a5ab;
}
.hint {
  color: var(--ink-2);
  font-size: 12.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.panel p.hint {
  font-size: 12.5px;
}
.ask {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.panel label {
  display: block;
  margin: 0;
  padding: 0;
  color: var(--ink);
  font-size: 13.5px;
  font-weight: 400;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.field {
  display: block;
  width: 100%;
  min-width: 0;
  height: 44px;
  min-height: 0;
  margin: 0;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 9px;
  background: #fff;
  color: var(--ink);
  font-family: ui-monospace, "Cascadia Mono", Consolas, "D2Coding", monospace;
  font-size: 16px;
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 1.5px;
  text-transform: uppercase;
  box-shadow: none;
}
.field::placeholder {
  color: #b4b6bb;
  font-weight: 400;
}
.field:hover:enabled {
  border-color: #c9cbd0;
}
.field:focus {
  border-color: #a6afbd;
}
.field:disabled {
  background: #f5f5f6;
  color: #8d9097;
}
.show {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 0;
  padding: 12px 14px 13px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: #fafafa;
}
.cap {
  color: var(--ink-2);
  font-size: 12.5px;
}
.value {
  display: block;
  max-width: 100%;
  min-height: 32px;
  color: var(--ink);
  font-family: ui-monospace, "Cascadia Mono", Consolas, "D2Coding", monospace;
  font-size: 22px;
  font-weight: 650;
  line-height: 1.45;
  letter-spacing: 1.5px;
  overflow-wrap: anywhere;
  user-select: all;
  -webkit-user-select: all;
  cursor: text;
}
.panel .safe {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--ink-2);
  font-size: 12.5px;
}
.safe svg {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 3px;
  stroke-width: 1.8;
}
.panel .state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  color: var(--ink);
  font-size: 14px;
}
.state > svg {
  flex: none;
  width: 16px;
  height: 16px;
  stroke-width: 1.8;
}
.state .dot {
  width: 16px;
  height: 16px;
}
.state.failed > svg,
.state.failed b {
  color: #96600f;
}
.num {
  margin-left: auto;
  color: var(--ink-2);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.sure b {
  display: inline-block;
  min-width: 4em;
}
.sure {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: #fafafa;
}
.row {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.row.wide > * {
  flex: 1 1 150px;
}
.foot {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px 14px;
  border-top: 1px solid var(--line);
}
.wait {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink-2);
  font-size: 12.5px;
}
.wait:first-child,
.link {
  margin-right: auto;
}
.link {
  display: inline-flex;
  flex: none;
  align-items: center;
  width: auto;
  min-width: 0;
  min-height: 38px;
  margin-top: 0;
  margin-bottom: 0;
  margin-left: -6px;
  padding: 0 6px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-2);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  text-decoration: underline;
  text-decoration-color: #c9cbd0;
  text-underline-offset: 3px;
  box-shadow: none;
  cursor: pointer;
}
.link:not(:disabled):hover {
  background: transparent;
  color: var(--ink);
}
.link:disabled {
  color: #a3a5ab;
  cursor: default;
}
.plain,
.go {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: auto;
  min-width: 72px;
  max-width: 100%;
  min-height: 38px;
  margin: 0;
  padding: 0 15px;
  border: 1px solid var(--edge);
  border-radius: 9px;
  background: #fff;
  color: var(--ink);
  font: inherit;
  font-size: 13.5px;
  font-weight: 550;
  line-height: 1.3;
  white-space: nowrap;
  box-shadow: none;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease;
}
.plain:not(:disabled):hover {
  border-color: #c9cbd0;
  background: #f5f5f6;
  color: var(--ink);
}
.plain:disabled {
  background: #fff;
  color: #a3a5ab;
  opacity: 1;
  cursor: default;
}
.plain.danger:not(:disabled) {
  color: #a3332d;
}
.plain.danger:not(:disabled):hover {
  border-color: #e3bdba;
  background: #fbf0ef;
  color: #a3332d;
}
.go {
  border-color: var(--ink);
  background: var(--ink);
  color: #fff;
}
.go:not(:disabled):hover {
  border-color: #3c4149;
  background: #3c4149;
  color: #fff;
}
.go:disabled {
  border-color: #e0e1e4;
  background: #e0e1e4;
  color: #fff;
  opacity: 1;
  cursor: default;
}
@media (max-width: 380px) {
  .head {
    padding-left: 16px;
  }
  .body {
    padding: 14px 16px 16px;
  }
  .foot {
    padding: 10px 16px 12px;
  }
  .foot :is(.plain, .go) {
    flex: 1 1 auto;
  }
  .value {
    font-size: 19px;
    letter-spacing: 1px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation-duration: 2.4s;
  }
  .plain,
  .go {
    transition: none;
  }
}
</style>

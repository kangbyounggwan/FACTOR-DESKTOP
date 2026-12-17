<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
} from "vue";
import {
  ArrowUp,
  ExternalLink,
  Mic,
  Radio,
  Square,
  Volume2,
} from "@lucide/vue";
import { clockLabel, warning } from "./state";
import type { LiveReview } from "./review";

const props = defineProps<{ review: LiveReview }>();
const session = props.review;
const state = session.state;
const id = useId();
const keyField = ref<HTMLInputElement>();
const changing = ref(false);
const confirming = ref(false);
const pending = computed(() => !!state.checking);
const active = computed(session.active);
const live = computed(() => state.phase === "live");
const label = computed(() => {
  if (active.value)
    return live.value
      ? "공유 중"
      : state.phase === "selecting"
        ? "창 선택 중"
        : state.phase === "ending"
          ? "종료 중"
          : "연결 중";
  if (state.checking === "sample") return "응답 대기 중";
  if (state.checking === "connect" || state.checking === "verify")
    return "확인 중";
  if (!state.loaded) return "불러오는 중";
  return state.verified ? "연결 확인됨" : state.saved ? "키 등록됨" : "키 필요";
});
async function change() {
  confirming.value = false;
  changing.value = true;
  await nextTick();
  keyField.value?.focus();
}
function cancel() {
  if (keyField.value) keyField.value.value = "";
  changing.value = confirming.value = false;
}
async function connect() {
  if (pending.value || !keyField.value) return;
  const key = keyField.value.value.trim();
  keyField.value.value = "";
  if (!key) {
    keyField.value.focus();
    return;
  }
  if (await session.account({ kind: "connect", key })) {
    cancel();
  } else keyField.value?.focus();
}
async function remove() {
  if (await session.account({ kind: "disconnect" })) cancel();
}
onMounted(session.load);
onBeforeUnmount(cancel);
</script>
<template>
  <section
    class="gl"
    data-testid="gemini-live"
    :aria-labelledby="id + '-heading'"
  >
    <div class="gl-title">
      <div class="gl-logo"><Radio :size="21" aria-hidden="true" /></div>
      <div class="gl-name">
        <h3 :id="id + '-heading'">Gemini Live 1</h3>
        <span class="gl-provider">Google · 실시간 화면 검토</span>
      </div>
      <div
        class="gl-state"
        :class="{ online: live || (!active && state.verified) }"
        data-testid="gemini-state"
      >
        {{ label }}
      </div>
    </div>
    <template v-if="!active && state.loaded">
      <form
        v-if="!state.saved || changing"
        class="gl-form"
        data-testid="gemini-register"
        @submit.prevent="connect"
        @keydown.esc.stop="cancel"
      >
        <div class="gl-fields">
          <label :for="id + '-key'">Gemini API 키</label>
          <button
            type="button"
            class="gl-link"
            data-testid="gemini-studio"
            :disabled="pending"
            @click="session.account({ kind: 'studio' })"
          >
            Google AI Studio 열기 <ExternalLink :size="13" />
          </button>
        </div>
        <div class="gl-row">
          <input
            ref="keyField"
            :id="id + '-key'"
            data-testid="gemini-key"
            type="password"
            placeholder="Google AI Studio에서 발급한 키"
            maxlength="512"
            autocomplete="off"
            spellcheck="false"
            autocapitalize="none"
            required
            :disabled="pending"
            :aria-describedby="id + '-key-note'"
          />
          <button
            v-if="changing"
            class="gl-secondary"
            type="button"
            :disabled="pending"
            @click="cancel"
          >
            취소
          </button>
          <button
            class="gl-primary"
            type="submit"
            data-testid="gemini-connect"
            :disabled="pending"
          >
            {{
              state.checking === "connect" ? "연결 확인 중" : "확인하고 연결"
            }}
          </button>
        </div>
        <p class="gl-sub" :id="id + '-key-note'">
          연결을 확인한 키는 이 PC의 현재 FACTOR 계정에 암호화해 저장합니다.
          지금은 화면과 음성을 공유하지 않습니다.
        </p>
      </form>
      <div
        v-else-if="confirming"
        class="gl-remove"
        role="group"
        aria-label="Gemini 연결 해제"
        @keydown.esc.stop="cancel"
      >
        <p>이 PC에서 Gemini API 키를 삭제할까요?</p>
        <button
          type="button"
          class="gl-secondary"
          :disabled="pending"
          @click="cancel"
        >
          취소
        </button>
        <button
          type="button"
          class="gl-stop"
          data-testid="gemini-remove-confirm"
          :disabled="pending"
          @click="remove"
        >
          키 삭제
        </button>
      </div>
      <template v-else>
        <p class="gl-description">
          시작하면 선택한 창을 Google에 실시간으로 공유합니다. 화면에 보이는
          개인정보도 포함될 수 있으며 API 사용료가 발생할 수 있습니다.
        </p>
        <div class="gl-start">
          <label
            ><input
              type="checkbox"
              data-testid="gemini-mic"
              v-model="state.microphone"
              :disabled="pending"
            /><Mic :size="15" />마이크</label
          >
          <label
            ><input
              type="checkbox"
              data-testid="gemini-sound"
              v-model="state.sound"
              :disabled="pending"
            /><Volume2 :size="15" />답변 듣기</label
          >
          <button
            type="button"
            class="gl-primary"
            data-testid="gemini-start"
            :disabled="pending"
            @click="session.start()"
          >
            창 선택 후 시작
          </button>
        </div>
        <p class="gl-sub">
          한 번에 최대 15분 · 종료 1분 전에 연장할 수 있습니다. 자막은 공유
          중에만 보입니다.
        </p>
        <div class="gl-links">
          <button
            type="button"
            class="gl-link"
            data-testid="gemini-verify"
            :disabled="pending"
            @click="session.account({ kind: 'verify' })"
          >
            연결 확인
          </button>
          <button
            type="button"
            class="gl-link"
            data-testid="gemini-sample"
            :disabled="pending"
            title="화면·음성 없이 Google에 짧은 인사만 요청합니다. API 사용료가 발생할 수 있습니다."
            @click="session.account({ kind: 'sample' })"
          >
            {{
              state.checking === "sample"
                ? "응답 기다리는 중"
                : "화면 없이 응답 테스트"
            }}
          </button>
          <button
            type="button"
            class="gl-link"
            data-testid="gemini-change"
            :disabled="pending"
            @click="change"
          >
            키 변경
          </button>
          <button
            type="button"
            class="gl-link"
            data-testid="gemini-remove"
            :disabled="pending"
            @click="confirming = true"
          >
            연결 해제
          </button>
        </div>
      </template>
    </template>
    <template v-else-if="active">
      <div class="gl-stream">
        <div>
          <b v-if="live" class="gl-time" data-testid="gemini-remaining"
            >{{ clockLabel(state.snapshot.remaining) }} 남음</b
          >
          <b v-else>{{
            state.phase === "selecting"
              ? "공유할 창을 선택하세요"
              : state.phase === "ending"
                ? "라이브를 종료합니다"
                : "Gemini Live 1에 연결하고 있습니다"
          }}</b>
          <div v-if="live" class="gl-sub">
            창 1개 · 마이크 {{ state.microphone ? "켬" : "끔" }} ·
            {{ state.sound ? "음성 및 자막" : "자막" }}
          </div>
        </div>
        <button
          class="gl-stop"
          type="button"
          data-testid="gemini-stop"
          @click="session.stop()"
        >
          <Square :size="11" fill="currentColor" />{{ live ? "종료" : "취소" }}
        </button>
      </div>
      <div
        v-if="warning(state.snapshot)"
        class="gl-renew"
        data-testid="gemini-renewal"
        role="status"
      >
        <span>{{
          state.snapshot.extend
            ? "만료 시 같은 창에서 새 검토를 시작합니다."
            : "잠시 후 공유가 끝납니다. 새 15분을 시작하면 이전 맥락은 이어지지 않습니다."
        }}</span>
        <button
          type="button"
          data-testid="gemini-extend"
          class="gl-secondary"
          @click="session.renew()"
        >
          {{ state.snapshot.extend ? "연장 취소" : "15분 연장" }}
        </button>
      </div>
      <template v-if="live">
        <p class="gl-caption" data-testid="gemini-caption" dir="auto">
          {{
            state.snapshot.caption ||
            "창을 살펴보고 있습니다. 궁금한 점을 물어보세요."
          }}
        </p>
        <form class="gl-row" @submit.prevent="session.ask()">
          <input
            type="text"
            v-model="state.question"
            aria-label="Gemini Live 질문"
            placeholder="이 화면에 대해 물어보세요"
            autocomplete="off"
            data-testid="gemini-question"
            maxlength="600"
            :disabled="state.sending"
            @keydown.enter="
              (e) => {
                if (e.isComposing) e.preventDefault();
              }
            "
          />
          <button
            type="submit"
            class="gl-primary gl-send"
            data-testid="gemini-send"
            aria-label="라이브 질문 보내기"
            :disabled="!state.question.trim() || state.sending"
          >
            <ArrowUp :size="17" />
          </button>
        </form>
      </template>
    </template>
    <p
      v-if="state.error"
      class="gl-error"
      role="alert"
      data-testid="gemini-error"
    >
      {{ state.error }}
    </p>
    <p
      v-else-if="state.message"
      class="gl-sub"
      role="status"
      data-testid="gemini-message"
    >
      {{ state.message }}
    </p>
  </section>
</template>
<style scoped>
.gl {
  container: gl / inline-size;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  border: 1px solid #dfe3eb;
  border-radius: 14px;
  padding: 18px 20px;
  color: #202127;
  background: white;
  font-size: 14px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.gl-title,
.gl-row,
.gl-links,
.gl-start,
.gl-remove,
.gl-stream,
.gl-fields,
.gl-renew {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.gl-title {
  gap: 12px;
}
.gl-logo {
  height: 38px;
  width: 38px;
  border-radius: 11px;
  color: #275dc2;
  background: #edf3ff;
  display: grid;
  place-items: center;
}
.gl-name {
  flex: 1 1 130px;
  min-width: 0;
}
.gl h3 {
  color: #1b1b1f;
  font-size: 16px;
  line-height: 1.4;
  margin: 0;
  font-weight: 675;
  letter-spacing: -0.35px;
}
.gl-provider,
.gl-sub,
.gl-state,
.gl-error {
  color: #616672;
  font-size: 13px;
  line-height: 1.55;
}
.gl p {
  margin: 0;
}
.gl-state {
  display: inline-flex;
  align-items: center;
  font-weight: 550;
  gap: 7px;
}
.gl-state:before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #9a9da4;
}
.gl-state.online {
  color: #16674f;
}
.gl-state.online:before {
  background: #138565;
}
.gl-form {
  display: grid;
  gap: 9px;
  padding-top: 2px;
  min-width: 0;
}
.gl-fields {
  justify-content: space-between;
}
.gl-fields label {
  font-size: 13px;
  font-weight: 600;
}
.gl button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 35px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 600;
  padding: 6px 13px;
  cursor: pointer;
  white-space: nowrap;
}
.gl button:disabled {
  cursor: default;
  opacity: 0.55;
}
.gl button:not(:disabled):hover {
  filter: brightness(0.94);
}
.gl button:focus-visible,
.gl input:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
.gl-primary {
  border: 1px solid #1e2026;
  background: #1e2026;
  color: white;
}
.gl-secondary {
  border: 1px solid #d2d6de;
  background: white;
  color: #353844;
}
.gl-stop {
  color: #aa2a27;
  background: #fff;
  border: 1px solid #e6beba;
}
.gl button.gl-link {
  background: none;
  border: none;
  color: #365789;
  font-weight: 550;
  min-height: 26px;
  padding: 2px 0;
}
.gl button.gl-link:hover {
  text-decoration: underline;
}
.gl-links {
  border-top: 1px solid #eaecf1;
  gap: 18px;
  padding-top: 8px;
}
.gl input:not([type="checkbox"]) {
  flex: 1 1 180px;
  min-width: 0;
  min-height: 39px;
  border: 1px solid #ccd2dc;
  border-radius: 9px;
  font: inherit;
  color: #222833;
  padding: 7px 11px;
  background: #fff;
}
.gl-start label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  cursor: pointer;
}
.gl-start {
  gap: 13px;
}
.gl-start input {
  accent-color: #2156bd;
  margin: 0;
  width: 16px;
  height: 16px;
}
.gl-start button,
.gl-remove p {
  margin-right: 0;
}
.gl-start button {
  margin-left: auto;
}
.gl-stream > div,
.gl-renew span,
.gl-remove p {
  flex: 1 1 130px;
}
.gl-time {
  font-variant-numeric: tabular-nums;
  font-size: 15px;
}
.gl-description,
.gl-caption {
  font-size: 14px;
  line-height: 1.7;
}
.gl-caption {
  background: #f5f7fa;
  color: #252932;
  padding: 14px;
  border-radius: 10px;
  white-space: pre-wrap;
  max-height: 172px;
  overflow: auto;
}
.gl-renew {
  background: #fff5df;
  color: #765212;
  font-size: 13px;
  border-radius: 10px;
  padding: 11px;
}
.gl button.gl-send {
  width: 36px;
  padding: 0;
  border-radius: 50%;
}
.gl-error {
  color: #a12f28;
}
@container gl (max-width:390px) {
  .gl-form input:not([type="checkbox"]) {
    flex-basis: 100%;
  }
  .gl-start button {
    margin: 0;
    flex-basis: 100%;
  }
  .gl-title {
    gap: 8px;
  }
  .gl-links {
    gap: 10px;
  }
}
</style>

<script setup lang="ts">
import { Check } from "@lucide/vue";
import { chatSizes, chatAccents, type Preferences } from "./preferences";

defineProps<{ model: Preferences; unsaved: boolean; changed: boolean }>();
const emit = defineEmits<{
  update: [changes: Partial<Preferences>];
  reset: [];
}>();

// Radio groups: Tab reaches the checked option, arrows choose and move focus.
function choose<K extends "size" | "accent">(
  event: KeyboardEvent,
  key: K,
  ids: readonly Preferences[K][],
  current: Preferences[K],
) {
  const step = {
    ArrowRight: 1,
    ArrowDown: 1,
    ArrowLeft: -1,
    ArrowUp: -1,
  }[event.key];
  const here = ids.indexOf(current);
  const index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? ids.length - 1
        : step === undefined
          ? -1
          : (here + step + ids.length) % ids.length;
  if (index < 0) return;
  event.preventDefault();
  const group = event.currentTarget as HTMLElement;
  group.querySelectorAll<HTMLElement>("[role=radio]")[index]?.focus();
  if (ids[index] !== current)
    emit("update", { [key]: ids[index] } as Partial<Preferences>);
}
</script>
<template>
  <div class="appearance" data-testid="appearance-settings">
    <p
      v-if="unsaved"
      class="error"
      role="alert"
      data-testid="preferences-error"
    >
      설정을 이 PC에 저장하지 못해 이번 창에만 적용합니다.
    </p>
    <div
      class="preview"
      data-testid="appearance-preview"
      role="group"
      aria-label="대화 미리보기"
    >
      <p class="ask"><span>생산 달성률을 알려줘</span></p>
      <p class="reply">목표 대비 78.3%를 생산했습니다.</p>
    </div>

    <section class="row">
      <h3 id="pref-size">글자 크기</h3>
      <div
        class="segments"
        role="radiogroup"
        aria-labelledby="pref-size"
        @keydown="
          choose(
            $event,
            'size',
            chatSizes.map((item) => item.id),
            model.size,
          )
        "
      >
        <button
          v-for="item in chatSizes"
          :key="item.id"
          type="button"
          role="radio"
          :aria-checked="model.size === item.id"
          :tabindex="model.size === item.id ? 0 : -1"
          :data-testid="'chat-size-' + item.id"
          :data-size="item.id"
          @click="model.size !== item.id && emit('update', { size: item.id })"
        >
          <span aria-hidden="true">가</span>{{ item.label }}
        </button>
      </div>
    </section>

    <section class="row">
      <h3 id="pref-accent">말풍선 색</h3>
      <div
        class="swatches"
        role="radiogroup"
        aria-labelledby="pref-accent"
        @keydown="
          choose(
            $event,
            'accent',
            chatAccents.map((item) => item.id),
            model.accent,
          )
        "
      >
        <button
          v-for="item in chatAccents"
          :key="item.id"
          type="button"
          role="radio"
          :aria-checked="model.accent === item.id"
          :tabindex="model.accent === item.id ? 0 : -1"
          :data-testid="'chat-accent-' + item.id"
          @click="
            model.accent !== item.id && emit('update', { accent: item.id })
          "
        >
          <i :style="{ background: item.color }" aria-hidden="true"
            ><Check :size="12" :stroke-width="3"
          /></i>
          {{ item.label }}
        </button>
      </div>
    </section>

    <section class="row">
      <div class="text">
        <h3 id="pref-typing">답변 타이핑 효과</h3>
        <p id="pref-typing-help">
          끄면 도착한 내용을 즉시 표시합니다. Windows의 동작 줄이기 설정이
          우선합니다.
        </p>
      </div>
      <button
        type="button"
        class="switch"
        role="switch"
        :aria-checked="model.typing"
        aria-labelledby="pref-typing"
        aria-describedby="pref-typing-help"
        data-testid="chat-typing"
        @click="emit('update', { typing: !model.typing })"
      >
        <i aria-hidden="true"></i>
      </button>
    </section>

    <section class="row">
      <div class="text">
        <h3 id="pref-title">할 일 알림에 제목 표시</h3>
        <p id="pref-title-help">
          끄면 상단 배너에서 내용을 숨깁니다. 시간은 계속 표시합니다.
        </p>
      </div>
      <button
        type="button"
        class="switch"
        role="switch"
        :aria-checked="model.showTitle"
        aria-labelledby="pref-title"
        aria-describedby="pref-title-help"
        data-testid="reminder-title"
        @click="emit('update', { showTitle: !model.showTitle })"
      >
        <i aria-hidden="true"></i>
      </button>
    </section>

    <section class="row end">
      <p class="note">
        이 PC의 같은 Windows 계정에서 공유합니다. 업무 대화와 할 일 알림에
        적용됩니다.
      </p>
      <button
        type="button"
        class="secondary"
        data-testid="reset-preferences"
        :disabled="!changed && !unsaved"
        @click="emit('reset')"
      >
        기본값 복원
      </button>
    </section>
  </div>
</template>
<style scoped>
.appearance {
  container: appearance / inline-size;
  color: #1b1c20;
}
h3 {
  font-size: 15px;
  line-height: 1.5;
  font-weight: 600;
  letter-spacing: -0.2px;
}
p {
  margin: 0;
  color: #62656e;
  font-size: 13px;
  line-height: 1.6;
}
.error {
  margin: -8px 0 16px;
  color: #a3332d;
  font-size: 14px;
}

/* Same shapes as the work chat, on the same white page. */
.preview {
  display: grid;
  align-content: center;
  gap: 12px;
  min-height: 132px;
  padding: 2px 0 22px;
}
.preview p {
  font-size: var(--chat-size, 15.5px);
  overflow-wrap: anywhere;
}
.ask {
  display: flex;
  justify-content: flex-end;
}
.ask span {
  max-width: 87%;
  padding: 11px 18px;
  border-radius: 23px;
  background: var(--chat-accent, #1c1c1f);
  color: #fff;
  line-height: 1.6;
  transition: background-color 0.15s;
}
.reply {
  color: #282a2e;
  line-height: 1.8;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 24px;
  min-height: 64px;
  padding: 13px 0;
  border-top: 1px solid var(--nav-line);
}
.text {
  flex: 1 1 220px;
  min-width: 0;
}
.text p {
  margin-top: 1px;
}

.segments {
  display: flex;
  padding: 3px;
  border-radius: 10px;
  background: #f1f1f2;
}
.segments button {
  gap: 6px;
  min-width: 78px;
  min-height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  color: #55585f;
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
}
.segments span {
  color: #74777f;
  font-size: 12px;
  font-weight: 600;
}
.segments [data-size="large"] span {
  font-size: 14px;
}
.segments [data-size="larger"] span {
  font-size: 16px;
}
.segments button:hover {
  color: #18191d;
}
.segments [aria-checked="true"] {
  background: #fff;
  color: #18191d;
  font-weight: 600;
  box-shadow:
    0 0 0 1px #dcdcdf,
    0 1px 2px rgb(0 0 0 / 6%);
}
.segments [aria-checked="true"] span {
  color: #18191d;
}

.swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.swatches button {
  gap: 7px;
  min-height: 34px;
  padding: 0 12px 0 8px;
  border: 1px solid transparent;
  border-radius: 17px;
  color: #55585f;
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
}
.swatches i {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: #fff;
}
.swatches svg {
  opacity: 0;
}
.swatches button:hover {
  background: #f4f4f5;
  color: #18191d;
}
.swatches [aria-checked="true"] {
  border-color: #c9c9ce;
  background: #fff;
  color: #18191d;
  font-weight: 600;
}
.swatches [aria-checked="true"] svg {
  opacity: 1;
}

.switch {
  flex: none;
  justify-content: flex-start;
  width: 40px;
  height: 24px;
  padding: 2px;
  border-radius: 12px;
  background: #c4c5ca;
  transition: background-color 0.15s;
}
.switch i {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgb(0 0 0 / 22%);
  transition: transform 0.15s;
}
.switch:hover {
  background: #adaeb5;
}
.switch[aria-checked="true"] {
  background: #1c1c1f;
}
.switch[aria-checked="true"] i {
  transform: translateX(16px);
}

.end {
  align-items: center;
}
.note {
  flex: 1 1 240px;
  min-width: 0;
}
.end .secondary {
  flex: none;
  min-height: 34px;
  font-size: 13px;
}

@container appearance (max-width: 430px) {
  .row:not(:has(.switch)) {
    flex-direction: column;
    align-items: stretch;
  }
  .segments button {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
  }
  .end .secondary {
    align-self: flex-start;
  }
  .text,
  .note {
    flex-basis: auto;
  }
  .row:has(.switch) {
    flex-wrap: nowrap;
    align-items: flex-start;
    gap: 14px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ask span,
  .switch,
  .switch i {
    transition: none;
  }
}
@media (forced-colors: active) {
  .segments [aria-checked="true"],
  .swatches [aria-checked="true"] {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
  .swatches i {
    forced-color-adjust: none;
  }
  .switch {
    border: 1px solid ButtonText;
    padding: 1px;
  }
  .switch i {
    background: ButtonText;
  }
  .switch[aria-checked="true"] {
    background: Highlight;
  }
}
</style>

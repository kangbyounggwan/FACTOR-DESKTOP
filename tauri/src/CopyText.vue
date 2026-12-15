<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { Check, Copy, X } from "@lucide/vue";
const props = defineProps<{ text: string; label: string }>();
const state = ref<"idle" | "copying" | "copied" | "manual">("idle");
const field = ref<HTMLTextAreaElement>();
const trigger = ref<HTMLButtonElement>();
let timer: ReturnType<typeof setTimeout> | undefined;
let epoch = 0;
function reset() {
  epoch++;
  clearTimeout(timer);
  state.value = "idle";
}
watch(() => props.text, reset);
onBeforeUnmount(reset);
async function copy() {
  if (!props.text || state.value === "copying") return;
  reset();
  const current = epoch;
  state.value = "copying";
  try {
    await navigator.clipboard.writeText(props.text);
    if (current !== epoch) return;
    state.value = "copied";
    timer = setTimeout(reset, 2500);
  } catch {
    if (current !== epoch) return;
    state.value = "manual";
    await nextTick();
    field.value?.focus();
    field.value?.select();
  }
}
async function close() {
  reset();
  await nextTick();
  trigger.value?.focus();
}
</script>
<template>
  <div class="copy-control">
    <button
      type="button"
      ref="trigger"
      class="copy-button"
      :aria-label="label"
      :title="label"
      :disabled="!text || state === 'copying'"
      @click="copy"
    >
      <component :is="state === 'copied' ? Check : Copy" :size="15" />
      <span role="status">{{
        state === "copied" ? "복사했습니다" : label
      }}</span>
    </button>
    <div
      v-if="state === 'manual'"
      class="manual"
      @keydown.esc.stop.prevent="close"
    >
      <label
        >선택된 내용을 Ctrl+C로 복사하세요.
        <textarea
          ref="field"
          :value="text"
          rows="5"
          spellcheck="false"
          readonly
          @click="field?.select()"
        />
      </label>
      <button class="secondary" type="button" @click="close">
        <X :size="14" />닫기
      </button>
    </div>
  </div>
</template>
<style scoped>
.copy-control {
  min-width: 0;
}
.copy-button {
  min-height: 32px;
  color: var(--blue);
  font-size: 13px;
  gap: 6px;
  padding: 3px 0;
}
.manual {
  padding: 12px;
  background: #f2f6fb;
  border-radius: 6px;
  width: 100%;
  min-width: min(340px, 100%);
}
.manual label {
  font-size: 13px;
}
.manual textarea {
  font-size: 13px;
}
.manual button {
  margin-top: 8px;
  min-height: 32px;
}
</style>

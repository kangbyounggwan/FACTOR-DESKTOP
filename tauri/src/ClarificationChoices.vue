<script setup lang="ts">
import { ref } from "vue";
import { Check, PencilLine, Undo2 } from "@lucide/vue";
import type { Clarifying } from "./clarification";

defineProps<{
  ask: Clarifying;
  answer: string;
  active: boolean;
  draft: string;
  busy: boolean;
}>();
const emit = defineEmits<{
  choose: [label: string];
  toggle: [];
}>();
const group = ref<HTMLElement>();
function navigate(e: KeyboardEvent) {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const buttons = Array.from(
    group.value?.querySelectorAll("button:not(:disabled)") || [],
  );
  const index = buttons.indexOf(e.target as HTMLButtonElement);
  if (index < 0) return;
  const last = buttons.length - 1;
  const next = (
    {
      ArrowDown: (index + 1) % buttons.length,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    } as Record<string, number>
  )[e.key];
  if (next === undefined) return;
  e.preventDefault();
  (buttons[next] as HTMLButtonElement).focus();
}
</script>

<template>
  <div class="clarify" data-testid="clarification" :data-kind="ask.spec.kind">
    <p v-if="!answer.includes(ask.spec.prompt)" class="answer-text prompt">
      {{ ask.spec.prompt }}
    </p>
    <template
      v-if="active && ask.status === 'waiting' && ask.spec.options.length"
    >
      <div
        class="options"
        role="group"
        ref="group"
        :aria-label="ask.spec.prompt"
        @keydown="navigate"
      >
        <button
          v-for="(item, i) in ask.spec.options"
          :key="i"
          type="button"
          class="option"
          :aria-pressed="draft === item.label"
          :data-testid="'clarify-option-' + i"
          :disabled="busy"
          @click="emit('choose', item.label)"
        >
          <span class="number" aria-hidden="true">{{ i + 1 }}</span>
          <span class="option-copy">
            <span class="label">{{ item.label }}</span>
            <span v-if="item.hint" class="explain">{{ item.hint }}</span>
          </span>
          <Check v-if="draft === item.label" :size="17" aria-hidden="true" />
        </button>
      </div>
      <div class="controls">
        <button
          type="button"
          data-testid="clarify-write"
          :disabled="busy"
          @click="emit('choose', '')"
        >
          <PencilLine :size="15" aria-hidden="true" />직접 답하기
        </button>
        <button
          type="button"
          data-testid="clarify-skip"
          :disabled="busy"
          @click="emit('toggle')"
        >
          건너뛰기
        </button>
      </div>
    </template>
    <div v-else-if="active && ask.status === 'skipped'" class="controls">
      <button
        type="button"
        data-testid="clarify-resume"
        :disabled="busy"
        @click="emit('toggle')"
      >
        <Undo2 :size="15" aria-hidden="true" />다시 답하기
      </button>
    </div>
  </div>
</template>

<style scoped>
.clarify {
  max-width: 560px;
  color: #202125;
  font-size: var(--chat-size, 15px);
  white-space: normal;
  overflow-wrap: anywhere;
  container-type: inline-size;
}
.prompt {
  margin: 5px 0 0;
}
.options {
  margin-top: 13px;
  border: 1px solid #e2e3e6;
  border-radius: 16px;
  overflow: hidden;
}
.clarify button {
  display: flex;
  align-items: center;
  color: inherit;
  background: transparent;
  border: 0;
  font: inherit;
  border-radius: 0;
  text-align: left;
}
.option {
  width: 100%;
  padding: 13px 16px;
  gap: 13px;
  min-height: 52px;
}
.option + .option {
  border-top: 1px solid #ededee;
}
.option:hover {
  background: #f7f7f8;
}
.option[aria-pressed="true"] {
  background: #f2f3f5;
}
.option:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: -3px;
  border-radius: 10px;
}
.number {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex: none;
  border: 1px solid #dbdcdf;
  border-radius: 7px;
  background: #fff;
  color: #585b62;
  font-size: 0.84em;
  font-weight: 500;
}
[aria-pressed="true"] .number {
  background: #232428;
  color: white;
  border-color: #232428;
}
.option-copy {
  flex: 1;
  min-width: 0;
  line-height: 1.5;
}
.label {
  font-weight: 570;
  letter-spacing: -0.015em;
}
.explain {
  display: block;
  color: #676a71;
  font-size: 0.9em;
  margin-top: 2px;
}
.controls {
  margin: 6px 0 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  color: #62656c;
  font-size: 0.9em;
}
.controls button {
  padding: 7px;
  gap: 6px;
  min-height: 34px;
  border-radius: 8px;
}
.controls button:hover {
  background: #f5f5f5;
  color: #151619;
}
@container (max-width: 370px) {
  .option {
    gap: 9px;
    padding: 10px;
  }
}
@media (max-height: 680px) {
  .options {
    margin-top: 9px;
  }
  .option {
    padding-block: 7px;
  }
  .controls {
    margin-top: 2px;
  }
}
@media print {
  .controls,
  .options {
    display: none;
  }
}
</style>

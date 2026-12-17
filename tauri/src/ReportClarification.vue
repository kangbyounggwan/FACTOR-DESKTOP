<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { CalendarDays, Check, CornerDownLeft, Undo2 } from "@lucide/vue";
import { clarificationDraft, type Clarification } from "./legacy-schema.mjs";
import { businessText } from "./business-copy.mjs";

const props = defineProps<{
  fields: Clarification;
  question: string;
  draft: string;
  busy: boolean;
}>();
const emit = defineEmits<{ choose: [text: string]; undo: [text: string] }>();
const uid = useId();
const index = ref<number>();
const date = ref("");
const staged = ref("");
const today = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const max = ref(today());
const pending = computed(() => !!date.value || index.value !== undefined);
const preview = computed(() => {
  const line = clarificationDraft(
    props.fields,
    props.question,
    index.value,
    date.value,
    max.value,
  );
  return line && line === businessText(line) ? line : undefined;
});
const inserted = computed(() => !!staged.value && props.draft === staged.value);
const occupied = computed(() => !!props.draft.trim() && !inserted.value);
watch(
  () => props.draft,
  (draft) => {
    if (staged.value !== draft) staged.value = "";
  },
);
function apply() {
  max.value = today();
  if (props.busy || occupied.value || !preview.value || inserted.value) return;
  staged.value = preview.value;
  emit("choose", preview.value);
}
function undo() {
  if (props.busy) return;
  if (inserted.value) emit("undo", staged.value);
  staged.value = "";
  index.value = undefined;
  date.value = "";
}
</script>
<template>
  <section
    class="clarify"
    data-testid="report-clarification"
    :aria-labelledby="uid + '-title'"
  >
    <h3 :id="uid + '-title'">조회 조건 확인</h3>
    <div
      v-if="fields.options.length"
      class="items"
      role="group"
      aria-label="조회 조건"
    >
      <button
        v-for="(opt, i) in fields.options"
        type="button"
        :key="i"
        :data-testid="'clarify-option-' + i"
        :disabled="busy || inserted"
        :aria-pressed="index === i"
        @click="index = i === index ? undefined : i"
      >
        <span
          ><b>{{ opt.label }}</b
          ><small v-if="opt.hint">{{ opt.hint }}</small></span
        >
        <Check v-if="i === index" :size="16" />
      </button>
    </div>
    <label v-if="fields.date !== null"
      ><CalendarDays :size="16" />조회 날짜
      <input
        type="date"
        v-model="date"
        :disabled="busy || inserted"
        :max="max"
        @focus="max = today()"
        data-testid="clarify-date"
      />
    </label>
    <div
      v-if="pending && preview"
      class="prepared"
      data-testid="clarify-preview"
    >
      {{ preview }}
    </div>
    <p v-if="pending && !preview" role="alert">
      {{
        date
          ? "오늘까지의 날짜와 조회 조건을 확인해 주세요."
          : "선택한 조건으로 질문을 만들 수 없습니다. 직접 입력해 주세요."
      }}
    </p>
    <p v-else role="status">
      {{
        inserted
          ? "입력창에 담았습니다. 확인한 뒤 전송하세요."
          : occupied
            ? "작성 중인 내용이 있습니다. 입력창을 비우면 선택한 조건을 담을 수 있습니다."
            : "조건을 고른 뒤 질문을 확인해 주세요."
      }}
    </p>
    <footer>
      <button
        v-if="pending"
        type="button"
        :disabled="busy"
        data-testid="clarify-undo"
        @click="undo"
      >
        <Undo2 :size="14" />선택 취소
      </button>
      <button
        type="button"
        class="put"
        :disabled="busy || occupied || inserted || !preview"
        @click="apply"
        data-testid="clarify-apply"
      >
        <CornerDownLeft :size="15" />입력창에 넣기
      </button>
    </footer>
  </section>
</template>
<style scoped>
.clarify {
  border: 1px solid #e4e4e6;
  border-radius: 16px;
  padding: 18px;
  margin-block: 14px;
  max-width: 596px;
  white-space: normal;
  overflow-wrap: anywhere;
  min-width: 0;
  color: #1b1c20;
}
h3 {
  font-size: 16px;
  font-weight: 630;
}
.items,
footer,
label {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 12px;
}
button {
  font-size: 14px;
  min-height: 36px;
  padding: 7px 12px;
  border-radius: 10px;
  gap: 6px;
}
.items button {
  border: 1px solid #e0e1e4;
  max-width: 100%;
}
.items button:has(small) {
  flex: 1 1 100%;
  justify-content: space-between;
}
button:hover:not(:disabled) {
  color: inherit;
  background: #f5f5f6;
}
.items button[aria-pressed="true"] {
  border-color: #303135;
  background: #f5f5f6;
  opacity: 1;
}
b {
  font-weight: 560;
}
small,
p {
  font-size: 13px;
  color: #606369;
}
label {
  color: inherit;
}
input {
  max-width: 100%;
  width: auto;
  margin: 0;
  padding: 6px 10px;
  border: 1px solid #d8dadd;
}
.prepared {
  padding: 11px 13px;
  border-radius: 9px;
  background: #f5f6f7;
  color: #26272b;
  margin-top: 14px;
}
p {
  margin-top: 10px;
  line-height: 1.55;
}
p[role="alert"] {
  color: #9f3326;
}
footer {
  justify-content: flex-end;
  margin-top: 9px;
}
.put {
  color: white;
  background: #1c1d20;
}
.put:hover:not(:disabled) {
  background: #38393e;
  color: white;
}
@media print {
  .clarify {
    display: none;
  }
}
</style>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, watch } from "vue";
import { glossaryDraft } from "./legacy-schema.mjs";
import { Check, ChevronLeft, ChevronRight, Undo2 } from "@lucide/vue";
import type { GlossaryCheck } from "./graph-preview";

const props = defineProps<{
  checks: GlossaryCheck[];
  busy: boolean;
  draft: string;
}>();
const emit = defineEmits<{
  choose: [index: number, answer: "yes" | "no" | "other", text?: string];
  undo: [draft: string];
}>();

const LIMIT = 300;
type Mark = "" | "yes" | "no" | "other" | "unsure";
interface Row {
  mark: Mark;
  writing: boolean;
  text: string;
}
// Kept by position: the parent renders one fixed list per answer.
const rows = reactive<Row[]>([]);
const current = ref(0);
const waiting = computed(() => rows.filter((r) => r.mark === "unsure").length);
const blank: Readonly<Row> = { mark: "", writing: false, text: "" };
watch(
  () => props.checks,
  (checks) => {
    current.value = 0;
    rows.splice(0, rows.length, ...checks.map(() => ({ ...blank })));
  },
  { immediate: true },
);
const row = (i: number): Row => rows[i] ?? blank;
const id = useId();
function visit(i: number) {
  if (props.busy || i < 0 || i >= rows.length) return;
  current.value = i;
  void nextTick(() => document.getElementById(id + "-q-" + i)?.focus());
}
function undo(i: number) {
  if (props.busy) return;
  const r = row(i);
  if (!r.mark) return;
  if (r.mark !== "unsure") {
    const text = glossaryDraft(props.checks[i], r.mark, r.text);
    if (!text || props.draft !== text) return;
    emit("undo", text);
  }
  r.mark = "";
  void nextTick(() => document.getElementById(id + "-q-" + i)?.focus());
}

const least = (c: GlossaryCheck) => (c.kind === "join" ? 2 : 4);
const size = (i: number) =>
  [...row(i).text.trim().replace(/\s+/gu, " ")].length;
const ready = (c: GlossaryCheck, i: number) =>
  row(i).text.length <= LIMIT && !!glossaryDraft(c, "other", row(i).text);

watch(
  () => props.draft,
  (draft) => {
    rows.forEach((r, i) => {
      if (
        r.mark &&
        r.mark !== "unsure" &&
        glossaryDraft(props.checks[i], r.mark, r.text) !== draft
      )
        r.mark = "";
    });
  },
);
function inComposer(i: number) {
  const mark = row(i).mark;
  return !!mark && mark !== "unsure";
}

function answer(i: number, value: "yes" | "no") {
  if (props.busy) return;
  const r = row(i);
  const draft = glossaryDraft(props.checks[i], value);
  if (!draft) return;
  if (props.draft.trim() && draft !== props.draft) {
    emit("choose", i, value);
    return;
  }
  r.mark = value;
  r.writing = false;
  emit("choose", i, value);
}
// Nothing is drafted or sent: the person is asked to come back with an answer.
function unsure(i: number) {
  if (props.busy) return;
  const r = row(i);
  r.mark = "unsure";
  r.writing = false;
}
function write(i: number) {
  if (props.busy) return;
  row(i).writing = true;
  void nextTick(() => document.getElementById(id + "-text-" + i)?.focus());
}
function cancel(i: number) {
  row(i).writing = false;
  void nextTick(() => document.getElementById(id + "-other-" + i)?.focus());
}
function apply(c: GlossaryCheck, i: number) {
  if (props.busy || !ready(c, i)) return;
  const r = row(i);
  const draft = glossaryDraft(c, "other", r.text);
  if (props.draft.trim() && draft !== props.draft) {
    emit("choose", i, "other", r.text.trim());
    return;
  }
  r.mark = "other";
  r.writing = false;
  emit("choose", i, "other", r.text.trim());
}
// Read on every input event so the count follows Hangul while it is composed.
function typed(i: number, e: Event) {
  row(i).text = (e.target as HTMLTextAreaElement).value;
}
function keys(c: GlossaryCheck, i: number, e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    cancel(i);
  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    apply(c, i);
  }
}
</script>
<template>
  <section
    v-if="checks.length"
    class="gc"
    data-testid="glossary-checks"
    :aria-labelledby="id + '-title'"
  >
    <header class="gc-head">
      <div class="gc-title">
        <h3 :id="id + '-title'">리포트에 쓰인 기준 확인</h3>
        <span
          v-if="checks.length > 1"
          role="status"
          data-testid="glossary-step"
        >
          {{ current + 1 }} / {{ checks.length }}
          <template v-if="waiting">· 보류 {{ waiting }}</template>
        </span>
      </div>
      <p>
        답변은 한 번에 하나씩 입력창에 담습니다. 전송하면 리포트 용어 사전에
        반영됩니다.
      </p>
      <div
        v-if="checks.length > 1"
        role="group"
        aria-label="확인할 기준 선택"
        class="gc-pages"
      >
        <button
          type="button"
          title="이전 문항"
          :disabled="busy || !current"
          data-testid="glossary-prev"
          @click="visit(current - 1)"
        >
          <ChevronLeft :size="16" />
        </button>
        <button
          v-for="(item, i) in checks"
          :key="i"
          type="button"
          :aria-current="current === i ? 'step' : undefined"
          :aria-label="
            i +
            1 +
            '번 ' +
            item.question +
            (row(i).mark === 'unsure'
              ? ' 보류'
              : inComposer(i)
                ? ' 입력 중'
                : '')
          "
          :data-testid="'glossary-page-' + i"
          :disabled="busy"
          @click="visit(i)"
        >
          {{ i + 1 }}<Check v-if="inComposer(i)" :size="13" /><span
            v-else-if="row(i).mark === 'unsure'"
            >·</span
          >
        </button>
        <button
          type="button"
          title="다음 문항"
          :disabled="busy || current === checks.length - 1"
          data-testid="glossary-next"
          @click="visit(current + 1)"
        >
          <ChevronRight :size="16" />
        </button>
      </div>
    </header>
    <ol class="gc-items">
      <li
        v-for="(c, i) in checks"
        v-show="i === current"
        :key="i"
        class="gc-item"
        :data-testid="'glossary-item-' + i"
      >
        <p class="gc-subject">
          <span class="gc-kind">{{
            c.kind === "join" ? "자료 연결" : "용어 정의"
          }}</span>
          <strong v-if="c.kind === 'term'">{{ c.subject }}</strong>
        </p>
        <p :id="id + '-q-' + i" class="gc-question" tabindex="-1">
          {{ c.question }}
        </p>
        <p v-if="c.detail" class="gc-detail" :data-kind="c.kind">
          {{ c.detail }}
        </p>

        <div class="gc-answers" role="group" :aria-labelledby="id + '-q-' + i">
          <button
            type="button"
            class="gc-yes"
            :disabled="busy || inComposer(i)"
            :aria-pressed="row(i).mark === 'yes'"
            :data-testid="'glossary-yes-' + i"
            @click="answer(i, 'yes')"
          >
            <Check
              v-if="row(i).mark === 'yes'"
              :size="15"
              aria-hidden="true"
            />맞아요
          </button>
          <button
            v-if="c.kind === 'join'"
            type="button"
            :disabled="busy || inComposer(i)"
            :aria-pressed="row(i).mark === 'no'"
            :data-testid="'glossary-no-' + i"
            @click="answer(i, 'no')"
          >
            <Check
              v-if="row(i).mark === 'no'"
              :size="15"
              aria-hidden="true"
            />아니에요
          </button>
          <button
            :id="id + '-other-' + i"
            type="button"
            :disabled="busy || inComposer(i)"
            :aria-pressed="row(i).mark === 'other'"
            :aria-expanded="row(i).writing"
            :aria-controls="id + '-form-' + i"
            :data-testid="'glossary-other-' + i"
            @click="row(i).writing ? cancel(i) : write(i)"
          >
            <Check
              v-if="row(i).mark === 'other'"
              :size="15"
              aria-hidden="true"
            />{{ c.kind === "join" ? "의견 적기" : "다르게 봐야 해요" }}
          </button>
          <button
            type="button"
            class="gc-unsure"
            :disabled="busy || inComposer(i)"
            :aria-pressed="row(i).mark === 'unsure'"
            :data-testid="'glossary-unsure-' + i"
            @click="unsure(i)"
          >
            잘 모르겠어요
          </button>
        </div>

        <div v-show="row(i).writing" :id="id + '-form-' + i" class="gc-form">
          <label :for="id + '-text-' + i">{{
            c.kind === "join"
              ? "연결에 대한 의견을 적어 주세요"
              : "어떻게 봐야 하는지 적어 주세요"
          }}</label>
          <textarea
            :id="id + '-text-' + i"
            rows="3"
            :maxlength="LIMIT"
            :value="row(i).text"
            :disabled="busy"
            :aria-describedby="id + '-count-' + i"
            :data-testid="'glossary-text-' + i"
            @input="typed(i, $event)"
            @keydown="keys(c, i, $event)"
          ></textarea>
          <div class="gc-form-foot">
            <p :id="id + '-count-' + i" class="gc-count">
              {{ least(c) }}자 이상 {{ LIMIT }}자 이하 · {{ size(i) }}/{{
                LIMIT
              }}
              <span v-if="size(i) >= least(c) && !ready(c, i)"
                >표시할 수 없는 문자를 지워 주세요.</span
              >
            </p>
            <div class="gc-form-actions">
              <button type="button" :disabled="busy" @click="cancel(i)">
                취소
              </button>
              <button
                type="button"
                class="gc-apply"
                :disabled="busy || !ready(c, i)"
                :data-testid="'glossary-apply-' + i"
                @click="apply(c, i)"
              >
                입력창에 넣기
              </button>
            </div>
          </div>
        </div>

        <p class="gc-status" role="status" :data-mark="row(i).mark">
          <template v-if="row(i).mark === 'unsure'"
            >담당자 확인 뒤 답해 주세요. 확인되면 다시 선택할 수
            있습니다.</template
          >
          <template v-else-if="row(i).mark"
            >입력창에서 답을 확인한 뒤 전송하세요.</template
          >
          <button
            v-if="row(i).mark"
            :disabled="busy"
            class="gc-undo"
            type="button"
            :data-testid="'glossary-undo-' + i"
            @click="undo(i)"
          >
            <Undo2 :size="14" />{{ inComposer(i) ? "선택 취소" : "보류 취소" }}
          </button>
        </p>
      </li>
    </ol>
  </section>
</template>
<style scoped>
.gc {
  --gc-ink: #1b1c20;
  --gc-body: #2f3237;
  --gc-soft: #5f636b;
  --gc-rule: var(--nav-line, #e5e5e5);
  --gc-edge: #d9dade;
  container: glossary / inline-size;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  margin: 16px 0 6px;
  border: 1px solid var(--gc-edge);
  border-radius: 12px;
  background: #fff;
  color: var(--gc-body);
  font-size: calc(var(--chat-size, 15.5px) - 1px);
  line-height: 1.65;
  white-space: normal;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
.gc :is(h3, p, ol, li, label) {
  margin: 0;
  padding: 0;
}
.gc-head {
  padding: 13px 18px 12px;
  border-bottom: 1px solid var(--gc-rule);
  background: var(--panel-bg, #fafafa);
  border-radius: 11px 11px 0 0;
}
.gc-head h3 {
  color: var(--gc-ink);
  font-size: 14.5px;
  font-weight: 650;
  line-height: 1.5;
}
.gc-title,
.gc-pages,
.gc .gc-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
}
.gc-title {
  justify-content: space-between;
  font-size: 13px;
  color: var(--gc-soft);
}
.gc-pages {
  margin-top: 10px;
  gap: 5px;
}
.gc .gc-pages button {
  min-width: 32px;
  min-height: 32px;
  padding: 4px 7px;
  border-color: transparent;
  background: transparent;
  gap: 2px;
}
.gc .gc-pages [aria-current="step"] {
  background: var(--gc-ink);
  color: white;
}
.gc button.gc-undo {
  border-color: transparent;
  color: var(--gc-ink);
  padding: 3px 6px;
  font-size: 13px;
  min-height: 30px;
}
.gc-question:focus {
  outline: none;
}
.gc-head p {
  margin-top: 1px;
  color: var(--gc-soft);
  font-size: 13px;
  line-height: 1.6;
}
.gc-items {
  list-style: none;
}
.gc .gc-item {
  padding: 14px 18px 15px;
}
.gc .gc-subject {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 8px;
  color: var(--gc-ink);
  font-size: 13px;
  line-height: 1.6;
}
.gc-kind {
  color: var(--gc-soft);
  font-weight: 600;
}
.gc-subject strong {
  min-width: 0;
  font-weight: 650;
}
.gc .gc-question {
  margin-top: 2px;
  color: var(--gc-ink);
  font-size: inherit;
  font-weight: 550;
  line-height: 1.65;
  white-space: pre-line;
}
.gc .gc-detail {
  margin-top: 7px;
  padding: 8px 12px;
  border-radius: 8px;
  background: #f5f5f6;
  color: var(--gc-body);
  font-size: 13.5px;
  line-height: 1.65;
  white-space: pre-line;
}
.gc-detail[data-kind="join"] {
  font-variant-numeric: tabular-nums;
  word-break: break-all;
}

.gc-answers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 11px;
}
.gc button {
  gap: 5px;
  min-height: 34px;
  min-width: 0;
  padding: 5px 13px;
  border: 1px solid #cfd1d6;
  border-radius: 8px;
  background: #fff;
  color: var(--gc-ink);
  font-size: 13.5px;
  font-weight: 550;
  line-height: 1.4;
  text-align: center;
  white-space: normal;
}
.gc button:not(:disabled):hover {
  border-color: #8f939c;
  background: var(--panel-bg, #fafafa);
  color: var(--gc-ink);
}
.gc button.gc-yes {
  border-color: var(--gc-ink);
}
.gc button.gc-unsure {
  border-color: transparent;
  color: var(--gc-soft);
  font-weight: 500;
}
.gc button.gc-unsure:not(:disabled):hover {
  border-color: #cfd1d6;
}
.gc button[aria-pressed="true"],
.gc button[aria-pressed="true"]:not(:disabled):hover {
  border-color: var(--gc-ink);
  background: var(--gc-ink);
  color: #fff;
}
.gc button.gc-unsure[aria-pressed="true"],
.gc button.gc-unsure[aria-pressed="true"]:not(:disabled):hover {
  border-color: #cfd1d6;
  background: #f0f0f2;
  color: var(--gc-ink);
}

.gc-form {
  margin-top: 11px;
}
.gc-form label {
  display: block;
  color: var(--gc-body);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.6;
}
.gc textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: 76px;
  max-height: 220px;
  margin: 5px 0 0;
  padding: 9px 12px;
  border: 1px solid #b9bcc3;
  border-radius: 8px;
  background: #fff;
  color: var(--gc-ink);
  font-size: 14px;
  line-height: 1.6;
  resize: vertical;
  white-space: pre-wrap;
}
.gc textarea:focus {
  outline-offset: 1px;
}
.gc-form-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  margin-top: 7px;
}
.gc .gc-count {
  color: var(--gc-soft);
  font-size: 12.5px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.gc-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
}
.gc button.gc-apply {
  border-color: var(--gc-ink);
  background: var(--gc-ink);
  color: #fff;
}
.gc button.gc-apply:not(:disabled):hover {
  background: #33353b;
  color: #fff;
}
.gc .gc-status {
  color: var(--gc-soft);
  font-size: 13px;
  line-height: 1.6;
}
.gc-status:not([data-mark=""]) {
  margin-top: 8px;
}
.gc .gc-status[data-mark="unsure"] {
  color: #8a4b08;
}

@container glossary (max-width: 400px) {
  .gc-head,
  .gc .gc-item {
    padding-inline: 14px;
  }
  .gc-answers {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .gc-form-actions {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    width: 100%;
  }
}
@media (forced-colors: active) {
  .gc button[aria-pressed="true"] {
    border-width: 2px;
  }
}
@media print {
  .gc {
    --gc-ink: #000;
    --gc-body: #111;
    --gc-soft: #333;
    --gc-rule: #b5b5b5;
    --gc-edge: #888;
  }
  .gc-head,
  .gc .gc-detail {
    background: none;
  }
  .gc .gc-detail {
    padding-inline: 0;
  }
  .gc .gc-item {
    display: list-item !important;
    break-inside: avoid;
  }
  /* Paper keeps the questions; answering happens on screen. */
  .gc-head p,
  .gc-pages,
  .gc-title span,
  .gc-answers,
  .gc-form,
  .gc-status {
    display: none !important;
  }
}
</style>

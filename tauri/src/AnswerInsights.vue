<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { ChevronDown, CornerDownLeft } from "@lucide/vue";
import type { AnswerInsight } from "./answer-insights";

const props = defineProps<{
  insight: AnswerInsight;
  part: "lead" | "context";
  busy: boolean;
  latest: boolean;
}>();
const emit = defineEmits<{ choose: [text: string] }>();

// Text is shown exactly as given. Blank entries are only left out.
const filled = (s: unknown): s is string =>
  typeof s === "string" && s.trim() !== "";
const lines = (list: string[] | undefined) => (list ?? []).filter(filled);

const summary = computed(() =>
  filled(props.insight.summary) ? props.insight.summary : "",
);
const metrics = computed(() =>
  (props.insight.metrics ?? [])
    .filter((m) => m && filled(m.label) && filled(m.value))
    .slice(0, 3),
);
const observations = computed(() => lines(props.insight.observations));
const cautions = computed(() => lines(props.insight.cautions));
const evidence = computed(() =>
  (props.insight.evidence ?? []).filter(
    (e) => e && filled(e.label) && filled(e.value),
  ),
);
// Suggestions belong to the newest answer only; older turns stay read-only.
const questions = computed(() =>
  props.latest ? lines(props.insight.questions) : [],
);

const showLead = computed(() => !!summary.value || metrics.value.length > 0);
const showContext = computed(
  () =>
    observations.value.length +
      cautions.value.length +
      evidence.value.length +
      questions.value.length >
    0,
);

// One or two basis rows are cheaper to read than to unfold.
const foldable = computed(() => evidence.value.length > 2);
const unfolded = ref(false);
const id = useId();

function choose(text: string) {
  if (props.busy || !props.latest) return;
  emit("choose", text);
}
</script>
<template>
  <section
    v-if="part === 'lead' && showLead"
    class="ins ins-lead"
    data-testid="answer-lead"
    aria-label="핵심 요약"
  >
    <p v-if="summary" class="ins-summary">{{ summary }}</p>
    <dl
      v-if="metrics.length"
      class="ins-metrics"
      :data-count="metrics.length"
      data-testid="answer-metrics"
    >
      <div v-for="(m, i) in metrics" :key="i" class="ins-metric">
        <dt>{{ m.label }}</dt>
        <dd class="ins-value">{{ m.value }}</dd>
        <dd v-if="filled(m.detail)" class="ins-detail">{{ m.detail }}</dd>
      </div>
    </dl>
  </section>

  <section
    v-else-if="part === 'context' && showContext"
    class="ins ins-context"
    data-testid="answer-context"
    aria-label="해석과 근거"
  >
    <div
      v-if="observations.length"
      class="ins-group"
      data-testid="answer-observations"
    >
      <h4 :id="id + '-o'">해석</h4>
      <ul class="ins-list" :aria-labelledby="id + '-o'">
        <li v-for="(s, i) in observations" :key="i">{{ s }}</li>
      </ul>
    </div>

    <div
      v-if="cautions.length"
      class="ins-group ins-caution"
      data-testid="answer-cautions"
    >
      <h4 :id="id + '-c'">주의</h4>
      <ul class="ins-list" :aria-labelledby="id + '-c'">
        <li v-for="(s, i) in cautions" :key="i">{{ s }}</li>
      </ul>
    </div>

    <div
      v-if="evidence.length"
      class="ins-group ins-evidence"
      data-testid="answer-evidence"
    >
      <h4 :id="id + '-e'">출처와 기준</h4>
      <div class="ins-body">
        <button
          v-if="foldable"
          type="button"
          class="ins-fold"
          data-testid="answer-evidence-toggle"
          :aria-expanded="unfolded"
          :aria-controls="id + '-basis'"
          @click="unfolded = !unfolded"
        >
          {{ unfolded ? "접기" : evidence.length + "개 항목 보기" }}
          <ChevronDown :size="15" aria-hidden="true" />
        </button>
        <dl
          v-show="!foldable || unfolded"
          :id="id + '-basis'"
          class="ins-basis"
          :aria-labelledby="id + '-e'"
        >
          <div v-for="(e, i) in evidence" :key="i">
            <dt>{{ e.label }}</dt>
            <dd>{{ e.value }}</dd>
          </div>
        </dl>
      </div>
    </div>

    <div
      v-if="questions.length"
      class="ins-group ins-next"
      role="group"
      :aria-labelledby="id + '-q'"
      :aria-describedby="id + '-hint'"
      data-testid="answer-questions"
    >
      <h4 :id="id + '-q'">이어서 확인</h4>
      <div class="ins-body">
        <ul class="ins-asks">
          <li v-for="(q, i) in questions" :key="i">
            <button
              type="button"
              :disabled="busy"
              :data-testid="'answer-question-' + i"
              @click="choose(q)"
            >
              <span>{{ q }}</span>
              <CornerDownLeft :size="15" aria-hidden="true" />
            </button>
          </li>
        </ul>
        <p :id="id + '-hint'" class="ins-hint">
          선택하면 입력창에 채워집니다. 내용을 확인한 뒤 전송하세요.
        </p>
      </div>
    </div>
  </section>
</template>
<style scoped>
.ins {
  --ins-ink: #1b1c20;
  --ins-body: #2f3237;
  --ins-soft: #5f636b;
  --ins-rule: var(--nav-line, #e5e5e5);
  --ins-size: var(--chat-size, 15.5px);
  container: insight / inline-size;
  min-width: 0;
  max-width: 100%;
  color: var(--ins-body);
  font-size: var(--ins-size);
  white-space: normal;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
.ins :is(p, h4, ul, dl, dt, dd, li) {
  margin: 0;
  padding: 0;
}
.ins :is(dt, li) {
  color: inherit;
}
.ins ul {
  list-style: none;
}

/* Lead: the answer's opening sentence, then at most three figures. */
.ins-lead {
  margin: 0 0 18px;
}
.ins-summary {
  color: var(--ins-ink);
  font-size: var(--ins-size);
  font-weight: 550;
  line-height: 1.75;
  white-space: pre-line;
}
.ins-metrics {
  display: flex;
  gap: 0;
  margin: 12px 0 0;
  border-block: 1px solid var(--ins-rule);
  font-variant-numeric: tabular-nums;
}
.ins-metric {
  flex: 1 1 0;
  min-width: 0;
  padding: 11px 18px 12px;
  border-left: 1px solid var(--ins-rule);
}
.ins-metric:first-child {
  padding-left: 0;
  border-left: 0;
}
.ins-metric:last-child {
  padding-right: 0;
}
.ins-metric dt {
  color: var(--ins-soft);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.5;
}
.ins-value {
  margin-top: 1px;
  color: var(--ins-ink);
  font-size: 19px;
  font-weight: 650;
  line-height: 1.4;
  letter-spacing: -0.01em;
}
.ins-detail {
  margin-top: 2px;
  color: var(--ins-soft);
  font-size: 12.5px;
  line-height: 1.55;
}
/* A lone figure reads as one line, not as an empty band. */
.ins-metrics[data-count="1"] .ins-metric {
  display: flex;
  flex-wrap: wrap;
  gap: 0 14px;
  align-items: baseline;
  padding-block: 9px;
}
.ins-metrics[data-count="1"] .ins-value {
  margin: 0;
  font-size: 17px;
}
.ins-metrics[data-count="1"] .ins-detail {
  flex-basis: 100%;
}
@container insight (max-width: 520px) {
  .ins-metrics {
    display: block;
  }
  .ins-metrics .ins-metric {
    /* Label and figure share a line; long ones fall onto their own. */
    display: flex;
    flex-wrap: wrap;
    gap: 0 14px;
    align-items: baseline;
    padding: 8px 0;
    border-left: 0;
    border-top: 1px solid var(--ins-rule);
  }
  .ins-metrics .ins-metric:first-child {
    border-top: 0;
  }
  .ins-metrics .ins-value {
    margin: 0 0 0 auto;
    font-size: 16.5px;
    text-align: right;
  }
  .ins-metrics .ins-detail {
    flex-basis: 100%;
  }
}

/* Context: reading, cautions, basis and next steps as one quiet column. */
.ins-context {
  display: grid;
  gap: 14px;
  margin: 18px 0 4px;
  font-size: calc(var(--ins-size) - 1px);
  line-height: 1.7;
}
.ins-group {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  column-gap: 16px;
  align-items: baseline;
  min-width: 0;
}
.ins-group h4 {
  color: var(--ins-soft);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.7;
}
.ins-caution h4 {
  color: #8a4b08;
}
.ins-list li + li {
  margin-top: 4px;
}
.ins-list li:not(:only-child) {
  position: relative;
  padding-left: 13px;
}
.ins-list li:not(:only-child)::before {
  content: "";
  position: absolute;
  left: 1px;
  top: 0.85em;
  width: 4px;
  height: 4px;
  margin-top: -2px;
  border-radius: 50%;
  background: #9a9da5;
}
.ins-body {
  min-width: 0;
}
.ins .ins-fold {
  display: inline-flex;
  gap: 4px;
  min-height: 24px;
  color: var(--ins-body);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.7;
  text-decoration: underline;
  text-decoration-color: #c5c7cc;
  text-underline-offset: 3px;
  border-radius: 4px;
}
.ins .ins-fold:hover {
  color: var(--ins-ink);
  text-decoration-color: currentColor;
}
.ins-fold svg {
  color: var(--ins-soft);
}
.ins-fold[aria-expanded="true"] svg {
  transform: rotate(180deg);
}
.ins-basis {
  display: block;
  font-size: 13.5px;
  line-height: 1.65;
}
.ins-fold + .ins-basis {
  margin-top: 6px;
}
.ins-basis > div {
  display: grid;
  grid-template-columns: minmax(84px, 0.34fr) minmax(0, 1fr);
  column-gap: 14px;
  padding: 5px 0;
  border-top: 1px solid var(--ins-rule);
}
.ins-basis > div:first-child {
  border-top: 0;
  padding-top: 0;
}
.ins-fold + .ins-basis > div:first-child {
  border-top: 1px solid var(--ins-rule);
  padding-top: 5px;
}
.ins-basis dt {
  color: var(--ins-soft);
}
.ins-basis dd {
  font-variant-numeric: tabular-nums;
}
.ins-asks {
  border-block: 1px solid var(--ins-rule);
}
.ins-asks li + li {
  border-top: 1px solid var(--ins-rule);
}
.ins .ins-asks button {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 40px;
  padding: 8px 8px 8px 0;
  color: var(--ins-ink);
  font-weight: 500;
  line-height: 1.55;
  text-align: left;
  white-space: normal;
  outline-offset: -2px;
}
.ins-asks button span {
  min-width: 0;
}
.ins-asks button svg {
  color: #7b7f88;
}
.ins .ins-asks button:not(:disabled):hover {
  background: var(--panel-bg, #fafafa);
  color: var(--ins-ink);
  padding-left: 8px;
  margin-left: -8px;
  width: calc(100% + 8px);
}
.ins-asks button:not(:disabled):hover svg {
  color: var(--ins-ink);
}
.ins .ins-hint {
  margin-top: 6px;
  color: var(--ins-soft);
  font-size: 12.5px;
  line-height: 1.6;
}
@container insight (max-width: 520px) {
  .ins-group {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 2px;
  }
  .ins-basis > div {
    grid-template-columns: minmax(72px, 0.4fr) minmax(0, 1fr);
    column-gap: 10px;
  }
}
@container insight (max-width: 330px) {
  .ins-basis > div {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (forced-colors: active) {
  .ins-list li:not(:only-child)::before {
    background: CanvasText;
  }
}
@media print {
  .ins {
    --ins-ink: #000;
    --ins-body: #111;
    --ins-soft: #333;
    --ins-rule: #b5b5b5;
  }
  .ins-metrics,
  .ins-group,
  .ins-basis > div {
    break-inside: avoid;
  }
  .ins-caution h4 {
    color: #000;
  }
  /* Paper cannot unfold or fill a draft. */
  .ins-fold,
  .ins-next {
    display: none !important;
  }
  .ins-basis {
    display: block !important;
    margin-top: 0;
  }
}
</style>

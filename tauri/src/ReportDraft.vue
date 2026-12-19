<script setup lang="ts">
import { computed, ref, watch, nextTick } from "vue";
import { ChevronDown, Plus, Printer, Trash2, X, FileText } from "@lucide/vue";
import {
  canInclude,
  draftTitle,
  hasContent,
  type DraftReport,
} from "./report-drafts";
import type { Turn } from "./harness-contract";
import LegacyTable from "./LegacyTable.vue";
import ComparisonBars from "./ComparisonBars.vue";
import AnswerText from "./AnswerText.vue";
import LegacyCards from "./LegacyCards.vue";
import LegacyChartRenderer from "./LegacyChartRenderer.vue";
import { displayChart } from "./answer-insights";

const props = defineProps<{ doc: DraftReport; turns: Turn[]; name: string }>();
const emit = defineEmits<{
  include: [turn: Turn];
  discard: [id: string];
  history: [];
  create: [];
}>();
const picker = ref<HTMLDetailsElement>();
const rendered = computed(() =>
  props.doc.sections.map((part) => ({
    ...part,
    visuals: part.visuals?.map((visual) =>
      "type" in visual ? displayChart(visual) : visual,
    ),
  })),
);
const paper = ref<HTMLElement>();
const confirming = ref(false);
const options = computed(() =>
  props.turns.filter(
    (t) => canInclude(t) && !props.doc.sections.some((s) => s.id === t.id),
  ),
);
const date = computed(() =>
  new Date(props.doc.created).toLocaleDateString("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }),
);
const quantity = (n: number) => n.toLocaleString("ko-KR") + "개";
function printDoc() {
  window.print();
}
function add(t: Turn) {
  if (picker.value) picker.value.open = false;
  emit("include", t);
}
watch(
  () => props.doc.sections.length,
  async (n, prev) => {
    if (n > prev) {
      await nextTick();
      paper.value
        ?.querySelector("section:last-of-type")
        ?.scrollIntoView({ block: "nearest" });
    }
  },
);
</script>
<template>
  <section
    class="report-editor"
    data-testid="draft-editor"
    aria-label="보고서 초안"
  >
    <header>
      <FileText :size="17" />
      <h2>보고서 초안</h2>
      <button title="새 초안" aria-label="새 초안" @click="emit('create')">
        <Plus :size="17" />
      </button>
      <button
        title="보고서 인쇄 또는 PDF 저장"
        aria-label="보고서 인쇄 또는 PDF 저장"
        :disabled="!hasContent(doc)"
        @click="printDoc"
      >
        <Printer :size="17" />
      </button>
      <button
        title="이 초안 삭제"
        aria-label="이 초안 삭제"
        @click="confirming = true"
      >
        <Trash2 :size="16" />
      </button>
    </header>
    <div class="draft-confirm" v-if="confirming" role="alert">
      이 초안을 지울까요?
      <button @click="confirming = false">취소</button>
      <button @click="emit('discard', doc.id)">삭제</button>
    </div>
    <div class="paper-scroll">
      <article ref="paper" class="paper" data-testid="draft-paper">
        <div class="letterhead">
          <b>{{ name }}</b><time>{{ date }}</time>
        </div>
        <input
          v-model="doc.title"
          placeholder="보고서 제목"
          aria-label="보고서 제목"
          maxlength="120"
        />
        <h3 class="print-copy">{{ draftTitle(doc) }}</h3>
        <section
          v-for="(part, i) in rendered"
          :key="part.id"
          data-testid="report-section"
        >
          <div class="section-heading">
            <span>{{ String(i + 1).padStart(2, "0") }}</span><b>{{
              part.title
            }}</b>
            <button
              :aria-label="i + 1 + '번째 답변 제외'"
              title="답변 제외"
              @click="doc.sections.splice(i, 1)"
            >
              <X :size="15" />
            </button>
          </div>
          <dl v-if="part.quantities" class="numbers">
            <div>
              <dt>목표</dt>
              <dd>{{ quantity(part.quantities.target) }}</dd>
            </div>
            <div>
              <dt>실적</dt>
              <dd>{{ quantity(part.quantities.actual) }}</dd>
            </div>
            <div>
              <dt>달성률</dt>
              <dd>
                {{
                  (
                    (100 * part.quantities.actual) /
                    part.quantities.target
                  ).toFixed(1)
                }}%
              </dd>
            </div>
          </dl>
          <template v-if="part.visuals?.length">
            <p v-for="note in part.guidance" :key="note" class="qualification">
              {{ note }}
            </p>
            <div v-if="part.description" class="draft-description">
              <AnswerText :text="part.description" table-only />
            </div>
            <div class="draft-visuals" data-testid="draft-visuals">
              <ComparisonBars v-if="part.bars" :view="part.bars" />
              <template v-for="(visual, j) of part.visuals" :key="j">
                <LegacyCards
                  v-if="'type' in visual"
                  :card="visual"
                  :busy="false"
                >
                  <LegacyChartRenderer :card="visual" />
                </LegacyCards>
                <LegacyTable v-else :table="visual" />
              </template>
            </div>
          </template>
          <p v-else>{{ part.body }}</p>
        </section>
        <details ref="picker" v-if="options.length" class="pick">
          <summary>
            <Plus :size="15" /> 대화에서 답변 추가 <ChevronDown :size="14" />
          </summary>
          <button v-for="t in options" :key="t.id" @click="add(t)">
            {{ t.question }}
          </button>
        </details>
        <p v-else-if="!doc.sections.length" class="hint">
          대화에서 답변을 추가하거나 아래에 직접 작성하세요.
        </p>
        <textarea
          aria-label="보고서 본문"
          v-model="doc.notes"
          :placeholder="
            doc.sections.length
              ? '의견이나 후속 조치 추가…'
              : '내용을 입력하세요…'
          "
          rows="6"
        ></textarea>
        <p v-if="doc.notes" class="print-copy">{{ doc.notes }}</p>
      </article>
    </div>
    <footer>
      <span>이 창에서만 보관됩니다.</span
      ><button @click="emit('history')">초안 목록</button>
    </footer>
  </section>
</template>
<style scoped>
.draft-visuals {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  margin-top: 10px;
  white-space: normal;
}
.paper p.qualification {
  border-left: 2px solid #d0a660;
  padding-left: 10px;
  color: #774b13;
  font-size: 13px;
  line-height: 1.65;
}
.report-editor {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #f5f5f6;
}
header,
footer,
.letterhead,
.section-heading,
.draft-confirm,
summary {
  display: flex;
  align-items: center;
  gap: 8px;
}
header,
footer {
  padding: 9px 12px 9px 18px;
  background: white;
  flex: none;
  gap: 2px;
}
header {
  border-bottom: 1px solid #e8e9ec;
}
footer {
  border-top: 1px solid #e8e9ec;
}
header > svg {
  margin-right: 5px;
  color: #666a72;
}
h2 {
  font-size: 15px;
  letter-spacing: -0.3px;
  font-weight: 620;
  margin-right: auto;
  color: #18191d;
}
button {
  height: 32px;
  min-width: 32px;
  border-radius: 8px;
  color: #55585f;
  font-size: 13px;
}
button:hover,
summary:hover {
  background: #eeeff1;
  color: #18191d;
}
button:focus-visible,
summary:focus-visible {
  outline-offset: 1px;
}
.draft-confirm {
  padding: 7px 12px 7px 18px;
  font-size: 13px;
  color: #7c2d26;
  background: #fdf6f5;
  border-bottom: 1px solid #f1dcd8;
}
.draft-confirm button {
  padding: 0 10px;
}
.draft-confirm button:first-child {
  margin-left: auto;
}
.draft-confirm button:last-child {
  color: #a4332b;
  font-weight: 620;
}
.paper-scroll {
  overflow: auto;
  min-height: 0;
  flex: 1;
  padding: 16px;
  container-type: inline-size;
}
/* A sheet: fixed measure, generous margins, one rule under the letterhead. */
.paper {
  max-width: 760px;
  min-height: 100%;
  margin: 0 auto;
  padding: clamp(20px, 8cqi, 56px) clamp(18px, 8cqi, 60px)
    clamp(20px, 7cqi, 48px);
  background: white;
  border: 1px solid #e3e4e7;
  border-radius: 10px;
  box-shadow:
    0 1px 2px #1f252e0a,
    0 8px 28px #1f252e0a;
  color: #25262a;
}
.letterhead {
  justify-content: space-between;
  padding-bottom: 12px;
  border-bottom: 2px solid #1c2a44;
  color: #666a72;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.letterhead b {
  color: #1c2a44;
  font-size: 13px;
  font-weight: 680;
  letter-spacing: 0.2px;
  overflow-wrap: anywhere;
}
.letterhead time {
  flex: none;
}
input,
textarea {
  border: 0;
  background: transparent;
  color: inherit;
  padding: 0;
  border-radius: 4px;
  width: 100%;
  display: block;
  height: auto;
}
input,
h3 {
  letter-spacing: -0.7px;
  font-size: clamp(20px, 6.4cqi, 28px);
  font-weight: 700;
  margin: clamp(16px, 5cqi, 28px) 0 clamp(14px, 4cqi, 22px);
  line-height: 1.4;
  color: #18191d;
}
input::placeholder,
textarea::placeholder {
  color: #9a9da4;
}
input:focus,
textarea:focus {
  outline: 2px solid #8fb1ec;
  outline-offset: 5px;
  box-shadow: none;
}
/* The body area is marked so an empty sheet still shows where to write. */
textarea {
  resize: vertical;
  min-height: 120px;
  field-sizing: content;
  font-size: 14.5px;
  line-height: 1.85;
  margin: 18px 0 0;
  padding: 14px 0 0;
  border-top: 1px solid #e8e9ec;
  border-radius: 0;
}
section[data-testid="report-section"] {
  margin: 0 0 18px;
}
.section-heading {
  font-size: 15px;
  border-top: 1px solid #e8e9ec;
  padding: 13px 0 6px;
  align-items: baseline;
  gap: 10px;
}
.section-heading span {
  color: #2156bd;
  font-size: 12px;
  font-weight: 680;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.3px;
}
.section-heading b {
  margin-right: auto;
  font-weight: 640;
  letter-spacing: -0.2px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  color: #18191d;
}
.section-heading button {
  flex: none;
  align-self: center;
  color: #8a8d94;
}
/* Figures read as a small table: label above, value below, hairlines between. */
.numbers {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin: 6px 0 12px;
  padding: 0;
  border-block: 1px solid #e8e9ec;
  background: #fafafb;
  color: #666a72;
  font-size: 12px;
}
.numbers div {
  padding: 11px 14px 12px;
  min-width: 0;
}
.numbers div + div {
  border-left: 1px solid #e8e9ec;
}
.numbers dd {
  margin: 2px 0 0;
  font-size: clamp(15px, 4.6cqi, 20px);
  font-weight: 660;
  letter-spacing: -0.3px;
  font-variant-numeric: tabular-nums;
  color: #18191d;
  overflow-wrap: anywhere;
}
.numbers div:last-child dd {
  color: #2156bd;
}
p,
.print-copy {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
p,
.draft-description :deep(.answer-text) {
  font-size: 14.5px;
  color: #3b3d43;
  line-height: 1.85;
}
.hint {
  font-size: 13px;
  color: #70737b;
  line-height: 1.7;
}
.pick {
  font-size: 13px;
  margin-top: 14px;
  padding: 0;
  border: none;
}
summary {
  min-height: 38px;
  padding: 8px 12px;
  cursor: pointer;
  justify-content: center;
  color: #55585f;
  font-weight: 540;
  border: 1px dashed #d0d3d9;
  border-radius: 9px;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
.pick[open] summary {
  border-style: solid;
  background: #f5f5f6;
  color: #18191d;
}
.pick[open] summary svg:last-child {
  transform: rotate(180deg);
}
.pick button {
  margin-top: 4px;
  display: block;
  text-align: left;
  width: 100%;
  height: 34px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 0 12px;
  color: #2c2e33;
}
footer {
  justify-content: space-between;
  font-size: 12px;
  color: #70737b;
  padding-block: 6px;
}
footer button {
  color: #2156bd;
  padding: 0 8px;
  font-weight: 560;
}
.print-copy {
  display: none;
}
@container (max-width: 330px) {
  .numbers div {
    padding-inline: 8px;
  }
}
@media print {
  header,
  footer,
  button,
  .pick,
  .draft-confirm,
  textarea,
  input,
  .hint {
    display: none !important;
  }
  .print-copy {
    display: block;
  }
  .paper-scroll,
  .paper,
  .report-editor {
    display: block;
    overflow: visible;
    height: auto;
    min-height: 0;
    max-width: none;
    padding: 0;
    box-shadow: none;
    border: 0;
    background: white;
    container-type: normal;
  }
  .numbers {
    background: none;
  }
  .numbers,
  .section-heading {
    break-inside: avoid;
    break-after: avoid;
  }
}
</style>

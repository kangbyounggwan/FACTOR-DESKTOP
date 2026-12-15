<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  reactive,
  ref,
  useId,
} from "vue";
import {
  ChartColumn,
  ExternalLink,
  FileText,
  Info,
  Maximize2,
  Minimize2,
  RotateCcw,
  Table2,
} from "@lucide/vue";
import type { LegacyChart, LegacyDocument } from "./legacy-cards";

const props = defineProps<{
  card: LegacyChart | LegacyDocument;
  busy: boolean;
  needsReview?: boolean;
}>();
const emit = defineEmits<{ open: [documentId: string]; remake: [] }>();
const id = useId();

// Display only: an unreadable time is shown as the server sent it.
const made = computed(() => {
  if (props.card.type !== "chat_report" || !props.card.madeAt) return "";
  const at = new Date(props.card.madeAt);
  return Number.isNaN(at.getTime())
    ? props.card.madeAt
    : at.toLocaleString("ko-KR", {
        month: "long",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
});

// Chart card presentation. The renderer in the slot reads this state; it
// reports back once the chart module has handed over its values.
const ui = reactive({ view: "chart" as "chart" | "values", ready: false });
provide("legacy-chart-ui", ui);
const kinds: Record<LegacyChart["kind"], string> = {
  line: "꺾은선",
  area: "영역",
  column: "세로 막대",
  bar: "가로 막대",
  pie: "원",
  scatter: "산점도",
  histogram: "히스토그램",
  boxplot: "상자 그림",
  donut: "비율 고리",
};
// Display labels come from GraphPreview. The underlying measurements are unchanged.
const axes = computed(() => {
  if (props.card.type !== "chart") return [];
  const { kind, x_label, y_label } = props.card;
  const x = x_label.trim(),
    y = y_label.trim();
  const pairs: [string, string][] =
    kind === "scatter"
      ? [
          ["가로", x],
          ["세로", y],
        ]
      : kind === "histogram"
        ? [["구간", y || x]]
        : kind === "pie" || kind === "donut"
          ? [["항목", x]]
          : [
              ["기준", x],
              ["값", y],
            ];
  return pairs.filter(([name, label]) => label && label !== name);
});
const tools = computed(
  () => props.card.type === "chart" && props.card.kind !== "donut",
);
const valuesOn = computed(() => ui.view === "values" && ui.ready);

// Enlarged view: the same DOM moves into a modal dialog (top layer), so the
// chart is neither remounted nor redrawn from scratch, only resized.
const box = ref<HTMLElement>();
const stage = ref<HTMLDialogElement>();
const zoom = ref<HTMLButtonElement>();
const expanded = ref(false);
const held = ref(0);
async function expand() {
  if (expanded.value || !stage.value) return;
  held.value = box.value?.offsetHeight ?? 0;
  stage.value.showModal();
  expanded.value = true;
  await nextTick();
  zoom.value?.focus();
}
function restore() {
  if (stage.value?.open) stage.value.close();
  // Not left to the close event: before printing the card must be back in
  // place by the time this handler's microtasks have run.
  restored();
}
async function restored() {
  if (!expanded.value) return;
  expanded.value = false;
  await nextTick();
  zoom.value?.focus({ preventScroll: true });
}
// A modal would print on top of the page; print the card in place instead.
const beforePrint = () => restore();
onMounted(() => window.addEventListener("beforeprint", beforePrint));
onBeforeUnmount(() => window.removeEventListener("beforeprint", beforePrint));
</script>
<template>
  <section
    v-if="card.type === 'chart'"
    ref="box"
    class="legacy-card chart"
    :class="{ away: expanded }"
    :style="expanded ? { minHeight: held + 'px' } : undefined"
    data-testid="graph-chart"
    :aria-labelledby="id + '-title'"
  >
    <Teleport :to="stage" :disabled="!expanded || !stage">
      <div class="frame" :class="{ large: expanded }">
        <header>
          <div class="heading">
            <h3 :id="id + '-title'">{{ card.title || "차트" }}</h3>
            <p class="meta">
              <span>{{ kinds[card.kind] }}</span>
              <span v-for="[name, label] in axes" :key="name"
                ><span class="k">{{ name }}</span> {{ label }}</span
              >
              <span v-if="card.unit" class="unit">단위 {{ card.unit }}</span>
            </p>
          </div>
          <div
            v-if="tools"
            class="chart-tools"
            role="group"
            aria-label="차트 보기"
          >
            <div class="switch">
              <button
                type="button"
                data-testid="graph-chart-view-chart"
                :aria-pressed="!valuesOn"
                :disabled="!ui.ready"
                @click="ui.view = 'chart'"
              >
                <ChartColumn :size="14" aria-hidden="true" />차트
              </button>
              <button
                type="button"
                data-testid="graph-chart-view-values"
                :aria-pressed="valuesOn"
                :disabled="!ui.ready"
                @click="ui.view = 'values'"
              >
                <Table2 :size="14" aria-hidden="true" />값
              </button>
            </div>
            <button
              ref="zoom"
              type="button"
              class="zoom"
              data-testid="graph-chart-zoom"
              :aria-label="expanded ? '원래 크기로' : '크게 보기'"
              :title="expanded ? '원래 크기로 (Esc)' : '크게 보기'"
              :aria-expanded="expanded"
              @click="expanded ? restore() : expand()"
            >
              <Minimize2 v-if="expanded" :size="15" aria-hidden="true" />
              <Maximize2 v-else :size="15" aria-hidden="true" />
            </button>
          </div>
        </header>
        <div class="plot"><slot /></div>
        <p v-if="card.note" class="note">
          <Info :size="14" aria-hidden="true" /><span>{{ card.note }}</span>
        </p>
      </div>
    </Teleport>
    <p v-if="expanded" class="gone" aria-hidden="true">크게 보는 중입니다.</p>
    <dialog
      v-if="tools"
      ref="stage"
      class="stage"
      :aria-labelledby="id + '-title'"
      @close="restored"
      @keydown.esc.stop
    ></dialog>
  </section>
  <section
    v-else
    class="legacy-card document"
    data-testid="graph-report"
    :aria-labelledby="id + '-title'"
  >
    <header>
      <span class="mark" aria-hidden="true"><FileText :size="18" /></span>
      <div class="titles">
        <h3 :id="id + '-title'">{{ card.title || "대화 보고서" }}</h3>
        <p class="sub">
          대화 보고서
          <template v-if="card.sections.length">
            · 구역 {{ card.sections.length }}</template
          >
          <template v-if="made">
            · <time :datetime="card.madeAt">{{ made }}</time></template
          >
        </p>
      </div>
      <span
        class="state"
        :class="{ review: needsReview }"
        data-testid="graph-report-state"
        >{{ needsReview ? "확인 필요" : "완성" }}</span
      >
    </header>
    <ol v-if="card.sections.length" aria-label="보고서 구역">
      <li v-for="(section, index) in card.sections" :key="index">
        <span class="no" aria-hidden="true">{{ index + 1 }}</span>
        <span class="section">{{ section.title }}</span>
        <span v-if="section.period || section.source" class="from">
          <span v-if="section.period" class="period">{{ section.period }}</span>
          <span v-if="section.source">{{ section.source }}</span>
        </span>
      </li>
    </ol>
    <footer>
      <p :id="id + '-hint'" class="hint">
        {{
          needsReview
            ? "저장하거나 인쇄하기 전에 누락된 항목과 조회 기간을 확인하세요."
            : "열어서 인쇄하거나 보고서 이력에 저장할 수 있습니다."
        }}
      </p>
      <div class="buttons">
        <button
          type="button"
          class="open"
          data-testid="graph-report-open"
          :disabled="busy"
          :aria-describedby="id + '-hint'"
          @click="emit('open', card.id)"
        >
          <ExternalLink :size="15" aria-hidden="true" />보고서 열기
        </button>
        <button
          type="button"
          class="remake"
          data-testid="graph-report-remake"
          :disabled="busy"
          @click="emit('remake')"
        >
          <RotateCcw :size="15" aria-hidden="true" />다시 만들기
        </button>
      </div>
    </footer>
  </section>
</template>
<style scoped>
.legacy-card {
  box-sizing: border-box;
  width: 100%;
  min-width: 260px;
  margin: 12px 0;
  border: 1px solid #e3e3e6;
  border-radius: 12px;
  background: #fff;
  color: #1b1c20;
  /* Answer text keeps line breaks; the card lays out its own. */
  white-space: normal;
  container: legacy / inline-size;
}
.chart {
  max-width: 1120px;
  padding: 14px 16px 12px;
}
.document {
  max-width: 640px;
  padding: 16px;
}
header {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
h3 {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 15px;
  line-height: 1.45;
  font-weight: 650;
  letter-spacing: -0.2px;
  overflow-wrap: anywhere;
}
p {
  margin: 0;
  color: #62656e;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.chart header {
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-bottom: 10px;
}
.heading {
  flex: 1 1 220px;
  min-width: 0;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0 6px;
  margin-top: 1px;
  font-size: 12.5px;
}
.meta > span + span::before {
  content: "·";
  margin-right: 6px;
  color: #a4a7ae;
}
.meta .k {
  color: #74777f;
}
.chart-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.switch {
  display: flex;
  padding: 2px;
  border-radius: 8px;
  background: #f1f1f3;
}
.chart-tools button {
  min-height: 28px;
  border-radius: 6px;
  color: #55585f;
  font-size: 12.5px;
  outline-offset: 1px;
  white-space: nowrap;
}
.switch button {
  gap: 5px;
  padding: 0 10px;
}
.switch button[aria-pressed="true"] {
  background: #fff;
  color: #18191d;
  box-shadow:
    0 0 0 1px #dcdcdf,
    0 1px 1px rgb(20 22 28 / 6%);
}
.zoom {
  width: 30px;
  border: 1px solid #dcdcdf;
}
.chart-tools button:not(:disabled):hover {
  color: #18191d;
}
.zoom:not(:disabled):hover {
  background: #f5f5f6;
}
.chart-tools button:disabled:hover {
  color: #55585f;
}
/* The renderer sizes itself; it may not push the card wider. */
.plot {
  position: relative;
  width: 100%;
  min-width: 0;
  overflow: hidden;
}
.away {
  display: grid;
  place-items: center;
}
.gone {
  color: #8a8d95;
}
.stage {
  width: min(1320px, 100vw - 32px);
  max-width: none;
  height: min(860px, 100dvh - 32px);
  max-height: none;
  padding: 18px 20px 16px;
  border: 0;
  border-radius: 14px;
  background: #fff;
  color: #1b1c20;
  box-shadow: 0 18px 60px rgb(20 22 28 / 24%);
  overflow: hidden;
  container: legacy / inline-size;
}
.stage::backdrop {
  background: rgb(24 26 32 / 42%);
}
.large {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.large header,
.large .note {
  flex: none;
}
.large h3 {
  font-size: 17px;
}
.large .plot {
  flex: 1;
  min-height: 0;
  --plot-fill: 100%;
}
.large .note {
  max-height: 30%;
  overflow: auto;
}
.plot > :deep(*) {
  max-width: 100%;
}
.note {
  display: flex;
  gap: 6px;
  margin-top: 8px;
  padding-top: 9px;
  border-top: 1px solid #efeff1;
  font-size: 12.5px;
}
.note svg {
  margin-top: 3px;
  color: #8a8d95;
}
.note span {
  min-width: 0;
}

.mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 9px;
  background: #f3f3f4;
  color: #43464d;
}
.titles {
  flex: 1;
  min-width: 0;
}
.sub {
  margin-top: 1px;
  font-size: 12.5px;
}
.state {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
  color: #146956;
  font-size: 12.5px;
  font-weight: 600;
}
.state.review {
  color: #7a4c06;
}
.state::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

ol {
  margin: 14px 0 0;
  padding: 0;
  border-top: 1px solid #efeff1;
  list-style: none;
}
li {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 2px 10px;
  padding: 9px 0;
  border-bottom: 1px solid #efeff1;
  font-size: 14px;
  line-height: 1.5;
}
.no {
  color: #8a8d95;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.section {
  min-width: 0;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.from {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0 8px;
  max-width: 260px;
  color: #74777f;
  font-size: 12.5px;
  overflow-wrap: anywhere;
  text-align: right;
}
.period {
  color: #55585f;
  font-variant-numeric: tabular-nums;
}

footer {
  margin-top: 13px;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 11px;
}
.buttons button {
  gap: 7px;
  min-height: 34px;
  padding: 0 13px;
  border-radius: 8px;
  font-size: 13.5px;
  font-weight: 550;
  white-space: nowrap;
}
.open {
  background: #1c1c1f;
  color: #fff;
}
.open:not(:disabled):hover {
  background: #34353a;
  color: #fff;
}
.remake {
  border: 1px solid #dcdcdf;
  background: #fff;
  color: #34363b;
}
.remake:not(:disabled):hover {
  background: #f5f5f6;
  color: #18191d;
}
.open:disabled:hover {
  color: #fff;
}
.remake:disabled:hover {
  color: #34363b;
}

@container legacy (max-width: 420px) {
  li {
    grid-template-columns: 22px minmax(0, 1fr);
  }
  .from {
    grid-column: 2;
    justify-content: flex-start;
    max-width: none;
    text-align: left;
  }
  .buttons button {
    flex: 1 1 120px;
  }
}
@container legacy (max-width: 330px) {
  .document header {
    flex-wrap: wrap;
  }
  .titles {
    flex-basis: calc(100% - 48px);
  }
  .state {
    margin-left: 48px;
  }
}
@container legacy (max-width: 360px) {
  .switch button {
    padding: 0 8px;
  }
}
@media (forced-colors: active) {
  .state::before {
    forced-color-adjust: none;
  }
  .open,
  .remake,
  .chart-tools button {
    border: 1px solid ButtonText;
  }
  .switch button[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    forced-color-adjust: none;
  }
  .stage {
    border: 1px solid CanvasText;
  }
}
@media print {
  .buttons,
  .hint,
  .chart-tools {
    display: none;
  }
  .legacy-card {
    break-inside: avoid;
  }
  .plot {
    overflow: visible;
  }
}
</style>

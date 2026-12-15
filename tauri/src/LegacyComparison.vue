<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from "vue";
import { ChevronDown } from "@lucide/vue";
import ComparisonBars from "./ComparisonBars.vue";
import LegacyTable from "./LegacyTable.vue";
import type { ReportTable } from "./graph-preview";
import { mixedPeriods } from "./answer-insights";

const props = defineProps<{
  table: ReportTable;
  question?: string;
  tableOnly?: boolean;
}>();
type View = {
  label: string;
  kind: "bars" | "trend";
  names: string[];
  series: {
    label: string;
    unit: string;
    values: (number | null)[];
    texts: string[];
  }[];
  planActual?: boolean;
};
const path = "/factor-charts.js";
const chart = ref<HTMLElement>();
const views = shallowRef<View[]>([]);
const selected = ref(0);
const view = computed(() => views.value[selected.value]);
const heading = computed(() => {
  if (props.table.comparison) return props.table.title;
  const dimension = props.table.headers[0]?.trim();
  if (!dimension || dimension === "구분") return view.value?.label;
  return dimension + " · " + view.value?.label;
});
const expanded = ref(false);
const unavailable = ref(false);
const id = useId();
const visible = computed(
  () => expanded.value || !view.value || unavailable.value,
);
watch(
  [() => props.table, () => props.question, () => props.tableOnly],
  async ([table, question, tableOnly], _, cleanup) => {
    let active = true;
    cleanup(() => {
      active = false;
    });
    selected.value = 0;
    expanded.value = false;
    unavailable.value = false;
    views.value = [];
    if (
      tableOnly ||
      table.partial ||
      table.rows.length < 2 ||
      mixedPeriods(table)
    )
      return;
    try {
      const engine = await import(/* @vite-ignore */ path);
      if (active) views.value = engine.comparisonViews(table, question);
    } catch {
      // Raw values are always available, including in an offline upgrade.
    }
  },
  { immediate: true },
);
watch(
  [chart, view],
  async ([host, item], _, cleanup) => {
    unavailable.value = false;
    if (!host || item?.kind !== "trend") return;
    let active = true;
    let current: { dispose(): void } | undefined;
    cleanup(() => {
      active = false;
      current?.dispose();
    });
    try {
      const engine = await import(/* @vite-ignore */ path);
      if (active) current = engine.mountTrend(host, item);
    } catch {
      if (active) unavailable.value = true;
    }
  },
  { flush: "post" },
);
</script>

<template>
  <div class="comparison" :class="{ visual: !!view }">
    <template v-if="view">
      <header>
        <strong>{{ heading }}</strong>
        <select
          v-if="views.length > 1"
          v-model="selected"
          aria-label="비교 지표"
          data-testid="comparison-measure"
        >
          <option v-for="(item, i) in views" :key="i" :value="i">
            {{ item.label }}
          </option>
        </select>
        <span v-else-if="table.comparison && table.title !== view.label">{{
          view.label
        }}</span>
      </header>
      <ComparisonBars v-if="view.kind === 'bars'" :view="view" />
      <template v-else>
        <div v-if="view.series.length > 1" class="series">
          <span v-for="(item, i) in view.series" :key="i">{{
            item.label
          }}</span>
        </div>
        <div
          v-show="!unavailable"
          ref="chart"
          class="trend"
          data-testid="comparison-trend"
          role="img"
          :aria-label="
            view.label + ' 추이. 상세 표에서 기간별 값을 확인하세요.'
          "
        ></div>
        <p v-if="unavailable" role="status">
          그래프를 불러올 수 없어 표로 표시합니다.
        </p>
      </template>
      <footer>
        <span v-if="!table.comparison">답변 본문 기준</span>
        <button
          v-if="!unavailable"
          type="button"
          :aria-expanded="expanded"
          :aria-controls="id"
          data-testid="comparison-detail"
          @click="expanded = !expanded"
        >
          상세 표 {{ expanded ? "접기" : "보기" }} · {{ table.count }}행
          <ChevronDown :size="15" aria-hidden="true" />
        </button>
      </footer>
    </template>
    <div v-show="visible" :id="id" class="detail">
      <LegacyTable :table="table" />
    </div>
  </div>
</template>

<style scoped>
.comparison {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.visual {
  margin: 14px 0 16px;
  border: 1px solid #e2e4e8;
  border-radius: 14px;
  padding: 14px clamp(12px, 3%, 22px) 8px;
  color: #22242a;
  background: #fff;
  font-size: 14px;
}
header,
footer,
.series {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
}
header {
  margin: 0 0 12px;
  line-height: 1.55;
}
header strong {
  font-size: 15px;
  font-weight: 650;
}
header span,
footer,
p,
.series {
  font-size: 13px;
  color: #595f6b;
}
select {
  font: inherit;
  color: #292e36;
  background: #fff;
  border: 1px solid #d9dce1;
  border-radius: 8px;
  max-width: 100%;
  padding: 5px 8px;
}
.trend {
  width: 100%;
  height: 225px;
  min-width: 0;
}
.series {
  justify-content: center;
}
.series span:before {
  content: "";
  display: inline-block;
  width: 18px;
  vertical-align: middle;
  margin-inline-end: 5px;
  border-top: 2px dashed #738198;
}
.series span + span:before {
  border-top: 3px solid #2457c6;
}
footer {
  margin-top: 8px;
  padding-top: 4px;
  border-top: 1px solid #ebedf0;
}
button {
  margin-inline-start: auto;
  min-height: 34px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #33445b;
  border-radius: 7px;
  padding: 5px 8px;
  font-size: 13px;
}
button:hover {
  background: #f2f4f7;
}
button[aria-expanded="true"] svg {
  transform: rotate(180deg);
}
@media print {
  .detail {
    display: block !important;
  }
  footer button,
  select {
    display: none;
  }
  .visual {
    padding: 0;
    border: 0;
  }
}
</style>

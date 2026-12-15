<script setup lang="ts">
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import type { LegacyChart } from "./legacy-cards";

const props = defineProps<{ card: LegacyChart }>();
const host = ref<HTMLElement>();
const failed = ref(false);
type Values = { columns: string[]; rows: (string | number)[][] };
const values = ref<Values>();
const path = "/factor-charts.js";

// View state is owned by the card header (LegacyCards); alone, the renderer
// simply stays on the chart.
type ChartUi = { view: "chart" | "values"; ready: boolean };
const ui = inject<ChartUi>(
  "legacy-chart-ui",
  () => reactive<ChartUi>({ view: "chart", ready: false }),
  true,
);

const percent = (value: unknown) =>
  typeof value === "number"
    ? value.toLocaleString("ko-KR", { maximumSignificantDigits: 15 }) + "%"
    : "미확인";

watch(
  [host, () => props.card],
  async ([el, card], _, cleanup) => {
    failed.value = false;
    values.value = undefined;
    if (!el || card.kind === "donut") return;
    let active = true,
      instance: { dispose: () => void; values: Values } | undefined;
    cleanup(() => {
      active = false;
      instance?.dispose();
    });
    try {
      const charts = await import(/* @vite-ignore */ path);
      if (!active) return;
      instance = charts.mount(el, card);
      values.value = instance?.values;
    } catch {
      if (active) failed.value = true;
    }
  },
  { flush: "post" },
);
watch(
  values,
  (v) => {
    ui.ready = !!v;
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  ui.ready = false;
});

// Layout only: how much room the drawing needs. Horizontal bars get one band
// per item so labels are not dropped; other kinds share one comfortable height.
const need = computed(() => {
  const { kind, data } = props.card;
  const count = (key: string) =>
    new Set(data.map((p) => p?.[key]).filter((v) => v != null && v !== ""))
      .size;
  const groups = Math.max(1, count("group"));
  const legend = groups > 1 ? 28 : 0;
  if (kind === "bar") {
    const band = Math.max(28, groups * 15 + 12);
    return Math.max(220, count("category") * band + 64 + legend);
  }
  if (kind === "pie") return 320;
  return 296 + legend;
});

// The chart module lists series as rows and items as columns. On screen that
// is read more easily the other way round when there are many items.
const table = computed(() => {
  const v = values.value;
  if (!v) return undefined;
  const kind = props.card.kind;
  const series = v.rows.length;
  const turn =
    ["line", "area", "column", "bar", "histogram"].includes(kind) &&
    v.columns.length - 1 > series;
  if (!turn) return { ...v, caption: "" };
  const first =
    kind === "histogram" ? "구간" : props.card.x_label.trim() || "항목";
  return {
    columns: [
      first,
      ...(series === 1 ? [v.columns[0]] : v.rows.map((r) => String(r[0]))),
    ],
    rows: v.columns
      .slice(1)
      .map((c, i) => [c, ...v.rows.map((r) => r[i + 1] ?? "")]),
    caption: series === 1 ? "" : v.columns[0],
  };
});
const showValues = computed(() => ui.view === "values" && !!table.value);
const numeric = (v: unknown) =>
  typeof v === "number" || /^-?[\d,.]+%?$/.test(String(v));
const cell = (v: unknown) => (v === "" || v == null ? "—" : v);

// Paper is usually narrower than the window and the drawing has a fixed pixel
// size. For the print pass only, let the drawing scale with its box.
const marked: SVGSVGElement[] = [];
function beforePrint() {
  const svg = host.value?.querySelector("svg");
  if (!svg || svg.hasAttribute("viewBox")) return;
  const w = svg.width.baseVal.value,
    h = svg.height.baseVal.value;
  if (!w || !h) return;
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  marked.push(svg);
}
function afterPrint() {
  for (const svg of marked.splice(0)) svg.removeAttribute("viewBox");
}
onMounted(() => {
  window.addEventListener("beforeprint", beforePrint);
  window.addEventListener("afterprint", afterPrint);
});
onBeforeUnmount(() => {
  window.removeEventListener("beforeprint", beforePrint);
  window.removeEventListener("afterprint", afterPrint);
  afterPrint();
});
</script>
<template>
  <ul
    v-if="card.kind === 'donut'"
    class="rings"
    :aria-label="card.title || '비율'"
  >
    <li v-for="(point, i) in card.data" :key="i">
      <span
        class="ring"
        aria-hidden="true"
        :class="{ missing: point.value == null }"
        :style="{
          '--percent': Math.max(0, Math.min(100, Number(point.value))) + '%',
        }"
      ></span>
      <span class="name">{{ point.category }}</span>
      <strong>{{ percent(point.value) }}</strong>
    </li>
  </ul>
  <div
    v-else
    class="canvas"
    :class="{ values: showValues, failed }"
    :style="{ '--need': need + 'px' }"
  >
    <div class="scroll">
      <div
        ref="host"
        data-testid="graph-plot"
        class="host"
        role="img"
        :aria-hidden="showValues || undefined"
        :aria-label="
          [card.title, card.x_label, card.y_label, card.unit]
            .filter(Boolean)
            .join(' · ')
        "
      />
    </div>
    <div
      v-if="table"
      class="sheet"
      :class="{ offscreen: !showValues }"
      :tabindex="showValues ? 0 : undefined"
      :role="showValues ? 'region' : undefined"
      :aria-label="showValues ? (card.title || '차트') + ' 수치 표' : undefined"
    >
      <table :aria-label="(card.title || '차트') + ' 수치'">
        <caption v-if="table.caption">
          {{
            table.caption
          }}
        </caption>
        <thead>
          <tr>
            <th v-for="(c, i) of table.columns" :key="i" scope="col">
              {{ c }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) of table.rows" :key="i">
            <template v-for="(v, k) of row" :key="k">
              <th v-if="k === 0" scope="row">{{ cell(v) }}</th>
              <td v-else :class="{ num: numeric(v) }">{{ cell(v) }}</td>
            </template>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="failed" class="fallback" role="status" tabindex="0">
      <p class="why">차트를 그릴 수 없어 조회값을 표시합니다.</p>
      <p v-for="(point, i) in card.data" :key="i">
        {{
          Object.values(point)
            .map((v) => v ?? "—")
            .join(" · ")
        }}
      </p>
    </div>
  </div>
</template>
<style scoped>
/* The card gives --plot-fill when the chart should fill a sized box (enlarged
   view); otherwise the drawing asks for its own height, up to a limit. */
.canvas {
  position: relative;
  width: 100%;
  min-width: 0;
  height: var(--plot-fill, min(var(--need), 640px));
}
.scroll {
  position: absolute;
  inset: 0;
  overflow: hidden auto;
}
.host {
  width: 100%;
  min-width: 0;
  height: max(100%, var(--need));
}
/* Showing values or the fallback never unmounts or zero-sizes the chart box:
   it stays laid out underneath, so the chart needs no redraw on return. */
.values .scroll,
.failed .scroll {
  visibility: hidden;
}

.sheet {
  position: absolute;
  inset: 0;
  overflow: auto;
  border: 1px solid #e6e6e9;
  border-radius: 8px;
  background: #fff;
}
.sheet.offscreen {
  inset: auto;
  width: 1px;
  height: 1px;
  overflow: hidden;
  border: 0;
  clip: rect(0, 0, 0, 0);
  clip-path: inset(50%);
  white-space: nowrap;
}
table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  color: #1b1c20;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
caption {
  padding: 8px 12px 0;
  color: #62656e;
  font-size: 12.5px;
  text-align: left;
  caption-side: top;
}
th,
td {
  min-width: 64px;
  max-width: 280px;
  padding: 7px 12px;
  border-bottom: 1px solid #efeff1;
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}
tbody tr:last-child > * {
  border-bottom: 0;
}
thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #f7f7f8;
  color: #4a4d55;
  font-size: 12.5px;
  font-weight: 600;
  border-bottom-color: #e3e3e6;
}
tbody th {
  position: sticky;
  left: 0;
  min-width: 96px;
  background: #fff;
  font-weight: 550;
}
thead th:first-child {
  left: 0;
  z-index: 2;
}
thead th:not(:first-child),
td.num {
  text-align: right;
}
td.num {
  white-space: nowrap;
}

/* The fallback is only as tall as its lines; the chart box stays parked
   behind it at the same size. */
.failed {
  height: var(--plot-fill, auto);
}
.fallback {
  position: relative;
  max-height: var(--plot-fill, 320px);
  overflow: auto;
  padding: 10px 12px;
  border: 1px solid #e6e6e9;
  border-radius: 8px;
  background: #fff;
}
.fallback p {
  margin: 0;
  padding: 4px 0;
  color: #1b1c20;
  font-size: 13px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.fallback .why {
  padding-bottom: 6px;
  color: #62656e;
}

.rings {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 16px 12px;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 8px 0 4px;
  list-style: none;
}
.rings li {
  display: grid;
  justify-items: center;
  align-content: start;
  gap: 4px;
  min-width: 0;
  color: #1b1c20;
  font-size: 13px;
  line-height: 1.45;
  text-align: center;
  overflow-wrap: anywhere;
}
.rings .name {
  color: #4a4d55;
}
.rings strong {
  font-size: 14px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.ring {
  width: 56px;
  height: 56px;
  margin-bottom: 4px;
  border-radius: 50%;
  background: conic-gradient(#2563eb var(--percent), #e3e6ed 0);
  mask: radial-gradient(closest-side, transparent 72%, black 75%);
}
.missing {
  border: 2px dashed #9a9da6;
  background: none;
  mask: none;
}

@media (forced-colors: active) {
  .ring {
    forced-color-adjust: none;
  }
}
@media print {
  .canvas {
    height: auto;
    min-height: 0;
  }
  .scroll,
  .values .sheet {
    position: static;
    overflow: visible;
  }
  .fallback {
    max-height: none;
    overflow: visible;
  }
  .host {
    height: auto;
    min-height: 0;
  }
  /* See beforePrint: the drawing scales down to the paper width. */
  .host :deep(> div) {
    width: 100% !important;
    height: auto !important;
  }
  .host :deep(svg) {
    position: static !important;
    display: block;
    max-width: 100%;
    height: auto;
  }
  .values .scroll,
  .failed .scroll {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  thead th,
  tbody th {
    position: static;
  }
  .ring,
  thead th {
    print-color-adjust: exact;
  }
  tr,
  .rings li {
    break-inside: avoid;
  }
}
</style>

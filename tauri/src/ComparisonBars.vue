<script setup lang="ts">
import { computed } from "vue";
const props = defineProps<{
  view: {
    label: string;
    names: string[];
    series: { label: string; values: (number | null)[]; texts: string[] }[];
    planActual?: boolean;
  };
}>();

const LIMIT = 6;
// A bar is drawn only for a finite number that also has its source text. The
// number is never printed: the text beside the bar is the source's own.
const known = (v: unknown, text: unknown): v is number =>
  typeof v === "number" &&
  Number.isFinite(v) &&
  typeof text === "string" &&
  text.trim() !== "";
const groups = computed(() => props.view.series.slice(0, 2));
// One axis for every item, including those past the visible rows.
const axis = computed(() => {
  let low = 0;
  let high = 0;
  for (const s of groups.value)
    props.view.names.forEach((_, i) => {
      const v = s.values[i];
      if (!known(v, s.texts[i])) return;
      low = Math.min(low, v);
      high = Math.max(high, v);
    });
  const span = high - low;
  return { low, span, zero: span ? (-low / span) * 100 : 0 };
});
const pct = (n: number) => Math.round(n * 100) / 100 + "%";
const rows = computed(() =>
  props.view.names.slice(0, LIMIT).map((name, i) => ({
    name,
    lines: groups.value.map((s, k) => {
      const v = s.values[i];
      const text = s.texts[i];
      if (!known(v, text))
        return { k, label: s.label, text: "미확인", state: "none", bar: {} };
      const { span, zero } = axis.value;
      const size = pct(span ? (Math.abs(v) / span) * 100 : 0);
      return {
        k,
        label: s.label,
        text,
        state: v > 0 ? "plus" : v < 0 ? "minus" : "zero",
        bar:
          v < 0
            ? { right: pct(100 - zero), width: size }
            : { left: pct(zero), width: size },
      };
    }),
  })),
);
// Room for the longest source text (CJK counts double), capped in CSS.
const room = computed(() => {
  const longest = rows.value
    .flatMap((row) => row.lines.map((line) => line.text))
    .reduce(
      (most, text) =>
        Math.max(
          most,
          Array.from(text).reduce(
            (sum, c) => sum + (c.codePointAt(0)! > 0x2e7f ? 1 : 0.6),
            0,
          ),
        ),
      0,
    );
  return Math.ceil(longest * 10) / 10 + 0.4 + "em";
});
</script>
<template>
  <div
    class="comparison-bars"
    :class="{ pair: groups.length > 1, plan: view.planActual }"
    :style="{ '--room': room, '--zero': pct(axis.zero) }"
    data-testid="comparison-bars"
    role="group"
    :aria-label="view.label"
  >
    <ul v-if="groups.length > 1" class="legend" aria-hidden="true">
      <li v-for="(s, k) in groups" :key="k" :class="'s' + k">
        <i></i>{{ s.label }}
      </li>
    </ul>
    <ul class="rows">
      <li
        v-for="(row, i) in rows"
        :key="i"
        class="row"
        data-testid="comparison-row"
      >
        <span class="name">{{ row.name }}</span>
        <span class="lines">
          <span
            v-for="line in row.lines"
            :key="line.k"
            class="line"
            :class="['s' + line.k, line.state]"
          >
            <span v-if="line.label" class="sr">{{ line.label }}</span>
            <span class="track" aria-hidden="true">
              <i
                v-if="line.state !== 'none'"
                class="fill"
                :style="line.bar"
              ></i>
            </span>
            <span class="value">{{ line.text }}</span>
          </span>
        </span>
      </li>
    </ul>
    <p v-if="!view.names.length" class="more">비교할 항목이 없습니다.</p>
    <p v-else-if="view.names.length > LIMIT" class="more">
      전체 {{ view.names.length }}개 중 앞 {{ LIMIT }}개를 표시합니다.
    </p>
  </div>
</template>
<style scoped>
.comparison-bars {
  --ink: #1b1c20;
  --soft: #5c5f67;
  --rule: var(--nav-line, #e5e5e5);
  --a: #2156bd;
  --b: #6d7686;
  container-type: inline-size;
  min-width: 0;
  max-width: 100%;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.45;
  white-space: normal;
}
.comparison-bars.plan {
  --a: #9db4e3;
  --b: #2156bd;
}
ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  margin-bottom: 6px;
  color: var(--soft);
  font-size: 12px;
}
.legend li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.legend i {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: var(--a);
  print-color-adjust: exact;
}
.legend .s1 i {
  background: var(--b);
}
.row {
  display: grid;
  grid-template-columns: minmax(0, clamp(5.5rem, 30cqw, 15rem)) minmax(0, 1fr);
  align-items: start;
  gap: 2px 12px;
  padding: 7px 0;
  border-top: 1px solid var(--rule);
  break-inside: avoid;
}
.row:first-child {
  border-top: 0;
}
.name {
  font-weight: 550;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
.lines {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.line {
  display: grid;
  grid-template-columns: minmax(2.5rem, 1fr) minmax(0, min(var(--room), 48%));
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.track {
  position: relative;
  height: 12px;
  border-radius: 2px;
  background: #f1f2f5;
  print-color-adjust: exact;
}
.pair .track {
  height: 10px;
}
/* The shared zero line: every bar starts here. */
.track::before {
  content: "";
  position: absolute;
  left: var(--zero);
  top: -2px;
  bottom: -2px;
  width: 1px;
  background: #8b8e97;
  print-color-adjust: exact;
}
.fill {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 2px;
  border-radius: 0 2px 2px 0;
  background: var(--a);
  print-color-adjust: exact;
}
.s1 .fill {
  background: var(--b);
}
/* Below zero: leftward and hatched, so it does not rely on colour. */
.minus .fill {
  border-radius: 2px 0 0 2px;
  background-image: repeating-linear-gradient(
    135deg,
    transparent 0 3px,
    rgb(255 255 255 / 0.6) 3px 5px
  );
}
/* Exactly zero: a mark on the zero line instead of a bar. */
.zero .fill {
  top: -2px;
  bottom: -2px;
  width: 3px !important;
  min-width: 0;
  margin-left: -1px;
  border-radius: 1px;
  background: var(--ink);
}
/* Unknown: no track, no zero line, only a dashed placeholder. */
.none .track {
  height: 0;
  border-top: 1px dashed #a9acb4;
  background: none;
}
.none .track::before {
  content: none;
}
.value {
  text-align: right;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.none .value {
  color: var(--soft);
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.more {
  margin: 6px 0 0;
  color: var(--soft);
  font-size: 12.5px;
  line-height: 1.6;
}
@container (max-width: 380px) {
  .row {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (forced-colors: active) {
  .track {
    border: 1px solid CanvasText;
    background: none;
  }
  .fill,
  .legend i {
    forced-color-adjust: none;
    background-color: CanvasText;
  }
  .s1 .fill,
  .legend .s1 i {
    background-color: GrayText;
  }
  .track::before {
    background: CanvasText;
  }
}
@media print {
  .comparison-bars {
    color: black;
    font-size: 9pt;
  }
  .row {
    padding: 4pt 0;
    border-top: 0.5pt solid #9a9a9a;
  }
  .track {
    outline: 0.5pt solid #9a9a9a;
  }
  .none .track {
    outline: 0;
  }
  .legend,
  .more,
  .none .value {
    color: #333;
  }
}
</style>

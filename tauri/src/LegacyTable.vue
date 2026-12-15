<script setup lang="ts">
import { computed, h, ref, useId, type FunctionalComponent } from "vue";
import { Search, X } from "@lucide/vue";
import type { ReportTable } from "./graph-preview";
import { reportHeadings } from "./answer-insights";
const props = defineProps<{ table: ReportTable }>();

// Tools appear only when a table is long enough to need them.
const headings = computed(() => reportHeadings(props.table.headers));
const MANY = 12;
const note = computed(() => props.table.note);
const many = computed(() => props.table.rows.length > MANY);
const open = ref(false);
const query = ref("");
const slid = ref(false);
const id = useId();

// Alignment only: a cell's text is never parsed, rounded or re-formatted.
const BLANK = /^(?:|-|–|—|N\/A|n\/a)$/;
const NUMBER =
  /^[+\-−–]?[₩$€¥]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s?(?:%|[^\d\s.,:;/~\-]{1,3})?$/u;
const MOMENT = /^(?=.*\d)[\d\s:./~\-T+()년월일시분초오전후APMapm,]{1,32}$/;
const numeric = computed(() =>
  props.table.headers.map((_, k) => {
    if (!k) return false;
    const cells = [...props.table.rows, props.table.total]
      .filter((row) => row.length)
      .map((row) => row[k].trim())
      .filter((cell) => !BLANK.test(cell));
    return cells.length > 0 && cells.every((cell) => NUMBER.test(cell));
  }),
);
// A column keeps room for its longest text (CJK counts double) up to a cap, so
// a wide table scrolls sideways instead of wrapping every cell.
const room = computed(() =>
  headings.value.map((head, k) => {
    const longest = [head, ...props.table.rows.map((row) => row[k])].reduce(
      (most, cell) =>
        Math.max(
          most,
          Array.from(cell).reduce(
            (sum, c) => sum + (c.codePointAt(0)! > 0x2e7f ? 1 : 0.58),
            0,
          ),
        ),
      0,
    );
    return { "--room": Math.ceil(longest + 2) + "em" };
  }),
);
const look = (cell: string, k: number) => ({
  num: numeric.value[k],
  tight: !numeric.value[k] && MOMENT.test(cell.trim()),
});

// Matching follows a Hangul syllable while it is still being composed: a
// trailing lone jamo is ignored, and "부" also finds "불".
const find = computed(() => {
  const typed = Array.from(
    query.value
      .normalize("NFC")
      .trim()
      .replace(/[ㄱ-ㅎㅏ-ㅣ]+$/u, ""),
  );
  const tail = typed.pop();
  if (!many.value || !tail) return null;
  const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const code = tail.codePointAt(0)!;
  const composing =
    code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 0;
  return new RegExp(
    `(${literal(typed.join(""))}${
      composing ? `[${tail}-${String.fromCodePoint(code + 27)}]` : literal(tail)
    })`,
    "iu",
  );
});
const rows = computed(() => {
  const all = props.table.rows.map((row, n) => ({ row, n }));
  const re = find.value;
  return re
    ? all.filter(({ row }) => row.some((c) => re.test(c.normalize("NFC"))))
    : all;
});
const Cell: FunctionalComponent<{ text: string }> = ({ text }) => {
  const re = find.value;
  return re && text === text.normalize("NFC")
    ? text.split(re).map((s, j) => (j % 2 ? h("mark", s) : s))
    : text;
};
Cell.props = ["text"];

const status = computed(() =>
  find.value
    ? `${props.table.rows.length}행 중 ${rows.value.length}행 일치`
    : `${props.table.rows.length}행 · ${props.table.headers.length}열`,
);
</script>
<template>
  <div class="evidence" :class="{ capped: many && !open, slid }">
    <div class="frame">
      <div v-if="many" class="table-tools">
        <label class="find" role="search">
          <Search :size="14" aria-hidden="true" />
          <span class="sr">표 안에서 찾기</span>
          <input
            type="search"
            :value="query"
            placeholder="표 안에서 찾기"
            autocomplete="off"
            spellcheck="false"
            enterkeyhint="search"
            :aria-controls="id"
            data-testid="graph-table-find"
            @input="query = ($event.target as HTMLInputElement).value"
            @keydown.esc="query = ''"
          />
          <button
            v-if="query"
            type="button"
            class="clear"
            aria-label="검색어 지우기"
            @click="query = ''"
          >
            <X :size="14" aria-hidden="true" />
          </button>
        </label>
        <p
          class="table-count"
          aria-live="polite"
          data-testid="graph-table-status"
        >
          {{ status }}
        </p>
        <button
          type="button"
          class="expand"
          :aria-expanded="open"
          :aria-controls="id"
          data-testid="graph-table-expand"
          @click="open = !open"
        >
          {{ open ? "접기" : "모두 펼치기" }}
        </button>
      </div>
      <div
        class="scroll"
        tabindex="0"
        role="region"
        :aria-label="table.title"
        @scroll.passive="
          slid = ($event.currentTarget as HTMLElement).scrollLeft > 0
        "
      >
        <table :id="id" data-testid="graph-table">
          <caption>
            <span class="title">{{ table.title }}</span>
          </caption>
          <thead>
            <tr>
              <th
                v-for="(head, k) in headings"
                :key="k"
                scope="col"
                :class="{ num: numeric[k] }"
                :style="room[k]"
              >
                {{ head }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="{ row, n } in rows" :key="n">
              <th scope="row"><Cell :text="row[0]" /></th>
              <td
                v-for="(cell, k) in row.slice(1)"
                :key="k"
                :class="look(cell, k + 1)"
              >
                <Cell :text="cell" />
              </td>
            </tr>
          </tbody>
          <tfoot v-if="table.total.length">
            <tr>
              <th scope="row">{{ table.total[0] }}</th>
              <td
                v-for="(cell, k) in table.total.slice(1)"
                :key="k"
                :class="look(cell, k + 1)"
              >
                {{ cell }}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
    <p v-if="!table.rows.length">표에 표시할 행이 없습니다.</p>
    <p v-else-if="find && !rows.length" data-testid="graph-table-none">
      찾는 내용과 일치하는 행이 없습니다.
    </p>
    <p v-if="find" class="filtered">
      검색 중: 전체 {{ table.rows.length }}행 중 {{ rows.length }}행만 표시하고
      있습니다.<template v-if="table.total.length">
        맨 아래 행은 검색과 관계없이 원본 그대로입니다.</template
      >
    </p>
    <p v-if="table.partial">
      일부 열 또는 행만 표시했습니다. 전체 {{ table.count }}행 중
      {{ table.rows.length }}행을 보여 줍니다.
    </p>
    <p v-if="note">{{ note }}</p>
  </div>
</template>
<style scoped>
.evidence {
  --rule: var(--nav-line, #e5e5e5);
  --head: var(--panel-bg, #fafafa);
  --ink: #1b1c20;
  --soft: #5c5f67;
  container-type: inline-size;
  min-width: 0;
  max-width: 100%;
  margin-block: 18px;
  color: var(--ink);
  font-size: 13px;
  white-space: normal;
}
.evidence > p {
  margin: 6px 2px 0;
  color: var(--soft);
  font-size: 12.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.filtered {
  display: none;
}
.frame {
  border: 1px solid var(--rule);
  border-radius: 12px;
  background: white;
  overflow: hidden;
}
.table-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  padding: 7px 8px 7px 10px;
  border-bottom: 1px solid var(--rule);
  background: var(--head);
}
.find {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 150px;
  max-width: 280px;
  min-width: 0;
  height: 30px;
  margin: 0;
  padding: 0 4px 0 9px;
  border: 1px solid #d5d6db;
  border-radius: 8px;
  background: white;
  color: var(--soft);
  cursor: text;
}
.find:focus-within {
  border-color: #3f7ad6;
  outline: 2px solid #5790e7;
  outline-offset: 0;
}
.find input {
  flex: 1;
  width: auto;
  min-width: 0;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  outline: 0;
  background: none;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.4;
}
.find input::placeholder {
  color: #6f727a;
  opacity: 1;
}
.find input::-webkit-search-cancel-button {
  display: none;
}
.clear {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  color: var(--soft);
}
.table-count {
  margin: 0 0 0 auto;
  color: var(--soft);
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.expand {
  min-height: 28px;
  padding: 0 9px;
  border: 1px solid #d5d6db;
  border-radius: 8px;
  background: white;
  color: #33363d;
  font-size: 12px;
  white-space: nowrap;
}
.clear:hover,
.expand:hover {
  background: var(--nav-hover, #eae9ea);
  color: var(--ink);
}
.clear:focus-visible,
.expand:focus-visible {
  outline-width: 2px;
  outline-offset: 1px;
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.scroll {
  max-width: 100%;
  overflow: auto;
  overscroll-behavior-x: contain;
}
.scroll:focus-visible {
  outline: 2px solid #5790e7;
  outline-offset: -2px;
}
.capped .scroll {
  max-height: min(27.5rem, 70vh);
}
table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-variant-numeric: tabular-nums;
}
caption {
  text-align: left;
  caption-side: top;
}
/* The title stays in view while the columns scroll sideways. */
.title {
  display: block;
  position: sticky;
  left: 0;
  width: fit-content;
  max-width: calc(100cqw - 2px);
  padding: 12px 14px 11px;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.45;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
th,
td {
  min-width: 3.5rem;
  max-width: 20rem;
  padding: 8px 12px;
  border-top: 1px solid var(--rule);
  background: white;
  text-align: left;
  vertical-align: top;
  white-space: pre-line;
  line-height: 1.45;
  word-break: keep-all;
  overflow-wrap: break-word;
}
th {
  font-weight: 550;
}
.num {
  text-align: right;
  white-space: nowrap;
}
.tight {
  white-space: nowrap;
}
thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  border-bottom: 1px solid #d4d4d8;
  background: var(--head);
  color: #45484f;
  font-size: 12px;
  font-weight: 600;
  vertical-align: bottom;
  min-width: min(var(--room, 3.5rem), 15rem);
}
tbody tr:first-child > * {
  border-top: 0;
}
:is(tbody, tfoot) th {
  position: sticky;
  left: 0;
  z-index: 1;
}
thead th:first-child {
  left: 0;
  z-index: 3;
}
tr > :first-child {
  min-width: min(var(--room, 3.5rem), 15rem, 40cqw);
  max-width: min(18rem, 42cqw);
  padding-left: 14px;
}
tr > :last-child {
  padding-right: 14px;
}
.slid tr > :first-child {
  box-shadow: 1px 0 0 #d4d4d8;
  clip-path: inset(0 -1px 0 0);
}
tbody tr:hover > * {
  background: #f3f5f9;
}
tfoot :is(th, td) {
  position: sticky;
  bottom: 0;
  z-index: 2;
  border-top: 1px solid #c9cad0;
  background: var(--head);
  font-weight: 650;
}
tfoot th {
  z-index: 3;
}
:deep(mark) {
  border-radius: 2px;
  background: #ffe9a8;
  color: inherit;
}
@media (forced-colors: active) {
  .find,
  .expand {
    border-color: ButtonText;
  }
}
@media print {
  .evidence {
    margin-block: 10pt;
    font-size: 9pt;
    color: black;
  }
  .table-tools {
    display: none;
  }
  .filtered {
    display: block;
  }
  .frame {
    border: 0;
    border-radius: 0;
    overflow: visible;
  }
  .scroll,
  .capped .scroll {
    max-height: none;
    overflow: visible;
  }
  table {
    border-bottom: 0.75pt solid black;
  }
  caption {
    break-after: avoid;
  }
  .title {
    position: static;
    max-width: none;
    padding: 0 0 5pt;
    font-size: 10.5pt;
  }
  /* The source's closing row prints once, after the last row. */
  tfoot {
    display: table-row-group;
  }
  tr {
    break-inside: avoid;
  }
  th,
  td,
  tr > :first-child,
  tr > :last-child {
    position: static !important;
    min-width: 0 !important;
    overflow-wrap: anywhere;
    max-width: none;
    padding: 3pt 5pt;
    border-top: 0.5pt solid #9a9a9a;
    background: none !important;
    box-shadow: none;
    clip-path: none;
  }
  thead th {
    border-top: 0.75pt solid black;
    border-bottom: 0.75pt solid black;
    color: black;
    font-size: 8.5pt;
    overflow-wrap: break-word;
  }
  tfoot :is(th, td) {
    border-top: 0.75pt solid black;
  }
  :deep(mark) {
    background: none;
    font-weight: 700;
    text-decoration: underline;
  }
  .evidence > p {
    font-size: 8.5pt;
    color: #333;
  }
}
</style>

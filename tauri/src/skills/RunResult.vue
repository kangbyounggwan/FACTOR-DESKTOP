<script setup lang="ts">
// The result of a run that ended, what it found before what it did: one
// line on how it ended and what changed since the last earlier run of the
// same automation, the rows and values that changed, then each page it read
// with its tables, their figures and its text. The steps it went through
// are told below it, by the session view.
import { computed, reactive, useId } from "vue";
import { CircleAlert, CircleCheck, CircleX, ListPlus } from "@lucide/vue";
import CopyText from "../CopyText.vue";
import {
  addressText,
  changingText,
  checkNote,
  checks,
  details,
  interruptedNote,
  reasonText,
  resultText,
  stamp,
  stepName,
  type Ended,
  type Line,
  type Page,
} from "./automation";
import {
  aligned,
  basisText,
  clockColumns,
  columnName,
  compare,
  figures,
  headline,
  remarks,
  rowChanges,
  tableName,
  taskText,
  textLines,
  totalRow,
  tsv,
  type Table,
} from "./runInsight";
import "./studio.css";

const props = defineProps<{
  ended: Ended;
  // The last earlier run of the same automation that read a page: null
  // when this is the first run, undefined while it is looked for or when
  // no earlier run read a page.
  previous?: { pages: Page[]; started: number } | null;
  // The view offers 다시 실행 beside the result.
  again?: boolean;
  // What became of 할 일 추가, when the view offers it.
  taskNote?: string;
  tasks?: boolean;
}>();
const emit = defineEmits<{ task: [title: string] }>();
const id = useId();
const pages = computed(() => props.ended.result.pages);
const comparison = computed(() =>
  props.previous === undefined
    ? undefined
    : compare(props.previous, { pages: pages.value }),
);
const line = computed(() => headline(props.ended, comparison.value));
const tone = computed(() => {
  const { reason, unsure } = props.ended.result;
  return reason === "interrupted" || unsure.length
    ? "check"
    : reason === "finished"
      ? "done"
      : "stopped";
});
const icons = { done: CircleCheck, check: CircleAlert, stopped: CircleX };
// What to do next, for a run that did not finish. A plain 다시 실행 is the
// button below when the view offers it.
const next = computed(() => {
  const reason = props.ended.result.reason;
  if (reason === "interrupted") return interruptedNote;
  if (reason === "finished") return "";
  const then = reasonText(props.ended).split(" · ").slice(1).join(" · ");
  return props.again && then === "다시 실행" ? "" : then;
});
const named = computed(() => ({ labels: props.ended.labels }));
const unsure = computed(() => checks(props.ended));
const since = computed(() =>
  props.previous ? stamp(props.previous.started).slice(0, 16) : "",
);
const whole = computed(() => resultText(props.ended));
// A list wraps after its dots, never before one.
const tight = (text: string) => text.replaceAll(" · ", " · ");

// Pages by title, with the step when another page has the same.
function byTitle(list: readonly Pick<Page, "title" | "step">[]) {
  const seen = new Map<string, number>();
  for (const page of list)
    seen.set(page.title, (seen.get(page.title) ?? 0) + 1);
  return list.map(
    (page) =>
      (page.title || "제목 없는 화면") +
      ((seen.get(page.title) ?? 0) > 1
        ? " · " + (page.step === null ? "준비" : page.step + 1 + "단계")
        : ""),
  );
}
const titles = computed(() => byTitle(pages.value));
const goneTitles = computed(() => byTitle(comparison.value?.gone ?? []));
const columnsOf = (table: Table) =>
  Array.from(
    { length: Math.max(table.head.length, ...table.rows.map((r) => r.length)) },
    (_, c) => c,
  );

// ── 바뀐 점 ──
const listed = 20;
// Each page with something to tell, in the order the pages were read: its
// tables with rows or values that changed and its new lines of text.
const moved = computed(() => {
  const c = comparison.value;
  if (c?.verdict !== "changes") return [];
  return c.pages.flatMap((change, p) => {
    const page = pages.value[p];
    const tables = change.fresh
      ? []
      : change.tables.flatMap((told, at) => {
          if (
            !told.fresh &&
            !told.added.length &&
            !told.removed.length &&
            !told.changed.length
          )
            return [];
          const table = page.tables[at];
          return [
            {
              at,
              told,
              table,
              columns: columnsOf(table),
              numeric: aligned(table),
              rows: rowChanges(told),
              clocks: clockColumns(told),
            },
          ];
        });
    return change.fresh ||
      tables.length ||
      change.gone.length ||
      change.lines.length
      ? [{ p, change, tables }]
      : [];
  });
});
// Like the last run but for dates and times: the columns where they moved.
const clocks = computed(() =>
  comparison.value?.verdict === "same"
    ? comparison.value.pages.flatMap((page) =>
        page.tables.flatMap((table) =>
          clockColumns(table).map((clock) => ({ ...clock, name: table.name })),
        ),
      )
    : [],
);

// ── 읽은 내용 ──
type Item = { key: string; step: number } & (
  { type: "page"; page: Page; at: number } | { type: "unread"; line: Line }
);
// The pages and the screens that could not be read, by step.
const items = computed(() =>
  [
    ...pages.value.map((page, at): Item => ({
      key: "p" + at,
      step: page.step ?? -1,
      type: "page",
      page,
      at,
    })),
    ...props.ended.log.flatMap((line, i): Item[] =>
      line.detail === "unread"
        ? [{ key: "u" + i, step: line.step ?? -1, type: "unread", line }]
        : [],
    ),
  ].sort((a, b) => a.step - b.step),
);
// Each table as drawn: its rows new since the previous run and its values
// that changed marked, its number columns to the right.
const sheets = computed(() =>
  pages.value.map((page, p) =>
    page.tables.map((table, t) => {
      const told = comparison.value?.pages[p]?.tables[t];
      const changed = (told?.changed ?? []).filter((c) => !c.clock);
      return {
        at: t,
        table,
        name: tableName(table, t),
        rows: table.rows.length + table.more,
        added: new Set(told?.fresh ? [] : (told?.added ?? [])),
        totals: new Set(
          table.rows.flatMap((row, r) => (totalRow(row) ? [r] : [])),
        ),
        was: new Map(changed.map((c) => [c.at.join(":"), c.from] as const)),
        numeric: aligned(table),
        wide: columnsOf(table).map((c) =>
          table.rows.some((row) => [...(row[c] ?? "")].length > 24),
        ),
        figures: figures(table),
        basis: basisText(table),
        tsv: tsv(table),
      };
    }),
  ),
);
// What stands out in the tables of production, by table.
const remarked = computed(() =>
  pages.value.flatMap((page) =>
    page.tables.flatMap((table, t) => {
      const found = remarks(table);
      return found.length
        ? [{ name: tableName(table, t), title: page.title, found }]
        : [];
    }),
  ),
);
const shownLines = 4;
const texts = computed(() => pages.value.map(textLines));
const long = (at: number) =>
  texts.value[at].length > shownLines ||
  texts.value[at].join("\n").length > 280;
const open = reactive(new Set<number>());
const toggle = (at: number) => (open.has(at) ? open.delete(at) : open.add(at));
const count = (n: number) => n.toLocaleString("ko-KR");
</script>
<template>
  <section
    class="run-result"
    :data-tone="tone"
    :aria-labelledby="id + '-head'"
    data-testid="run-result"
  >
    <header class="result-head">
      <component :is="icons[tone]" class="tone" aria-hidden="true" />
      <h3 :id="id + '-head'" data-testid="result-headline">
        {{ tight(line) }}
      </h3>
    </header>
    <p v-if="next" class="next" data-testid="result-next">{{ tight(next) }}</p>
    <section
      v-if="unsure.length"
      class="checks"
      :aria-labelledby="id + '-checks'"
      data-testid="session-unsure"
    >
      <h4 :id="id + '-checks'">확인 필요 {{ unsure.length }}건</h4>
      <p>{{ checkNote }}</p>
      <ol>
        <li
          v-for="{ step, page } in unsure"
          :key="step"
          data-testid="session-unsure-step"
        >
          <b>{{ stepName(named, step) }}</b>
          <template v-if="page">
            <span>클릭 뒤 화면 · {{ page.title || "제목 없는 화면" }}</span>
            <span v-if="addressText(page.address)" class="address">{{
              addressText(page.address)
            }}</span>
            <p v-if="page.changing" class="changing">{{ changingText }}</p>
            <p v-if="page.text" class="text after" tabindex="0">
              {{ page.text }}
            </p>
          </template>
          <span v-else>클릭 뒤 화면 없음</span>
        </li>
      </ol>
    </section>

    <section
      v-if="remarked.length"
      class="part"
      :aria-labelledby="id + '-remarks'"
      data-testid="result-remarks"
    >
      <div class="part-head">
        <h4 :id="id + '-remarks'">특이점</h4>
      </div>
      <div v-for="(group, g) in remarked" :key="g" class="remarks">
        <p v-if="remarked.length > 1" class="told-name">
          <b>{{ group.title }}</b> · {{ group.name }}
        </p>
        <ul>
          <li
            v-for="(remark, r) in group.found"
            :key="r"
            :data-kind="remark.kind"
            data-testid="result-remark"
          >
            {{ tight(remark.text) }}
          </li>
        </ul>
      </div>
    </section>
    <section
      v-if="comparison && comparison.verdict !== 'first' && pages.length"
      class="part"
      :aria-labelledby="id + '-changes'"
      data-testid="result-changes"
    >
      <div class="part-head">
        <h4 :id="id + '-changes'">바뀐 점</h4>
        <span class="since">비교 기준 · {{ since }} 실행</span>
      </div>
      <p
        v-if="comparison.verdict === 'same'"
        class="same"
        data-testid="result-same"
      >
        <CircleCheck aria-hidden="true" />지난 실행과 같음
      </p>
      <p
        v-for="clock in clocks"
        :key="clock.name + clock.column"
        class="clock"
        data-testid="result-clock"
      >
        시각 갱신 · {{ clock.name }} · {{ clock.column }}
        {{ count(clock.count) }}건
      </p>
      <article
        v-for="group in moved"
        :key="group.p"
        class="moved"
        :aria-labelledby="id + '-m' + group.p"
      >
        <h5 :id="id + '-m' + group.p">
          {{ titles[group.p]
          }}<span
            v-if="group.change.fresh"
            class="tag new"
            data-testid="result-new-page"
            >새 화면</span
          >
        </h5>
        <div
          v-for="item in group.tables"
          :key="item.at"
          class="told"
          role="group"
          :aria-label="item.told.name"
          data-testid="result-change"
        >
          <p class="told-name">
            <b>{{ item.told.name }}</b><span
              v-if="item.told.fresh"
              class="tag new"
              data-testid="result-new-table"
              >새 표</span
            ><span
              v-if="item.told.partial"
              class="tag"
              data-testid="result-partial"
              >일부 행만 비교</span
            >
          </p>
          <div
            v-if="item.told.added.length || item.told.removed.length"
            class="sheet"
            tabindex="0"
            role="region"
            :aria-label="item.told.name + ' · 새 행과 사라진 행'"
          >
            <table>
              <thead>
                <tr>
                  <th scope="col" class="mark">변경</th>
                  <th
                    v-for="c in item.columns"
                    :key="c"
                    scope="col"
                    :class="{ num: item.numeric[c] }"
                  >
                    {{ columnName(item.table, c) }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="r in item.told.added.slice(0, listed)"
                  :key="'a' + r"
                  class="added"
                  data-testid="result-added-row"
                >
                  <td class="mark"><span class="tag new">새 행</span></td>
                  <td
                    v-for="c in item.columns"
                    :key="c"
                    :class="{ num: item.numeric[c] }"
                  >
                    {{ item.table.rows[r][c] }}
                  </td>
                </tr>
                <tr
                  v-for="(row, k) in item.told.removed.slice(0, listed)"
                  :key="'r' + k"
                  class="removed"
                  data-testid="result-removed-row"
                >
                  <td class="mark"><span class="tag gone">사라짐</span></td>
                  <td
                    v-for="c in item.columns"
                    :key="c"
                    :class="{ num: item.numeric[c] }"
                  >
                    {{ row[c] }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p
            v-if="
              item.told.added.length > listed ||
              item.told.removed.length > listed
            "
            class="more"
          >
            {{
              [
                item.told.added.length > listed
                  ? "새 행 외 " + count(item.told.added.length - listed) + "행"
                  : "",
                item.told.removed.length > listed
                  ? "사라진 행 외 " +
                    count(item.told.removed.length - listed) +
                    "행"
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")
            }}
          </p>
          <ul v-if="item.rows.length" class="values">
            <li
              v-for="(row, k) in item.rows.slice(0, listed)"
              :key="k"
              data-testid="result-changed"
            >
              <b v-if="row.row" class="key">{{ row.row }}</b>
              <span v-for="cell in row.cells" :key="cell.column" class="value"
                ><span class="column">{{ cell.column }}</span
                ><span class="sr-only">이전</span
                ><del>{{ cell.from || "빈 값" }}</del
                ><span class="arrow" aria-hidden="true">→</span
                ><span class="sr-only">이후</span
                ><ins>{{ cell.to || "빈 값" }}</ins></span
              >
            </li>
          </ul>
          <p v-if="item.rows.length > listed" class="more">
            외 {{ count(item.rows.length - listed) }}행
          </p>
          <p
            v-for="clock in item.clocks"
            :key="clock.column"
            class="clock"
            data-testid="result-clock"
          >
            시각 갱신 · {{ clock.column }} {{ count(clock.count) }}건
          </p>
        </div>
        <p
          v-for="(gone, k) in group.change.gone"
          :key="'g' + k"
          class="gone"
          data-testid="result-gone-table"
        >
          사라진 표 · {{ gone }}
        </p>
        <div
          v-if="group.change.lines.length"
          class="lines"
          data-testid="result-lines"
        >
          <p class="told-name"><b>바뀐 문구</b></p>
          <ul>
            <li v-for="(text, k) in group.change.lines" :key="k">
              <template v-if="text.from"
                ><span class="sr-only">이전</span><del>{{ text.from }}</del
                ><span class="arrow" aria-hidden="true">→</span
                ><span class="sr-only">이후</span></template
              ><ins>{{ text.text }}</ins>
            </li>
          </ul>
          <p v-if="group.change.more" class="more">
            외 {{ count(group.change.more) }}줄
          </p>
        </div>
      </article>
      <p
        v-for="(gone, k) in goneTitles"
        :key="'p' + k"
        class="gone"
        data-testid="result-gone-page"
      >
        이번에 읽지 않은 화면 · {{ gone }}
      </p>
    </section>

    <section
      v-if="items.length"
      class="part"
      :aria-labelledby="id + '-read'"
      data-testid="result-read"
    >
      <div class="part-head">
        <h4 :id="id + '-read'">읽은 내용</h4>
      </div>
      <template v-for="item in items" :key="item.key">
        <article
          v-if="item.type === 'page'"
          class="page"
          :aria-labelledby="id + '-p' + item.at"
          data-testid="result-page"
        >
          <header class="page-head">
            <h5 :id="id + '-p' + item.at">{{ titles[item.at] }}</h5>
            <p
              v-if="addressText(item.page.address)"
              class="address"
              data-testid="result-address"
            >
              {{ addressText(item.page.address) }}
            </p>
          </header>
          <p v-if="item.page.changing" class="changing">{{ changingText }}</p>
          <p
            v-if="item.page.fields?.length"
            class="bar"
            data-testid="result-bar"
          >
            검색 조건 ·
            {{
              item.page.fields
                .map((f) => (f.value ? f.name + " " + f.value : f.name))
                .join(" · ")
            }}
          </p>
          <p v-if="item.page.headings.length" class="headings">
            {{ item.page.headings.join(" · ") }}
          </p>
          <div
            v-for="sheet in sheets[item.at]"
            :key="sheet.at"
            class="block"
            role="group"
            :aria-label="sheet.name"
          >
            <p class="told-name">
              <b>{{ sheet.name }}</b><span class="rows"
                >{{ count(sheet.rows) }}행</span
              >
            </p>
            <div
              class="sheet"
              tabindex="0"
              role="region"
              :aria-label="sheet.name"
              data-testid="result-table"
            >
              <table>
                <caption class="sr-only">
                  {{
                    sheet.name
                  }}
                </caption>
                <thead v-if="sheet.table.head.length">
                  <tr>
                    <th
                      v-for="(name, c) in sheet.table.head"
                      :key="c"
                      scope="col"
                      :class="{ num: sheet.numeric[c] }"
                    >
                      {{ name }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="(row, r) in sheet.table.rows"
                    :key="r"
                    :class="{
                      added: sheet.added.has(r),
                      total: sheet.totals.has(r),
                    }"
                    :data-testid="
                      sheet.added.has(r) ? 'result-new-row' : undefined
                    "
                  >
                    <td
                      v-for="(cell, c) in row"
                      :key="c"
                      :class="{
                        num: sheet.numeric[c],
                        wide: sheet.wide[c],
                        changed: sheet.was.has(r + ':' + c),
                      }"
                      :title="
                        sheet.was.has(r + ':' + c)
                          ? '이전 · ' + (sheet.was.get(r + ':' + c) || '빈 값')
                          : undefined
                      "
                    >
                      <span v-if="!c && sheet.added.has(r)" class="tag new"
                        >새</span
                      >{{ cell
                      }}<span v-if="sheet.was.has(r + ':' + c)" class="sr-only"
                        >, 이전
                        {{ sheet.was.get(r + ":" + c) || "빈 값" }}</span
                      >
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="foot">
              <p v-if="sheet.table.more" class="more" data-testid="result-more">
                외 {{ count(sheet.table.more) }}행
              </p>
              <p
                v-if="sheet.figures.length && sheet.basis"
                class="basis"
                data-testid="result-basis"
              >
                {{ sheet.basis }}
              </p>
              <dl
                v-if="sheet.figures.length"
                class="figures"
                data-testid="result-figures"
              >
                <div v-for="figure in sheet.figures" :key="figure.at">
                  <dt>{{ figure.name }}</dt>
                  <dd>{{ tight(figure.text) }}</dd>
                </div>
              </dl>
              <CopyText label="표 복사" :text="sheet.tsv" />
            </div>
          </div>
          <div v-if="texts[item.at].length" class="text-block">
            <p
              :id="id + '-t' + item.at"
              class="text"
              :data-open="open.has(item.at) || !long(item.at)"
              data-testid="result-text"
            >
              {{
                (open.has(item.at)
                  ? texts[item.at]
                  : texts[item.at].slice(0, shownLines)
                ).join("\n")
              }}
            </p>
            <button
              v-if="long(item.at)"
              type="button"
              class="sk-text toggle"
              :aria-expanded="open.has(item.at)"
              :aria-controls="id + '-t' + item.at"
              data-testid="result-text-toggle"
              @click="toggle(item.at)"
            >
              {{ open.has(item.at) ? "접기" : "더 보기" }}
            </button>
          </div>
        </article>
        <article v-else class="page unread" data-testid="result-unread">
          <h5>{{ details.unread[0] }}</h5>
          <p class="address">{{ stepName(named, item.line.step) }}</p>
        </article>
      </template>
    </section>

    <div class="actions" data-testid="result-actions">
      <CopyText label="전체 복사" :text="whole" />
      <button
        v-if="tasks"
        type="button"
        class="sk-ghost task"
        data-testid="result-task"
        @click="emit('task', taskText(ended, comparison))"
      >
        <ListPlus aria-hidden="true" />할 일 추가
      </button>
      <slot name="actions" />
      <p
        v-if="taskNote"
        class="task-note"
        role="status"
        data-testid="result-task-note"
      >
        {{ taskNote }}
      </p>
    </div>
  </section>
</template>
<style scoped>
.run-result {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  padding: 16px 18px 14px;
  border: 1px solid var(--sk-line, #e6e6e8);
  border-radius: 12px;
  background: #fff;
  color: var(--sk-ink, #1c1d22);
}
:is(h4, h5, ul, ol, dl) {
  margin: 0;
}
p {
  margin: 0;
  color: inherit;
  line-height: 1.55;
}
.result-head {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}
.result-head h3 {
  font-size: 16px;
  font-weight: 650;
  line-height: 1.5;
  letter-spacing: -0.01em;
}
.tone {
  flex: none;
  width: 20px;
  height: 20px;
  margin-top: 2px;
}
[data-tone="done"] .tone {
  color: #1f9d6c;
}
[data-tone="check"] .tone {
  color: #b26b00;
}
[data-tone="stopped"] .tone {
  color: #b3372b;
}
.next {
  margin-top: -10px;
  padding-left: 29px;
  font-size: 13px;
  color: #5d6068;
}
[data-tone="check"] .next {
  color: #7a4a06;
}
/* Presses whose result is unknown: the user looks before anything else. */
.checks {
  padding: 12px 14px;
  border-radius: 10px;
  background: #fff6e5;
  color: #5c3a05;
}
.checks h4 {
  font-size: 14px;
  font-weight: 620;
  color: #7a4a06;
}
.checks > p {
  margin-top: 2px;
  font-size: 13px;
}
.checks ol {
  list-style: none;
  margin-top: 8px;
  padding: 0;
}
.checks li {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  padding-top: 8px;
  border-top: 1px solid #f0dcb4;
  font-size: 13px;
}
/* The screen read right after the press, to judge what it did. */
.checks .text.after {
  margin-top: 4px;
  max-height: 150px;
  overflow: auto;
  background: #fff;
  scrollbar-width: thin;
}
.checks li + li {
  margin-top: 8px;
}
.checks b {
  font-weight: 600;
  color: var(--sk-ink, #1c1d22);
}
.part {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding-top: 14px;
  border-top: 1px solid var(--sk-line, #e6e6e8);
}
.part-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 12px;
}
.part-head h4 {
  font-size: 13px;
  font-weight: 650;
  color: #4b4e56;
}
.since,
.address,
.rows {
  font-size: 12.5px;
  color: var(--sk-faint, #63666f);
  font-variant-numeric: tabular-nums;
}
.same {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  font-weight: 560;
  color: #176249;
}
.same svg {
  width: 17px;
  height: 17px;
}
.moved,
.page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}
.moved + .moved,
.page + .page {
  padding-top: 12px;
  border-top: 1px dashed var(--sk-line, #e6e6e8);
}
h5 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  font-size: 15px;
  font-weight: 640;
  line-height: 1.5;
}
.told {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
}
.told-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  font-size: 13px;
}
.told-name b {
  font-weight: 600;
}
.tag {
  flex: none;
  display: inline-block;
  padding: 1px 7px;
  border-radius: 5px;
  background: #f1f2f3;
  color: #50535b;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.55;
  white-space: nowrap;
}
.tag.new {
  background: #e3f3ea;
  color: #176249;
}
.tag.gone {
  background: #f1f2f3;
  color: #6b6e76;
}
/* A wide table scrolls in its own box; it never widens the card. The box
   holds what is hidden from sight in it too. */
.sheet {
  position: relative;
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--sk-line, #e6e6e8);
  border-radius: 9px;
  scrollbar-width: thin;
  overflow-wrap: normal;
  word-break: keep-all;
}
.sheet:focus-visible,
.text:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
th,
td {
  padding: 6px 10px;
  text-align: left;
  vertical-align: top;
  white-space: nowrap;
  border-top: 1px solid var(--sk-line, #e6e6e8);
}
thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  border-top: none;
  background: #f4f4f5;
  font-weight: 580;
  color: #3d4048;
  box-shadow: inset 0 -1px var(--sk-line, #e6e6e8);
}
tbody tr:first-child td {
  border-top: none;
}
.num {
  text-align: right;
}
td.wide {
  min-width: 14em;
  max-width: 26em;
  white-space: normal;
}
.mark {
  width: 1%;
}
tr.added td {
  background: #f1f9f4;
}
tr.added td:first-child {
  box-shadow: inset 3px 0 #2f9e6b;
}
/* A row that sums the others, left out of the figures. */
tr.total td {
  background: #fafafa;
  font-weight: 620;
}
tr.removed td:not(.mark) {
  color: #8a8d94;
  text-decoration: line-through;
}
td.changed {
  background: #fff4dc;
  box-shadow: inset 0 -2px #e9b649;
}
td .tag {
  margin-right: 6px;
  padding-inline: 5px;
  font-size: 11px;
}
.more,
.clock,
.gone {
  font-size: 12.5px;
  color: var(--sk-faint, #63666f);
}
/* Changed values: the row, then each column as before → after. */
.values {
  display: grid;
  gap: 4px;
  padding: 0;
  list-style: none;
}
.values li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 14px;
  padding: 7px 12px;
  border-radius: 8px;
  background: #fffaf0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.key {
  font-weight: 620;
}
.value {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 6px;
}
.column {
  color: var(--sk-faint, #63666f);
}
del {
  color: #8a8d94;
  text-decoration: line-through;
}
ins {
  font-weight: 620;
  text-decoration: none;
  color: #7a4a06;
}
.arrow {
  color: #a5a8ae;
}
.lines ul {
  display: grid;
  gap: 3px;
  margin-top: 4px;
  padding: 0;
  list-style: none;
}
.lines li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 6px;
  padding: 6px 12px;
  border-radius: 8px;
  background: #f8f8f9;
  font-size: 13px;
}
.lines ins {
  color: var(--sk-ink, #1c1d22);
  font-weight: 540;
}
.page-head {
  display: grid;
  gap: 1px;
}
.address {
  overflow-wrap: anywhere;
}
.changing {
  font-size: 13px;
  font-weight: 520;
  color: #8d5100;
}
.headings {
  font-size: 13px;
  color: #4b4e56;
}
.bar {
  font-size: 13px;
  color: #43464d;
  overflow-wrap: anywhere;
}
.remarks ul {
  display: grid;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  font-size: 13.5px;
  line-height: 1.55;
  color: #2f3138;
}
.remarks li[data-kind="defect"],
.remarks li[data-kind="idle"] {
  color: #7a4a06;
}
.remarks + .remarks {
  margin-top: 8px;
}
.block {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  margin-top: 4px;
}
.rows {
  font-weight: 450;
}
.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 4px 18px;
}
.foot .more {
  flex-basis: 100%;
}
/* The figures of a table that holds only its first rows say so first. */
.foot .basis {
  flex-basis: 100%;
  font-size: 12.5px;
  color: #7a4a06;
}
.figures {
  flex: 1 1 280px;
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 3px 14px;
  margin: 0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.figures div {
  display: contents;
}
.figures dt {
  color: var(--sk-faint, #63666f);
}
.figures dd {
  margin: 0;
  font-weight: 540;
}
.foot .copy-control {
  margin-left: auto;
}
.text-block {
  display: grid;
  justify-items: start;
  gap: 2px;
}
.text {
  width: 100%;
  padding: 10px 12px;
  border-radius: 9px;
  background: #f8f8f9;
  font-size: 13px;
  line-height: 1.65;
  color: #3d4048;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* Collapsed, a single long line is cut at a few lines too. */
.text[data-open="false"] {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  line-clamp: 4;
  overflow: hidden;
}
.toggle {
  min-height: 30px;
  padding: 4px 0;
  font-size: 13px;
}
.unread {
  padding: 10px 14px;
  border: 1px dashed #d6d7da;
  border-radius: 10px;
  background: #fafafa;
}
.unread h5 {
  font-size: 13.5px;
  color: #5d6068;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--sk-line, #e6e6e8);
}
.actions .copy-control {
  margin-right: auto;
}
.actions .task-note {
  flex-basis: 100%;
  font-size: 13px;
  color: #176249;
}
@container studio (max-width: 520px) {
  .run-result {
    padding-inline: 14px;
  }
  .figures {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
  .figures dd + dt {
    margin-top: 4px;
  }
}
</style>

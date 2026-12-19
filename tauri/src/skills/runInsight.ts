// What a run found, beside what it did. Its pages are compared with those
// of the last earlier run of the same automation: the rows that came and
// went, the values that changed and the new lines of text. The figures of
// a table sum its number columns and count the values of its status
// columns, and one line heads the result. Pure, no DOM and no clock, but
// for `readPrevious`, which reads through the journal it is handed.
import {
  interruptedText,
  reasonText,
  sessionsMost,
  type Ended,
  type Head,
  type Page,
  type Session,
} from "./automation";

export type Table = Page["tables"][number];

// ── The run to compare with ──
type Dated = Pick<
  Head,
  "id" | "automationId" | "started" | "ended" | "reason" | "interrupted"
>;
type Current = Pick<Head, "id" | "automationId" | "started" | "conditions">;
// What a run looked for, as two runs are told alike: the days and entries
// without whether a page took them.
const lookedFor = (s: Pick<Head, "conditions">) =>
  (s.conditions ?? [])
    .map(({ met: _met, ...c }) => JSON.stringify(c, Object.keys(c).sort()))
    .sort()
    .join("\n");
// The runs of the same automation that ended before this one began, the
// latest first, that looked for the same: a run by other days or other
// people read other rows, which are no change. A run the app was closed in
// the middle of is left out: its pages may stop anywhere.
export function earlierOf<T extends Dated & Pick<Head, "conditions">>(
  sessions: readonly T[],
  current: Current,
): T[] {
  const wanted = lookedFor(current);
  return sessions
    .filter(
      (s) =>
        s.id !== current.id &&
        s.automationId === current.automationId &&
        s.started < current.started &&
        lookedFor(s) === wanted &&
        s.ended !== null &&
        s.reason !== null &&
        s.reason !== "interrupted" &&
        !s.interrupted,
    )
    .sort((a, b) => b.started - a.started);
}
// The last of them that read a page. The journal's list holds no pages: its
// records are read in the order `earlierOf` gives, until one has some.
export function previousOf<T extends Dated & { pages: Page[] }>(
  sessions: readonly T[],
  current: Current,
): T | undefined {
  return earlierOf(sessions, current).find((s) => s.pages.length > 0);
}
// The journal opens one record at a time, the record on show.
type Journal = {
  state: { list: Head[]; open?: Session };
  read(id: string): Promise<boolean>;
};
// The records of earlier runs are opened through it in turn, the latest
// first and at most `most`, until one read a page; the record on show is
// opened again after, unless the view has gone (`alive`). Null when the
// journal knows no earlier run of the automation, of any end, and kept
// every record it was given: this is the first. A journal that holds as
// many records as it keeps may have let older ones go, so it tells nothing
// of a first run. Undefined when none of them read a page, when the journal
// may have let them go, or when the view went.
export async function readPrevious(
  journal: Journal,
  current: Current,
  alive: () => boolean,
  most = 3,
): Promise<Session | null | undefined> {
  const { list } = journal.state;
  if (
    !list.some(
      (s) =>
        s.id !== current.id &&
        s.automationId === current.automationId &&
        s.started < current.started,
    )
  )
    return list.length < sessionsMost ? null : undefined;
  const earlier = earlierOf(list, current).slice(0, most);
  let found: Session | undefined;
  for (const head of earlier) {
    if (!alive()) return undefined;
    if (!(await journal.read(head.id))) continue;
    const open = journal.state.open;
    if (open?.id === head.id && open.pages.length) {
      found = open;
      break;
    }
  }
  if (earlier.length && alive()) await journal.read(current.id);
  return alive() ? found : undefined;
}

// ── Text ──
const squash = (text: string) => text.replace(/\s+/gu, " ").trim();
const compact = (text: string) => text.replace(/\s+/gu, "");
const cellOf = (row: readonly string[], at: number | null) =>
  at === null ? "" : squash(row[at] ?? "");
const widthOf = (table: Table) =>
  Math.max(table.head.length, ...table.rows.map((row) => row.length));
export const columnName = (table: Table, at: number) =>
  squash(table.head[at] ?? "") || at + 1 + "열";
export const tableName = (table: Table, at: number) =>
  squash(table.caption) || "표 " + (at + 1);
const counted = new Intl.NumberFormat("ko-KR");
const n = (value: number) => counted.format(value);
// At most `most` UTF-16 units, never ending inside a character.
function clip(text: string, most: number) {
  if (text.length <= most) return text;
  let kept = "";
  for (const c of text) {
    if (kept.length + c.length > most - 1) break;
    kept += c;
  }
  return kept + "…";
}
// Dates, times and spans such as 3분 전. A value that differs from another
// only in them tells when, not what.
const moments = [
  /\d{4}\s*[-./년]\s*\d{1,2}\s*[-./월]\s*\d{1,2}(?:\s*일)?\.?/gu,
  /\d{1,2}\s*월\s*\d{1,2}\s*일/gu,
  /(?:오전|오후|am|pm)?\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:am|pm))?/giu,
  /\d+\s*(?:초|분|시간|일|주|개월)\s*전/gu,
];
const masked = (text: string) =>
  moments.reduce((left, moment) => left.replace(moment, "\u0000"), text);
export function clockOnly(from: string, to: string) {
  const was = masked(from),
    now = masked(to);
  return from !== to && was === now && now !== to;
}
// Figures in a line, for a line that says the same with other figures.
const figured = (text: string) => text.replace(/\d[\d,.]*/gu, "\u0000");

// ── Numbers ──
type Reading = { value: number; unit: string; places: number };
// 1,234 · 12건 · 98.5% · ₩1,250,000 · △120 and (120) as minus · ▲3 ▼2.
const numeral =
  /^([+\-−△▲▼])?\s*(\()?\s*[₩￦$]?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(\))?\s*(백만원|천원|만원|억원|원|건|개|명|대|회|%|ea|pcs|kg|톤|시간|분|초)?$/iu;
export function numberOf(cell: string): Reading | undefined {
  const m = numeral.exec(squash(cell));
  // A code such as 0012 is not a number.
  if (!m || !m[2] !== !m[4] || /^0\d/u.test(m[3])) return;
  const value = Number(m[3].replaceAll(",", ""));
  if (!Number.isFinite(value) || Math.abs(value) > 1e15) return;
  const minus = (!!m[2] || /[-−△▼]/u.test(m[1] ?? "")) && value > 0;
  return {
    value: minus ? -value : value,
    unit: m[5] ?? "",
    places: m[3].split(".")[1]?.length ?? 0,
  };
}
const blank = (cell: string) => /^(?:-|–|—|n\/a|null)?$/iu.test(squash(cell));
// Most of a column's filled cells read as numbers of one unit. Drawn to
// the right, a column may mix units.
function numbersOf(cells: readonly string[], mixed = false) {
  const filled = cells.filter((cell) => !blank(cell));
  const read = filled.flatMap((cell) => numberOf(cell) ?? []);
  if (read.length < 2 || read.length < filled.length * 0.8) return;
  const units = new Set(read.flatMap((r) => r.unit.toLowerCase() || []));
  return mixed || units.size < 2 ? read : undefined;
}
export function aligned(table: Table) {
  return Array.from(
    { length: widthOf(table) },
    (_, at) =>
      !!numbersOf(
        table.rows.map((row) => row[at] ?? ""),
        true,
      ),
  );
}
const decimal = (value: number, places: number) =>
  new Intl.NumberFormat("ko-KR", {
    maximumFractionDigits: Math.min(places, 4),
  }).format(value);

// ── Figures ──
// A row that sums the others is not counted again.
const totalWords = /^(?:합계|총계|소계|총합|누계|계|total|sum|subtotal)$/iu;
export const totalRow = (row: readonly string[]) =>
  row.slice(0, 2).some((cell) => totalWords.test(compact(cell)));
// Columns that name rather than count or tell a state.
const idWords =
  /(?:번호|코드|순번|사번|품번|순위|연도|년도|전화|연락처|우편)$|^(?:no\.?|id|#)$/iu;
const sequence = (read: Reading[]) =>
  read.length >= 3 &&
  read.every((r) => !r.unit && Number.isInteger(r.value)) &&
  [1, -1].some((step) =>
    read.every((r, i) => !i || r.value - read[i - 1].value === step),
  );
const statusWords = /상태|결과|판정|여부|등급|단계|구분|유형|확인/u;
// A few short values, each in about two rows or more: their counts, the
// most first. One value alone is counted only in a column named as a
// status.
function tallyOf(cells: readonly string[], name: string) {
  const filled = cells.map(squash).filter((cell) => !blank(cell));
  if (filled.length < 3 || filled.some((cell) => [...cell].length > 12)) return;
  if (filled.filter((cell) => masked(cell) !== cell).length * 2 > filled.length)
    return;
  const counts = new Map<string, number>();
  for (const cell of filled) counts.set(cell, (counts.get(cell) ?? 0) + 1);
  const kinds = counts.size;
  if (
    kinds > 1
      ? kinds > 6 || kinds * 2 > filled.length + 1
      : !statusWords.test(compact(name))
  )
    return;
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count);
}
export type Figure = { at: number; name: string; text: string } & (
  | {
      kind: "number";
      unit: string;
      count: number;
      total: number;
      min: number;
      max: number;
      mean: number;
    }
  | { kind: "status"; counts: { value: string; count: number }[] }
);
const figuresMost = 6;
// The sum, least and most of each number column (the mean for a rate) and
// the counts of each status column, in the order of the columns.
// Figures of a table that holds only its first rows sum and count those.
export const basisText = (table: Table) =>
  table.more > 0 ? "읽은 " + n(table.rows.length) + "행 기준" : "";
export function figures(table: Table): Figure[] {
  const rows = table.rows.filter((row) => !totalRow(row));
  const found: Figure[] = [];
  for (let at = 0; at < widthOf(table) && found.length < figuresMost; at++) {
    const name = columnName(table, at),
      cells = rows.map((row) => row[at] ?? "");
    if (idWords.test(compact(name))) continue;
    const read = numbersOf(cells);
    if (read) {
      if (sequence(read)) continue;
      const unit = read.find((r) => r.unit)?.unit ?? "",
        places = Math.max(...read.map((r) => r.places)),
        values = read.map((r) => r.value);
      const total = values.reduce((sum, value) => sum + value, 0),
        min = Math.min(...values),
        max = Math.max(...values),
        mean = total / values.length;
      const say = (value: number, p = places) => decimal(value, p) + unit;
      found.push({
        at,
        name,
        kind: "number",
        unit,
        count: values.length,
        total,
        min,
        max,
        mean,
        text: [
          unit === "%"
            ? "평균 " + say(mean, Math.max(places, 1))
            : "합계 " + say(total),
          "최소 " + say(min),
          "최대 " + say(max),
        ].join(" · "),
      });
      continue;
    }
    const counts = tallyOf(cells, name);
    if (counts)
      found.push({
        at,
        name,
        kind: "status",
        counts,
        text: counts.map((c) => c.value + " " + n(c.count)).join(" · "),
      });
  }
  return found;
}

// ── 특이점 ──
// What stands out in a table of production, by the names of its columns:
// the sums by shift, the rows whose defect rate stands well above the
// table's, the rows that made nothing while others did, and the rows that
// stood still. Rules only: no model reads the rows.
export type Remark = {
  kind: "shift" | "defect" | "idle" | "down";
  text: string;
};
const madeWords = /생산수량|생산량|실적수량|양품수량|완성수량|생산실적|생산$/u;
const badWords = /불량수량|불량량|불량수|불량$/u;
const downWords = /비가동/u;
const shiftWords = /교대|근무조|주야/u;
const keyWords = /설비|작업자|라인|품번|품명|공정|기계|호기/u;
const shifts = [
  "주간",
  "야간",
  "오전",
  "오후",
  "1조",
  "2조",
  "3조",
  "A조",
  "B조",
  "C조",
];
const remarksMost = 3;
export function remarks(table: Table): Remark[] {
  const head = table.head.map(compact);
  const find = (words: RegExp, skip = -1) =>
    head.findIndex(
      (h, at) => at !== skip && words.test(h) && !/률|율|ppm|%/iu.test(h),
    );
  const rows = table.rows.filter((row) => !totalRow(row));
  const value = (row: readonly string[], at: number) =>
    at < 0 ? undefined : numberOf(row[at] ?? "")?.value;
  const made = find(madeWords);
  const bad = find(badWords, made);
  const down = head.findIndex((h) => downWords.test(h));
  const shift = head.findIndex((h) => shiftWords.test(h));
  const keyAt = (() => {
    const named = head.findIndex((h) => keyWords.test(h) && !idWords.test(h));
    if (named >= 0) return named;
    return head.findIndex(
      (h, at) =>
        !idWords.test(h) &&
        rows.some((row) => cellOf(row, at) && !numberOf(row[at] ?? "")),
    );
  })();
  const keyOf = (row: readonly string[]) =>
    keyAt < 0
      ? ""
      : clip(squash(row[keyAt] ?? "").replace(/\s*\[.*\]$/u, ""), 24);
  const out: Remark[] = [];
  const sum = (list: readonly (readonly string[])[], at: number) =>
    list.reduce((total, row) => total + (value(row, at) ?? 0), 0);
  // Sums by shift: a column that names it, or columns headed 주간 · 야간.
  const byShift = new Map<string, { made: number; bad: number }>();
  if (shift >= 0 && made >= 0)
    for (const row of rows) {
      const name = squash(row[shift] ?? "");
      if (!name) continue;
      const kept = byShift.get(name) ?? { made: 0, bad: 0 };
      kept.made += value(row, made) ?? 0;
      kept.bad += value(row, bad) ?? 0;
      byShift.set(name, kept);
    }
  else
    for (const name of shifts) {
      const of = (words: RegExp) =>
        head.findIndex(
          (h) =>
            h.startsWith(compact(name)) && words.test(h.slice(name.length)),
        );
      const m = of(madeWords),
        b = of(badWords);
      if (m >= 0)
        byShift.set(name, {
          made: sum(rows, m),
          bad: b >= 0 ? sum(rows, b) : 0,
        });
    }
  if (byShift.size > 1 && byShift.size <= 6) {
    const parts = [...byShift].map(([name, s]) => name + " " + n(s.made));
    const bads = [...byShift].filter(([, s]) => s.bad > 0);
    out.push({
      kind: "shift",
      text:
        "교대별 생산 · " +
        parts.join(" · ") +
        (bads.length
          ? " · 불량 " +
            [...byShift].map(([name, s]) => name + " " + n(s.bad)).join(" · ")
          : ""),
    });
  }
  if (made >= 0) {
    const counted = rows
      .map((row) => ({
        key: keyOf(row),
        made: value(row, made),
        bad: value(row, bad),
      }))
      .filter((r) => r.made !== undefined);
    // Defects per million made, of the rows that made enough to tell.
    if (bad >= 0) {
      const total = counted.reduce((t, r) => t + (r.made ?? 0), 0);
      const wrong = counted.reduce((t, r) => t + (r.bad ?? 0), 0);
      const overall = total ? (wrong / total) * 1e6 : 0;
      const high = counted
        .filter((r) => (r.made ?? 0) > 0 && (r.bad ?? 0) >= 2)
        .map((r) => ({ ...r, ppm: ((r.bad ?? 0) / (r.made ?? 1)) * 1e6 }))
        .filter((r) => overall > 0 && r.ppm >= overall * 1.5)
        .sort((a, b) => b.ppm - a.ppm)
        .slice(0, remarksMost);
      if (high.length)
        out.push({
          kind: "defect",
          text:
            "불량률 높음 · " +
            high
              .map(
                (r) =>
                  (r.key || "행") +
                  " " +
                  n(Math.round(r.ppm)) +
                  " PPM(" +
                  n(r.bad ?? 0) +
                  "/" +
                  n(r.made ?? 0) +
                  ")",
              )
              .join(" · ") +
            " · 전체 " +
            n(Math.round(overall)) +
            " PPM",
        });
    }
    // Rows that made nothing while others made something.
    const idle = counted.filter((r) => r.made === 0);
    if (idle.length && idle.length < counted.length) {
      const names = idle.map((r) => r.key).filter(Boolean);
      out.push({
        kind: "idle",
        text:
          "생산 없음 " +
          n(idle.length) +
          "건" +
          (names.length
            ? " · " +
              names.slice(0, 5).join(" · ") +
              (names.length > 5 ? " 외 " + n(names.length - 5) : "")
            : ""),
      });
    }
  }
  if (down >= 0) {
    const still = rows
      .map((row) => ({
        key: keyOf(row),
        down: value(row, down) ?? 0,
        text: squash(row[down] ?? ""),
      }))
      .filter((r) => r.down > 0)
      .sort((a, b) => b.down - a.down);
    if (still.length)
      out.push({
        kind: "down",
        text:
          "비가동 " +
          n(still.length) +
          "건 · " +
          still
            .slice(0, remarksMost)
            .map((r) => (r.key || "행") + " " + r.text)
            .join(" · "),
      });
  }
  return out;
}

// ── Comparison ──
export type Verdict = "first" | "same" | "changes";
export type Change = {
  // The key of the row, empty when rows are told apart by all their cells.
  row: string;
  column: string;
  from: string;
  to: string;
  // Only a date or a time moved on.
  clock: boolean;
  // Row and column in the table of this run.
  at: readonly [number, number];
};
export type TableChange = {
  name: string;
  // No table of the previous run to compare with.
  fresh: boolean;
  // The column that tells rows apart; null for all of a row's cells.
  key: number | null;
  // Rows of this run's table.
  added: number[];
  // Rows of the previous run's table, in this table's columns.
  removed: string[][];
  changed: Change[];
  // Either table holds only some of its rows.
  partial: boolean;
};
export type TextLine = { text: string; from?: string };
export type PageChange = {
  fresh: boolean;
  // One per table of this run's page, in its order.
  tables: TableChange[];
  // Tables of the previous run's page that are not on it any more.
  gone: string[];
  // Lines of text that are new, each with the line it replaced when only
  // its figures changed.
  lines: TextLine[];
  more: number;
  // Either text was cut at its bound.
  partial: boolean;
};
export type Tally = {
  added: number;
  removed: number;
  changed: number;
  clock: number;
  lines: number;
  newTables: number;
  goneTables: number;
  newPages: number;
  gonePages: number;
};
export type Comparison = {
  verdict: Verdict;
  // One per page of this run, in its order.
  pages: PageChange[];
  // Pages of the previous run this one did not read.
  gone: { title: string; address: string; step: number | null }[];
  counts: Tally;
};
type Pages = { pages: readonly Page[] };

// Each item of this run with the first free item of the previous one that
// passes a test, the tests tried in their order.
function pair<T>(
  now: readonly T[],
  was: readonly T[],
  tests: ((a: T, b: T) => boolean)[],
) {
  const match: (number | null)[] = now.map(() => null),
    taken = new Set<number>();
  for (const test of tests)
    now.forEach((item, i) => {
      if (match[i] !== null) return;
      const j = was.findIndex((other, j) => !taken.has(j) && test(item, other));
      if (j < 0) return;
      match[i] = j;
      taken.add(j);
    });
  return match;
}
// Origin and path of a web address: the query may change between runs.
function placeOf(address: string) {
  if (!URL.canParse(address)) return "";
  const url = new URL(address);
  return /^https?:$/u.test(url.protocol)
    ? url.origin + url.pathname.replace(/\/+$/u, "")
    : "";
}
const samePlace = (a: Page, b: Page) =>
  !!placeOf(a.address) && placeOf(a.address) === placeOf(b.address);
const sameTitle = (a: Page, b: Page) =>
  !!squash(a.title) && squash(a.title) === squash(b.title);
// A page with neither, such as a program's window without a caption.
const nameless = (page: Page) => !placeOf(page.address) && !squash(page.title);
const pageTests = [
  // The page read at the same step, at the same place under the same title:
  // the same screen read again, also of a program, which has no address.
  (a: Page, b: Page) =>
    a.step === b.step &&
    placeOf(a.address) === placeOf(b.address) &&
    squash(a.title) === squash(b.title),
  (a: Page, b: Page) => samePlace(a, b) && squash(a.title) === squash(b.title),
  samePlace,
  sameTitle,
  (a: Page, b: Page) => nameless(a) && nameless(b),
];
const headSet = (table: Table) => table.head.map(squash).sort().join("\u0000");
function overlap(a: readonly string[], b: readonly string[]) {
  const left = b.map(squash);
  return a.filter((head) => {
    const at = left.indexOf(squash(head));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  }).length;
}
const tableTests = [
  (a: Table, b: Table) =>
    !!squash(a.caption) && squash(a.caption) === squash(b.caption),
  (a: Table, b: Table) =>
    a.head.length
      ? !!b.head.length && headSet(a) === headSet(b)
      : !b.head.length && widthOf(a) > 0 && widthOf(a) === widthOf(b),
  (a: Table, b: Table) => {
    const common = overlap(a.head, b.head);
    return common > 0 && common * 2 >= Math.min(a.head.length, b.head.length);
  },
];
// For each column of this run's table, the same column of the previous
// one: by name, or by place when either has no head.
function columnsOf(now: Table, was: Table): (number | null)[] {
  if (now.head.length && was.head.length) {
    const used = new Set<number>();
    return now.head.map((head) => {
      const name = squash(head);
      const j = was.head.findIndex(
        (h, j) => !used.has(j) && squash(h) === name,
      );
      if (j < 0) return null;
      used.add(j);
      return j;
    });
  }
  const width = widthOf(was);
  return Array.from({ length: widthOf(now) }, (_, i) => (i < width ? i : null));
}
const distinct = (values: string[]) =>
  values.every(Boolean) && new Set(values).size === values.length;
// Row numbers, 1 2 3 or 37 36 35 down a column, move when a row comes in
// above: they tell no row apart and their change is no change.
function counter(cells: readonly string[]) {
  if (cells.length < 3 || !cells.every((cell) => /^\d+$/u.test(cell)))
    return false;
  const values = cells.map(Number);
  return [1, -1].some((step) =>
    values.every((value, i) => !i || value - values[i - 1] === step),
  );
}
// The column whose values are filled and unique in both tables and that
// pairs the rows agreeing the most. Among equals, one of names rather than
// numbers, then the leftmost; null when no column will do.
function keyOf(now: Table, was: Table, columns: (number | null)[]) {
  let key: number | null = null,
    best = -1;
  for (const [i, j] of columns.entries()) {
    if (j === null) continue;
    const mine = now.rows.map((row) => cellOf(row, i)),
      theirs = was.rows.map((row) => cellOf(row, j));
    if (!distinct(mine) || !distinct(theirs)) continue;
    const index = new Map(theirs.map((value, m) => [value, m] as const));
    let score = 0;
    for (const [r, value] of mine.entries()) {
      const m = index.get(value);
      if (m === undefined) continue;
      for (const [ii, jj] of columns.entries())
        if (jj !== null && cellOf(now.rows[r], ii) === cellOf(was.rows[m], jj))
          score++;
    }
    const rank = score * 2 + (numbersOf(mine, true) ? 0 : 1);
    if (rank > best) [key, best] = [i, rank];
  }
  return key;
}
function freshTable(table: Table, at: number): TableChange {
  return {
    name: tableName(table, at),
    fresh: true,
    key: null,
    added: [],
    removed: [],
    changed: [],
    partial: false,
  };
}
// Rows are paired by the key column, or else by all their shared cells,
// each row once. Where a table holds only its first rows, a row past the
// last pair may be among the rows the other left out: it is not told, and
// without a pair no row is. A table read while its page was still changing
// may miss rows anywhere: no row is told as come or gone against it.
function compareTable(
  was: Table,
  now: Table,
  at: number,
  changing: { was: boolean; now: boolean } = { was: false, now: false },
): TableChange | undefined {
  const columns = columnsOf(now, was);
  // The columns compared: those of both tables but row numbers.
  const compared = columns.map((j, i) =>
    j === null ||
    counter(now.rows.map((row) => cellOf(row, i))) ||
    counter(was.rows.map((row) => cellOf(row, j)))
      ? null
      : j,
  );
  if (compared.every((j) => j === null)) return;
  const key = keyOf(now, was, compared),
    pairs: [number, number][] = [];
  if (key !== null) {
    const index = new Map(
      was.rows.map((row, m) => [cellOf(row, compared[key]), m] as const),
    );
    now.rows.forEach((row, r) => {
      const m = index.get(cellOf(row, key));
      if (m !== undefined) pairs.push([r, m]);
    });
  } else {
    const whole = (row: readonly string[], side: "now" | "was") =>
      compared
        .flatMap((j, i) =>
          j === null ? [] : [cellOf(row, side === "now" ? i : j)],
        )
        .join("\u0001");
    const pool = new Map<string, number[]>();
    was.rows.forEach((row, m) => {
      const sign = whole(row, "was");
      pool.set(sign, [...(pool.get(sign) ?? []), m]);
    });
    now.rows.forEach((row, r) => {
      const m = pool.get(whole(row, "now"))?.shift();
      if (m !== undefined) pairs.push([r, m]);
    });
  }
  const mine = new Set(pairs.map(([r]) => r)),
    theirs = new Set(pairs.map(([, m]) => m));
  const lastMine = Math.max(-1, ...mine),
    lastTheirs = Math.max(-1, ...theirs);
  const added = now.rows.flatMap((_, r) =>
    !mine.has(r) &&
    !changing.was &&
    (!was.more || (pairs.length > 0 && r < lastMine))
      ? [r]
      : [],
  );
  const removed = was.rows.flatMap((row, m) =>
    !theirs.has(m) &&
    !changing.now &&
    (!now.more || (pairs.length > 0 && m < lastTheirs))
      ? [columns.map((j) => (j === null ? "" : (row[j] ?? "")))]
      : [],
  );
  const changed: Change[] = [];
  for (const [r, m] of pairs)
    compared.forEach((j, i) => {
      if (j === null || i === key) return;
      const to = cellOf(now.rows[r], i),
        from = cellOf(was.rows[m], j);
      if (to === from) return;
      changed.push({
        row: key === null ? "" : cellOf(now.rows[r], key),
        column: columnName(now, i),
        from,
        to,
        clock: clockOnly(from, to),
        at: [r, i],
      });
    });
  return {
    name: tableName(now, at),
    fresh: false,
    key,
    added,
    removed,
    changed,
    partial: now.more > 0 || was.more > 0 || changing.was || changing.now,
  };
}
// The lines a page's tables (and headings, when asked) already show.
function shownLines(page: Page, headings: boolean) {
  const shown = new Set<string>();
  const add = (text: string) => {
    const line = squash(text);
    if (line) shown.add(line);
  };
  if (headings) page.headings.forEach(add);
  for (const table of page.tables) {
    add(table.caption);
    add(table.head.join(" "));
    table.head.forEach(add);
    for (const row of table.rows) {
      add(row.join(" "));
      row.forEach(add);
    }
  }
  return shown;
}
// The lines of a page's text besides its tables and headings, which show
// on their own.
export function textLines(page: Page) {
  const shown = shownLines(page, true);
  return page.text
    .split("\n")
    .map(squash)
    .filter((line) => line && !shown.has(line));
}
// A text the run cut at this bound may end inside a line.
const textBound = 4000;
const linesMost = 8;
function compareText(was: Page, now: Page) {
  const read = (page: Page) => {
    const lines = page.text.split("\n").map(squash).filter(Boolean);
    if (page.text.length >= textBound) lines.pop();
    return lines;
  };
  const tables = shownLines(now, false);
  const mine = read(now).filter((line) => !tables.has(line)),
    theirs = read(was);
  const pool = new Map<string, number>();
  for (const line of theirs) pool.set(line, (pool.get(line) ?? 0) + 1);
  let last = -1;
  const fresh: number[] = [];
  for (const [i, line] of mine.entries()) {
    const left = pool.get(line) ?? 0;
    if (left) {
      pool.set(line, left - 1);
      last = i;
    } else fresh.push(i);
  }
  // The lines of the previous text not met again, by their dates and
  // times taken out and by their figures taken out.
  const clocks = new Map<string, number>(),
    numbered = new Map<string, string[]>();
  for (const [line, left] of pool)
    for (let k = 0; k < left; k++) {
      const moment = masked(line);
      if (moment !== line) clocks.set(moment, (clocks.get(moment) ?? 0) + 1);
      const sign = figured(line);
      numbered.set(sign, [...(numbered.get(sign) ?? []), line]);
    }
  const cut = was.text.length >= textBound;
  const lines = fresh.flatMap((i): TextLine[] => {
    const text = mine[i];
    // Past the last line met again, a line may be one the previous text
    // left out.
    if (cut && last >= 0 && i > last) return [];
    const moment = masked(text);
    const times = moment !== text ? (clocks.get(moment) ?? 0) : 0;
    if (times) {
      clocks.set(moment, times - 1);
      return [];
    }
    const from = numbered.get(figured(text))?.shift();
    return [from ? { text, from } : { text }];
  });
  return {
    lines: lines.slice(0, linesMost).map((line) => ({
      ...line,
      text: clip(line.text, 160),
      ...(line.from ? { from: clip(line.from, 160) } : {}),
    })),
    more: Math.max(0, lines.length - linesMost),
    partial: cut || now.text.length >= textBound,
  };
}
const zero = (): Tally => ({
  added: 0,
  removed: 0,
  changed: 0,
  clock: 0,
  lines: 0,
  newTables: 0,
  goneTables: 0,
  newPages: 0,
  gonePages: 0,
});
const freshPage = (page: Page): PageChange => ({
  fresh: true,
  tables: page.tables.map(freshTable),
  gone: [],
  lines: [],
  more: 0,
  partial: false,
});
function comparePage(was: Page, now: Page, counts: Tally): PageChange {
  const match = pair(now.tables, was.tables, tableTests),
    used = new Set<number>();
  const changing = { was: was.changing, now: now.changing };
  const tables = now.tables.map((table, t) => {
    const j = match[t];
    const change =
      j === null ? undefined : compareTable(was.tables[j], table, t, changing);
    if (!change) {
      counts.newTables++;
      return freshTable(table, t);
    }
    used.add(j!);
    counts.added += change.added.length;
    counts.removed += change.removed.length;
    for (const cell of change.changed)
      counts[cell.clock ? "clock" : "changed"]++;
    return change;
  });
  const gone = was.tables.flatMap((table, j) =>
    used.has(j) ? [] : [tableName(table, j)],
  );
  counts.goneTables += gone.length;
  const text = compareText(was, now);
  counts.lines += text.lines.length + text.more;
  return { fresh: false, tables, gone, ...text };
}
// Pages are paired by origin and path with the same title, then by origin
// and path, then by title, those with neither in order; their tables by
// caption, then by the same column names in any order, then by most of
// them.
export function compare(was: Pages | null | undefined, now: Pages): Comparison {
  const counts = zero();
  if (!was)
    return {
      verdict: "first",
      pages: now.pages.map(freshPage),
      gone: [],
      counts,
    };
  const match = pair(now.pages, was.pages, pageTests);
  const pages = now.pages.map((page, i) => {
    const j = match[i];
    if (j !== null) return comparePage(was.pages[j], page, counts);
    counts.newPages++;
    return freshPage(page);
  });
  const taken = new Set(match);
  const gone = was.pages.flatMap((page, j) =>
    taken.has(j)
      ? []
      : [{ title: page.title, address: page.address, step: page.step }],
  );
  counts.gonePages = gone.length;
  const moved =
    counts.added +
    counts.removed +
    counts.changed +
    counts.lines +
    counts.newTables +
    counts.goneTables +
    counts.newPages +
    counts.gonePages;
  return { verdict: moved ? "changes" : "same", pages, gone, counts };
}
// Changed values by row, in the order of the table, without those where
// only a date or a time moved on.
export function rowChanges(table: TableChange) {
  const rows = new Map<number, Change[]>();
  for (const change of table.changed)
    if (!change.clock)
      rows.set(change.at[0], [...(rows.get(change.at[0]) ?? []), change]);
  return [...rows].map(([, cells]) => ({ row: cells[0].row, cells }));
}
// The columns where only a date or a time moved on, with how many rows.
export function clockColumns(table: TableChange) {
  const columns = new Map<string, number>();
  for (const change of table.changed)
    if (change.clock)
      columns.set(change.column, (columns.get(change.column) ?? 0) + 1);
  return [...columns].map(([column, count]) => ({ column, count }));
}

// ── The line on top ──
// What the pages hold, in a few words.
export function readText(pages: readonly Page[]) {
  const tables = pages.flatMap((page) => page.tables);
  if (tables.length)
    return (
      "표 " +
      n(tables.length) +
      "개 · " +
      n(
        tables.reduce((sum, table) => sum + table.rows.length + table.more, 0),
      ) +
      "행"
    );
  return pages.length ? "화면 " + n(pages.length) + "개" : "읽은 화면 없음";
}
// What changed, the rows and values first.
export function changeParts(counts: Tally) {
  const parts = [
    [counts.added, "새 행 ", "건"],
    [counts.changed, "바뀐 값 ", "건"],
    [counts.removed, "사라진 행 ", "건"],
    [counts.lines, "바뀐 문구 ", "줄"],
    [counts.newTables, "새 표 ", "개"],
    [counts.goneTables, "사라진 표 ", "개"],
    [counts.newPages, "새 화면 ", "개"],
    [counts.gonePages, "이번에 읽지 않은 화면 ", "개"],
  ] as const;
  return parts.flatMap(([count, word, unit]) =>
    count ? [word + n(count) + unit] : [],
  );
}
const partsMost = 3;
// How the run ended and what it found, in one line: without a comparison
// (still looked for) it tells what was read.
export function headline(
  o: Pick<Ended, "run" | "result" | "log">,
  comparison?: Comparison,
) {
  const { reason, pages, unsure } = o.result;
  const parts: string[] = [];
  if (reason === "interrupted") parts.push(interruptedText);
  else if (reason === "finished")
    parts.push(comparison?.verdict === "first" ? "첫 실행" : "완료");
  else {
    const cause = reasonText(o).split(" · ")[0];
    parts.push(cause.endsWith("중지") ? cause : "중지 · " + cause);
  }
  if (comparison?.verdict === "same" && pages.length)
    parts.push("지난 실행과 같음");
  else {
    parts.push(readText(pages));
    const moved =
      comparison?.verdict === "changes" && pages.length
        ? changeParts(comparison.counts)
        : [];
    if (moved.length)
      parts.push("지난 실행 대비 " + moved.slice(0, partsMost).join(" · "));
  }
  if (unsure.length) parts.push("확인 필요 " + n(unsure.length) + "건");
  return parts.join(" · ");
}

// A to-do of looking at what a run found: its name and the first thing to
// look at, the steps that need a check before what changed.
export function taskText(
  o: Pick<Ended, "run" | "result">,
  comparison?: Comparison,
) {
  const parts = ["‘" + o.run.name + "’ 결과 확인"];
  const first =
    comparison?.verdict === "changes" && o.result.pages.length
      ? changeParts(comparison.counts)[0]
      : "";
  if (o.result.unsure.length)
    parts.push("확인 필요 " + n(o.result.unsure.length) + "건");
  else if (first) parts.push(first);
  return parts.join(" · ");
}

// ── Copying ──
// A table as Excel takes it from the clipboard: a tab between cells and a
// line per row. A cell Excel would read as a formula keeps its text.
export function tsv(table: Table) {
  const cell = (text: string) => {
    const plain = text.replace(/[\t\r\n]+/gu, " ");
    return /^(?:[=+@]|-.)/u.test(plain) && !numberOf(plain)
      ? "'" + plain
      : plain;
  };
  return [table.head, ...table.rows]
    .filter((row) => row.length)
    .map((row) => row.map(cell).join("\t"))
    .join("\n");
}

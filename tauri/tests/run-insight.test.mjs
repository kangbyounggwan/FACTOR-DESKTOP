// What an automation run found: the run it is compared with, the rows,
// values and lines that changed since then, the figures of its tables, the
// line that heads its result and a table copied for Excel.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const compiled = buildSync({
  stdin: {
    contents:
      'export * from "./src/skills/runInsight";\nexport { sessionsMost } from "./src/skills/automation";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
const module = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  compiled,
)(module, module.exports, require);
const {
  aligned,
  changeParts,
  clockColumns,
  clockOnly,
  compare,
  earlierOf,
  figures,
  basisText,
  headline,
  numberOf,
  previousOf,
  sessionsMost,
  readPrevious,
  readText,
  rowChanges,
  textLines,
  tsv,
} = module.exports;

const at = (day, hour, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
const head = (over = {}) => ({
  id: "r-now",
  automationId: "a-notice",
  skillId: "s-notice",
  name: "설비 공지 확인",
  kind: "browser",
  scheduled: false,
  started: at(17, 9),
  ended: at(17, 9, 2),
  reason: "finished",
  counts: { done: 3, skipped: 0, asked: 0, failed: 0, unsure: 0 },
  interrupted: false,
  ...over,
});
const notice = "https://mes.example.invalid/notice/list";
const page = (over = {}) => ({
  step: 1,
  title: "설비 공지",
  address: notice + "?menu=12",
  headings: [],
  tables: [],
  text: "",
  changing: false,
  ...over,
});
const table = (head, rows, over = {}) => ({
  caption: "",
  head,
  rows,
  more: 0,
  ...over,
});
const ended = (pages, result = {}, log = []) => ({
  run: { id: "a-notice", name: "설비 공지 확인", kind: "browser" },
  where: "FACTOR 브라우저 · " + notice,
  labels: ["‘설비 공지’ 메뉴 선택", "‘조회’ 버튼 클릭", "결과 확인"],
  log,
  result: {
    reason: "finished",
    started: at(17, 9),
    ended: at(17, 9, 2),
    pages,
    sent: 0,
    unsure: [],
    ...result,
  },
});
// The one table of the one page of a comparison.
const only = (was, now) => {
  const c = compare(
    { pages: [page({ tables: [was] })] },
    {
      pages: [page({ tables: [now] })],
    },
  );
  return { c, t: c.pages[0].tables[0] };
};

test("지난 실행은 같은 자동화에서 먼저 끝나고 화면을 읽은 가장 최근 실행", () => {
  const current = head();
  const sessions = [
    { ...head({ id: "r-other", automationId: "a-line", started: at(16, 9) }) },
    { ...head({ id: "r-late", started: at(17, 10) }) },
    {
      ...head({
        id: "r-cut",
        started: at(16, 18),
        ended: null,
        reason: "interrupted",
        interrupted: true,
      }),
    },
    {
      ...head({
        id: "r-going",
        started: at(16, 20),
        ended: null,
        reason: null,
      }),
    },
    { ...head({ id: "r-empty", started: at(16, 12) }), empty: true },
    { ...head({ id: "r-stop", started: at(16, 11), reason: "stopped" }) },
    { ...head({ id: "r-old", started: at(15, 9) }) },
    { ...current },
  ].map(({ empty, ...s }) => ({ ...s, pages: empty ? [] : [page()] }));
  assert.deepEqual(
    earlierOf(sessions, current).map((s) => s.id),
    ["r-empty", "r-stop", "r-old"],
  );
  // A stopped run that read a page is a measure; one without pages is not.
  assert.equal(previousOf(sessions, current).id, "r-stop");
  assert.equal(previousOf([], current), undefined);
  // The journal's list has no pages: its heads come in the order to read.
  const heads = sessions.map(({ pages, ...h }) => h);
  assert.deepEqual(
    earlierOf(heads, current).map((s) => s.id),
    ["r-empty", "r-stop", "r-old"],
  );
});

test("지난 실행은 저널에서 최근 것부터 열고, 보던 기록을 다시 연다", async () => {
  const records = new Map();
  const record = (over, pages) => {
    const s = {
      ...head(over),
      labels: ["결과 확인"],
      log: [],
      questions: [],
      pages,
      result: null,
    };
    records.set(s.id, s);
    return s;
  };
  const now = record({}, [page()]);
  record({ id: "r-fail", started: at(16, 12), reason: "failed" }, []);
  record({ id: "r-good", started: at(16, 9) }, [page({ title: "어제" })]);
  record({ id: "r-old", started: at(15, 9) }, [page()]);
  const heads = () =>
    [...records.values()].map(
      ({ labels, log, questions, pages, result, ...h }) => h,
    );
  const reads = [];
  const journal = (list = heads(), went = () => {}) => {
    const j = {
      state: { list, open: now },
      async read(id) {
        reads.push(id);
        went();
        if (!records.has(id)) return false;
        j.state.open = records.get(id);
        return true;
      },
    };
    return j;
  };
  const j = journal();
  assert.equal((await readPrevious(j, now, () => true)).id, "r-good");
  // A record without pages is passed over; the record on show opens again.
  assert.deepEqual(reads, ["r-fail", "r-good", "r-now"]);
  assert.equal(j.state.open.id, "r-now");
  // No earlier run at all: the first.
  reads.length = 0;
  assert.equal(await readPrevious(journal([head()]), now, () => true), null);
  assert.deepEqual(reads, []);
  // A journal as full as it keeps may have let the earlier runs go: no first
  // run is claimed, and nothing is compared.
  const others = Array.from({ length: sessionsMost - 1 }, (_, i) =>
    head({ id: "r-o" + i, automationId: "a-other", started: at(16, i) }),
  );
  assert.equal(
    await readPrevious(journal([head(), ...others]), now, () => true),
    undefined,
  );
  assert.equal(
    await readPrevious(journal([head(), ...others.slice(1)]), now, () => true),
    null,
  );
  assert.deepEqual(reads, []);
  // An earlier run cut off by the app closing: not the first, nothing to
  // compare with and nothing read.
  const cut = head({
    id: "r-cut",
    started: at(16, 9),
    ended: null,
    reason: "interrupted",
    interrupted: true,
  });
  assert.equal(
    await readPrevious(journal([head(), cut]), now, () => true),
    undefined,
  );
  assert.deepEqual(reads, []);
  // Earlier runs that read nothing: nothing to compare with.
  const empty = journal(
    heads().filter((h) => h.id !== "r-good" && h.id !== "r-old"),
  );
  assert.equal(await readPrevious(empty, now, () => true), undefined);
  assert.deepEqual(reads, ["r-fail", "r-now"]);
  // The view went away: nothing more is opened, not even its own record.
  reads.length = 0;
  let alive = true;
  const gone = journal(heads(), () => (alive = false));
  assert.equal(await readPrevious(gone, now, () => alive), undefined);
  assert.deepEqual(reads, ["r-fail"]);
});

test("화면은 주소의 출처와 경로, 다음 제목으로 맞추고 표는 캡션, 다음 같은 열 이름으로 맞춘다", () => {
  const notices = table(
    ["번호", "제목"],
    [
      ["101", "냉각수 점검"],
      ["100", "안전 교육"],
    ],
    { caption: "공지 목록" },
  );
  const lines = table(
    ["라인", "상태"],
    [
      ["A1", "정상"],
      ["A2", "정상"],
    ],
  );
  const was = [
    page({ address: notice + "?menu=12&t=1", tables: [notices] }),
    page({
      title: "가동 현황",
      address: "https://mes.example.invalid/line/status",
      tables: [lines],
    }),
    page({ title: "작업 지시 · MES", address: "", tables: [] }),
  ];
  // Another order, another query, a slash at the end, a hash and the
  // columns of a table without caption in another order.
  const now = [
    page({
      title: "가동 현황 · 갱신",
      address: "https://mes.example.invalid/line/status/",
      tables: [
        table(
          ["상태", "라인"],
          [
            ["정상", "A1"],
            ["정상", "A2"],
          ],
        ),
      ],
    }),
    page({ address: notice + "?menu=12&t=2#top", tables: [notices] }),
    page({ title: "작업 지시 · MES", address: "" }),
  ];
  const c = compare({ pages: was }, { pages: now });
  assert.equal(c.verdict, "same");
  assert.deepEqual(
    c.pages.map((p) => p.fresh),
    [false, false, false],
  );
  assert.equal(c.pages[0].tables[0].key, 1);
  // A page of another place is new; the page it replaced was not read.
  const moved = compare(
    { pages: was },
    {
      pages: [
        now[0],
        now[1],
        page({
          title: "출하 현황",
          address: "https://mes.example.invalid/ship",
        }),
      ],
    },
  );
  assert.equal(moved.verdict, "changes");
  assert.deepEqual(
    moved.pages.map((p) => p.fresh),
    [false, false, true],
  );
  assert.deepEqual(moved.gone, [
    { title: "작업 지시 · MES", address: "", step: 1 },
  ]);
  assert.equal(moved.counts.newPages, 1);
  assert.equal(moved.counts.gonePages, 1);
  // The same page read twice is paired in order.
  const twice = compare(
    {
      pages: [
        page({ tables: [table(["번호"], [["1"]])] }),
        page({ tables: [table(["번호"], [["2"]])] }),
      ],
    },
    {
      pages: [
        page({ tables: [table(["번호"], [["1"]])] }),
        page({ tables: [table(["번호"], [["2"]])] }),
      ],
    },
  );
  assert.equal(twice.verdict, "same");
  // Pages with neither address nor title are paired in order.
  const nameless = (rows) =>
    page({ title: "", address: "", tables: [table(["번호", "제목"], rows)] });
  const blank = compare(
    { pages: [nameless([["1", "A"]])] },
    {
      pages: [
        nameless([
          ["2", "B"],
          ["1", "A"],
        ]),
      ],
    },
  );
  assert.deepEqual(
    [blank.pages[0].fresh, blank.gone.length, blank.pages[0].tables[0].added],
    [false, 0, [0]],
  );
  // Tables without a head are paired by their width; a table of other
  // columns is new and the one it replaced is gone.
  const bare = compare(
    {
      pages: [
        page({
          tables: [
            table([], [["A1", "정상"]]),
            table(["품목", "수량"], [["BR-210", "12"]], { caption: "출하" }),
          ],
        }),
      ],
    },
    {
      pages: [
        page({
          tables: [
            table([], [["A1", "정상"]]),
            table(["설비", "온도"], [["P-2", "71"]], { caption: "설비 온도" }),
          ],
        }),
      ],
    },
  );
  assert.deepEqual(
    bare.pages[0].tables.map((t) => [t.name, t.fresh]),
    [
      ["표 1", false],
      ["설비 온도", true],
    ],
  );
  assert.deepEqual(bare.pages[0].gone, ["출하"]);
  assert.deepEqual([bare.counts.newTables, bare.counts.goneTables], [1, 1]);
});

test("행 키는 두 실행에서 비지 않고 겹치지 않으며 행을 가장 많이 맞추는 열", () => {
  const columns = ["No", "공지번호", "제목", "확인"];
  const was = table(columns, [
    ["1", "N-101", "냉각수 점검", "미확인"],
    ["2", "N-100", "안전 교육", "확인"],
    ["3", "N-099", "설비 교체", "확인"],
  ]);
  // A new notice on top: the row numbers move, the notice numbers stay.
  const now = table(columns, [
    ["1", "N-102", "정기 점검 안내", "미확인"],
    ["2", "N-101", "냉각수 점검", "확인"],
    ["3", "N-100", "안전 교육", "확인"],
    ["4", "N-099", "설비 교체", "확인"],
  ]);
  const { c, t } = only(was, now);
  assert.equal(t.key, 1);
  assert.deepEqual(t.added, [0]);
  assert.deepEqual(t.removed, []);
  assert.deepEqual(t.changed, [
    {
      row: "N-101",
      column: "확인",
      from: "미확인",
      to: "확인",
      clock: false,
      at: [1, 3],
    },
  ]);
  assert.equal(t.partial, false);
  assert.equal(c.verdict, "changes");
  assert.deepEqual(
    [c.counts.added, c.counts.changed, c.counts.removed],
    [1, 1, 0],
  );
  assert.deepEqual(rowChanges(t), [{ row: "N-101", cells: t.changed }]);
  // A removed notice comes back in the columns of this run's table.
  const gone = only(was, table(columns, [was.rows[0], was.rows[2]])).t;
  assert.deepEqual(gone.removed, [["2", "N-100", "안전 교육", "확인"]]);
  // Nothing changed: the leftmost column that will do, never row numbers.
  assert.equal(only(was, was).t.key, 1);
  // Among equals, names rather than numbers: a row is told by its machine,
  // not by its temperature.
  const status = ["온도", "설비", "상태"];
  const machine = only(
    table(status, [
      ["68", "P-1", "정상"],
      ["71", "P-2", "정상"],
    ]),
    table(status, [
      ["68", "P-1", "정상"],
      ["71", "P-2", "이상"],
    ]),
  ).t;
  assert.equal(machine.key, 1);
  assert.deepEqual(
    machine.changed.map((x) => x.row + " · " + x.column),
    ["P-2 · 상태"],
  );
});

test("겹치는 값만 있는 표는 행 전체로 맞추고 같은 행은 개수대로 센다", () => {
  const columns = ["구분", "내용"];
  const was = table(columns, [
    ["공지", "점검"],
    ["공지", "점검"],
    ["안내", "교육"],
  ]);
  const more = only(
    was,
    table(columns, [
      ["공지", "점검"],
      ["공지", "점검"],
      ["공지", "점검"],
      ["안내", "교육"],
    ]),
  ).t;
  assert.equal(more.key, null);
  assert.deepEqual(more.added, [2]);
  assert.deepEqual(more.removed, []);
  assert.deepEqual(more.changed, []);
  const fewer = only(
    was,
    table(columns, [
      ["공지", "점검"],
      ["안내", "교육"],
    ]),
  ).t;
  assert.deepEqual(fewer.added, []);
  assert.deepEqual(fewer.removed, [["공지", "점검"]]);
  // A column with a value twice is no key; another unique one is.
  const keyed = only(
    table(
      ["설비", "라인", "상태"],
      [
        ["P-1", "A", "정상"],
        ["P-2", "A", "정상"],
      ],
    ),
    table(
      ["설비", "라인", "상태"],
      [
        ["P-1", "A", "정상"],
        ["P-2", "A", "이상"],
      ],
    ),
  ).t;
  assert.equal(keyed.key, 0);
  assert.deepEqual(
    keyed.changed.map((x) => [x.row, x.column, x.from, x.to]),
    [["P-2", "상태", "정상", "이상"]],
  );
});

test("열 순서가 바뀌어도 열 이름으로 비교하고, 새 열은 비교하지 않는다", () => {
  const was = table(
    ["설비", "상태", "온도"],
    [
      ["P-1", "정상", "68"],
      ["P-2", "정상", "71"],
    ],
  );
  const same = only(
    was,
    table(
      ["온도", "설비", "상태"],
      [
        ["68", "P-1", "정상"],
        ["71", "P-2", "정상"],
      ],
    ),
  );
  assert.equal(same.c.verdict, "same");
  assert.equal(same.t.key, 1);
  const hotter = only(
    was,
    table(
      ["상태", "설비", "온도", "점검자"],
      [
        ["정상", "P-1", "68", "김하나"],
        ["정상", "P-2", "85", "이도윤"],
      ],
    ),
  ).t;
  assert.deepEqual(hotter.changed, [
    {
      row: "P-2",
      column: "온도",
      from: "71",
      to: "85",
      clock: false,
      at: [1, 2],
    },
  ]);
  // A row removed keeps this table's columns, blank where it had none.
  const fewer = only(
    was,
    table(
      ["상태", "설비", "온도", "점검자"],
      [["정상", "P-1", "68", "김하나"]],
    ),
  ).t;
  assert.deepEqual(fewer.removed, [["정상", "P-2", "71", ""]]);
});

test("잘린 표는 일부 행만 비교하고, 마지막으로 맞춘 행 뒤는 알리지 않는다", () => {
  const columns = ["번호", "제목"];
  const rows = (...ids) => ids.map((id) => [id, "공지 " + id]);
  // This run holds its first 9 rows: 2 and 1 are among those left out.
  const cutNow = only(
    table(columns, rows("10", "9", "8", "7", "6", "5", "4", "3", "2", "1")),
    table(columns, rows("11", "10", "9", "8", "7", "6", "5", "4", "3"), {
      more: 2,
    }),
  ).t;
  assert.equal(cutNow.partial, true);
  assert.deepEqual(cutNow.added, [0]);
  assert.deepEqual(cutNow.removed, []);
  // The previous run held its first 8: 2 and 1 may have been there too.
  const cutBefore = only(
    table(columns, rows("10", "9", "8", "7", "6", "5", "4", "3"), { more: 2 }),
    table(
      columns,
      rows("11", "10", "9", "8", "7", "6", "5", "4", "3", "2", "1"),
    ),
  ).t;
  assert.equal(cutBefore.partial, true);
  assert.deepEqual(cutBefore.added, [0]);
  assert.deepEqual(cutBefore.removed, []);
  // Before the last pair a gap is told as usual.
  const gap = only(
    table(columns, rows("10", "9", "8", "7"), { more: 3 }),
    table(columns, rows("10", "8", "7"), { more: 3 }),
  ).t;
  assert.deepEqual(gap.removed, [["9", "공지 9"]]);
  // With no pair at all, a cut table tells nothing against it: the rows
  // may all be among those it left out.
  const other = only(
    table(columns, rows("10", "9"), { more: 1 }),
    table(columns, rows("20", "19"), { more: 1 }),
  ).t;
  assert.deepEqual(other.added, []);
  assert.deepEqual(other.removed, []);
  assert.equal(other.partial, true);
  const nowCut = only(
    table(columns, rows("10", "9")),
    table(columns, rows("20", "19"), { more: 1 }),
  ).t;
  assert.deepEqual(nowCut.added, [0, 1]);
  assert.deepEqual(nowCut.removed, []);
  const wasCut = only(
    table(columns, rows("10", "9"), { more: 1 }),
    table(columns, rows("20", "19")),
  ).t;
  assert.deepEqual(wasCut.added, []);
  assert.equal(wasCut.removed.length, 2);
});

test("화면이 바뀌는 중에 읽은 표는 잘린 표처럼 새 행 · 사라진 행을 알리지 않는다", () => {
  const columns = ["라인", "상태"];
  const was = table(columns, [
    ["A1", "정상"],
    ["B2", "정상"],
    ["C3", "정상"],
  ]);
  const now = table(columns, [
    ["D4", "정상"],
    ["A1", "점검"],
  ]);
  const pair = (wasChanging, nowChanging) =>
    compare(
      { pages: [page({ tables: [was], changing: wasChanging })] },
      { pages: [page({ tables: [now], changing: nowChanging })] },
    ).pages[0].tables[0];
  // Read at rest, the rows that came and went are told.
  const rest = pair(false, false);
  assert.deepEqual(rest.added, [0]);
  assert.equal(rest.removed.length, 2);
  assert.equal(rest.partial, false);
  // This run read a changing page: rows may be missing anywhere in it.
  const busyNow = pair(false, true);
  assert.deepEqual(busyNow.added, [0]);
  assert.deepEqual(busyNow.removed, []);
  assert.equal(busyNow.partial, true);
  // The previous run read one: this run's rows may have been there.
  const busyBefore = pair(true, false);
  assert.deepEqual(busyBefore.added, []);
  assert.equal(busyBefore.removed.length, 2);
  assert.equal(busyBefore.partial, true);
  // Values of the rows paired are still told.
  for (const told of [busyNow, busyBefore])
    assert.deepEqual(
      told.changed.map((c) => c.to),
      ["점검"],
    );
});

test("같은 단계에서 같은 주소 · 제목으로 읽은 화면끼리 먼저 맞춘다", () => {
  const list = (n) => table(["번호", "제목"], [[String(n), "공지 " + n]]);
  // The same list read at step 1 and again at step 3.
  const was = [
    page({ step: 1, tables: [list(1)] }),
    page({ step: 3, tables: [list(3)] }),
  ];
  const now = [
    page({ step: 3, tables: [list(3)] }),
    page({ step: 1, tables: [list(1)] }),
  ];
  const c = compare({ pages: was }, { pages: now });
  assert.equal(c.verdict, "same");
  // A program's window has no address: its step and title pair it.
  const program = (step, title, n) =>
    page({ step, title, address: "", tables: [list(n)] });
  const p = compare(
    { pages: [program(0, "재고", 1), program(2, "재고", 2)] },
    { pages: [program(2, "재고", 2), program(0, "재고", 1)] },
  );
  assert.equal(p.verdict, "same");
  // Without a page of the same step, the place and the title still pair.
  const moved = compare(
    { pages: [page({ step: 1, tables: [list(1)] })] },
    { pages: [page({ step: 2, tables: [list(1)] })] },
  );
  assert.equal(moved.verdict, "same");
});

test("날짜와 시각만 바뀐 값은 따로 센다", () => {
  assert.equal(clockOnly("2026-12-17 08:55", "2026-12-17 09:05"), true);
  assert.equal(clockOnly("2026.12.16.", "2026.12.17."), true);
  assert.equal(clockOnly("12월 16일", "12월 17일"), true);
  assert.equal(clockOnly("오전 9:00", "오전 9:30"), true);
  assert.equal(clockOnly("3분 전", "12분 전"), true);
  assert.equal(clockOnly("정상", "이상"), false);
  assert.equal(clockOnly("대기 3건", "대기 5건"), false);
  assert.equal(clockOnly("라인 3-2", "라인 3-3"), false);
  const columns = ["라인", "상태", "최종 수신"];
  const { c, t } = only(
    table(columns, [
      ["A1", "정상", "2026-12-17 08:55"],
      ["A2", "정상", "2026-12-17 08:56"],
    ]),
    table(columns, [
      ["A1", "정상", "2026-12-17 09:05"],
      ["A2", "정상", "2026-12-17 09:06"],
    ]),
  );
  assert.equal(c.verdict, "same");
  assert.deepEqual([c.counts.changed, c.counts.clock], [0, 2]);
  assert.deepEqual(clockColumns(t), [{ column: "최종 수신", count: 2 }]);
  assert.deepEqual(rowChanges(t), []);
});

test("바뀐 문구는 표에 있는 줄과 시각만 바뀐 줄을 빼고, 숫자만 바뀐 줄은 이전 줄과 함께", () => {
  const rows = [["N-102", "정기 점검 안내", "미확인"]];
  const was = page({
    text: [
      "전체 37건 · 미확인 3건",
      "조회 시각 2026-12-17 08:00",
      "냉각수 점검 공지",
    ].join("\n"),
  });
  const now = page({
    tables: [table(["번호", "제목", "확인"], rows)],
    text: [
      "전체 38건 · 미확인 5건",
      "조회 시각 2026-12-17 09:00",
      "냉각수 점검 공지",
      "N-102 정기 점검 안내 미확인",
      "정기 점검 안내",
      "점검 일정은 설비팀에 문의",
    ].join("\n"),
  });
  const c = compare({ pages: [was] }, { pages: [now] });
  assert.deepEqual(c.pages[0].lines, [
    { text: "전체 38건 · 미확인 5건", from: "전체 37건 · 미확인 3건" },
    { text: "점검 일정은 설비팀에 문의" },
  ]);
  assert.equal(c.pages[0].partial, false);
  assert.equal(c.counts.lines, 2);
  // At most eight lines are listed; the rest are counted.
  const many = compare(
    { pages: [page({ text: "공지" })] },
    {
      pages: [
        page({
          text: [
            "공지",
            ...Array.from({ length: 12 }, (_, i) => "안내 " + i),
          ].join("\n"),
        }),
      ],
    },
  );
  assert.equal(many.pages[0].lines.length, 8);
  assert.equal(many.pages[0].more, 4);
  assert.equal(many.counts.lines, 12);
  // A text cut at its bound ends inside a line, and past the last line met
  // again the previous text may have held more.
  const filler = "가".repeat(3990 - 20);
  const cut = compare(
    {
      pages: [
        page({
          text: ["머리글", filler, "꼬리 일부"].join("\n").padEnd(4000, "말"),
        }),
      ],
    },
    {
      pages: [
        page({
          text: ["머리글", "새 공지 등록", filler, "꼬리 전부", "더 아래"].join(
            "\n",
          ),
        }),
      ],
    },
  );
  assert.equal(cut.pages[0].partial, true);
  assert.deepEqual(cut.pages[0].lines, [{ text: "새 공지 등록" }]);
});

test("숫자 열은 합계 · 최소 · 최대, 비율은 평균, 상태 열은 값마다 개수", () => {
  const sheet = table(
    ["설비번호", "라인", "생산 수량", "불량", "가동률", "금액", "상태"],
    [
      ["1001", "A", "1,204", "3건", "92.5%", "₩1,250,000", "정상"],
      ["1002", "A", "980", "0건", "88%", "△120,000", "정상"],
      ["1003", "A", "1,100", "12건", "95%", "(30,000)", "이상"],
      ["합계", "", "3,284", "15건", "", "₩1,100,000", ""],
    ],
  );
  assert.deepEqual(
    figures(sheet).map((f) => [f.name, f.text]),
    [
      ["생산 수량", "합계 3,284 · 최소 980 · 최대 1,204"],
      ["불량", "합계 15건 · 최소 0건 · 최대 12건"],
      ["가동률", "평균 91.8% · 최소 88% · 최대 95%"],
      ["금액", "합계 1,100,000 · 최소 -120,000 · 최대 1,250,000"],
      ["상태", "정상 2 · 이상 1"],
    ],
  );
  const counts = figures(sheet).find((f) => f.kind === "status").counts;
  assert.deepEqual(counts, [
    { value: "정상", count: 2 },
    { value: "이상", count: 1 },
  ]);
  // A row number, a code, mixed units and dates are not summed or counted.
  assert.deepEqual(
    figures(
      table(
        [],
        [
          ["1", "0012", "3건", "2026-12-17", "정상"],
          ["2", "0013", "5개", "2026-12-17", "정상"],
          ["3", "0014", "2건", "2026-12-16", "정상"],
          ["4", "0015", "4개", "2026-12-17", "정상"],
        ],
      ),
    ),
    [],
  );
  // Values that come once each are names, not states.
  assert.deepEqual(
    figures(
      table(
        ["기안자"],
        [["김하나"], ["이도윤"], ["박서준"], ["최유진"], ["김하나"]],
      ),
    ),
    [],
  );
  // A part number names a part: its values are not counted as states.
  assert.deepEqual(
    figures(
      table(
        ["품번", "상태"],
        [
          ["BR-210", "정상"],
          ["BR-210", "이상"],
          ["HS-77", "정상"],
        ],
      ),
    ).map((f) => f.name),
    ["상태"],
  );
  // One value alone counts in a column named as a status.
  assert.deepEqual(
    figures(
      table(
        ["라인", "판정"],
        [
          ["A1", "합격"],
          ["A2", "합격"],
          ["A3", "합격"],
        ],
      ),
    ).map((f) => f.text),
    ["합격 3"],
  );
  // Status counts the most first, the first seen first among equals.
  assert.equal(
    figures(
      table(
        ["상태"],
        [["정지"], ["이상"], ["정상"], ["정상"], ["이상"], ["정상"]],
      ),
    )[0].text,
    "정상 3 · 이상 2 · 정지 1",
  );
});

test("잘린 표의 합계 · 건수는 읽은 행 기준임을 밝힌다", () => {
  const rows = Array.from({ length: 100 }, (_, i) => [
    "P-" + (i + 7),
    String(i + 1) + "개",
  ]);
  assert.equal(
    basisText(table(["품번", "수량"], rows, { more: 1234 })),
    "읽은 100행 기준",
  );
  assert.equal(basisText(table(["품번", "수량"], rows)), "");
});

test("숫자는 천 단위 쉼표와 단위를 허용하고 정렬할 열을 고른다", () => {
  assert.deepEqual(numberOf("1,234"), { value: 1234, unit: "", places: 0 });
  assert.deepEqual(numberOf(" 12 건 "), { value: 12, unit: "건", places: 0 });
  assert.deepEqual(numberOf("98.5%"), { value: 98.5, unit: "%", places: 1 });
  assert.deepEqual(numberOf("1,250,000원"), {
    value: 1250000,
    unit: "원",
    places: 0,
  });
  assert.equal(numberOf("△1,200").value, -1200);
  assert.equal(numberOf("(30)").value, -30);
  assert.equal(numberOf("▼3").value, -3);
  assert.equal(numberOf("+12").value, 12);
  for (const text of [
    "0012",
    "12,34",
    "1,2345",
    "(12",
    "2026-12-17",
    "09:30",
    "A-1",
    "12 kg x",
    "",
  ])
    assert.equal(numberOf(text), undefined, text);
  assert.deepEqual(
    aligned(
      table(
        ["설비", "수량", "비율", "비고"],
        [
          ["P-1", "1,204", "12%", "-"],
          ["P-2", "980", "3건", "점검"],
          ["P-3", "", "7%", "교체"],
        ],
      ),
    ),
    [false, true, true, false],
  );
});

test("머리 줄은 첫 실행 · 같음 · 바뀜 · 확인 필요 · 중지를 한 줄로 말한다", () => {
  const notices = (n, checked = () => "확인") =>
    Array.from({ length: n }, (_, i) => [
      String(1003 - i),
      "공지 " + (1003 - i),
      checked(1003 - i),
    ]);
  const lines = table(
    ["라인", "상태"],
    Array.from({ length: 7 }, (_, i) => ["A" + (i + 1), "정상"]),
    { caption: "라인 상태" },
  );
  const was = [
    page({
      tables: [
        table(
          ["번호", "제목", "확인"],
          notices(27).map((row, i) => [
            String(1000 - i),
            "공지 " + (1000 - i),
            "확인",
          ]),
          {
            caption: "공지 목록",
          },
        ),
        lines,
      ],
    }),
  ];
  const now = [
    page({
      tables: [
        table(
          ["번호", "제목", "확인"],
          notices(30, (id) => (id === 1000 || id === 999 ? "미확인" : "확인")),
          { caption: "공지 목록" },
        ),
        lines,
      ],
    }),
  ];
  const o = ended(now);
  assert.equal(readText(now), "표 2개 · 37행");
  assert.equal(
    headline(o, compare(null, { pages: now })),
    "첫 실행 · 표 2개 · 37행",
  );
  assert.equal(
    headline(o, compare({ pages: now }, { pages: now })),
    "완료 · 지난 실행과 같음",
  );
  const c = compare({ pages: was }, { pages: now });
  assert.equal(
    headline(o, c),
    "완료 · 표 2개 · 37행 · 지난 실행 대비 새 행 3건 · 바뀐 값 2건",
  );
  // Still looked for: what was read, without a word on the previous run.
  assert.equal(headline(o), "완료 · 표 2개 · 37행");
  assert.equal(
    headline(ended(now, { unsure: [1] }), c),
    "완료 · 표 2개 · 37행 · 지난 실행 대비 새 행 3건 · 바뀐 값 2건 · 확인 필요 1건",
  );
  assert.equal(
    headline(ended(now, { reason: "stopped" }), compare(null, { pages: now })),
    "중지 · 사용자 요청 · 표 2개 · 37행",
  );
  assert.equal(
    headline(
      ended(now, { reason: "unanswered" }),
      compare({ pages: now }, { pages: now }),
    ),
    "중지 · 응답 시간 초과 · 지난 실행과 같음",
  );
  assert.equal(
    headline(
      ended(now, { reason: "failed" }, [
        { step: 1, status: "failed", detail: "elevated" },
      ]),
    ),
    "중지 · 관리자 권한 프로그램 제어 불가 · 표 2개 · 37행",
  );
  assert.equal(
    headline(ended(now, { reason: "interrupted", ended: 0, unsure: [2] })),
    "중단됨 · 처리 여부 확인 · 표 2개 · 37행 · 확인 필요 1건",
  );
  assert.equal(headline(ended([])), "완료 · 읽은 화면 없음");
  assert.equal(
    headline(ended([page({ title: "메모장", address: "" })])),
    "완료 · 화면 1개",
  );
  // A run that read nothing says so, whatever the previous run read.
  assert.equal(
    headline(ended([]), compare({ pages: now }, { pages: [] })),
    "완료 · 읽은 화면 없음",
  );
  // The rows and values first, three kinds at most.
  const all = {
    added: 1,
    removed: 2,
    changed: 3,
    clock: 9,
    lines: 4,
    newTables: 0,
    goneTables: 1,
    newPages: 1,
    gonePages: 1,
  };
  assert.deepEqual(changeParts(all), [
    "새 행 1건",
    "바뀐 값 3건",
    "사라진 행 2건",
    "바뀐 문구 4줄",
    "사라진 표 1개",
    "새 화면 1개",
    "이번에 읽지 않은 화면 1개",
  ]);
  assert.equal(
    headline(o, { verdict: "changes", pages: [], gone: [], counts: all }),
    "완료 · 표 2개 · 37행 · 지난 실행 대비 새 행 1건 · 바뀐 값 3건 · 사라진 행 2건",
  );
});

test("표 복사는 탭으로 나눈 줄, 수식으로 읽힐 칸은 글자로", () => {
  assert.equal(
    tsv(
      table(
        ["설비", "메모", "수량"],
        [
          ["P-1", "온도\t높음\n확인", "-12"],
          ["=SUM(A1)", "+82-10-1234-5678", "1,204"],
          ["@담당", "-", "+3"],
        ],
      ),
    ),
    [
      "설비\t메모\t수량",
      "P-1\t온도 높음 확인\t-12",
      "'=SUM(A1)\t'+82-10-1234-5678\t1,204",
      "'@담당\t-\t+3",
    ].join("\n"),
  );
  assert.equal(tsv(table([], [["A1", "정상"]])), "A1\t정상");
});

test("화면 문구는 표와 제목에 있는 줄을 뺀다", () => {
  assert.deepEqual(
    textLines(
      page({
        headings: ["설비 공지"],
        tables: [
          table(["번호", "제목"], [["101", "냉각수 점검"]], {
            caption: "공지 목록",
          }),
        ],
        text: "설비 공지\n공지 목록\n번호 제목\n101 냉각수 점검\n전체 1건\n\n  조회 기간   12월  ",
      }),
    ),
    ["전체 1건", "조회 기간 12월"],
  );
});

test("특이점: 교대별 합계, 두드러진 불량률, 생산 없음, 비가동을 열 이름으로 찾는다", () => {
  const { remarks } = module.exports;
  // The monthly production of the user's MES as its screen showed it.
  const monthly = {
    caption: "",
    head: [
      "순번",
      "설비명",
      "가동시간",
      "비가동시간",
      "생산수량",
      "불량수량",
      "불량률 (PPM)",
    ],
    rows: [
      ["1", "CT-01 [CNC 선반]", "0.00", "8.50", "13,478", "43", "3,190"],
      ["2", "DNC-01", "0.00", "0.00", "23,019", "49", "2,129"],
      ["3", "DS-06", "0.00", "0.00", "13,852", "26", "1,877"],
      ["4", "DS-05", "0.00", "0.00", "13,468", "25", "1,856"],
      ["5", "CT-06", "0.00", "0.00", "11,845", "13", "1,098"],
      ["6", "DNC-03", "0.00", "0.00", "5,580", "5", "896"],
      ["7", "DNC-02", "0.00", "0.00", "31,570", "16", "507"],
      ["8", "CT-04", "0.00", "0.00", "0", "0", "0"],
      ["9", "DS-01", "0.00", "0.00", "0", "0", "0"],
      ["합계", "", "", "8.50", "112,812", "177", ""],
    ],
    more: 0,
  };
  assert.deepEqual(remarks(monthly), [
    {
      kind: "defect",
      text: "불량률 높음 · CT-01 3,190 PPM(43/13,478) · 전체 1,569 PPM",
    },
    { kind: "idle", text: "생산 없음 2건 · CT-04 · DS-01" },
    { kind: "down", text: "비가동 1건 · CT-01 8.50" },
  ]);
  // A column of shifts sums each.
  const shifts = {
    caption: "",
    head: ["작업자", "교대", "생산수량", "불량수량"],
    rows: [
      ["박가상", "주간", "520", "2"],
      ["박가상", "야간", "208", "0"],
      ["김가상", "주간", "480", "5"],
    ],
    more: 0,
  };
  assert.deepEqual(remarks(shifts)[0], {
    kind: "shift",
    text: "교대별 생산 · 주간 1,000 · 야간 208 · 불량 주간 7 · 야간 0",
  });
  // Headed 주간 and 야간 over the same columns.
  const twoRows = {
    caption: "",
    head: [
      "설비명",
      "주간 생산수량",
      "주간 불량수량",
      "야간 생산수량",
      "야간 불량수량",
    ],
    rows: [
      ["CT-01", "520", "2", "208", "0"],
      ["DNC-01", "480", "5", "192", "9"],
    ],
    more: 0,
  };
  assert.deepEqual(remarks(twoRows)[0], {
    kind: "shift",
    text: "교대별 생산 · 주간 1,000 · 야간 400 · 불량 주간 7 · 야간 9",
  });
  // A table without production says nothing; one row alone stands out
  // against nothing.
  assert.deepEqual(
    remarks({
      caption: "",
      head: ["과목", "점수"],
      rows: [
        ["안전", "90"],
        ["품질", "85"],
      ],
      more: 0,
    }),
    [],
  );
  assert.deepEqual(
    remarks({
      caption: "",
      head: ["설비", "생산수량", "불량수량"],
      rows: [["CT-01", "100", "9"]],
      more: 0,
    }),
    [],
  );
});

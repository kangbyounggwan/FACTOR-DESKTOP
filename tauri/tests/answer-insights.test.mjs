import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { projectCard, readCard } from "../src/legacy-schema.mjs";

function compiled(name) {
  const { outputFiles } = buildSync({
    entryPoints: ["src/" + name + ".ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
  });
  const mod = { exports: {} };
  Function("module", "exports", outputFiles[0].text)(mod, mod.exports);
  return mod.exports;
}
const { describeAnswer } = compiled("answer-insights");
const { parsePreview } = compiled("graph-preview");
function insight(blocks, flags = {}) {
  return describeAnswer({ blocks, choices: [], ...flags });
}
function table(overrides = {}) {
  return {
    ref: 1,
    title: "시험 생산 현황",
    headers: ["품번", "목표량", "실적량", "마지막동기화"],
    rows: [["예시-A", "1,000", "783", "2026-09-07 19:00:00"]],
    total: [],
    note: "",
    count: 1,
    partial: false,
    ...overrides,
  };
}
const chart = (kind, data, rest = {}) =>
  projectCard({ ref: 2, type: "chart", kind, data, ...rest });

test("a repeated plant group is not its own best and worst line", () => {
  const from = (dimension) =>
    insight([
      table({
        title: "월 가동률",
        headers: ["그룹", dimension, "가동률"],
        rows: [
          ["가군", "A", "80%"],
          ["가군", "B", "10%"],
        ],
        count: 2,
      }),
    ]);
  assert.deepEqual(
    from("라인명")
      .metrics.slice(0, 2)
      .map((x) => x.detail),
    ["가군 · A", "가군 · B"],
  );
  assert.deepEqual(
    from("사번")
      .metrics.slice(0, 2)
      .map((x) => x.detail),
    ["가군 · 1행", "가군 · 2행"],
  );
});

const {
  workdayEvidence: review,
  displayChart,
  mixedPeriods,
  reviewLabel,
} = compiled("answer-insights");
const answer = (question, text, tools, blocks = []) => ({
  source: "server",
  phase: "done",
  question,
  answer: text,
  activity: { items: tools.map((name) => ({ origin: "report", name })) },
  preview: { blocks, choices: [] },
});

test("An unmarked report comparison leads with its actual answer, including in copy and draft", () => {
  const sample = table({
    comparison: true,
    title: "출하 단위 경비",
    headers: ["항목", "10월", "단위"],
    rows: [
      ["운반비 · 계획", "100", "원/EA"],
      ["운반비 · 실적", "94", "원/EA"],
    ],
    count: 2,
  });
  const raw = JSON.stringify({
    choices: [],
    tables: [sample],
    cards: [],
    noData: false,
    omitted: false,
  });
  const answer = "운반비는 계획보다 6원 낮습니다.";
  const shown = parsePreview(raw, answer);
  assert.equal(shown.blocks[0], answer);
  assert.equal(shown.blocks[1].comparison, true);
  assert.ok(shown.plain.startsWith(answer));
  const detail = describeAnswer(shown);
  assert.equal(detail.summary, "");
  assert.ok(detail.evidence.length);
  const placed = parsePreview(raw, "[[카드 1]] " + answer);
  assert.equal(placed.blocks[1], answer);
  assert.ok(describeAnswer(parsePreview(raw, "")).summary);
  assert.ok(describeAnswer({ ...shown, noData: true }).cautions.length);
});

test("A daily count, a monthly count and an all-time rollup are not peers", () => {
  const rows = [
    ["EIS", "2026년 11월", "0"],
    ["LMS", "2026-11-25", "0"],
    ["LMS", "전체 기간", "11"],
  ];
  const sample = table({
    headers: ["원천", "조회 기간", "등록 수량"],
    rows,
    count: 3,
  });
  assert.equal(mixedPeriods(sample), true);
  const result = insight([
    sample,
    chart("bar", [{ category: "LMS 누적", value: 11 }]),
  ]);
  assert.match(result.summary, /조회 기간이 달라/);
  assert.deepEqual(result.metrics, []);
  assert.equal(
    mixedPeriods({
      ...sample,
      rows: [
        ["LMS", "작업일", "3"],
        ["EIS", "미확인", "0"],
      ],
    }),
    true,
  );
  assert.equal(
    mixedPeriods({
      ...sample,
      rows: [
        ["LMS", "2026-11-24", "3"],
        ["LMS", "2026-11-25", "0"],
      ],
    }),
    false,
  );
  assert.equal(
    mixedPeriods(
      table({
        headers: ["품번", "마지막 동기화"],
        rows: [
          ["ABC", "2026-11-25"],
          ["DEF", "2026-12"],
        ],
      }),
    ),
    false,
  );
});
test("A follow-up report retains the period warning only for matching prior evidence", () => {
  const source = answer(
    "같은 작업일의 EIS 월 집계와 LMS 일별 불량 등록",
    "조회했습니다.",
    ["run_sql"],
  );
  assert.equal(review(source).monthlyOnly, true);
  const t = answer(
    "위 내용 보고서로 만들어줘",
    "불량은 없습니다.",
    ["make_report"],
    [{ type: "chat_report", title: "시험" }],
  );
  assert.equal(review(t), undefined);
  assert.equal(review(t, true).qualifyProse, true);
  assert.match(review(t, true).cautions.join(" "), /작업일 수량은 미확인/);
  assert.equal(
    review(
      { ...t, activity: { items: [{ origin: "report", name: "eis_grid" }] } },
      true,
    ),
    undefined,
  );
  const missing = review({ ...t, preview: { blocks: [], choices: [] } });
  assert.equal(reviewLabel(missing), "보고서 미확인");
  assert.match(missing.cautions.join(" "), /이력에서/);
});
test("A verdict distribution does not establish NG by inspection item", () => {
  const row = table({
    headers: ["판정", "건수"],
    rows: [
      ["미측정", "5"],
      ["NG", "0"],
    ],
    count: 2,
  });
  const t = answer(
    "SPC 검사 항목별 NG 건수",
    "판정입니다.",
    ["run_sql"],
    [row],
  );
  assert.match(review(t).cautions[0], /판정별 분포/);
  assert.match(review(t).cautions[1], /무불량/);
  assert.doesNotMatch(
    review({
      ...t,
      preview: {
        blocks: [
          row,
          table({ headers: ["검사 항목", "NG 건수"], rows: [["시험", "0"]] }),
        ],
      },
    }).cautions.join(" "),
    /판정별/,
  );
});
test("Photo hints come from the structured card and do not claim the file loaded", () => {
  const t = answer(
    "오픈이슈 사진",
    "첨부 사진이 비어 있습니다.",
    [],
    [{ type: "issues", items: [{ photo: "example" }] }],
  );
  const result = review(t);
  assert.equal(result.qualifyProse, true);
  assert.match(result.cautions[0], /링크/);
  assert.equal(review({ ...t, answer: "사진을 확인하세요." }), undefined);
  assert.equal(review({ ...t, preview: { blocks: [] } }), undefined);
});

test("A report can be opened even when the turn that produced it hit its limit", () => {
  const receipt = answer(
    "작업일 보고서",
    "답을 마무리하기 전에 한 턴의 시간 · 조회 한도에 걸렸습니다.",
    ["run_sql", "make_report", "make_report"],
    [{ type: "chat_report", title: "시험 보고서", sections: [] }],
  );
  const copy = structuredClone(receipt);
  assert.equal(review(receipt).review, "limited");
  assert.match(review(receipt).cautions[0], /한도/);
  assert.deepEqual(receipt, copy);
  assert.equal(review({ ...receipt, activity: undefined }).review, "limited");
  for (const message of [
    "답을 마무리하기 전에 한 답의 시간 · 조회 한도에 걸렸습니다. 지금까지 모은 표와 차트를 먼저 보여 드립니다.",
    "답변\n\n※ 한 답에서 쓸 수 있는 조회 횟수(12번)를 다 써서 일부 조회는 하지 못했습니다.",
    "표입니다.\n\n※ 오래 걸린 조회가 있어 시간 안에 확인한 결과로만 답했습니다.",
  ]) {
    const result = review({ ...receipt, answer: message });
    assert.equal(result?.review, "limited");
    assert.deepEqual(result.questions, []);
    assert.equal(review(answer("보고서", message, [])), undefined);
  }
  for (const change of [
    { answer: "조회 한도에 관해 설명합니다." },
    { answer: "시간 안에 확인한 결과를 모두 표시합니다." },
    { phase: "streaming" },
    { phase: "cancelled" },
    { source: "local" },
  ])
    assert.equal(review({ ...receipt, ...change }), undefined);
});

test("A portal error in a completed response is not a count, including on the next successful request", () => {
  const interrupted = answer(
    "오픈이슈 목록",
    "ERP 포털에서 **HTTP 502** 오류가 발생해 조회하지 못했습니다.",
    ["eis_describe", "eis_grid"],
  );
  assert.equal(review(interrupted).review, "unavailable");
  assert.match(review(interrupted).cautions[0], /502/);
  assert.equal(
    review({
      ...interrupted,
      answer: "EIS 포털이 자료를 주지 않았다 (HTTP 502)",
    })?.review,
    "unavailable",
  );
  for (const change of [
    { answer: "등록된 Open Issue 502건" },
    { answer: "HTTP 502 오류 해결 방법을 안내합니다." },
    { answer: "EIS 포털이 자료를 주지 않았다 (HTTP 403)" },
    { activity: { items: [{ origin: "field", name: "eis_grid" }] } },
    { preview: { blocks: [{ type: "issues", items: [{}] }], choices: [] } },
  ])
    assert.equal(review({ ...interrupted, ...change }), undefined);
});

test("SPC missing measurements and empty joins qualify a zero, without certifying an AI claim", () => {
  const q = "자주검사 항목별 NG 건수";
  const grid = table({
    headers: ["검사 항목", "미측정 건수", "NG 건수"],
    rows: [["A", "12", "0"]],
  });
  for (const t of [
    answer(q, "합격 22건, 미측정 **12건**입니다.", ["run_sql"]),
    answer(q, "검사 테이블 조인 결과가 0건입니다.", ["run_sql"]),
    answer(q, "| 판정 | 건수 |\n|--|---:|\n| 미측정 (NULL) | 12 |", [
      "run_sql",
    ]),
    answer(q, "조인된 행이 0건입니다.", ["run_sql"]),
    answer(q, "조회했습니다.", ["run_sql"], [grid]),
  ]) {
    assert.equal(review(t).review, "evidence");
    assert.match(review(t).cautions.join(" "), /무불량/);
    assert.deepEqual(review(t).metrics, []);
  }
  for (const t of [
    answer(q, "미측정 0건, NG 0건입니다.", ["run_sql"]),
    answer(q, "| 판정 | 건수 |\n|--|---:|\n| 미측정 | 0 |", ["run_sql"]),
    answer(q, "조인 결과는 21건입니다. NG 0건", ["run_sql"]),
    answer(q, "검사 결과", ["run_sql"], [{ ...grid, rows: [["A", "0", "0"]] }]),
    answer("재고", "미측정 12건", ["run_sql"]),
  ])
    assert.equal(review(t), undefined);
});

test("A SQL-only follow-up comparing EIS monthly data with LMS by day does not establish daily EIS", () => {
  const t = answer(
    "같은 작업일의 EIS 월 집계와 LMS 일별 불량 등록 내역을 대조해 줘.",
    "두 원천 모두 해당일 등록이 없습니다.",
    ["run_sql", "summarize"],
    [table({ headers: ["작업일", "등록 수량"], rows: [["2026-10-28", "0"]] })],
  );
  const note = review(t);
  assert.match(note.cautions[0], /EIS.*작업일/);
  assert.match(note.cautions.join(" "), /재조회.*알림/);
  assert.deepEqual(note.questions, []);
  assert.equal(review({ ...t, question: "LMS 일별 불량" }), undefined);
  assert.equal(review({ ...t, activity: undefined }), undefined);
});

test("A total in the first column is not a group, and axis translation preserves the wire card", () => {
  const result = insight([
    table({
      headers: ["총 건수", "NG건수", "미측정"],
      rows: [["34", "0", "12"]],
    }),
  ]);
  assert.doesNotMatch(result.summary, /34의 값/);
  assert.equal(
    result.metrics.some((m) => m.detail === "34"),
    false,
  );
  const raw = chart("bar", [{ category: "A", value: 7 }], {
    x_label: "item_no",
    y_label: "target_qty",
  });
  const before = structuredClone(raw);
  const shown = displayChart(raw);
  assert.deepEqual([shown.x_label, shown.y_label], ["품번", "목표량"]);
  assert.deepEqual(raw, before);
  assert.equal(raw.data, shown.data);
  assert.equal(insight([raw]).evidence.at(-1).value, "목표량");
});

test("Workday summary keeps the workday, source sync and answer time distinct and makes no server freshness claim", () => {
  const t = table();
  const data = insight([
    "표 원문 8888개",
    t,
    chart("bar", [{ category: "X", value: 444 }]),
  ]);
  assert.match(data.summary, /217/);
  assert.deepEqual(
    data.metrics.map((m) => m.value),
    ["1,000", "783", "78.3%"],
  );
  assert.ok(data.evidence.some((e) => e.value === t.rows[0][3]));
  assert.match(
    data.cautions.join(" "),
    /행별 갱신 시각.*작업일.*질문 시각.*서버 전체/,
  );
  assert.ok(data.questions.length);
  assert.equal(insight([t], { choices: ["A"] }).questions.length, 0);
  assert.equal(insight(["표 원문"]), undefined);
  assert.equal(insight([t], { noData: true }).metrics.length, 0);
  assert.match(insight([t], { omitted: true }).cautions.join(" "), /제외/);
  assert.equal(insight([table({ rows: [], count: 0 })]).metrics.length, 0);
});
test("Target ratios require a full, same-unit pair or a source total, never a sum of display rows", () => {
  const rows = [
    ["A", "30", "20", "—"],
    ["B", "30", "10", "—"],
  ];
  const total = ["합계", "50", "30", "—"];
  const group = table({ count: 2, rows, total });
  assert.equal(insight([group]).metrics.at(-1).value, "60%");
  for (const t of [
    { ...group, total: [] },
    { ...group, partial: true },
    table({ count: 2 }),
    table({ rows: [["A", "—", "7", "—"]] }),
    table({ rows: [["A", "3개", "7원", "—"]] }),
    table({ rows: [["A", "1,23", "7", "—"]] }),
    table({ rows: [["A", "3%", "7%", "—"]] }),
    table({ headers: ["품번", "계획량", "실적량", "목표량"] }),
    table({
      headers: ["품번", "목표량(개)", "실적량(개)", "구분"],
      rows: [["A", "3건", "5", "—"]],
    }),
  ])
    assert.ok(!insight([t]).metrics.some((m) => m.label === "달성률"));
  assert.equal(
    insight([table({ rows: [["A", "0", "0", "—"]] })]).metrics[2].value,
    "계산 제외",
  );
  assert.equal(
    insight([table({ rows: [["A", "30000", "29999", "—"]] })]).metrics[2].value,
    "100% 미만",
  );
  assert.equal(
    insight([table({ rows: [["A", "30000", "30001", "—"]] })]).metrics[2].value,
    "100% 초과",
  );
  assert.equal(
    insight([table({ rows: [["A", "30000", "1", "—"]] })]).metrics[2].value,
    "0.1% 미만",
  );
});
test("NG reports note ties, missing values, percent points and the missing denominator, never rank identifiers", () => {
  const t = table({
    title: "자주검사",
    headers: ["항목", "품번", "NG 건수"],
    rows: [
      ["A", "1234", "2"],
      ["B", "4567", "1"],
      ["C", "9999", "2"],
      ["D", "444", "—"],
    ],
    count: 4,
  });
  const data = insight([t]);
  assert.deepEqual(
    data.metrics.map((m) => m.value),
    ["2", "1", "1"],
  );
  assert.match(data.metrics[0].detail, /외 1개/);
  assert.match(data.cautions.join(" "), /빈칸.*불량률/);
  assert.doesNotMatch(JSON.stringify(data), /9999/);
  const vals = insight([
    {
      ...t,
      headers: ["항목", "품번", "불량률"],
      rows: [
        ["A", "3", "3.1%"],
        ["B", "9", "1.3%"],
      ],
      count: 2,
    },
  ]);
  assert.equal(vals.metrics[2].value, "1.8%p");
  assert.equal(
    insight([{ ...t, headers: ["항목", "출하번호", "불량코드"] }]).metrics
      .length,
    0,
  );
  assert.equal(
    insight([
      {
        ...t,
        rows: [
          ["A", "11", "3개"],
          ["B", "22", "4건"],
        ],
        count: 2,
      },
    ]).metrics.length,
    0,
  );
  assert.doesNotMatch(
    insight([
      { ...t, headers: ["항목", "신청번호", "신청건수"] },
    ]).cautions.join(" "),
    /불량률/,
  );
});
test("All nine report chart types retain data and only supported observations are made", () => {
  for (const [kind, data] of [
    ...["line", "area"].map((k) => [
      k,
      [
        { time: "1일", value: 0.000001 },
        { time: "2일", value: 2 },
      ],
    ]),
    ...["bar", "column", "pie", "donut"].map((k) => [
      k,
      [
        { category: "a", value: 1 },
        { category: "b", value: 2 },
      ],
    ]),
    [
      "scatter",
      [
        { x: 0, y: -9 },
        { x: 1, y: 11 },
      ],
    ],
    [
      "histogram",
      [
        { label: "a", count: 2 },
        { label: "b", count: 1 },
      ],
    ],
    ["boxplot", [{ category: "a", min: 0, q1: 1, median: 2, q3: 3, max: 4 }]],
  ]) {
    const c = chart(kind, data);
    assert.deepEqual(readCard(c).data, data);
    const a = insight([c]);
    assert.ok(a.summary && a.evidence.length);
    assert.doesNotMatch(JSON.stringify(a), /undefined|NaN|Infinity/);
    if (kind === "line") assert.notEqual(a.metrics[1].value, "0");
    if (kind === "scatter") assert.match(a.cautions[0], /원인/);
    if (kind === "boxplot") assert.equal(a.metrics[1].value, "2");
  }
  assert.match(
    insight([chart("donut", [{ category: "a", value: null }])]).summary,
    /없습니다/,
  );
});
test("Mixed cards retain their slots and raw copy text without forwarding HTML, unsupported options or document URLs", () => {
  const id = "a".repeat(32);
  const doc = projectCard({
    type: "chat_report",
    ref: 3,
    title: "검증",
    id,
    sections: [{ title: "생산", period: "시험 기간", source: "LMS" }],
    url: "/chat-api/api/chat/v2/reports/" + id,
  });
  const c = chart("column", [{ category: "A", value: 42, html: "never" }], {
    tooltip: "hidden",
  });
  const envelope = {
    choices: [],
    tables: [table()],
    cards: [
      { index: 1, card: c },
      { index: 2, card: doc },
    ],
    noData: false,
    omitted: false,
  };
  const get = (e) =>
    parsePreview(
      JSON.stringify(e),
      "[[카드 1]]\n**설명**\n[[카드 2]]\n[[카드 3]]",
    );
  const p = get(envelope);
  assert.deepEqual(
    p.blocks.map((t) => (typeof t === "string" ? t : t.type || "table")),
    ["table", "**설명**", "chart", "chat_report"],
  );
  assert.match(p.plain, /42/);
  assert.match(p.plain, /시험 기간/);
  assert.doesNotMatch(p.plain, /카드|never|hidden|api\/chat|\*\*/);
  for (const bad of [
    { ...doc, url: "https://example.invalid" },
    { ...c, data: [{ category: "A", value: 42, onclick: 1 }] },
  ])
    assert.equal(
      get({ ...envelope, cards: [{ index: 0, card: bad }] }),
      undefined,
    );
  for (const invalid of [
    [2, 0],
    [1, 1],
    [0, 4],
  ])
    assert.equal(
      get({ ...envelope, cards: invalid.map((index) => ({ index, card: c })) }),
      undefined,
    );
  assert.equal(
    chart("boxplot", [
      { category: "a", min: 1, q1: 4, median: 2, q3: 3, max: 4 },
    ]),
    undefined,
  );
  assert.equal(chart("histogram", [{ label: "a", count: -1 }]), undefined);
  assert.equal(
    chart(
      "bar",
      Array.from({ length: 9 }, (_, i) => ({
        group: i + "",
        category: "x",
        value: 1,
      })),
    ),
    undefined,
  );
  assert.equal(chart("__proto__", [{ category: "x", value: 1 }]), undefined);
});
test("monthly EIS caution is narrow, never manufacturing measurements, dates or submitted actions", () => {
  const { workdayEvidence } = compiled("answer-insights");
  const grid = { origin: "report", name: "eis_grid" };
  const turn = {
    question: "2026-11-25 EIS 공정 불량",
    answer: "월 단위 자료",
    activity: { items: [grid] },
    phase: "done",
    source: "server",
  };
  const evidence = workdayEvidence(turn);
  assert.equal(evidence.metrics.length, 0);
  assert.equal(evidence.cautions.length, 1);
  assert.equal(evidence.questions.length, 1);
  for (const changed of [
    { question: "11월 EIS 불량" },
    { question: "오늘 생산 현황" },
    { source: "local" },
    { phase: "streaming" },
    { phase: "cancelled" },
    { activity: { items: [] } },
    { activity: { items: [{ ...grid, origin: "mcp" }] } },
    { answer: "당일 상세 등록 원장을 조회했습니다." },
    { preview: { blocks: [table({ headers: ["검사일", "수량"] })] } },
    { activity: { items: [grid, { origin: "report", name: "run_sql" }] } },
  ]) {
    assert.equal(
      workdayEvidence({ ...turn, ...changed }),
      undefined,
      JSON.stringify(changed),
    );
  }
  assert.equal(
    workdayEvidence({ ...turn, preview: { blocks: [], choices: ["확인"] } })
      .questions.length,
    0,
  );
});
test("known ERP headers have readable labels without overriding collisions or the original card", () => {
  const { reportHeadings } = compiled("answer-insights");
  const headers = ["item_no", "target_qty", "synced_at"];
  const t = table({
    headers,
    rows: [["00000901", "2,500", "2026-12-02 18:30:00"]],
  });
  const result = insight([t]);
  assert.deepEqual(reportHeadings(headers), [
    "품번",
    "목표량",
    "마지막 동기화",
  ]);
  assert.deepEqual(
    reportHeadings(["품번", "item_no", "custom_id", "__proto__"]),
    ["품번 1", "품번 2", "관련 자료", "관련 항목"],
  );
  assert.deepEqual(t.headers, ["item_no", "target_qty", "synced_at"]);
  assert.equal(result.metrics[0].value, "2,500");
  assert.equal(result.metrics[0].detail, "00000901");
  assert.match(result.cautions.join(" "), /행별 갱신/);
});

const url =
  "https://photos.example.invalid/Resources/Framework/ImageResize.aspx?src=2026%E2%82%A912%E2%82%A909%E2%82%A9sample.jpg";
const issue = {
  no: "NCR-1",
  title: "시료 검사",
  reason: "표시<br /> 결과\r\n  대기  ",
  severity: "a",
  photo_full: url,
  secret: "private",
};
const issueCard = (items = [issue]) =>
  projectCard({ type: "issues", ref: 4, title: "Open Issue", items });
const parse = (tables, card) =>
  parsePreview(
    JSON.stringify({
      omitted: false,
      noData: false,
      tables,
      choices: [],
      cards: card ? [{ index: 0, card }] : [],
    }),
    "[[카드4]]\n확인",
  );
test("ERP photo references remain inert, required shapes round trip and the clipboard gets business text only", () => {
  const c = issueCard();
  assert.deepEqual(readCard(c), c);
  assert.deepEqual(
    [c.items[0].reason, c.items[0].photo, c.items[0].severity],
    ["표시\n결과\n대기", url + "&width=480", "A"],
  );
  assert.equal(c.items[0].secret, undefined);
  const v = parse([], c);
  assert.equal(v.blocks[0].type, "issues");
  assert.equal(v.blocks[1], "확인");
  assert.match(v.plain, /시료 검사/);
  assert.doesNotMatch(v.plain, /http|sample|private|<br/);
  assert.equal(
    readCard({ ...c, items: [{ ...c.items[0], callback: "x" }] }),
    undefined,
  );
  assert.equal(
    readCard({
      ...c,
      items: [{ ...c.items[0], photo_full: "file:///fake.jpg" }],
    }),
    undefined,
  );
  const emoji = issueCard([
    { no: 5, reason: "🙂".repeat(999), severity: "ß".repeat(12) },
  ]);
  assert.equal([...emoji.items[0].reason].length, 600);
  assert.deepEqual(readCard(emoji), emoji);
  assert.equal(emoji.items[0].title, "(제목 없음)");
  assert.equal(issueCard([null]), undefined);
  assert.equal(issueCard(Array(21).fill(issue)), undefined);
  assert.equal(issueCard([]).count, "0건");
});
test("Only exactly scoped raster URLs can be projected and a mismatched full photo is discarded", () => {
  for (const bad of [
    "data:image/png;base64,x",
    "file:///docs/private",
    url + "&width=4096",
    url + "&token=abc",
    url.replace("photos.", "x."),
    url.replace("https:", "http:"),
    url.replace("sample.jpg", "../other.jpg"),
    url.replace("jpg", "svg"),
    url.replace("sample", "%2Fsample"),
    url.replace("12%", "13%"),
    url + "#fragment",
    url.replace("photos.", "ep.@other."),
  ]) {
    const c = issueCard([
      { ...issue, photo: bad, photo_full: bad, photo_cap: "omit" },
    ]);
    assert.equal(c.items[0].photo, "", bad);
    assert.equal(c.items[0].photo_full, "");
    assert.equal(c.items[0].photo_cap, "");
  }
  assert.equal(
    issueCard([
      { ...issue, photo: url.replace("sample", "another") + "&width=480" },
    ]).items[0].photo_full,
    "",
  );
});
test("A legacy NCR table can render without images, with guarded detail folding and no fabricated KPIs", () => {
  const t = table({
    title: "2026-12-09 Open Issue 목록",
    headers: ["번호", "제목", "현상", "단계", "중요도", "사진"],
    rows: [["NCR-1", "시료 검사", "확인<br>대기", "조치", "B", "주소 없음"]],
  });
  const v = parse([t]);
  const item = v.blocks.find((b) => b.issueList).issueList.items[0];
  assert.deepEqual(
    [item.no, item.reason, item.severity, item.status, item.photo],
    ["NCR-1", "확인\n대기", "B", "조치", ""],
  );
  assert.equal(describeAnswer(v), undefined);
  assert.doesNotMatch(v.plain, /<br>/i);
  const together = parse([t], issueCard());
  assert.equal(together.blocks.filter((b) => b.type === "issues").length, 1);
  assert.ok(together.blocks.some((b) => b.issueDetail && !b.issueList));
  assert.equal(
    parse([t], issueCard([{ ...issue, no: "NCR-2" }])).blocks.some(
      (b) => b.issueDetail,
    ),
    false,
  );
  assert.equal(parse([{ ...t, issueList: {} }]), undefined);
  assert.equal(
    parse([{ ...t, title: "일반 조회" }]).blocks.some((b) => b.issueList),
    false,
  );
});
test("EIS alternate line is separated even with a second query or date-stamped rows", () => {
  const { workdayEvidence } = compiled("answer-insights");
  const q = "2026년 10월 28일 A42C의 EIS 불량 등록 건수";
  const a = {
    phase: "done",
    source: "server",
    question: q,
    activity: {
      items: [
        { origin: "report", name: "eis_grid" },
        { origin: "report", name: "run_sql" },
      ],
    },
    answer: "해당 코드가 없어 가장 근접한 라인 A42B 자료를 보았습니다.",
    preview: {
      choices: [],
      blocks: [
        table({
          title: "A42B",
          headers: ["일자", "수량"],
          rows: [["2026-10-28", "15"]],
        }),
      ],
    },
  };
  const e = workdayEvidence(a);
  assert.deepEqual(e.scopeMismatch, { requested: "A42C", other: "A42B" });
  assert.match(e.cautions[0], /미확인/);
  assert.match(e.questions[0], /10월 28일 A42C/);
  assert.doesNotMatch(e.questions[0], /A42B/);
  assert.deepEqual(e.metrics, []);
  assert.ok(workdayEvidence({ ...a, preview: undefined }).scopeMismatch);
  assert.ok(
    workdayEvidence({ ...a, answer: "라인 코드가 없습니다." }).scopeMismatch,
  );
  for (const delta of [
    { phase: "streaming" },
    { source: "local" },
    { activity: { items: [] } },
    { question: q + " A42B도 함께" },
    { question: q + " 비교" },
    { answer: "A42C 라인 합계이며 A42B는 제외했습니다." },
    { answer: "해당 코드가 없습니다.", preview: undefined },
    { answer: "근접한 라인 A42C", preview: undefined },
  ]) {
    assert.equal(
      workdayEvidence({ ...a, ...delta }),
      undefined,
      JSON.stringify(delta),
    );
  }
});

test("SPC includes explicit totals but no NG conclusion from a missing column", () => {
  const items = table({
    headers: ["항목명", "정상(N)", "미측정(X)"],
    rows: [
      ["외경", "2", "1"],
      ["내경", "7", "4"],
    ],
    total: ["합계", "9", "5"],
    count: 2,
    title: "A13B 자주검사 항목별 판정",
  });
  const shown = insight([items]);
  assert.match(shown.summary, /NG 건수는 표에 표시되지 않았습니다/);
  assert.deepEqual(shown.metrics, [
    { label: "정상", value: "9건" },
    { label: "미측정", value: "5건" },
  ]);
  assert.deepEqual(insight([{ ...items, total: [] }]).metrics, []);
  const result = review(
    answer(
      "오늘 SPC 자주검사 항목별 NG 건수는?",
      "NG 0건입니다.",
      ["run_sql"],
      [items],
    ),
  );
  assert.equal(result.qualifyProse, true);
  assert.match(result.cautions.join(" "), /무불량/);
  const withNG = {
    ...items,
    headers: [...items.headers, "NG"],
    rows: items.rows.map((row) => [...row, "0"]),
    total: [...items.total, "0"],
  };
  assert.deepEqual(insight([withNG]).metrics.at(-1), {
    label: "NG",
    value: "0건",
  });
});
test("a monthly absence and a second source are not proof of a zero on one workday", () => {
  const question = "2월 5일 A13B 공정 불량을 확인해줘.";
  const r = review(
    answer(question, "2월 월간 목록에 등록 내역이 없습니다. 0건입니다.", [
      "run_sql",
      "eis_grid",
    ]),
  );
  assert.equal(r.monthlyOnly, true);
  assert.equal(r.qualifyProse, true);
  const rows = table({
    headers: ["작업일", "불량 수량"],
    rows: [["2026-02-05", "2"]],
  });
  assert.equal(
    review(
      answer(
        question,
        "2월 월간 목록에 등록 내역이 없습니다.",
        ["run_sql", "eis_grid"],
        [rows],
      ),
    )?.monthlyOnly,
    undefined,
  );
});

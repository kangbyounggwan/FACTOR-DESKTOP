import { test } from "node:test";
import assert from "node:assert/strict";
import {
  businessCard,
  businessCheck,
  businessMessage,
  businessPreview,
  businessText,
  publicStep,
} from "../src/business-copy.mjs";

test("a stored follow-up still has its exact routing choices and machine keys", () => {
  const question = {
    message: "어느 항목을 조회할까요?",
    missing: ["cost_category"],
    suggestions: { cost_category: ["운반비", "포장비", "둘 다"] },
    ui_hints: { reason: "missing_cost_category", date_picker: true },
  };
  const msg = { role: "assistant", text: "", clarification: question };
  for (const value of [msg, JSON.parse(JSON.stringify(msg))]) {
    assert.deepEqual(businessMessage(value).clarification, question);
  }
  assert.equal([msg].map(businessMessage)[0].clarification, question);
  const unsafe = structuredClone(msg);
  unsafe.clarification.suggestions.cost_category[1] = "PRIVATE_TABLE";
  assert.deepEqual(businessMessage(unsafe).clarification, {
    message: question.message,
  });
});

test("a semantic choice keeps its routing ID only with safe visible text", () => {
  const question = {
    message: "어느 단위를 쓸까요?",
    ui_hints: {
      reason: "metric_meaning_ambiguous",
      render_mode: "option_cards",
      question: "비용을 조회해 줘",
      choice_id: "c09deb9c-058c-4ebb-b550-666ababdd5b8",
      option_cards: [{ name: "per_piece", label: "개당 비용" }],
    },
  };
  const msg = { role: "assistant", text: "", clarification: question };
  assert.equal(businessMessage(msg).clarification, question);
  for (const label of ["", "PRIVATE_TABLE", "SELECT * FROM PRIVATE_TABLE"]) {
    const unsafe = structuredClone(msg);
    unsafe.clarification.ui_hints.option_cards[0].label = label;
    assert.deepEqual(businessMessage(unsafe).clarification, {
      message: question.message,
    });
  }
});

test("explain the result and period without physical source names, including quoted SQL identifiers", () => {
  const rows = [
    "EIS (sample_defect_detail) 월간 3건",
    "LMS (demo_defect) 작업일 1건",
    "SPC (test_schema.inspection_result) 검사일 2026-02-05",
    "SPC (TB_SAMPLE_HEADER · TB_SAMPLE_DETAIL) 판정 12건",
  ];
  assert.equal(
    businessText(rows.join("\n")),
    [
      "EIS 월간 3건",
      "LMS 작업일 1건",
      "SPC 검사일 2026-02-05",
      "SPC 판정 12건",
    ].join("\n"),
  );
  const technical = [
    "테이블명: SecretRows",
    "조회 조건 · [dbo].[SecretRows].[place_id] = [x].[place_id]",
    "조회 조건 · \x60privateTable\x60.\x60place_id\x60 = x.place_id",
    "원천 명세 **private_schema**.**item_master**",
    "조회한 원본 테이블: privateRows",
    "조회한 SecretRows 테이블",
    "사전에 없는 연결로 찾은 결과입니다. 이 연결이 맞나요?",
    "lms (schema123.hiddenRows) 7건",
    "조인 조건: KEY1 = KEY2",
    "DB 컬럼명 SECRETID",
    "원천 · T\u200bB_SAMPLE_HEADER, test\\_schema, GET_TEST_LIST",
    "SQL문: BEGIN foo",
  ];
  for (const s of technical)
    assert.doesNotMatch(
      businessText(s),
      /SECRET|KEY\d|private|place_id|schema|연결이 맞|test|hidden|원본 테이블|조인|SQL|INSH|foo|DB\b|컬럼/iu,
      s,
    );
  assert.equal(publicStep("DB 테이블 원본 조회"), "관련 자료 확인");
  assert.equal(publicStep("검사 결과 확인"), "검사 결과 확인");
  assert.equal(
    businessText("검사 결과\nSELECT *\nFROM SecretRows;\n검사 9건"),
    "검사 결과\n검사 9건",
  );
  assert.equal(
    businessText(
      "검사 결과\n\x60\x60\x60sql\nselect *\nfrom SecretRows\n\x60\x60\x60\n검사 9건",
    ),
    "검사 결과\n검사 9건",
  );
  assert.equal(
    businessText("검사 결과\n\x60\x60\x60\nunclosed\nSecretRows"),
    "검사 결과",
  );
});

test("retain task timestamps, metric values, IDs, punctuation and ordinary Korean content", () => {
  for (const s of [
    "검사 시각 2026-02-05 11:36:34 · 소요량 0.034 mm",
    "P91A 라인의 LOT 8A, 품번 AB-201, 1,032개, 8.25%, 2.5초 간격.",
    "NG 0건 · 미측정(X) 7건 · 정상(N) 19건",
    "작업 시간 10분 · 검사 시간 1.5초",
    "**완료** [[카드 1]]\n\n| 등급 | 단위 |\n|---|---|\n| A | 0.002mm |",
    "검사 **결과**는 ２건입니다.",
    "오픈이슈 #4 · NCR-F01 · 작업일 2026.02.05",
  ])
    assert.equal(businessText(s), s);
  for (const label of [
    "응답 시간",
    "처리 시간",
    "경과 시간",
    "첫 응답",
    "조회 소요 시간",
    "소요 시간",
    "첫 바이트",
  ]) {
    assert.equal(businessText("완료 · " + label + " 12.5초"), "완료", label);
    assert.equal(businessText(label + ": 256 ms"), "", label);
  }
  assert.equal(
    businessText("응답 시간 1분 10초 · 검사일 12월 2일"),
    "검사일 12월 2일",
  );
  assert.equal(businessText("검사 8건 (응답 시간 3초)"), "검사 8건");
});

test("no streamed prefix contains unfinished column names, transport metadata or query text", () => {
  for (const reply of [
    "작업별 목표량 target_qty: 18개",
    "SPC (TB_SAMPLE_HEADER.SITE_CODE = TB_SAMPLE_DETAIL.SITE_CODE)",
    "관련한 원본 컬럼: USERSECRET",
    "결과\nSELECT col FROM SecretRows WHERE flag=1",
    "기록\n\x60\x60\x60SQL\nprivateCode \n\x60\x60\x60",
  ])
    for (let i = 1; i <= reply.length; i++) {
      assert.doesNotMatch(
        businessText(reply.slice(0, i), true),
        /target_|INSH|INSD|SITE_CODE|USERSECRET|SELECT|SecretRows|privateCode/iu,
      );
    }
  assert.equal(businessText("확인된 목표는 15", true), "확인된 목표는 15");
});

test("quoted, multi-part and list names do not escape into text during streaming", () => {
  for (const raw of [
    "조회한 테이블은 [PrivateRows]입니다.",
    "원천 테이블은 **PrivateRows** 입니다.",
    "결과 조회 테이블은 [dbo].[PrivateRows]입니다.",
    "조회 테이블 이름은 ‘PrivateRows’, OtherRows입니다.",
    "기준은 PrivateRows 테이블, OtherRows 테이블입니다.",
    "테이블 [PrivateRows] · 검사 15건",
    "LMS [PrivateRows] 등록 3건",
  ]) {
    assert.doesNotMatch(
      businessText(raw),
      /PrivateRows|OtherRows|dbo|테이블/iu,
    );
    for (let i = 1; i <= raw.length; i++)
      assert.doesNotMatch(
        businessText(raw.slice(0, i), true),
        /PrivateRows|OtherRows|dbo/iu,
        raw.slice(0, i),
      );
  }
});
test("hide clock-format, emphasized and English reply metrics but keep work timings", () => {
  for (const s of [
    "응답 시간 02:03",
    "응답 시간 00:02.50",
    "대기 11초",
    "응답 시간만 복사",
    "TTFT: 43ms",
    "response time: 1.3s",
    "첫 본문 8초",
  ])
    assert.equal(businessText(s), "", s);
  for (const s of [
    "확인 3건 · 응답 시간: 4.25s",
    "확인 3건 (응답 123ms)",
    "확인 3건 · **응답 시간** 12s",
    "확인 3건 · 첫 처리 신호 1.5초",
  ])
    assert.equal(businessText(s), "확인 3건", s);
  for (const s of [
    "검사 처리 시간 4초",
    "설비 응답 시간 4초",
    "조립 공정 대기 11초",
    "검사 시각 12:15",
  ])
    assert.equal(businessText(s), s);
});
test("safe business labels reach history, detail and raw display cards without mutating IDs or photos", () => {
  const item = {
    id: "test_record",
    photo: "/photo/hidden_image.png",
    title: "생산 목표",
    note: "dbo.privateRows",
    columns: [{ key: "target_qty", label: "target_qty" }],
  };
  const tech = {
    question: "검사 용어 뜻",
    detail: "secret_table",
    id: "term:test",
  };
  const join = { question: "이 연결이 맞나요?", detail: "", id: "join:1" };
  const term = {
    question: "불량은 어떤 의미인가요?",
    detail: "등록 기준",
    id: "term:불량",
  };
  const msg = {
    role: "assistant",
    state: "done",
    text: "EIS (sample_defect_detail) 1건",
    cards: [item, { kind: "choice", questions: [tech, join, term] }],
    steps: ["DB 테이블 정보", "검사 결과 확인"],
    rawCards: [item, { type: "choice", questions: [join] }],
    clarification: { choices: ["정상", "hidden_column"] },
    doc: { title: "LMS (demo_defect)", id: "doc_id" },
  };
  const before = structuredClone(msg);
  const view = businessMessage(msg);
  assert.deepEqual(before, msg);
  assert.equal(view.text, "EIS 1건");
  assert.deepEqual(view.steps, ["관련 자료 확인", "검사 결과 확인"]);
  assert.deepEqual(view.cards[1].questions, [term]);
  assert.equal(view.rawCards.length, 1);
  assert.equal(view.doc.title, "LMS");
  assert.equal(view.clarification, null);
  for (const card of [view.cards[0], view.rawCards[0]]) {
    assert.equal(card.id, item.id);
    assert.equal(card.photo, item.photo);
    assert.equal(card.columns[0].key, "target_qty");
    assert.equal(card.columns[0].label, "목표량");
    assert.doesNotMatch(card.note, /private|dbo/);
  }
  assert.equal(
    businessCheck({ kind: "join", ...join, subject: "검사" }),
    false,
  );
  assert.equal(businessCheck({ kind: "term", ...term, subject: "불량" }), true);
  const user = { role: "user", text: "원본 질문" };
  assert.equal(businessMessage(user), user);
  const simple = { title: "검사 기록", rows: [["가", "7"]] };
  assert.equal(businessCard(simple), simple);
});

const day = "2026-02-05";
const prefix = "A13B 자주검사 항목별 ";
const table = {
  title: prefix + "판정 현황 (" + day + ")",
  headers: ["항목명", "정상(N)", "미측정(X)"],
  rows: [
    ["외경", "6", "14"],
    ["길이", "8", "8"],
  ],
  count: 2,
  total: ["합계", "14", "22"],
  partial: false,
};
const chart = {
  type: "chart",
  kind: "bar",
  title: prefix + "미측정 건수 (" + day + ")",
  x_label: "item_name",
  y_label: "unmeasured_cnt",
  unit: "건",
  data: [
    { category: "길이", value: 3 },
    { category: "외경", value: 3 },
  ],
};
test("reconcile a conflicting SPC chart from a complete table by item name in both views", () => {
  const [, shown] = businessPreview([table, chart], true);
  assert.equal(shown.x_label, "검사 항목");
  assert.equal(shown.y_label, "미측정 건수");
  assert.deepEqual(
    shown.data.map((p) => p.value),
    [8, 14],
  );
  assert.match(shown.note, /표 기준.*2개 항목/);
  assert.deepEqual(
    chart.data.map((p) => p.value),
    [3, 3],
  );
  const cards = [
    {
      kind: "table",
      title: table.title,
      groupLabel: "항목명",
      rowCount: 2,
      columns: [{ key: "u", label: "미측정(X)" }],
      rows: table.rows.map(([group, , u]) => ({ group, raw: { u } })),
    },
    {
      kind: "chart",
      chartKind: "column",
      title: chart.title,
      xLabel: "item_name",
      yLabel: "unmeasured_cnt",
      categories: ["길이", "외경"],
      series: [{ values: [3, 3] }],
    },
  ];
  const view = businessMessage({ role: "assistant", cards });
  assert.deepEqual(view.cards[1].series[0].values, [8, 14]);
  assert.deepEqual(cards[1].series[0].values, [3, 3]);
});

test("ambiguous, grouped, shifted, incomplete or differently scoped results never replace chart numbers", () => {
  for (const [t, c, ready = true] of [
    [{ ...table, partial: true }, chart],
    [table, chart, false],
    [{ ...table, title: table.title.replace(day, "2026-02-06") }, chart],
    [{ ...table, title: table.title.replace("A13B", "A13C") }, chart],
    [{ ...table, title: table.title + " 야간" }, chart],
    [{ ...table, title: table.title + " 주간" }, chart],
    [{ ...table, title: table.title + " · 2026-02-05" }, chart],
    [{ ...table, rows: [table.rows[0], table.rows[0]] }, chart],
    [{ ...table, count: 99 }, chart],
    [{ ...table, rows: [table.rows[0], ["길이", "4", "—"]] }, chart],
    [{ ...table, rows: [table.rows[0], ["길이", "4", "0.34"]] }, chart],
    [table, { ...chart, grouped: true }],
    [table, { ...chart, unit: "%" }],
    [table, { ...chart, y_label: "NG 건수" }],
    [table, { ...chart, data: [chart.data[0]] }],
    [table, { ...chart, data: [chart.data[0], chart.data[0]] }],
  ]) {
    const [, projection] = businessPreview([t, c], ready);
    assert.deepEqual(projection.data, c.data);
    assert.equal(projection.note, undefined);
  }
  assert.deepEqual(
    businessPreview([table, table, chart], true)[2].data,
    chart.data,
  );
});

test("multi-name source annotations do not flash during incremental output or hide ordinary line codes", () => {
  for (const text of [
    "EIS (ExampleFirst, ExampleSecond) 공정 불량 3건",
    "SPC [ExampleFirst · ExampleSecond] 3건",
    "LMS (ExampleFirst and ExampleSecond) 3건",
    "ERP（ExampleFirst / ExampleSecond） 3건",
    "EIS (\x60ExampleFirst\x60 + **ExampleSecond**) 등록 3건",
  ]) {
    const final = businessText(text);
    assert.doesNotMatch(final, /Example|[*\x60]/iu);
    assert.match(final, /3건/);
    for (let i = 1; i <= text.length; i++) {
      assert.doesNotMatch(
        businessText(text.slice(0, i), true),
        /Example/iu,
        text.slice(0, i),
      );
    }
  }
  for (const s of [
    "LMS (A42B, A44B) 작업일 8일",
    "SPC (NG, OK)",
    "설비 시각 12:02:22",
    "날짜 2026-05-07",
    "ERP (월간 등록 수량)",
  ])
    assert.equal(businessText(s), s);
});
test("pasted timer summaries, inherited step labels and twice encoded replies are filtered", () => {
  const first = "목표 230개";
  for (const tail of [
    "응답 시간 (전송 준비부터 누적)",
    "요청 전송 12ms",
    "총 처리 시간: 3초",
    "서버 연결 32ms",
    "첫 바이트 48ms",
    "질문 분석 142ms",
    "첫 답변까지 4초",
    "답변 작성 시간 4초",
    "교체 전 첫 본문 2.5초",
    "응답 종료 6초",
    "ERP 포털 조회 · 11초",
    "응답 시간은 3초였습니다.",
    "응답 시간 1.3s / 첫 응답 0.8s",
  ]) {
    assert.equal(businessText(first + "\n" + tail), first, tail);
  }
  for (const sep of ["\\n", "\\r\\n", "\\n\\n"]) {
    assert.equal(businessText(first + sep + "응답 시간: 2초"), first);
    assert.equal(businessText(first + sep + "테이블명: PrivateRows"), first);
  }
  assert.equal(
    businessText("도장 설비 응답 시간 2초"),
    "도장 설비 응답 시간 2초",
  );
  assert.equal(
    businessText("컴퓨터 C:\\newlogs\\next"),
    "컴퓨터 C:\\newlogs\\next",
  );
});
test("metadata columns have safe names in display tables, nested workbook sheets, report cards, axes and Markdown", () => {
  const grid = {
    headers: ["테이블명", "조회 기간", "불량 건수"],
    rows: [
      ["PrivateOrders", "2026-02-05", "14"],
      ["SPC (ExampleHidden)", "2026-02-02", "0"],
    ],
  };
  const card = {
    kind: "table",
    groupLabel: "테이블 명",
    columns: [
      { key: "c", label: "컬럼명" },
      { key: "v", label: "수량" },
    ],
    rows: [
      {
        group: "PrivateOrders",
        c: "CreationKey",
        v: "14",
        raw: { c: null, v: 14 },
      },
    ],
    raw: {
      columns: ["조회 테이블", "검사 수량"],
      rows: [["ExampleHidden", 14]],
    },
  };
  const raw = {
    type: "table",
    group_label: "table_name",
    columns: card.columns,
    rows: [{ group: "PrivateOrders", cells: { c: "CreationKey", v: 14 } }],
  };
  const plot = {
    type: "chart",
    kind: "bar",
    x_label: "테이블명",
    data: [{ category: "PrivateOrders", value: 14 }],
  };
  const vm = {
    kind: "chart",
    chartKind: "column",
    xLabel: "테이블명",
    categories: ["PrivateOrders"],
    series: [{ values: [14] }],
  };
  const original = [grid, card, raw, plot, vm];
  const before = structuredClone(original);
  const out = businessCard(original);
  assert.deepEqual(original, before);
  assert.doesNotMatch(
    JSON.stringify(out),
    /PrivateOrders|ExampleHidden|CreationKey|컬럼명|테이블|table_name/u,
  );
  assert.deepEqual(out[0].rows, [
    ["관련 자료", "2026-02-05", "14"],
    ["SPC", "2026-02-02", "0"],
  ]);
  assert.equal(out[1].rows[0].raw.v, 14);
  assert.equal(out[2].rows[0].cells.v, 14);
  assert.equal(out[3].data[0].value, 14);
  assert.equal(out[4].series[0].values[0], 14);
  const markdown =
    "| 조회 테이블 | 수량 |\n| --- | --- |\n| PrivateOrders | 14 |\nExampleHidden | 0\n\n검사일 2026-05-02";
  assert.doesNotMatch(
    businessText(markdown),
    /PrivateOrders|ExampleHidden|테이블/u,
  );
  assert.match(businessText(markdown), /14[\s\S]+0[\s\S]+2026-05-02/u);
  for (let i = 1; i <= markdown.length; i++)
    assert.doesNotMatch(
      businessText(markdown.slice(0, i), true),
      /PrivateOrders|ExampleHidden/u,
      markdown.slice(0, i),
    );
  const fine = {
    ...grid,
    headers: ["제품 구분", "등록일", "수량"],
    rows: [["FrontDoor", "2026-02-05", "14"]],
  };
  assert.equal(businessCard(fine), fine);
});

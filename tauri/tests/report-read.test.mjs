import { test } from "node:test";
import assert from "node:assert/strict";
import { reportReadProblem as validate } from "../src/report-read.mjs";

test("unavailable ERP data and status-only answers are not evidence", () => {
  for (const text of [
    "LMS 자료가 이 서버에 연결돼 있지 않습니다.",
    "SPC 자료가 연결되어 있지 않습니다.",
    "조회할 원천(자료)이 설정되어 있지 않아 가져올 수 없습니다.",
    "현재 이 시스템에 연결된 원천이 없는 상태입니다.",
  ]) {
    assert.equal(
      validate("조회해 줘", text, [
        { type: "table", rows: [{ cells: { v: "미연결" } }] },
      ]),
      "blocked_source",
    );
  }
  const missing = "LMS 자료가 연결되어 있지 않습니다.";
  assert.equal(validate("위 오류 문구를 번역해", missing), undefined);
  assert.equal(
    validate("EIS와 LMS 비교", missing, [
      { type: "table", rows: [{ cells: { gdr: 0 } }] },
    ]),
    undefined,
  );
  assert.equal(
    validate("다른 원천 상태 비교", "부분 결과입니다. " + missing),
    undefined,
  );
});

test("different data scope even if a legacy gateway reports success", () => {
  const q = "영업 출하 단위 경비의 계획과 실적은?";
  assert.equal(
    validate(q, "생산 단위 경비(원/EA) 계획·실적입니다."),
    "different_measure",
  );
  assert.equal(
    validate(q, "", [{ type: "table", title: "생산 단위 경비" }]),
    "different_measure",
  );
  assert.equal(validate(q, "영업 경비, 출하 단위 기준"), undefined);
  assert.equal(
    validate(q + " 생산 경비와 비교", "생산 경비와 영업 경비"),
    undefined,
  );
  const day = "2031년 4월 21일 EIS 가동률 전체 건수";
  for (const text of [
    "2031년 4월 전체 52건",
    "4월(기준 연월 203104) 총 52건",
    "2031-04 기준 52건",
  ])
    assert.equal(validate(day, text), "different_period");
  for (const text of [
    "2031년 4월 21일 0건",
    "2031-04-21 3건",
    "20310421 가동률 2건",
  ])
    assert.equal(validate(day, text), undefined);
  assert.equal(
    validate(day, "4월", [{ type: "table", rows: [{ group: "2031-04-21" }] }]),
    undefined,
  );
  assert.equal(validate("이번 달 가동률 몇 건", "4월 기준 9건"), undefined);
  assert.equal(
    validate("오늘부터 월간 생산 현황을 정리해줘", "4월 기준 9건"),
    undefined,
  );
});

test("an unlabeled measurement cannot prove the requested business scope", () => {
  const q = "2026년 10월 영업 출하 단위 경비의 계획과 실적은 EA당 각각 얼마야?";
  const unlabeled =
    "2026년 10월 기준, 경비 종류별 계획·실적(원/EA)은 다음과 같습니다.";
  assert.equal(
    validate(q, unlabeled + "\n| 항목 | 계획 | 실적 |\n| 품목 | 100 | 90 |"),
    "unverified_scope",
  );
  assert.equal(validate(q, "계획 100원, 실적 90원"), "unverified_scope");
  assert.equal(
    validate(q, "", [
      {
        type: "comparison",
        title: "계획과 실적",
        items: [{ metrics: [{ value: "0" }] }],
      },
    ]),
    "unverified_scope",
  );
  assert.equal(validate(q, "조회할 항목을 골라 주세요."), undefined);
  assert.equal(
    validate(
      q,
      "2026년 10월 1일 ~ 2026년 10월 31일 · 단위 원/EA, 항목을 골라 주세요.",
    ),
    undefined,
  );
  assert.equal(validate(q, "조회된 자료가 없습니다."), undefined);
  assert.equal(
    validate(q, unlabeled, [
      { type: "table", title: "출하 단위 경비", rows: [{ cells: { a: 0 } }] },
    ]),
    undefined,
  );
  assert.equal(
    validate(q, "2026년 10월 영업 경비 – 기준 원/EA, 계획 100원, 실적 90원"),
    undefined,
  );
  assert.equal(
    validate("영업 경비의 의미를 예시로 설명해", "계획 100원, 실적 90원"),
    undefined,
  );
});

test("do not accept a partial source as a total or mistake a preview for truncation", () => {
  const q = "자료가 있는 행의 총건수만";
  for (const text of [
    '"complete": false',
    "일부만 반환되어",
    "앞부분만 조회했습니다",
  ])
    assert.equal(validate(q, "총 23건 " + text), "partial_total");
  assert.equal(
    validate(q, "23건", [{ type: "table", complete: false }]),
    "partial_total",
  );
  assert.equal(
    validate(q, "23건. 일부만 표시합니다.", [
      { type: "table", row_count: 23, rows: [{}] },
    ]),
    undefined,
  );
  assert.equal(validate(q, "자료가 있는 행은 0건입니다."), undefined);
  assert.equal(validate("예시 문구로 번역", "complete: false"), undefined);
});

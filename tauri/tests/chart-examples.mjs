// Synthetic cases shared by offline renderer and WebView2 checks.
// Percentage rings use the Vue renderer. Only the other eight call ECharts.
import assert from "node:assert/strict";
import { projectCard } from "../src/legacy-schema.mjs";
const base = {
  type: "chart",
  ref: 1,
  grouped: false,
  unit: "개",
  x_label: "시험 구분",
  y_label: "제품 수",
  title: "품목별 결과",
};
const many = Array.from({ length: 16 }, (_, i) => ({
  category: "가공 공정 " + (i + 1) + "호기",
  value: (((i + 4) * 7) % 57) + 10,
}));
const groups = Array.from(
  { length: 3 },
  (_, i) => "외경 검증 라인의 아주 긴 근무조 이름 " + (i + 1),
);
const line = groups.flatMap((group, i) =>
  Array.from({ length: 8 }, (_, k) => ({
    group,
    time: "12월 " + (k + 1) + "일",
    value: (((k * 7 + i * 11) % 31) + 2) * 10,
  })),
);
const cards = [
  {
    kind: "line",
    title: "근무조별 실적",
    grouped: true,
    x_label: "일자",
    data: line,
  },
  {
    kind: "area",
    title: "측정값 추이",
    unit: "mm",
    x_label: "차수",
    y_label: "오차",
    data: [
      { time: "1차", value: 0.000012 },
      { time: "2차", value: 0.000031 },
      { time: "3차", value: 0.000025 },
    ],
  },
  { kind: "bar", title: "공정별 생산량", data: many },
  {
    kind: "column",
    title: "여러 계열의 분기별 판매량",
    grouped: true,
    data: groups.flatMap((group, i) =>
      ["1분기", "2분기", "3분기", "4분기"].map((category, j) => ({
        group,
        category,
        value: i * 11 + 20 + j ** 2,
      })),
    ),
  },
  { kind: "pie", title: "품목별 구성", data: many.slice(0, 5) },
  {
    kind: "donut",
    title: "근무조별 생산 달성률",
    unit: "%",
    data: [
      { category: "가공 가조", value: 83.9 },
      { category: "가공 나조", value: null },
      { category: "가공 다조", value: 107.56 },
    ],
  },
  {
    kind: "scatter",
    title: "측정 범위",
    x_label: "직경",
    y_label: "오차",
    unit: "mm",
    data: Array.from({ length: 48 }, (_, k) => ({
      x: (k * 7) % 21,
      y: ((k * 3) % 13) - 3,
    })),
  },
  {
    kind: "histogram",
    title: "검사 수량 분포",
    unit: "건",
    x_label: "구간",
    y_label: "빈도",
    data: ["0~2", "2~4", "4~6", "6~8", "8~10"].map((label, i) => ({
      label,
      count: [1, 5, 9, 7, 4][i],
    })),
  },
  {
    kind: "boxplot",
    title: "공정별 분포",
    data: ["가공", "연마", "검사"].map((category, i) => ({
      category,
      min: i,
      q1: i + 1,
      median: i + 3,
      q3: i + 4,
      max: i + 9,
      n: 10,
    })),
  },
];

export const charts = cards.map((c) => projectCard({ ...base, ...c }));
export async function checkNativeCharts(page) {
  await page.evaluate(async () => {
    const engine = await import("/factor-charts.js");
    const sample = (headers, rows, options = {}, question = "") =>
      engine.comparisonViews(
        {
          headers,
          rows,
          count: rows.length,
          total: [],
          partial: false,
          ...options,
        },
        question,
      );
    const headings = ["구분", "건수"],
      rows = [
        ["A", "10"],
        ["B", "0"],
        ["C", "—"],
      ];
    const bars = sample(headings, rows);
    if (
      bars[0]?.kind !== "bars" ||
      JSON.stringify(bars[0].series[0].values) !== "[10,0,null]"
    )
      throw Error("zero and missing values differ");
    const pair = sample(
      ["라인", "실적", "목표"],
      [
        ["가", "5개", "7개"],
        ["나", "8개", "8개"],
      ],
    )[0];
    if (
      !pair?.planActual ||
      pair.series[0].label !== "목표" ||
      pair.series[1].label !== "실적"
    )
      throw Error("plan/actual order");
    for (const blocked of [
      sample(["대상", "품번"], rows),
      sample(["구분", "식별"], rows),
      sample(headings, rows, { partial: true }),
      sample(headings, rows, { total: ["합계", "10"] }),
      sample(headings, rows.concat([["합계", "10"]])),
      sample(headings, rows, {}, "그래프 없이 표로 보여줘"),
      sample(headings, [
        ["가", "9건"],
        ["나", "3개"],
      ]),
      sample(headings, [
        ["가", "1"],
        ["가", "2"],
      ]),
      sample(["구분", "__proto__"], rows, { comparison: true }),
    ])
      if (blocked.length) throw Error("unsafe comparison chart");
    const dates = [
      ["2026-03-01", "14"],
      ["2026-03-03", "6"],
      ["2026-03-04", "0"],
    ];
    const trend = sample(["기간", "생산량"], dates)[0];
    if (trend?.kind !== "trend") throw Error("missing trend");
    const host = document.createElement("div");
    host.style.cssText = "width:380px;height:230px";
    document.body.append(host);
    const current = engine.mountTrend(host, trend);
    try {
      const svg = host.querySelector("svg");
      if (!svg || !svg.querySelector("path")) throw Error("missing trend SVG");
      host.style.width = "290px";
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
      if (Number(svg.getAttribute("width")) !== 290)
        throw Error("trend did not resize");
    } finally {
      current.dispose();
      host.remove();
    }
    if (host.querySelector("svg")) throw Error("trend not disposed");
  });
  console.log(
    "PASS measurement comparisons, source units, zero, unavailable, table-only and trend lifecycle",
  );
  assert.ok(charts.every(Boolean));
  assert.equal(charts.filter((c) => c.kind !== "donut").length, 8);
  for (const card of charts.filter((c) => c.kind !== "donut")) {
    const rows = await page.evaluate(async (card) => {
      const mod = await import("/factor-charts.js");
      const host = document.createElement("div");
      host.style.cssText =
        "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:690px;height:408px;background:white;z-index:1000";
      document.body.appendChild(host);
      const chart = mod.mount(host, card);
      const paint = () =>
        new Promise((ok) =>
          requestAnimationFrame(() => requestAnimationFrame(() => ok())),
        );
      await paint();
      const svg = host.querySelector("svg");
      if (
        !svg ||
        Number(svg.getAttribute("width")) !== 690 ||
        !svg.querySelector("path")
      )
        throw Error("normal plot missing");
      if (card.kind === "line") {
        const labels = [...svg.querySelectorAll("text")].map(
          (t) => t.textContent,
        );
        const legends = labels.filter((v) => v.startsWith("외경"));
        if (
          new Set(legends).size !== 3 ||
          [1, 2, 3].some((n) => !legends.some((l) => l.endsWith(String(n))))
        )
          throw Error("indistinguishable shift legends");
      }
      if (
        card.kind === "area" &&
        !JSON.stringify(chart.values.rows).includes("0.000012")
      )
        throw Error("precision lost");
      host.style.width = "308px";
      await paint();
      if (
        Number(svg.getAttribute("width")) !== 308 ||
        !svg.querySelector("path")
      )
        throw Error("resize failed");
      if (card.kind === "line") {
        const ticks = [...svg.querySelectorAll("text")]
          .map((el) => el.textContent)
          .filter((v) => v.endsWith("일"));
        if (ticks.length < 2 || ticks.some((v) => !/^12월 [1-8]일$/.test(v)))
          throw Error("date label shortened on a small chart");
      }
      const rows = chart.values.rows.length;
      chart.dispose();
      if (host.querySelector("svg")) throw Error("not disposed");
      host.remove();
      return rows;
    }, card);
    assert.ok(rows > 0);
    console.log("PASS", card.kind, "native WebView2 SVG, resize and dispose");
  }
}

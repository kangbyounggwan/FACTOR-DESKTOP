// Only a single unambiguous SPC item breakdown may supply values for a
// conflicting chart. Never add up repeated item names or use a truncated
// result. The service's original response and report file are not modified.
const item = /^(?:검사|측정)?항목(?:명)?$/u;
const normalize = (s) => (typeof s === "string" ? s.replace(/\s+/gu, "") : "");
function metric(s) {
  const label = normalize(s).replace(/\(건\)$/u, "");
  if (/^미측정(?:\(X\))?(?:건수|수|건)?$/iu.test(label)) return "미측정";
  if (/^정상(?:\(N\))?(?:건수|수|건)?$/iu.test(label)) return "정상";
  if (/^(?:NG|불합격)(?:\(Y\))?(?:건수|수|건)?$/iu.test(label)) return "NG";
}
function scope(title) {
  if (typeof title !== "string") return;
  const days = [
    ...title.matchAll(
      /(?<!\d)(20\d{2})\s*(?:년\s*|[-./])(\d\d?)\s*(?:월\s*|[-./])(\d\d?)일?(?!\d)/gu,
    ),
  ];
  const lines = title.match(/\b[A-Z]{1,3}\d{1,4}[A-Z]\b/giu);
  if (
    days.length !== 1 ||
    lines?.length !== 1 ||
    !/자주\s*검사|SPC/iu.test(title)
  )
    return;
  const [, year, month, day] = days[0];
  const iso = year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0");
  const date = new Date(iso + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(iso))
    return;
  // Keep any qualifying terms, e.g. a shift, product, or process.
  const qualifier = title
    .replace(days[0][0], "")
    .replace(lines[0], "")
    .replace(
      /(?:SPC|라인|자주\s*검사|검사|항목명?|별|판정|현황|분포|미측정|정상|NG|불합격|건수|비교|결과|그래프|차트|막대|\s|[()·:,\-])/giu,
      "",
    );
  return [lines[0].toUpperCase(), iso, qualifier].join("|");
}
function count(value) {
  const text = String(value).trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)\s*건?$/u.test(text)) return;
  const n = Number(text.replace(/[,\s건]/gu, ""));
  return Number.isSafeInteger(n) ? n : undefined;
}
function values(table, label) {
  const rows = table.rows;
  if (
    table.partial ||
    table.comparison ||
    !rows?.length ||
    table.grouped ||
    table.subLabel
  )
    return;
  const web = table.kind === "table";
  const n = web ? table.rowCount : table.count;
  if (n !== rows.length) return;
  const names = web
    ? [table.groupLabel, ...table.columns.map((c) => c.label)]
    : table.headers;
  if (
    !item.test(normalize(names?.[0])) ||
    names.filter((x) => metric(x) === label).length !== 1
  )
    return;
  const i = names.findIndex((x) => metric(x) === label);
  if (i < 1) return;
  const column = web ? table.columns[i - 1] : null;
  const result = new Map();
  for (const r of rows) {
    const group = String(web ? r.group : r[0]).trim();
    const value = count(web ? r.raw?.[column.key] : r[i]);
    if (!group || group === "—" || result.has(group) || value === undefined)
      return;
    result.set(group, value);
  }
  return result;
}
export function inspectionCharts(list) {
  if (!Array.isArray(list)) return list;
  const tables = list.filter(
    (t) => t && (Array.isArray(t.headers) || t.kind === "table"),
  );
  if (!tables.length) return list;
  return list.map((chart) => {
    if (!chart || (chart.type !== "chart" && chart.kind !== "chart"))
      return chart;
    const web = chart.kind === "chart";
    const kind = web ? chart.chartKind : chart.kind;
    const measure = metric(web ? chart.yLabel : chart.y_label);
    if (
      !measure ||
      !["column", "bar"].includes(kind) ||
      !item.test(normalize(web ? chart.xLabel : chart.x_label)) ||
      (chart.unit && chart.unit !== "건") ||
      chart.grouped
    )
      return chart;
    const key = scope(chart.title);
    if (!key || !chart.title.includes(measure)) return chart;
    if (
      web &&
      (chart.series?.length !== 1 ||
        !Array.isArray(chart.categories) ||
        !Array.isArray(chart.series[0].values) ||
        chart.categories.length !== chart.series[0].values.length)
    )
      return chart;
    const points = web
      ? chart.categories.map((category, i) => ({
          category,
          value: chart.series[0].values[i],
        }))
      : chart.data;
    if (
      !points?.length ||
      points.some(
        (p) =>
          p.group ||
          typeof p.category !== "string" ||
          !Number.isSafeInteger(p.value) ||
          p.value < 0,
      )
    )
      return chart;
    if (new Set(points.map((p) => p.category.trim())).size !== points.length)
      return chart;
    const candidates = tables
      .filter((t) => scope(t.title) === key)
      .map((t) => values(t, measure))
      .filter(Boolean);
    if (candidates.length !== 1) return chart;
    const source = candidates[0];
    if (
      source.size !== points.length ||
      !points.every((p) => source.has(p.category.trim()))
    )
      return chart;
    let changed = 0;
    const data = points.map((p) => {
      const value = source.get(p.category.trim());
      if (value === p.value) return p;
      changed++;
      return { ...p, value };
    });
    if (!changed) return chart;
    const note =
      "표 기준 · 원래 차트와 " +
      changed +
      "개 항목의 건수가 달라 같은 검사일·라인의 표 값으로 그렸습니다.";
    return {
      ...chart,
      note: [note, chart.note].filter(Boolean).join(" "),
      ...(web
        ? { series: [{ ...chart.series[0], values: data.map((p) => p.value) }] }
        : { data }),
    };
  });
}

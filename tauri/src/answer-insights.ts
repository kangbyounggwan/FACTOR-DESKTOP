import { businessText } from "./business-copy.mjs";
import type { GraphPreview, ReportTable } from "./graph-preview";
import type { Turn } from "./harness-contract";
import type { LegacyChart } from "./legacy-cards";

export interface AnswerInsight {
  summary: string;
  metrics: { label: string; value: string; detail?: string }[];
  observations: string[];
  cautions: string[];
  evidence: { label: string; value: string }[];
  questions: string[];
  // A verified stream can still contain an incomplete answer. Do not change
  // the receipt, the trigger for automatic retries or the tool outcome.
  review?: "limited" | "unavailable" | "evidence";
  missingReport?: boolean;
  qualifyProse?: boolean;
  monthlyOnly?: boolean;
  scopeMismatch?: { requested: string; other: string };
}

export function reviewLabel(note?: AnswerInsight) {
  if (note?.scopeMismatch) return "라인 확인 필요";
  if (note?.review === "limited") return "한도 도달";
  if (note?.review === "unavailable") return "조회 실패";
  if (note?.missingReport) return "보고서 미확인";
  if (note?.review === "evidence") return "확인 필요";
}

// Derived locally from the verified preview only. Never use a user-supplied
// number, an ID column, or free-form model prose as a measured value.
const fmt = new Intl.NumberFormat("ko-KR", { maximumSignificantDigits: 15 });
const small = new Intl.NumberFormat("ko-KR", {
  notation: "scientific",
  maximumSignificantDigits: 6,
});
const valueText = (n: number) =>
  (n !== 0 && (Math.abs(n) < 0.0001 || Math.abs(n) > 1e15)
    ? small
    : fmt
  ).format(n);
const emptyValue = (v: string) =>
  !v.trim() || /^(?:—|-|null|없음|N\/?A)$/iu.test(v.trim());
// Business labels for verified data and older local previews.
const sourceLabels = new Map([
  ["item_no", "품번"],
  ["target_qty", "목표량"],
  ["actual_qty", "실적량"],
  ["defect_qty", "불량 수량"],
  ["synced_at", "마지막 동기화"],
  ["work_date", "작업일"],
  ["seq_no", "순번"],
  ["part_no", "품번"],
  ["item_code", "품번"],
  ["plan_qty", "계획량"],
  ["ng_count", "NG 건수"],
  ["inspection_item", "검사 항목"],
  ["item_name", "검사 항목"],
  ["unmeasured_cnt", "미측정 건수"],
  ["normal_cnt", "정상 건수"],
  ["ng_cnt", "NG 건수"],
  ["shift", "근무조"],
  ["qty", "수량"],
]);
export function reportHeadings(headers: string[]) {
  const labels = headers.map(
    (name) =>
      sourceLabels.get(name.toLowerCase()) ?? (businessText(name) || "항목"),
  );
  return labels.map((label, i) =>
    labels.indexOf(label) === labels.lastIndexOf(label)
      ? label
      : label + " " + labels.slice(0, i + 1).filter((v) => v === label).length,
  );
}
export function displayChart(chart: LegacyChart): LegacyChart {
  const [x_label, y_label] = reportHeadings([chart.x_label, chart.y_label]);
  return x_label === chart.x_label && y_label === chart.y_label
    ? chart
    : { ...chart, x_label, y_label };
}
const clean = (s: string) =>
  s.replace(/\s+/gu, "").replace(/\((?:개|대|건|EA|pcs|원|%)\)$/iu, "");
const stamp =
  /^(?:(?:마지막|최종|최근)?(?:동기화|업데이트|갱신|수집)(?:시각|시간|일시|일자|일)?|(?:last_)?sync(?:ed)?_(?:at|time|date))$/iu;
const idLike =
  /(?:코드|품번|번호|사번|일시|일자|시각|작업일|날짜|동기화|년도|순번|모델|^id$)/iu;
const measure =
  /수량|금액|비용|목표|실적|계획|건수|생산량|검사수|검사량|불량|합계|개수|정지시간|비가동|가동시간|점수|횟수|비율|달성률|가동률|실패율|^NG(?:건|수)?$|투입|출하|대수|매출|발생수|검사건/iu;
const units = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,4})?$/;
type Reading = { n: number; unit: string };
function read(cell: string, header: string): Reading | undefined {
  const m =
    /^(-?[\d,.]+)\s*(개|대|건|ea|pcs|원|천원|만원|백만원|%|분|시간|초|kg|톤)?$/iu.exec(
      cell.trim(),
    );
  if (!m || !units.test(m[1].replace(/^-/u, ""))) return;
  const stated = header.match(
    /\((개|대|건|ea|pcs|원|천원|만원|백만원|%|분|시간|초|kg|톤)\)$/iu,
  )?.[1];
  if (m[2] && stated && m[2] !== stated) return;
  const n = Number(m[1].replaceAll(",", ""));
  if (!Number.isFinite(n) || Math.abs(n) > 1e11) return;
  return { n, unit: m[2] || stated || "" };
}
const numberText = (n: number, unit: string) => valueText(n) + unit;
const blank = (): AnswerInsight => ({
  summary: "",
  metrics: [],
  observations: [],
  cautions: [],
  evidence: [],
  questions: [],
});

// A rank across a workday, the encompassing month and the entire history
// double counts observations. Ignore timestamps such as last_sync when
// detecting scope. A series of individual days is still a valid trend.
function granularity(label: string) {
  const s = label.replace(/\s+/gu, "");
  if (
    /누적|누계|전체기간|전기간|모든기간|전체이력|등록이력전체|all[-_]?time/iu.test(
      s,
    )
  )
    return "all";
  if (/월전체|월간|월집계|월합계|월기준|월별/iu.test(s)) return "month";
  if (
    /작업일|일별|일간|당일|해당일|하루|오늘|어제|\d{1,2}월\d{1,2}일|20\d\d[./-]\d{1,2}[./-]\d{1,2}(?!\d)|\b20\d{6}\b/iu.test(
      s,
    )
  )
    return "day";
  if (/\d{1,2}월|20\d\d[./-](?:0?[1-9]|1[0-2])(?![\d./-])/u.test(s))
    return "month";
  if (/연간|연도별|연별|년전체/u.test(s)) return "year";
  if (/주간집계|주별|이번주|지난주/u.test(s)) return "week";
}
export function mixedPeriods(t: ReportTable) {
  if (t.rows.length < 2) return false;
  const period = t.headers.findIndex((h) =>
    /^(?:(?:조회|집계|기준|등록|적용|대상|자료|확인)?(?:기간|시점|일자|범위)|작업일자?|period|scope|date)$/iu.test(
      clean(h),
    ),
  );
  const levels = new Set<string>();
  let unknown = false;
  for (const r of t.rows) {
    const scope = period >= 0 ? (r[period]?.trim() ?? "") : "";
    const level =
      granularity(scope) ||
      (scope === "전체" ? "all" : granularity(r[0] || ""));
    if (level) levels.add(level);
    else if (period >= 0 && /미확인|불명|미상|불가|^[-—]?$/.test(scope))
      unknown = true;
  }
  return levels.size > 1 || (levels.size > 0 && unknown);
}

function describeTarget(result: AnswerInsight, t: ReportTable) {
  const keys = t.headers.map(clean);
  const target = keys.findIndex((k) =>
    /^(?:생산)?(?:목표|계획)(?:량|수량)?$/u.test(k),
  );
  const actual = keys.findIndex((k) =>
    /^(?:생산)?(?:실적|실제생산|실생산|생산)(?:량|수량)?$/u.test(k),
  );
  if (
    target < 1 ||
    actual < 1 ||
    t.partial ||
    t.count !== t.rows.length ||
    !t.rows.length ||
    keys.filter((k) => /^(?:생산)?(?:목표|계획)(?:량|수량)?$/u.test(k))
      .length !== 1 ||
    keys.filter((k) =>
      /^(?:생산)?(?:실적|실제생산|실생산|생산)(?:량|수량)?$/u.test(k),
    ).length !== 1
  )
    return false;
  // Multi-row totals must come from the source, not a sum of possibly overlapping groups.
  const row = t.rows.length === 1 ? t.rows[0] : t.total;
  if (!row.length) return false;
  const a = read(row[target], t.headers[target]),
    b = read(row[actual], t.headers[actual]);
  if (!a || !b || a.unit !== b.unit || a.unit === "%" || a.n < 0 || b.n < 0)
    return false;
  const scope =
    t.rows.length === 1
      ? emptyValue(row[0])
        ? "조회된 한 행"
        : t.headers[0] + " " + row[0]
      : "조회된 " + fmt.format(t.count) + "행 합계";
  const diff = Number((b.n - a.n).toFixed(4));
  const rate = a.n > 0 ? (b.n / a.n) * 100 : null;
  const qty = (n: number) => numberText(n, a.unit);
  const rateText =
    rate === null
      ? "계산 제외"
      : rate > 0 && rate < 0.1
        ? "0.1% 미만"
        : rate < 100 && rate >= 99.95
          ? "100% 미만"
          : rate > 100 && rate <= 100.05
            ? "100% 초과"
            : fmt.format(Math.round(rate * 10) / 10) + "%";
  result.summary =
    scope +
    " 기준으로 " +
    (diff === 0
      ? "목표와 실적이 일치합니다."
      : "실적이 목표보다 " +
        qty(Math.abs(diff)) +
        (diff < 0 ? " 적습니다." : " 많습니다."));
  result.metrics = [
    { label: t.headers[target], value: qty(a.n) },
    { label: t.headers[actual], value: qty(b.n) },
    {
      label: "달성률",
      value: rateText,
      detail: rate === null ? "목표가 0입니다." : "실적 ÷ 목표 × 100",
    },
  ];
  if (rate === null)
    result.cautions.push("목표가 0이라 달성률을 계산하지 않았습니다.");
  if (t.rows.length === 1)
    result.observations.push(
      "조회된 항목은 한 건입니다. 다른 " +
        t.headers[0] +
        "의 수량이나 전체 추세는 이 결과만으로 알 수 없습니다.",
    );
  else
    result.observations.push(
      "달성률은 표의 합계 행에서 계산했습니다. 행별 달성률을 평균하지 않았습니다.",
    );
  const production = /품번|생산|라인|근무조|작업일|공정|LMS/iu.test(
    [t.title, ...keys].join(" "),
  );
  if (production && diff === 0 && a.n > 0)
    result.cautions.push(
      "목표와 실적이 같아도 최초 계획이 그대로 유지됐는지는 변경 이력을 확인해야 합니다.",
    );
  if (production)
    result.questions.push(
      "같은 조건에서 목표량과 실적을 근무조별로 비교해줘. 자료가 없는 근무조도 구분해줘.",
      "같은 조건에서 최초 계획과 최종 계획이 달라졌는지 확인해줘.",
    );
  else
    result.questions.push(
      "직전 기간과 이번 기간의 목표, 실적, 달성률을 비교해줘.",
    );
  return true;
}

// A group can span several lines or inspection items. Qualify repeated
// groups using a displayed dimension, never a staff identifier or measure.
function rowLabels(t: ReportTable) {
  const groups = t.rows.map((row) =>
    emptyValue(row[0]) ? "구분 미표시" : row[0],
  );
  if (new Set(groups).size === groups.length) return groups;
  const qualify = (labels: string[]) => {
    const seen = new Set<string>();
    const duplicate = new Set<string>();
    for (const label of labels) {
      if (seen.has(label)) duplicate.add(label);
      seen.add(label);
    }
    return labels.map((label, index) =>
      duplicate.has(label) ? label + " · " + (index + 1) + "행" : label,
    );
  };
  let best = groups;
  let distinct = new Set(groups).size;
  for (let i = 1; i < t.headers.length; i++) {
    const key = clean(t.headers[i]);
    if (
      idLike.test(key) ||
      !/(라인|공정|품목|공장|구분|항목|설비|분류|근무조|교대|제품|작업장)(명|이름|유형|구분)?$/u.test(
        key,
      )
    )
      continue;
    const labels = t.rows.map((row, n) =>
      row[i] && !emptyValue(row[i]) && row[i] !== groups[n]
        ? groups[n] + " · " + row[i]
        : groups[n],
    );
    const count = new Set(labels).size;
    if (count > distinct) {
      best = labels;
      distinct = count;
    }
    if (distinct === groups.length) return best;
  }
  return qualify(best);
}

function describeMeasure(result: AnswerInsight, t: ReportTable) {
  const candidates = t.headers
    .map((name, i) => ({ name, i, key: clean(name) }))
    .filter(({ i, key }) => i > 0 && !idLike.test(key) && measure.test(key))
    .sort(
      (a, b) =>
        Number(/불량|^NG|실적/i.test(b.key)) -
        Number(/불량|^NG|실적/i.test(a.key)),
    );
  const labels = rowLabels(t);
  for (const { name, i } of candidates) {
    const data = t.rows.map((r, row) => ({
      group: labels[row],
      v: read(r[i], name),
    }));
    const complete = data.filter((r): r is { group: string; v: Reading } =>
      Boolean(r.v),
    );
    if (
      !complete.length ||
      complete.some((r) => r.v.unit !== complete[0].v.unit)
    )
      continue;
    const u = complete[0].v.unit,
      qty = (n: number) => numberText(n, u);
    const high = complete.reduce((a, b) => (a.v.n >= b.v.n ? a : b));
    const low = complete.reduce((a, b) => (a.v.n <= b.v.n ? a : b));
    const missing = data.length - complete.length;
    const extent =
      t.partial || t.count > t.rows.length || missing
        ? "값을 확인한 " + complete.length + "행"
        : "조회된 " + t.count + "행";
    const title = name + " 기준";
    if (missing)
      result.cautions.push(
        name +
          "에서 숫자로 확인할 수 없는 " +
          missing +
          "행을 비교에서 제외했습니다. 빈칸은 0으로 세지 않았습니다.",
      );
    const ties = complete.filter((r) => r.v.n === high.v.n).length;
    const lowTies = complete.filter((r) => r.v.n === low.v.n).length;
    if (complete.length === 1) {
      result.summary =
        title + "으로 " + high.group + "의 값은 " + qty(high.v.n) + "입니다.";
      result.metrics = [
        { label: name, value: qty(high.v.n), detail: high.group },
      ];
      result.observations.push(
        "비교할 수 있는 항목이 하나라 순위와 추세를 판단하기 어렵습니다.",
      );
    } else if (high.v.n === low.v.n) {
      result.summary =
        extent + "에서 " + name + " 값은 모두 " + qty(high.v.n) + "입니다.";
      result.metrics = [
        { label: name, value: qty(high.v.n) },
        { label: "비교한 행", value: fmt.format(complete.length) },
      ];
    } else {
      result.summary =
        extent + " 중 " + name + " 최댓값은 " + qty(high.v.n) + "입니다.";
      const diff = Number((high.v.n - low.v.n).toFixed(4));
      result.metrics = [
        {
          label: "최대",
          value: qty(high.v.n),
          detail: high.group + (ties > 1 ? " 외 " + (ties - 1) + "개" : ""),
        },
        {
          label: "최소",
          value: qty(low.v.n),
          detail:
            low.group + (lowTies > 1 ? " 외 " + (lowTies - 1) + "개" : ""),
        },
        { label: "차이", value: numberText(diff, u === "%" ? "%p" : u) },
      ];
      result.observations.push(
        high.group +
          " 항목과 " +
          low.group +
          " 항목의 " +
          name +
          " 차이는 " +
          numberText(diff, u === "%" ? "%p" : u) +
          "입니다.",
      );
    }
    if (
      /불량|부적합|NG|불합격/iu.test(name + " " + t.title) &&
      /건|불량수|NG/i.test(name) &&
      u !== "%" &&
      !/불량률|NG률|비율|금액/i.test(name)
    ) {
      result.cautions.push(
        "건수만으로 불량률을 비교할 수 없습니다. 같은 기간의 검사 수량을 함께 확인하세요.",
      );
      result.questions.push(
        "같은 기준으로 검사 수량과 NG 건수, 불량률을 함께 보여줘.",
      );
    }
    result.questions.push(
      "같은 항목을 직전 기간과 비교해 변화가 가장 큰 항목을 알려줘.",
    );
    return;
  }
}
const unmeasured = /^미측정(?:\((?:X|NULL)\))?(?:건수|수량|수)?$/iu;
const inspectionItem = /^(?:검사|측정)?항목(?:명)?$/u;
const inspectionNG = /^(?:NG|불합격)(?:\(Y\))?(?:건수|수량|수)?$/iu;

function describeInspections(result: AnswerInsight, t: ReportTable) {
  const keys = t.headers.map(clean);
  if (t.partial || t.count !== t.rows.length || !inspectionItem.test(keys[0]))
    return false;
  const normal = keys.findIndex((h) =>
    /^정상(?:\(N\))?(?:건수|수량|수)?$/iu.test(h),
  );
  const skipped = keys.findIndex((h) => unmeasured.test(h));
  if (normal < 1 || skipped < 1 || new Set(keys).size !== keys.length)
    return false;
  const ng = keys.findIndex((h) => inspectionNG.test(h));
  const count = new Set(
    t.rows.map((r) => r[0].trim()).filter((v) => !emptyValue(v)),
  ).size;
  if (count !== t.rows.length) return false;
  const label = fmt.format(count) + "개 검사 항목";
  result.summary =
    ng < 0
      ? label +
        "에서 정상과 미측정 건수를 확인했습니다. NG 건수는 표에 표시되지 않았습니다."
      : label + "의 판정 결과입니다.";
  // Totals must be supplied explicitly. Do not derive an NG count by
  // subtraction, or treat a missing NG column as a measured zero.
  for (const [name, index] of [
    ["정상", normal],
    ["미측정", skipped],
    ["NG", ng],
  ] as const) {
    if (index < 1 || !t.total[index]) continue;
    const value = read(t.total[index], t.headers[index]);
    if (
      value &&
      (!value.unit || value.unit === "건") &&
      value.n >= 0 &&
      Number.isSafeInteger(value.n)
    )
      result.metrics.push({ label: name, value: fmt.format(value.n) + "건" });
  }
  if (ng < 0)
    result.questions.push(
      "같은 검사일과 라인의 NG 판정 내역만 확인해 줘. 기록이 없으면 미확인과 0건을 구분해 줘.",
    );
  return true;
}
function describeTable(
  result: AnswerInsight,
  t: ReportTable,
  narrated: boolean,
) {
  result.evidence.push(
    { label: "조회 기준", value: t.title },
    {
      label: "표시 범위",
      value: fmt.format(t.count) + "행 중 " + fmt.format(t.rows.length) + "행",
    },
  );
  if (t.partial || t.count > t.rows.length)
    result.cautions.push(
      "일부 행이나 열만 표시했습니다. 화면에 나온 값으로 전체 합계나 달성률을 추정하지 않았습니다.",
    );
  const col = t.headers.findIndex((h) => stamp.test(clean(h)));
  if (col !== -1) {
    const values = [
      ...new Set(t.rows.map((r) => r[col]).filter((v) => !emptyValue(v))),
    ];
    if (values.length) {
      result.evidence.push({
        label: "원천 표의 " + t.headers[col],
        value:
          values.length === 1
            ? values[0]
            : "행마다 다름 · " + values.length + "개 시각",
      });
      result.cautions.push(
        "‘" +
          t.headers[col] +
          "’는 원천 표에 기록된 행별 갱신 시각입니다. 실제 작업일이나 질문 시각과 다를 수 있으며 서버 전체의 최신 상태를 보장하지 않습니다.",
      );
    }
  }
  if (!t.rows.length) {
    result.summary = t.count
      ? "표에 표시할 수 있는 행이 없습니다."
      : "이 조건으로 조회된 행이 없습니다.";
    result.cautions.push(
      "조회 결과가 비어 있어 실제 수량이 0인지 판단할 수 없습니다.",
    );
    result.questions.push(
      "동일한 조건에서 자료가 있는 가장 최근 작업일을 확인해줘.",
    );
    return;
  }
  if (mixedPeriods(t)) {
    result.summary = "조회 기간이 달라 수량을 서로 비교하지 않았습니다.";
    result.observations.push(
      "원천과 조회 기간이 같은 행끼리 확인하세요. 누적 수량에는 개별 기간이 포함될 수 있습니다.",
    );
    return;
  }
  // A comparison already explained by the server needs no second, inferred
  // headline. Keep the evidence and any data-quality cautions above.
  if (t.comparison && narrated) return;
  if (describeInspections(result, t)) return;
  // Some SPC summaries start with a quantity ("총건수 | NG건수"), not a
  // dimension. A numeric part number, however, is still a valid dimension.
  const first = clean(t.headers[0]);
  const startsWithCount =
    !idLike.test(first) &&
    measure.test(first) &&
    t.rows.some((r) => read(r[0], t.headers[0]));
  if (!startsWithCount && !describeTarget(result, t))
    describeMeasure(result, t);
  if (!result.summary) {
    result.summary = "표에 " + fmt.format(t.rows.length) + "행을 표시했습니다.";
    result.observations.push(
      "표의 첫 열은 ‘" +
        t.headers[0] +
        "’입니다. " +
        t.headers.slice(1, 4).join(" · ") +
        " 항목을 함께 확인할 수 있습니다.",
    );
    result.questions.push(
      "같은 조건으로 누락된 항목과 중복된 항목이 있는지 확인해줘.",
    );
  }
}

const types: Record<LegacyChart["kind"], string> = {
  line: "선",
  area: "영역",
  column: "세로 막대",
  bar: "가로 막대",
  pie: "원형",
  donut: "도넛",
  scatter: "산점도",
  histogram: "히스토그램",
  boxplot: "상자 수염",
};
function describeChart(result: AnswerInsight, chart: LegacyChart) {
  const data = chart.data;
  const dim = chart.y_label || chart.title || "측정값";
  const series = new Set(data.map((p) => p.group ?? ""));
  const qty = (n: number) => numberText(n, chart.unit);
  result.evidence.push({
    label: "그래프",
    value:
      types[chart.kind] +
      " · " +
      fmt.format(data.length) +
      "개 값" +
      (series.size > 1 ? " · " + series.size + "개 계열" : ""),
  });
  if (result.summary) return;
  if (chart.kind === "scatter") {
    const xs = data.map((p) => Number(p.x)),
      ys = data.map((p) => Number(p.y));
    result.summary = fmt.format(data.length) + "개 관측값의 분포입니다.";
    result.observations.push(
      (chart.x_label || "가로축") +
        " 범위는 " +
        fmt.format(Math.min(...xs)) +
        "~" +
        fmt.format(Math.max(...xs)) +
        ", " +
        (chart.y_label || "세로축") +
        " 범위는 " +
        qty(Math.min(...ys)) +
        "~" +
        qty(Math.max(...ys)) +
        "입니다.",
    );
    result.cautions.push(
      "두 값이 함께 변하는 것만으로 원인을 판단할 수 없습니다.",
    );
  } else if (chart.kind === "boxplot") {
    result.summary =
      fmt.format(data.length) + "개 구간의 중앙값과 분포를 비교합니다.";
    result.observations.push(
      "상자는 가운데 50%의 범위이고, 상자 안의 선은 중앙값입니다.",
    );
    if (data.length === 1)
      result.metrics = [
        { label: "1사분위", value: qty(Number(data[0].q1)) },
        { label: "중앙값", value: qty(Number(data[0].median)) },
        { label: "3사분위", value: qty(Number(data[0].q3)) },
      ];
  } else if (chart.kind === "histogram") {
    const max = Math.max(...data.map((p) => Number(p.count)));
    const peaks = data.filter((p) => p.count === max);
    result.summary =
      max > 0
        ? "가장 빈도가 높은 구간은 " +
          peaks[0].label +
          (peaks.length > 1 ? " 외 " + (peaks.length - 1) + "개" : "") +
          "입니다."
        : "표시된 구간의 빈도가 모두 0입니다.";
    result.metrics = [
      { label: "구간 수", value: fmt.format(data.length) },
      { label: "최대 빈도", value: fmt.format(max) },
    ];
  } else {
    const valid = data.filter((p) => typeof p.value === "number");
    if (valid.length !== data.length)
      result.cautions.push("값이 없는 항목은 비교에서 제외했습니다.");
    if (!valid.length) {
      result.summary = "비교할 수 있는 수치가 없습니다.";
      return;
    }
    const max = valid.reduce((a, b) =>
      Number(a.value) >= Number(b.value) ? a : b,
    );
    const min = valid.reduce((a, b) =>
      Number(a.value) <= Number(b.value) ? a : b,
    );
    const label = (p: typeof max) =>
      [p.group, p.category ?? p.time]
        .filter((v) => v !== undefined && v !== "")
        .join(" · ");
    const val = (p: typeof max) =>
      numberText(Number(p.value), chart.kind === "donut" ? "%" : chart.unit);
    if (valid.length === 1) {
      result.summary = label(max) + " 값은 " + val(max) + "입니다.";
      result.observations.push(
        "단일 값으로는 기간별 추세를 판단할 수 없습니다.",
      );
    } else if (max.value === min.value)
      result.summary = "표시된 값은 모두 " + val(max) + "로 같습니다.";
    else {
      result.summary =
        "그래프에서 가장 큰 값은 " + label(max) + "의 " + val(max) + "입니다.";
      result.metrics = [
        { label: "최대", value: val(max), detail: label(max) },
        { label: "최소", value: val(min), detail: label(min) },
      ];
      if (
        series.size === 1 &&
        (chart.kind === "line" || chart.kind === "area") &&
        valid.length === data.length
      ) {
        const first = valid[0],
          last = valid[valid.length - 1];
        result.observations.push(
          "표시 순서상 첫 값은 " +
            label(first) +
            " " +
            val(first) +
            ", 마지막 값은 " +
            label(last) +
            " " +
            val(last) +
            "입니다.",
        );
      }
    }
    if (dim) result.evidence.push({ label: "비교 지표", value: dim });
  }
  result.questions.push(
    "같은 조건에서 구간별 차이를 표로 보여줘. 확인된 내용과 원인 가설을 구분해줘.",
  );
}
export function describeAnswer(value: GraphPreview): AnswerInsight | undefined {
  const tables = value.blocks.filter(
    (v): v is ReportTable =>
      typeof v !== "string" && !("type" in v) && !v.issueList && !v.issueDetail,
  );
  const charts = value.blocks.filter(
    (v): v is LegacyChart =>
      typeof v !== "string" && "type" in v && v.type === "chart",
  );
  if (!tables.length && !charts.length) return;
  const result = blank();
  if (value.noData) {
    result.summary = "새로 조회된 자료가 없습니다.";
    result.cautions.push(
      "표시된 이전 결과를 이번 기간의 실적으로 해석하지 마세요.",
    );
    return result;
  }
  if (
    !tables.length &&
    charts.length &&
    new Set(
      charts[0].data
        .map((p) => granularity(String(p.category ?? p.time ?? "")))
        .filter(Boolean),
    ).size > 1
  ) {
    result.summary =
      "집계 기간이 섞여 있어 그래프의 최대·최소를 비교하지 않았습니다.";
  }
  if (tables.length)
    describeTable(
      result,
      {
        ...tables[0],
        headers: reportHeadings(tables[0].headers),
      },
      typeof value.blocks[0] === "string" && !!value.blocks[0].trim(),
    );
  if (charts.length) describeChart(result, displayChart(charts[0]));
  if (tables.length > 1 || charts.length > 1)
    result.evidence.push({
      label: "요약 범위",
      value:
        "첫 번째 " +
        (tables.length ? "표" : "그래프") +
        " 기준 · 전체 표 " +
        tables.length +
        "개, 그래프 " +
        charts.length +
        "개",
    });
  if (value.omitted)
    result.cautions.push(
      "원본 결과 중 일부가 제외됐습니다. 전체 수치를 확인한 뒤 판단하세요.",
    );
  if (value.choices.length || value.checks?.length) result.questions = [];
  return result;
}

// A graph may offer a neighbouring production line when the requested one
// is missing. Preserve the original response, but never promote that offer
// to a verified KPI, copy or draft for the requested line.
function substitutedLine(turn: Pick<Turn, "answer" | "question" | "preview">) {
  const code = /\b[A-Z]{1,4}\d{1,5}[A-Z]{0,3}\b/gi;
  const codes = (s: string) => [
    ...new Set((s.match(code) ?? []).map((id) => id.toUpperCase())),
  ];
  const ids = codes(turn.question);
  if (
    ids.length !== 1 ||
    !/라인|EIS|ERP/iu.test(turn.question) ||
    /비교|다른\s*라인.*(?:포함|같이|함께)|대체해|대신\s*(?:보여|알려)/u.test(
      turn.question,
    )
  )
    return;
  const requested = ids[0];
  const raw = turn.answer.slice(0, 65536);
  const list = turn.preview?.blocks ?? [];
  const names = list.flatMap((b) => {
    if (typeof b === "string" || ("type" in b && b.type !== "chart")) return [];
    if ("type" in b) return [b.title];
    const index = b.headers.findIndex((h) =>
      /^(?:라인(?:명|코드)?|line(?:_?(?:name|code))?)$/iu.test(h.trim()),
    );
    return [b.title, ...(index >= 0 ? b.rows.map((r) => r[index]) : [])];
  });
  const substitute =
    /(?:가장\s*)?(?:근접|유사|인접|가까운|대체|비슷한|동일\s*계열)(?:한|하는|되는|한\s*생산)?\s*(?:생산\s*)?(?:라인|코드)|(?:라인|코드).{0,12}(?:대신|대체)/u;
  const absent =
    /(?:라인|코드|해당|조회).{0,45}(?:미등록|등록되[어지]?\s*있지|존재하지|찾을\s*수\s*없|없어|없습니다|없으|없고|없다|없음|확인되지|미확인)/u;
  const suggested = substitute.test(raw);
  if (!suggested && !absent.test(raw)) return;
  const family = requested.match(/^[A-Z]+/)?.[0];
  const other = codes(names.join("\n") + (suggested ? "\n" + raw : "")).find(
    (id) => id !== requested && id.match(/^[A-Z]+/)?.[0] === family,
  );
  if (!other) return;
  const result = blank();
  result.scopeMismatch = { requested, other };
  result.cautions.push(
    requested +
      " 조회에 다른 라인(" +
      other +
      ")의 자료가 포함됐습니다. " +
      requested +
      "의 불량 수량은 미확인입니다. 다른 라인의 수치는 요약과 보고서 초안에서 제외했습니다.",
  );
  const date = turn.question.match(
    /\d{4}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일|\d{4}[-./]\d{1,2}[-./]\d{1,2}(?!\d)|\b20\d{6}\b|\d{1,2}월\s*\d{1,2}일|오늘|어제|그제/u,
  )?.[0];
  result.questions.push(
    (date || "직전 질문과 같은 기간의") +
      " " +
      requested +
      " 라인만 다시 확인해 줘. EIS 월 집계와 LMS 일별 불량 등록 내역을 대조하고 마지막 등록일을 알려줘. 정확히 일치하지 않으면 다른 라인으로 대체하지 말고 미확인으로 표시해 줘.",
  );
  return result;
}

type ReportTurn = Pick<
  Turn,
  "source" | "phase" | "question" | "answer" | "activity" | "preview"
>;
const monthlyWarning =
  "월간 EIS 집계만으로는 해당 작업일의 불량 수량을 확정할 수 없습니다. 작업일 수량은 미확인입니다. 월간 목록에 라인이 없다고 0건으로 볼 수 없습니다.";

function dayFromMonth(turn: ReportTurn, answer: string, tools: Set<string>) {
  const workday =
    /(?:오늘|어제|그제|일별|일자별|작업일|하루|당일|\d{1,2}월\s*\d{1,2}일|\d{4}[-./]\d{1,2}[-./]\d{1,2}(?!\d)|\b20\d{6}\b)/u;
  if (!/불량|부적합|스크랩|defect/iu.test(turn.question)) return;
  const portal = tools.has("eis_grid");
  const sql = tools.has("run_sql");
  if (portal) {
    const mismatch = substitutedLine(turn);
    if (mismatch) return mismatch;
  }
  if (!workday.test(turn.question)) return;
  // A date column for LMS does not turn the EIS monthly result into daily
  // data. This also covers a follow-up that only queried SQL this turn.
  const combined = /EIS/iu.test(turn.question) && /LMS/iu.test(turn.question);
  const monthlyRows = turn.preview?.blocks.some(
    (b) =>
      typeof b !== "string" &&
      !("type" in b) &&
      b.rows.some(
        (row) =>
          /EIS/iu.test(row[0] ?? "") &&
          row.some(
            (v, i) =>
              (i === 0 || /기간|범위|기준|집계|period/iu.test(b.headers[i])) &&
              granularity(v) === "month",
          ),
      ),
  );
  if (
    combined &&
    (sql || portal || tools.has("make_report")) &&
    (/EIS\s*월(?:간)?\s*(?:집계|전체|합계|누계)/i.test(turn.question) ||
      monthlyRows)
  ) {
    const result = blank();
    result.qualifyProse = true;
    result.monthlyOnly = true;
    result.cautions.push(monthlyWarning);
    if (sql && !portal && !turn.activity?.limited)
      result.cautions.push(
        "이번 답변에는 EIS 재조회 알림이 없습니다. LMS 일별 등록 내역과 EIS 조회 기간을 따로 확인하세요.",
      );
    return result;
  }
  if (!portal) return;
  // The second source may have a working-day date while the portal only
  // returned a monthly list. No matching registration is not a zero count.
  const noRegistration =
    /(?:등록|목록|라인|내역)[^.\n]{0,45}(?:없|미등록|찾지 못|확인되지|0\s*건)/u.test(
      answer,
    );
  const monthInProse =
    /(?:\d{1,2}\s*월(?!\s*\d+\s*일)|월\s*(?:전체|단위|간|집계|기준|목록))/u.test(
      answer,
    );
  if (
    sql &&
    !(
      monthInProse &&
      noRegistration &&
      !turn.preview?.blocks.some((b) => typeof b !== "string")
    )
  )
    return;
  const dayHeading =
    /^(?:작업일자?|기준일자?|검사일자?|생산일자?|등록일자?|발생일자?|날짜|일자|일별|work_?date|work_?day|reg_?date)$/iu;
  if (
    turn.preview?.blocks.some(
      (block) =>
        typeof block !== "string" &&
        !("type" in block) &&
        block.rows.length &&
        block.headers.some((name) => dayHeading.test(name.trim())),
    )
  )
    return;
  const monthly =
    /월\s*(?:전체|전\s*라인|목록|라인\s*목록|단위|기준|집계|누계|합계|데이터|자료|간|별)|(?:해당|이번|조회)\s*월|(?:일자|일별|일\s*단위|하루)[^\n.]{0,40}(?:불가|없|미지원|못|않|제한)/u.test(
      answer,
    );
  if (!monthly && !monthlyRows && !(monthInProse && noRegistration)) return;
  const result = blank();
  result.qualifyProse = true;
  result.monthlyOnly = true;
  result.cautions.push(monthlyWarning);
  if (!turn.preview?.checks?.length && !turn.preview?.choices.length) {
    result.questions.push(
      "같은 라인과 작업일의 EIS 월 집계와 LMS 일별 불량 등록 내역을 대조해 줘. 원천별 조회 기간과 등록 건수, 마지막 등록일을 표로 보여줘. 조회할 수 없는 값은 미확인으로 표시해 줘.",
    );
  }
  return result;
}

function inspectionGap(turn: ReportTurn, answer: string) {
  if (!/SPC|자주\s*검사/iu.test(turn.question)) return false;
  // These text markers can prompt a caution only. They are not verified KPIs.
  if (
    /미측정(?:\s*\((?:X|NULL)\))?(?:\s*(?:항목|건수))?(?:은|이|이란)?[ \t]*(?:[:(][ \t]*)?[1-9][\d,]*[ \t]*건/u.test(
      answer,
    ) ||
    /^[ \t]*\|?[ \t]*미측정(?:[ \t]*\((?:X|NULL)\))?[ \t]*\|[ \t]*[1-9][\d,]*[ \t]*건?[ \t]*(?:\||$)/imu.test(
      answer,
    ) ||
    /(?:조인|매칭|연결|대조)(?:된)?(?:\s*(?:결과|건수|행))?(?:은|이|가|는)?[ \t]*(?:[:(][ \t]*)?0[ \t]*(?:건|행|줄)/u.test(
      answer,
    ) ||
    /(?:연결|대조|조인|자료)[^.\n]{0,55}(?:이어지지|연결되지|맞지|일치하지|묶이지)[^.\n]{0,25}\(?0\s*(?:건|행|줄)/u.test(
      answer,
    )
  )
    return true;
  return turn.preview?.blocks.some((block) => {
    if (typeof block === "string" || "type" in block) return false;
    const index = block.headers.findIndex((h) => unmeasured.test(clean(h)));
    if (
      index >= 0 &&
      block.rows.some((r) => (read(r[index], block.headers[index])?.n ?? 0) > 0)
    )
      return true;
    const count = block.headers.findIndex((h) =>
      /^(?:건수|수량|검사건수)$/u.test(clean(h)),
    );
    return (
      count > 0 &&
      block.rows.some(
        (r) =>
          unmeasured.test(clean(r[0])) &&
          (read(r[count], block.headers[count])?.n ?? 0) > 0,
      )
    );
  });
}

// The local report service can finish the SSE exchange with an upstream
// failure or turn limit in its prose. Keep the original and flag the evidence
// independently. Never replay a request or infer a business count from text.
export function workdayEvidence(
  turn: ReportTurn,
  priorMonthly = false,
): AnswerInsight | undefined {
  if (turn.source !== "server" || turn.phase !== "done") return;
  const tools = new Set(
    turn.activity?.items
      .filter((item) => item.origin === "report")
      .map((item) => item.name),
  );
  const answer = turn.answer.slice(0, 65536).replaceAll("**", "");
  const blocks = turn.preview?.blocks ?? [];
  const report = blocks.some(
    (b) => typeof b !== "string" && "type" in b && b.type === "chat_report",
  );
  const hasPhoto = blocks.some(
    (b) =>
      typeof b !== "string" &&
      "type" in b &&
      b.type === "issues" &&
      b.items.some((item) => !!(item.photo || item.photo_full)),
  );
  const wantsReport =
    /(?:보고서|리포트)(?:를|로)?\s*(?:만들|작성|생성|정리)/u.test(
      turn.question,
    );
  if (!tools.size && !report && !hasPhoto && !wantsReport) return;
  const result = dayFromMonth(turn, answer, tools) ?? blank();
  if (result.scopeMismatch) return result;
  // A short "make a report from this" follow-up can omit the names and
  // period of its sources. Carry the caveat only from this conversation's
  // selected evidence, and defer to a new EIS query if one was observed.
  if (report && priorMonthly && !tools.has("eis_grid") && !result.monthlyOnly) {
    result.qualifyProse = true;
    result.monthlyOnly = true;
    result.cautions.push(monthlyWarning);
  }
  // LangGraph can return status "ok" with saved cards and LIMIT_PARTIAL,
  // or append NOTE_TOOL_LIMIT / NOTE_TIME to otherwise valid text.
  const limited =
    /한\s*(?:턴|답)의\s*시간\s*[·ㆍ/]\s*조회\s*한도에\s*(?:걸렸|도달했)/u.test(
      answer,
    ) ||
    answer.includes("다 써서 일부 조회는 하지 못했습니다") ||
    answer.includes("시간 안에 확인한 결과로만 답했습니다");
  const portalFailure =
    tools.has("eis_grid") &&
    /(?:HTTP\s*502\b|502\s*Bad Gateway)/iu.test(answer) &&
    (/(?:조회|불러오|가져오|확인|접속|연결)[^\n.]{0,24}(?:못|실패|불가|없)/u.test(
      answer,
    ) ||
      /포털[이가]?\s*자료를\s*주지\s*않/u.test(answer)) &&
    !blocks.some(
      (b) =>
        typeof b !== "string" &&
        ("type" in b
          ? b.type !== "issues" || b.items.length > 0
          : b.rows.length > 0),
    );
  const inspectionMissing = blocks.some(
    (b) =>
      typeof b !== "string" &&
      !("type" in b) &&
      inspectionItem.test(clean(b.headers[0])) &&
      b.headers.some((h) => unmeasured.test(clean(h))) &&
      !b.headers.some((h) => inspectionNG.test(clean(h))),
  );
  if (
    tools.has("run_sql") &&
    (inspectionGap(turn, answer) ||
      (inspectionMissing && /NG|불합격/iu.test(turn.question)))
  ) {
    if (inspectionMissing) result.qualifyProse = true;
    result.cautions.push(
      "미측정 항목이나 검사 자료의 연결 누락을 확인하세요. NG 등록 건수만으로 전체 무불량을 판단할 수 없습니다.",
    );
  }
  if (
    tools.has("run_sql") &&
    /검사|SPC/iu.test(turn.question) &&
    /항목별|NG였던\s*항목/iu.test(turn.question) &&
    blocks.some(
      (b) =>
        typeof b !== "string" &&
        !("type" in b) &&
        b.rows.some((r) => /^(정상|합격|미측정|NG)$/iu.test(clean(r[0]))),
    ) &&
    !blocks.some(
      (b) =>
        typeof b !== "string" &&
        !("type" in b) &&
        b.headers.some((h) =>
          /검사항목|측정항목|항목명|검사명/u.test(clean(h)),
        ),
    )
  ) {
    result.cautions.unshift(
      "받은 표는 판정별 분포입니다. 검사 항목별 NG 건수는 이 표에서 확인할 수 없습니다.",
    );
  }
  if (
    hasPhoto &&
    /(?:사진|첨부)[^\n.]{0,65}(?:비어|빈칸|없|미등록|등록되지|누락|공란|미첨부|확인되지)/u.test(
      answer,
    )
  ) {
    result.qualifyProse = true;
    result.cautions.push(
      "현상 사진 링크가 오픈이슈 카드에 있습니다. 첨부·개선·결과 사진 등 별도 항목이 비어 있어도 현상 사진은 열릴 수 있습니다.",
    );
  }
  if (
    !report &&
    (tools.has("make_report") ||
      (wantsReport &&
        (limited ||
          (!turn.preview?.choices.length && !turn.preview?.checks?.length))))
  ) {
    result.missingReport = true;
    result.cautions.push(
      "열 수 있는 보고서가 도착하지 않았습니다. 이력에서 생성 여부를 먼저 확인하세요. 같은 요청을 다시 보내지 않았습니다.",
    );
  }
  if (limited) {
    result.review = "limited";
    result.cautions.unshift(
      "시간 또는 조회 한도에 도달했습니다. 받은 내용에 빠진 항목이 있는지 확인하세요.",
    );
  } else if (portalFailure) {
    result.review = "unavailable";
    result.cautions.unshift(
      "ERP 포털 조회 오류(502)로 결과를 확인할 수 없습니다. 잠시 후 다시 조회하세요.",
    );
  } else if (result.cautions.length) result.review = "evidence";
  if (!result.review) return;
  if (limited || portalFailure) result.questions = [];
  return result;
}

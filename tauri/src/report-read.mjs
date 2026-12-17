// Shared by Report and Desktop while older report gateways still send "ok"
// for source failures. This check can only withhold a contradictory answer.
// It cannot grant access, add a result, issue a query, or change the question.
const day =
  /오늘|어제|그제|그저께|당일|일별|작업일|\d{1,2}월\s*\d{1,2}일|20\d\d[-./]\d{1,2}[-./]\d{1,2}(?!\d)|\b20\d{6}\b/u;
const month =
  /월(?:간|별|전체|기준|단위|누계|합계|목록)|\d{1,2}월(?!\d+일)|(?:기준)?연월|20\d{2}[-./](?:0[1-9]|1[0-2])(?![-./\d])|\b20\d{4}\b/u;
const totals =
  /(?:총|전체)?(?:건수|개수|행수|줄수)|몇(?:건|개|행|줄)|총계|합계/u;
const partial =
  /["']?complete["']?[:=]false|["']?(?:more|partial)["']?[:=]true|(?:일부|앞부분|앞쪽)(?:행|줄|자료|결과|데이터)?만(?:먼저)?(?:확인|조회|반환|전달|수신|가져)/iu;
const unavailable =
  /(?:자료|원천|서버|시스템|데이터|연결대상|[A-Z]{2,12})(?:이|가|은|는|을|를)?(?:이|현재|해당|리포트|조회|업무|대화|이용|이쪽|지금|본|서버|시스템|챗|챗봇|에|와|과|로|도){0,8}(?:연결(?:되어|돼|된상태가|돼서)?있지않|연결(?:이|되|돼)?지않|연결(?:이)?안(?:되|돼)|미연결|연결(?:이|되어|돼)?없|설정되어있지않)/iu;
const sales =
  /(?:출하|영업)(?:(?:출하|영업|단위|부문|부서|기준|의|당|용|·)){0,4}(?:경비|비용)/u;
const production = /생산(?:단위|기준|의|당|용|·){0,3}(?:경비|비용)/u;
const salesScope =
  /(?:영업|출하)(?:부문|부서|단위|기준|팀|비용|경비|원가|당|분야)/u;
const measuredAmount =
  /(?:[+\-]?\d[\d,.]*원|[|│][+\-]?\d[\d,.]*(?=[|│])|(?:계획|실적)(?:금액|값)?(?:은|는|이|가|:)?[+\-]?\d[\d,.]*(?![\d년월일]))/u;
const numeric = (v) =>
  Number.isFinite(v) ||
  (typeof v === "string" && /^-?\d[\d,.]*%?$/.test(v.trim()));
const compact = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(/[\s*_\x60]/gu, "");

function cardEvidence(cards) {
  const titles = [];
  let measured = false,
    daily = false,
    partial = false;
  for (const card of Array.isArray(cards) ? cards.slice(0, 24) : []) {
    if (!card || typeof card !== "object") continue;
    if (typeof card.title === "string") titles.push(card.title.slice(0, 256));
    // A UI preview can show fewer rows than an exact total. Only an
    // explicit upstream incomplete read makes the total untrustworthy.
    if (card.complete === false || card.partial === true) partial = true;
    if (card.type === "comparison" && Array.isArray(card.items)) {
      measured ||= card.items
        .slice(0, 120)
        .some(
          (item) =>
            Array.isArray(item?.metrics) &&
            item.metrics.some((m) => numeric(m?.value)),
        );
    }
    if (card.type !== "table" || !Array.isArray(card.rows)) continue;
    for (const row of card.rows.slice(0, 120)) {
      const fields =
        row?.cells && typeof row.cells === "object"
          ? Object.values(row.cells)
          : [];
      if (fields.some(numeric)) measured = true;
      if (
        [row?.group, row?.sub, ...fields].some(
          (v) => typeof v === "string" && day.test(v),
        )
      )
        daily = true;
    }
  }
  return { measured, daily, partial, scope: titles.join("\n") };
}

export function reportReadProblem(question, text, cards) {
  if (typeof question !== "string" || !question || typeof text !== "string")
    return;
  const evidence = cardEvidence(cards);
  const q = compact(question);
  const body = compact(text);
  const scope = compact(evidence.scope);
  const result = body + "\n" + scope;
  // Explicitly disconnected replies should never turn their explanation
  // tables into evidence. A connector can return more than one result.
  if (
    (unavailable.test(body.replace(/\([^()\n]{1,48}\)/gu, "")) ||
      /연결된(?:원천|데이터소스|조회서버)(?:이|가)?없/u.test(body)) &&
    !evidence.measured &&
    !/부분(?:결과|성공)|조회된(?:결과|자료)|조회에성공|조회성공/u.test(body) &&
    !/번역|표현|예문|작성법|무슨뜻|정의|연결방법|연결상태/u.test(q)
  ) {
    return "blocked_source";
  }
  if (
    sales.test(q) &&
    !production.test(q) &&
    production.test(result) &&
    !sales.test(result)
  ) {
    return "different_measure";
  }
  // A legacy endpoint can omit the origin entirely, leaving a plausible
  // monetary table. Never infer its business scope from line-item names.
  if (
    sales.test(q) &&
    !production.test(q) &&
    !/예시|예제|뜻|방법|번역|작성법|가상/u.test(q) &&
    (evidence.measured || measuredAmount.test(body)) &&
    !sales.test(result) &&
    !salesScope.test(result)
  ) {
    return "unverified_scope";
  }
  if (
    day.test(q) &&
    /조회|가동[률율]|실적|경비|비용|건수|총계|합계|불량|생산|검사|자료|출하|매출|데이터|현황|집계/u.test(
      q,
    ) &&
    !/월간|월별|월누계|월전체|그달|이번달|저번달/u.test(q) &&
    month.test(result) &&
    !day.test(result) &&
    !evidence.daily
  ) {
    return "different_period";
  }
  if (
    totals.test(q) &&
    (evidence.partial || partial.test(body)) &&
    !/예시|뜻|번역/u.test(q)
  ) {
    return "partial_total";
  }
}

export const reportReadMessages = {
  blocked_source:
    "리포트 서버에 요청한 자료의 원천이 연결되어 있지 않습니다. 관리자에게 원천 연결을 요청해 주세요.",
  source_error:
    "원천 조회가 끝나지 않아 결과를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.",
  different_measure:
    "영업·출하 경비를 요청했지만 생산 경비가 돌아와 수치를 표시하지 않았습니다. 조회할 경비 항목을 지정해 주세요.",
  unverified_scope:
    "조회 결과가 영업·출하 경비인지 확인할 수 없어 수치를 표시하지 않았습니다. 조회할 경비 항목과 단위를 지정해 주세요.",
  different_period:
    "요청하신 날짜에 해당하는 자료를 확인하지 못했습니다. 조회된 월간 자료로는 하루의 결과를 알 수 없습니다.",
  partial_total:
    "자료를 일부만 확인해 전체 집계값을 확정할 수 없습니다. 조회 범위를 줄여 주세요.",
};

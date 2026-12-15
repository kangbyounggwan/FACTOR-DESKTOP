import type { Entry, Profile, Reply, SeohanOAuth } from "./api";
import type { Plan } from "./planner";

const captions = {
  process_defect_ppm: ["공정불량", "PPM"],
  shipment_amount: ["출하 실적", "백만원"],
  ncr_by_status: ["NCR 상태별 건수", "건"],
} as const;
type Metric = keyof typeof captions;
type Query = {
  metric: Metric;
  scope_ref: string;
  month: string;
  compare_month?: string;
};
export type Lookup = {
  id: string;
  endpoint: string;
  query: Query;
  until: number;
};
export type Direct = {
  login: SeohanOAuth;
  endpoint: string;
  query?: Query;
  title: string;
};
export type SeohanPlan = Plan & { direct: Direct };
const tools = ["seohan_catalog", "seohan_query", "seohan_detail"];
const scopePattern = /^[\p{L}\p{N}_.-]{1,64}$/u;
const periodPattern = /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/;
const prefix = /^(?:@서한|\/서한|(?:서한|seohan)\s*MCP|MCP\s*서한)(?=$|[:\s])/i;
const evidence =
  /^(?:이어서\s*)?(?:방금|직전|이전|위)?\s*(?:조회|결과|답변)?(?:의)?\s*(?:계산\s*)?(?:근거|상세|분자\s*[와·\/,]?\s*분모|seohan_detail)(?:를|도)?\s*(?:보여|알려)?\s*(?:줘|주세요)?[.!?]?$/i;
const names =
  /공정\s*불량(?:률|율)?(?:\s*PPM)?|출하(?:\s*(?:금액|실적|액))?|NCR(?:\s*상태별)?(?:\s*건수)?/gi;
const hint =
  "‘서한 MCP 지표 목록’이나 ‘서한 MCP A 2025-11 공정불량 2025-10 비교’처럼 범위와 월을 지정하세요.";
type Configured = Entry & {
  server: { type: "http"; url: string };
  seohanOAuth: SeohanOAuth;
};
export function seohanEntry(p?: Profile): Configured | undefined {
  if (
    p?.track !== "seohan" ||
    p.policyStatus !== "valid" ||
    !p.policyKey ||
    (p.policyExpiresAt != null && p.policyExpiresAt * 1000 <= Date.now())
  )
    return;
  const found = p.approved.filter((e) => !!e.seohanOAuth);
  if (found.length !== 1) return;
  const e = found[0];
  if (
    e.server.type !== "http" ||
    !e.readOnlyTools?.length ||
    p.approved.some(
      (other) =>
        other !== e &&
        other.server.type === "http" &&
        e.server.type === "http" &&
        other.server.url === e.server.url,
    ) ||
    !e.readOnlyTools.every((t) => tools.includes(t))
  )
    return;
  try {
    const url = new URL(e.server.url);
    if (
      url.protocol !== "https:" ||
      e.server.url !== url.origin + "/api/chat/seohan-mcp" ||
      !e.seohanOAuth?.issuer.startsWith("https://") ||
      new URL(e.seohanOAuth.issuer).origin !== e.seohanOAuth.issuer
    )
      return;
    return e as Configured;
  } catch {
    return;
  }
}
export function isSeohan(q: string, previous: boolean, configured: boolean) {
  return (
    prefix.test(q) ||
    /^(?:(?:서한|seohan)\s*MCP|seohan_(?:catalog|query|detail))/i.test(q) ||
    (previous && evidence.test(q)) ||
    (configured &&
      /\d{4}(?:년|-)/.test(q) &&
      /(?:공정\s*불량|출하\s*(?:금액|실적|액)|NCR)/i.test(q) &&
      /[\p{L}\p{N}_.-]+\s*라인/u.test(q))
  );
}
export function endpointKey(e: Configured) {
  return JSON.stringify([
    e.name,
    e.server.url,
    e.seohanOAuth.issuer,
    e.seohanOAuth.clientId,
    e.seohanOAuth.port,
  ]);
}

function parseQuery(input: string): Query {
  // A catalog entry is an opaque identifier. An explicit quoted scope is
  // preserved even when it contains a year, a metric name or the word 라인.
  const exact = /^범위\s*=\s*"([\p{L}\p{N}_.-]{1,64})"\s+/u.exec(input);
  if (exact) input = input.slice(exact[0].length);
  if (
    /\d{4}-\d{3}|\d{5}년|(?:\d{4}-\d{1,2}|월)\s*(?:~|부터|까지|에서)\s*\d/.test(
      input,
    )
  )
    throw Error(hint);
  const periods: string[] = [];
  let rest = input.replace(
    /([1-9]\d{3})(?:\s*년\s*|-)(\d{1,2})(?:월)?|(\d{1,2})월/g,
    (_s, y, m, single) => {
      const year = y || periods[0]?.slice(0, 4);
      const month = year + "-" + String(m || single).padStart(2, "0");
      if (!periodPattern.test(month))
        throw Error("기준 연도와 월을 확인하세요. " + hint);
      periods.push(month);
      return " ";
    },
  );
  const metrics = rest.match(names);
  if (metrics?.length !== 1 || !periods.length || periods.length > 2)
    throw Error(hint);
  const metric = metrics[0].startsWith("공정")
    ? "process_defect_ppm"
    : metrics[0].startsWith("출하")
      ? "shipment_amount"
      : "ncr_by_status";
  rest = rest.replace(names, " ");
  if (periods.length === 1 && /비교|대비/.test(rest))
    throw Error("비교할 월도 함께 입력하세요. " + hint);
  if (periods.length === 2 && periods[1] >= periods[0])
    throw Error("기준 월을 먼저 쓰고, 그보다 앞선 비교 월을 입력하세요.");
  const left = rest
    .trim()
    .replace(/(?:해\s*주세요|해\s*줘|해줘|주세요|줘|[.!?])+$/g, "")
    .replace(
      /(?:^|\s)(?:을|를|과|와|의|기준|조회|비교|대비|알려|보여|해|알려줘|조회해|비교해|조회해줘|비교해줘)(?=\s|$)/g,
      " ",
    )
    .trim();
  if (exact && left) throw Error(hint);
  const scope =
    exact?.[1] ?? left.replace(/\s*라인(?:의|에서|은|을)?$/, "").trim();
  if (!scopePattern.test(scope) || /^[-.]+$/.test(scope)) throw Error(hint);
  return {
    metric,
    scope_ref: scope,
    month: periods[0],
    ...(periods[1] ? { compare_month: periods[1] } : {}),
  };
}
export function directPlan(
  question: string,
  e: Configured,
  previous?: Lookup,
): SeohanPlan {
  const body = question.replace(prefix, "").replace(/^\s*:?\s*/, "");
  const endpoint = endpointKey(e);
  const make = (
    tool: string,
    args: Record<string, unknown>,
    title: string,
    query?: Query,
  ): SeohanPlan => {
    if (!e.readOnlyTools?.includes(tool))
      throw Error("이 조회는 서한 MCP 승인 목록에 없습니다.");
    return {
      entry: e,
      tool,
      args,
      direct: { login: e.seohanOAuth, endpoint, title, query },
    };
  };
  if (
    /^(?:(?:조회\s*가능한\s*)?(?:월별\s*)?(?:지표|자료|도구)?\s*(?:목록|리스트)?(?:을|를)?\s*(?:알려|보여)?\s*(?:줘|주세요)?[.!?]?|seohan_catalog)$/i.test(
      body,
    )
  )
    return make("seohan_catalog", {}, "서한 · 조회 가능한 월별 지표");
  if (evidence.test(body)) {
    if (
      !previous ||
      previous.endpoint !== endpoint ||
      previous.until <= Date.now()
    )
      throw Error(
        "이 대화에서 월별 지표를 먼저 조회하세요. 근거는 조회 후 최대 30분 동안 확인할 수 있습니다.",
      );
    return make(
      "seohan_detail",
      { result_id: previous.id },
      "서한 · " + captions[previous.query.metric][0] + " 계산 근거",
      previous.query,
    );
  }
  const query = parseQuery(body);
  return make(
    "seohan_query",
    query,
    "서한 · " +
      captions[query.metric][0] +
      (query.compare_month ? " 비교" : " 조회"),
    query,
  );
}

const invalid =
  "조회 조건과 서한 MCP 응답이 일치하지 않아 결과를 표시하지 않았습니다.";
function check(condition: unknown): asserts condition {
  if (!condition) throw Error(invalid);
}
function object(input: unknown): Record<string, unknown> {
  check(input && typeof input === "object" && !Array.isArray(input));
  return input as Record<string, unknown>;
}
const states = {
  closed: "마감",
  partial: "집계 중",
  empty: "자료 없음",
  unavailable: "조회 불가",
} as const;
const ncr = ["접수", "진행중", "반려", "완료"];
function describe(row: Record<string, unknown>) {
  check(typeof row.metric === "string" && Object.hasOwn(captions, row.metric));
  const [title, unit] = captions[row.metric as Metric];
  check(
    row.unit === unit &&
      typeof row.scope_ref === "string" &&
      scopePattern.test(row.scope_ref),
  );
  return row.scope_ref + " · " + title;
}
function line(row: Record<string, unknown>) {
  check(
    typeof row.month === "string" &&
      periodPattern.test(row.month) &&
      typeof row.status === "string" &&
      Object.hasOwn(states, row.status),
  );
  check(
    typeof row.as_of === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
        row.as_of,
      ) &&
      Number.isFinite(Date.parse(row.as_of)),
  );
  const kst = new Date(Date.parse(row.as_of) + 9 * 3600000)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  return (
    row.month +
    " · " +
    states[row.status as keyof typeof states] +
    " · " +
    kst +
    " 기준(KST)"
  );
}
// The API serializes fixed precision Decimal amounts and rounded PPM.
// Compare integer millionths to avoid losing precision in a subtraction.
function millionths(x: unknown) {
  check(
    (typeof x === "string" || typeof x === "number") &&
      /^-?\d{1,20}(?:\.\d{1,6})?$/.test(String(x)),
  );
  if (typeof x === "number") check(Math.abs(x) <= Number.MAX_SAFE_INTEGER);
  const [whole, fraction = ""] = String(x).split(".");
  return BigInt(whole + fraction.padEnd(6, "0"));
}
function scalar(x: unknown, delta = false, integer = false) {
  const n = millionths(x);
  check((delta || n >= 0n) && (!integer || n % 1000000n === 0n));
  const absolute = n < 0n ? -n : n;
  const fraction = String(absolute % 1000000n)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return (
    (n < 0n ? "-" : delta && n > 0n ? "+" : "") +
    (absolute / 1000000n).toLocaleString("ko-KR") +
    (fraction ? "." + fraction : "")
  );
}
function checkDelta(metric: Metric, row: Record<string, unknown>) {
  const changes = (a: unknown, b: unknown, delta: unknown) =>
    check(millionths(a) - millionths(b) === millionths(delta));
  if (metric === "ncr_by_status") {
    for (const k of ncr)
      changes(
        object(row.value)[k],
        object(row.previous)[k],
        object(row.delta)[k],
      );
  } else changes(row.value, row.previous, row.delta);
}
function checkPpm(row: Record<string, unknown>) {
  const counts = object(row.counts);
  const input = millionths(counts.input_qty);
  const defects = millionths(counts.defect_qty);
  check(
    input >= 0n &&
      defects >= 0n &&
      input % 1000000n === 0n &&
      defects % 1000000n === 0n,
  );
  if (input === 0n) check(row.value === null);
  else {
    const roundedHundredths = (defects * 100000000n + input / 2n) / input;
    check(millionths(row.value) === roundedHundredths * 10000n);
  }
}
function amount(metric: Metric, value: unknown, delta = false) {
  if (metric === "ncr_by_status") {
    const counts = object(value);
    return ncr
      .map((key) => key + " " + scalar(counts[key], delta, true) + "건")
      .join(" · ");
  }
  return scalar(value, delta) + " " + captions[metric][1];
}
export function renderRead(
  plan: SeohanPlan,
  reply: Reply,
): { text: string; reference?: Lookup; followup?: string } {
  if (reply.isError)
    throw Error(
      "서한 MCP가 조회를 처리하지 못했습니다. 계정 권한과 조회 범위, 마감 월을 확인하세요.",
    );
  const data = object(reply.structuredContent);
  if (plan.tool === "seohan_catalog") {
    check(Array.isArray(data.available));
    if (!data.available.length)
      return { text: "이 계정에서 조회할 수 있는 월별 지표가 없습니다." };
    const lines = data.available.map((value) => {
      const row = object(value);
      return describe(row) + " (" + row.unit + ") · " + line(row);
    });
    const first = object(
      data.available.find((v) => object(v).status === "closed") ??
        data.available[0],
    );
    const scope = String(first.scope_ref);
    const literal = /^[a-zA-Z]$/.test(scope) ? scope : '범위="' + scope + '"';
    const followup = plan.entry.readOnlyTools?.includes("seohan_query")
      ? "서한 MCP " +
        literal +
        " " +
        first.month +
        " " +
        captions[first.metric as Metric][0] +
        " 조회"
      : undefined;
    return {
      text: "조회 가능한 월별 지표 " + lines.length + "건\n" + lines.join("\n"),
      followup,
    };
  }
  const q = plan.direct.query;
  check(q);
  const detail = plan.tool === "seohan_detail";
  if (detail && data.status === "reference_unavailable")
    throw Error(
      "조회 근거가 만료되었거나 계정이 다릅니다. 월별 지표를 다시 조회하세요.",
    );
  if (
    !detail &&
    data.status === "unavailable" &&
    (data.month === q.month ||
      (q.compare_month && data.month === q.compare_month))
  )
    return { text: String(data.month) + "에 조회 가능한 집계가 없습니다." };
  check(
    data.metric === q.metric &&
      data.scope_ref === q.scope_ref &&
      data.source === "EIS · 승인 월별 집계",
  );
  check(
    typeof data.result_id === "string" && /^[\w-]{32}$/.test(data.result_id),
  );
  const out = [describe(data) + (detail ? " · 계산 근거" : "")];
  const periods = [q.month, ...(q.compare_month ? [q.compare_month] : [])];
  check(
    Array.isArray(data.evidence) && data.evidence.length === periods.length,
  );
  const rows = data.evidence.map(object);
  rows.forEach((row, i) => {
    check(row.month === periods[i]);
    const label = line(row);
    const absent = row.status === "empty" || row.status === "unavailable";
    if (absent) check(row.value === null);
    else if (q.metric === "process_defect_ppm") checkPpm(row);
    else check(row.value != null);
    let value = absent
      ? ""
      : row.value === null
        ? "산출 불가"
        : amount(q.metric, row.value);
    if (detail && q.metric === "process_defect_ppm" && !absent) {
      const counts = object(row.counts);
      value +=
        " · 불량 " +
        scalar(counts.defect_qty, false, true) +
        "개 / 투입 " +
        scalar(counts.input_qty, false, true) +
        "개";
    }
    out.push(label + (value ? "\n" + value : ""));
  });
  if (detail) check(data.result_id === plan.args.result_id);
  else {
    check(
      data.month === q.month &&
        data.compare_month === q.compare_month &&
        data.timezone === "Asia/Seoul" &&
        data.as_of === rows[0].as_of,
    );
    const same = (x: unknown, y: unknown) =>
      x === null || y === null
        ? x === y
        : amount(q.metric, x) === amount(q.metric, y);
    check(same(data.value, rows[0].value));
    if (q.compare_month) {
      check(
        data.previous_as_of === rows[1].as_of &&
          same(data.previous, rows[1].value),
      );
      if (data.status === "comparison_unavailable") {
        check(
          rows.some((r) => r.status !== "closed" || r.value === null) &&
            data.delta === undefined,
        );
        out.push("마감된 두 값이 없어 증감을 비교할 수 없습니다.");
      } else {
        check(
          data.status === "ok" &&
            rows.every((r) => r.status === "closed" && r.value != null),
        );
        checkDelta(q.metric, data);
        out.push(
          q.compare_month + " 대비 " + amount(q.metric, data.delta, true),
        );
      }
    } else
      check(
        data.status ===
          (rows[0].status === "closed"
            ? rows[0].value === null
              ? "not_calculable"
              : "ok"
            : rows[0].status),
      );
  }
  out.push("출처 · EIS 승인 월별 집계");
  return {
    text: out.join("\n"),
    followup:
      !detail && plan.entry.readOnlyTools?.includes("seohan_detail")
        ? "서한 MCP 계산 근거"
        : undefined,
    reference: detail
      ? undefined
      : {
          id: data.result_id,
          query: q,
          endpoint: plan.direct.endpoint,
          until: Date.now() + 1800000,
        },
  };
}

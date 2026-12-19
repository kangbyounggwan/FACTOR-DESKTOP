import type { Entry, Profile } from "./api";

export const fieldPC = (p?: Profile) =>
  p?.track === "seohan" &&
  p.identifier === "kr.io.factor.workspace.seohan.pc" &&
  p.verification &&
  p.product === "FACTOR Seohan PC" &&
  p.site === true &&
  ((p.api === "https://reports.example.invalid/report/rapi" &&
    p.chat === "https://reports.example.invalid/report/chat-api") ||
    (p.api === "http://127.0.0.1:8765/rapi" &&
      p.chat === "http://127.0.0.1:8765/chat-api"));
export const localReportPC = (p?: Profile) =>
  fieldPC(p) && p?.chat === "http://127.0.0.1:8765/chat-api";

export const fieldTools = [
  "LMS 생산 목표량 · 중복 순번을 제외한 계획 수량",
  "SPC 자주검사 · 지정 라인의 검사 상세 건수",
  "LMS·SPC 실데이터 확인 · 수량을 숨기고 검산 결과만 표시",
  "작업일·라인 조회 · 날짜와 라인을 적어 LMS 목표량이나 자주검사 NG 항목 조회",
  "Claude 응답 확인 · 승인 후 OK만 요청",
].join("\n");
export type Workday = {
  metric: "LMS_TARGET" | "SPC_NG";
  date: string;
  line: string;
};
function checkedDay(year: string, month: string, day: string, now: number) {
  const today = new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
  const date = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
  if (
    date < "2026-08-10" ||
    date > today ||
    Number.isNaN(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return null;
  return date;
}
// No model, arbitrary search, or fallback to today's values. Only a complete
// request of one to three independent work days matches this grammar.
export function workdayPlan(raw: string, now = Date.now()): Workday[] | null {
  const lines = raw.trim().split(/\r?\n/);
  if (lines.length > 3) return null;
  const result: Workday[] = [];
  for (const line of lines) {
    const match =
      /^(\d{4})\s*(?:년\s*|-)(\d{1,2})\s*(?:월\s*|-)(\d{1,2})일?\s+(?:작업일\s+)?(P91A|P91B|P92C)\s*(?:라인의?\s*|의\s*)?(.+)$/i.exec(
        line.trim(),
      );
    if (!match) return null;
    const [, year, month, day, code, body] = match;
    const date = checkedDay(year, month, day, now);
    if (!date) return null;
    const subject = body.replace(/[ \t]+/g, "");
    const target =
      /^(?:LMS)?(?:생산)?목표량(?:이몇개인지|은몇개|을)?(?:알려줘|알려주세요|조회|확인)?[.?!]?$/i.test(
        subject,
      );
    const ng =
      /^(?:SPC)?자주검사(?:에서)?NG(?:였던항목을|로등록된건수와검사항목을|항목|건수|건수와항목)?(?:알려줘|알려주세요|조회|확인해줘|확인)?[.?!]?(?:같은달전체가아니라그작업일만알려줘[.!]?)?$/i.test(
        subject,
      );
    const id = code.toUpperCase();
    const metric = target ? "LMS_TARGET" : "SPC_NG";
    if (
      (!target && !ng) ||
      (target && id === "P92C") ||
      result.some(
        (q) => q.metric === metric && q.date === date && q.line === id,
      )
    )
      return null;
    result.push({ metric, date, line: id });
  }
  return result;
}
export type FieldAction =
  | { type: "workdays"; queries: Workday[] }
  | { type: "checkClaude" }
  | { type: "askClaude"; prompt: string }
  | {
      type: "read";
      tool: "seohan_live_check" | "seohan_lms_target" | "seohan_spc_selfcheck";
      period: "today" | "yesterday" | "latest";
    };

// The on-site Report can draw a table/chart from a workday query. Only a
// recognized display instruction may extend a protected workday request. No
// unrecognized text, second workday, or embedded credentials are forwarded.
function workdayVisualization(q: string) {
  if (q.length > 250 || /[\r\n]/u.test(q)) return false;
  const display =
    /^(?:품번별|근무조별|라인별|항목별|(?:SPC)?검사항목별)?(?:목표량|실적량|(?:NG|불량)건수)?[을를]?(?:표(?:와|및|,)?(?:막대|꺾은선|원형|추이)?(?:차트|그래프)?|(?:막대|꺾은선|원형|추이)?(?:차트|그래프))(?:로|으로)?(?:보여줘|보여주세요|만들어줘|정리해줘|그려줘)?[.?!]?$/iu;
  for (const sep of q.matchAll(/[.?!을를]|[ \t]+/gu)) {
    const suffix = q.slice(sep.index + sep[0].length).replace(/[ \t]+/gu, "");
    if (!display.test(suffix)) continue;
    const queries = workdayPlan(q.slice(0, sep.index));
    if (queries?.length !== 1) continue;
    return queries[0].metric === "LMS_TARGET"
      ? !/검사|NG|불량/i.test(suffix)
      : !/목표량|실적량/i.test(suffix);
  }
  return false;
}

// A request to compose a report can mention a protected workday metric.
// Only a single explicit composition request may proceed to confirmation.
// The harness requires an existing authenticated report thread in this case.
function composeFromConversation(q: string) {
  if (
    q.length > 500 ||
    /[\r\n;]|(?:사번|비밀|토큰|계정|인증|암호|원천|실데이터|클로드|Claude|MCP|bearer|sk-|password|api[_ -]?key|secret|https?:|select|insert|delete|update|drop|alter|truncate|grant|token)/iu.test(
      q,
    )
  )
    return false;
  if (
    !/^(?:위|앞서(?:\s*조회한)?|이|이전|지금까지의?)\s*(?:내용|결과|대화|답변|자료)(?:을|를|으로|로)?\s*(?:대화\s*)?보고서(?:를|로)?\s*(?:만들어|작성해|정리해|생성해)\s*(?:줘|주세요)[.!?\s]/u.test(
      q,
    )
  )
    return false;
  const dates = [
    ...q.matchAll(/(\d{4})\s*(?:년\s*|-)(\d{1,2})\s*(?:월\s*|-)(\d{1,2})일?/gu),
  ];
  if (dates.length > 1 || /[0-9][./][0-9]|\b20\d{6}\b/u.test(q)) return false;
  if (
    dates.length &&
    !checkedDay(dates[0][1], dates[0][2], dates[0][3], Date.now())
  )
    return false;
  return true;
}

// Ordinary questions stay on the authenticated report stream. Never reinterpret
// a malformed local request or explicit Claude request as permission for another service.
export function fieldPlan(
  raw: string,
  localReport = false,
): FieldAction | "catalog" | "help" | "report" | "report-confirm" {
  const q = raw.trim();
  const queries = workdayPlan(q);
  if (queries) return { type: "workdays", queries };
  if (localReport && workdayVisualization(q)) return "report";
  if (/^(?:서한\s*)?MCP\s*(?:지표|도구)?\s*목록[.!?]?$/iu.test(q))
    return "catalog";
  if (/^(?:Claude|클로드)\s*(?:응답|연결)\s*(?:확인|테스트)[.!?]?$/iu.test(q))
    return { type: "checkClaude" };
  const read = q.match(
    /^(?:서한\s*)?(?:(오늘|어제|최근)\s*)?(LMS\s*[·+와,/\s]\s*SPC|LMS|SPC)\s*(?:(오늘|어제|최근)\s*)?(생산\s*목표량?|목표량?|자주\s*검사(?:\s*건수)?|실데이터|연결|원천|검산|검사\s*건수)?\s*(?:확인|검증|검산|알려|보여|조회|체크)?\s*(?:해)?\s*(?:줘|주세요)?[.!?]?$/iu,
  );
  if (read) {
    if (read[1] && read[3] && read[1] !== read[3]) return "help";
    const key = read[1] || read[3],
      scope = read[2].toUpperCase(),
      metric = read[4] || "";
    const tool =
      scope === "LMS"
        ? "seohan_lms_target"
        : scope === "SPC"
          ? "seohan_spc_selfcheck"
          : "seohan_live_check";
    if (
      (metric.includes("목표") && scope !== "LMS") ||
      (metric.includes("검사") && scope !== "SPC")
    )
      return "help";
    return {
      type: "read",
      tool,
      period:
        key === "오늘" ? "today" : key === "어제" ? "yesterday" : "latest",
    };
  }
  const general = q.match(/^(?:Claude|클로드)\s*[:：]\s*([\s\S]+)$/iu);
  if (
    general &&
    !/lms|spc|서한|실데이터|조회\s*결과|사번|비밀번호|토큰|bearer\s|sk-ant-|secret|api_key|password/i.test(
      general[1],
    )
  )
    return { type: "askClaude", prompt: general[1].trim() };
  if (
    general ||
    /^(?:Claude|클로드)\s*[:：]|(?:^|\s)(?:LMS|SPC)\s+(?:select|insert|delete|update|drop)\b|(?:^|\s)(?:LMS|SPC)\s*$|^(?:서한\s*)?(?:LMS|SPC)\s*(?:생산\s*목표량?|자주검사)|\b(?:P91[AB]|P92C)\b.*(?:자주\s*검사.*NG|목표량)|\b(?:password|secret|api_key)\b|sk-ant-|비밀번호|인증\s*토큰/iu.test(
      q,
    )
  )
    return localReport && composeFromConversation(q)
      ? "report-confirm"
      : "help";
  return "report";
}

export type Plan = {
  entry: Entry;
  tool: string;
  args: Record<string, unknown>;
  schemaHash?: string;
};
const builtin: Entry = { name: "생산 계산기", server: { type: "builtin" } };
// A deliberately small, offline grammar. Anything ambiguous stays out of the tool.
export function parsePlan(q: string): Plan | "list" | null {
  if (
    /^(?:사용\s*가능한|연결된|등록된)?\s*(?:MCP\s*)?도구(?:\s*목록)?(?:를|가)?(?:\s*(?:알려|보여)\s*줘)?[.!?]?$/iu.test(
      q,
    )
  )
    return "list";
  if (!/(달성률|달성율|잔여\s*수량)/.test(q)) return null;
  const quantity =
    /(목표|실적|실제\s*생산|생산)(?:\s*(?:수량|량))?(?:은|이|가|는)?\s*[:=]?\s*(\d{1,3}(?:,\d{3})+|\d+)(?!\d|[.,]\d)(?:\s*개)?(?=$|[\s,·/.!?]|이고|일\s*때|이면|에서|으로|달성|잔여)/g;
  const matches = [...q.matchAll(quantity)];
  if (!matches.length) return null;
  if (matches.length !== 2 || /\d/.test(q.replace(quantity, ""))) return null;
  const extra = q
    .replace(quantity, "")
    .replace(
      /(?:달성률|달성율|잔여\s*수량|계산해|계산|알려|보여|줘|주세요|구해|일\s*때|이고|이면|에서|으로|을|과|와|및|은|는|도|랑|하고|[\s,·/.!?])/g,
      "",
    );
  if (extra) return null;
  const target = matches.find((m) => m[1] === "목표"),
    actual = matches.find((m) => m[1] !== "목표");
  if (!target || !actual) return null;
  const n = (m: RegExpMatchArray) => Number(m[2].replaceAll(",", ""));
  if (n(target) < 1 || Math.max(n(target), n(actual)) > 999999999)
    throw Error("목표는 1개 이상, 생산량은 0개 이상으로 9자리까지 입력하세요.");
  return {
    entry: builtin,
    tool: "production_rate",
    args: { target: n(target), actual: n(actual) },
  };
}
// Reject characters that could make the approval text differ from what
// will be sent to the MCP server, including unpaired UTF-16 surrogates.
const unclear =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ud800-\udfff\ufeff]/u;
export function parseProposal(
  raw: string,
  p: Profile | undefined,
  seen: Set<string>,
): Plan {
  const x = JSON.parse(raw);
  if (
    !x ||
    typeof x !== "object" ||
    Object.keys(x).some(
      (k) =>
        ![
          "version",
          "callId",
          "server",
          "tool",
          "schemaHash",
          "arguments",
        ].includes(k),
    ) ||
    !p ||
    p.track !== "seohan" ||
    p.policyStatus !== "valid" ||
    x.version !== 1 ||
    typeof x.callId !== "string" ||
    !/^[A-Za-z0-9_-]{1,96}$/.test(x.callId) ||
    seen.has(x.callId) ||
    typeof x.tool !== "string" ||
    typeof x.server !== "string" ||
    typeof x.schemaHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(x.schemaHash) ||
    !x.arguments ||
    typeof x.arguments !== "object" ||
    Array.isArray(x.arguments) ||
    Object.entries(x.arguments).some(
      ([k, v]) =>
        !k ||
        unclear.test(k) ||
        (typeof v === "string" && unclear.test(v)) ||
        ["constructor", "prototype", "__proto__"].includes(k) ||
        !["boolean", "number", "string"].includes(typeof v) ||
        (typeof v === "number" &&
          (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER)),
    ) ||
    new TextEncoder().encode(JSON.stringify(x.arguments)).length > 2048
  )
    throw Error("proposal");
  const entries = p.approved.filter(
    (e) =>
      !e.seohanOAuth &&
      e.name === x.server &&
      e.readOnlyTools?.includes(x.tool),
  );
  if (entries.length !== 1 || entries[0].server.type === "builtin")
    throw Error("policy");
  seen.add(x.callId);
  return {
    entry: entries[0],
    tool: x.tool,
    args: x.arguments,
    schemaHash: x.schemaHash,
  };
}

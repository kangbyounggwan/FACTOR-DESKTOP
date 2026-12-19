import { inspectionCharts } from "./inspection.mjs";

// Project only the words a reader sees. Transport receipts, IDs, native photo
// authorization, approval arguments and the server's own records are separate.
const terms = {
  sample_defect_detail: "공정불량 내역",
  demo_defect: "불량 등록 내역",
  demo_production_target: "생산 목표",
  production_target: "생산 목표",
  production_plan: "생산 계획",
  inspection_result: "검사 결과",
  demo_defect_detail: "불량 등록 상세",
  getexamplelist: "불량 내역",
  getexamplerows: "등록 상세",
  tb_sample_header: "검사 기준",
  tb_sample_detail: "검사 상세",
  item_name: "검사 항목",
  item_nm: "항목명",
  item_code: "품번",
  item_no: "품번",
  seq_no: "순번",
  part_no: "품번",
  synced_at: "마지막 동기화",
  inspection_item: "검사 항목",
  item_cd: "품목 코드",
  line_name: "라인명",
  line_nm: "라인명",
  line_code: "라인 코드",
  line_cd: "라인 코드",
  work_date: "작업일",
  work_day: "작업일",
  reg_date: "등록일",
  last_reg_date: "마지막 등록일",
  updated_at: "갱신 일시",
  created_at: "등록 일시",
  inspect_date: "검사일",
  inspection_date: "검사일",
  defect_name: "불량 유형",
  defect_cnt: "불량 건수",
  defect_qty: "불량 수량",
  good_qty: "양품 수량",
  target_qty: "목표량",
  plan_qty: "계획량",
  actual_qty: "실적량",
  input_qty: "투입 수량",
  normal_cnt: "정상 건수",
  ok_cnt: "합격 건수",
  ng_cnt: "NG 건수",
  ng_count: "NG 건수",
  unmeasured_cnt: "미측정 건수",
  unmeasured_count: "미측정 건수",
  ncr_no: "NCR 번호",
  open_issue: "오픈이슈",
  open_issues: "오픈이슈",
  run_sql: "자료 조회",
  eis_grid: "등록 내역 조회",
  make_table: "표 만들기",
  make_chart: "차트 그리기",
  make_report: "보고서 작성",
};
const labels = new Map(Object.entries(terms));
const source = "(?:EIS|LMS|SPC|ERP|MES|QMS|WMS)";
const technical = String.raw`(?:[A-Za-z0-9$]+(?:_[A-Za-z0-9$#]+)+|(?:tbl?|vw|sp|fn)_[\w$#]+|(?:Get|Fetch|Read|Select|Load)[A-Z][A-Za-z0-9]*(?:List|Data|Info|Detail|Rows?|Grid)|TB(?:INS[HD]|[A-Z]{3,16}\d+)|(?:\w+\.)+[A-Za-z_][\w$#]*)`;
const token = new RegExp(
  "(?<![A-Za-z0-9_])" + technical + "(?![A-Za-z0-9_])",
  "gu",
);
// An answer can cite several names from one source. Avoid painting the
// first one while the rest of a parenthesis is still on the wire.
const sourceAlias = new RegExp(
  "(?<![A-Za-z0-9_])(" +
    source +
    ")" +
    /[ \t]*[（([]([A-Za-z_\x60"'*][\w\x60"'*.$#\t ·,+/]{0,510})[）)\]]/u.source,
  "giu",
);
const openSource = new RegExp(
  "(?<![A-Za-z0-9_])(" +
    source +
    ")" +
    /[ \t]*[（([][\w\x60"'*.$#\t ·,+/]{0,512}$/u.source,
  "iu",
);
function sourceName(original, label, detail) {
  const parts = detail
    .replace(/[\x60"'*]/gu, "")
    .split(/(?:[ \t]*[·,+/][ \t]*|[ \t]+(?:and|or)[ \t]+)/iu);
  if (parts.every((p) => publicCode.test(p.trim()))) return original;
  return parts.every((p) => /^[\w.$#]+$/u.test(p.trim())) ? label : original;
}
const sqlLine =
  /(?:\b(?:SELECT|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+[A-Za-z_]\w*\s+SET|CREATE\s+(?:TABLE|VIEW)|ALTER\s+TABLE|DROP\s+TABLE|SHOW\s+TABLES|DESCRIBE\s+\w+|FROM\s+\[?[A-Za-z_]\w*|JOIN\s+\[?[A-Za-z_]\w*|WHERE|GROUP\s+BY|ORDER\s+BY|WITH\s+\w+\s+AS\s*\(|EXEC(?:UTE)?\s+\w+)\b|\b(?:COUNT|SUM|AVG|MIN|MAX|COALESCE|ISNULL)\s*\()/iu;
const equality =
  /(?<![\w$#.])(?:[\w$#]+\s*\.\s*)+[\w$#]+\s*=\s*(?:[\w$#]+\s*\.\s*)+[\w$#]+/u;
const metadata =
  /^\s*(?:[-*•]\s*)?(?:SQL(?:문| 쿼리)?|쿼리(?:문)?|[Dd][Bb](?:명)?|테이블(?:명)?|컬럼(?:명)?|스키마|조인\s*(?:키|조건)|연결\s*(?:키|조건)|메서드(?:명)?|프로시저(?:명)?|테이블\s*목록|조회\s*경로|호출\s*경로|조회\s*(?:테이블|쿼리)|table|column|schema|query|method)\s*[:：=]/iu;
// Keep operational dates and durations. Only erase explicitly labelled
// response diagnostics, including the old inline duration in pasted history.
const duration =
  /(?:\d{1,4}:\d{2}(?::\d{2})?(?:[.,]\d+)?|(?:\d+\s*(?:분|min)\s*)?\d+(?:[.,]\d+)?\s*(?:milliseconds?|ms|sec(?:ond)?s?|s|초|밀리초|분|min))(?![A-Za-z\d])/
    .source;
const metricName =
  /(?:(?:총\s*)?(?:응답(?:\s*(?:시간|소요(?:\s*시간)?|지연|완료|종료))?|처리\s*(?:시간|소요)|경과\s*시간|답변\s*(?:생성|작성|완료)\s*시간|조회\s*소요\s*시간|소요\s*시간)|(?:교체\s*전\s*)?첫\s*(?:답변|응답|본문|처리 신호|자료 조회 알림|바이트)(?:까지)?|답변\s*완료까지|조회\s*안내\s*표시|response\s*time|latency|time\s*to\s*first\s*token|TTFT)(?:은|는|이|가)?/iu;
const metricPrefix =
  /(?:^[ \t>*•-]*|[·|,（(][ \t]*|(?<!작업|공정|검사|생산|설비|기계|\s)[ \t]+)(?:\*{1,2})?/
    .source + metricName.source;
const responseTime = new RegExp(
  metricPrefix +
    /[* \t:：|=]*[약<]?[ \t]{0,6}/.source +
    duration +
    /(?:[ \t]*소요)?(?:(?:(?:이었|였)습니다|입니다)[.]?)?(?:\*{1,2})?(?:[ \t]*[)）])?/
      .source,
  "giu",
);
const pendingDuration = new RegExp(
  metricPrefix + /[* \t:：|=약<\d.,분초ms]*$/.source,
  "iu",
);
const statusTime = new RegExp(
  /^\s*(?:대기(?:\s*중)?|경과|진행\s*중|완료|도구\s*실행)\s*[:·]?\s*/.source +
    duration +
    /(?:\s*소요)?(?:\*{1,2})?(?:[ \t]*[)）])?/.source +
    "$",
  "iu",
);
// Earlier releases allowed users to copy a diagnostic summary. Suppress
// its known stage rows without suppressing equipment or operation durations.
const stageTime = new RegExp(
  /^\s*(?:[-•*]\s*)?(?:요청 전송|서버 연결|질문 분석|자료 조회|조회 결과 확인|자료 카드 수신|답변 정리|(?:ERP|EIS) 포털 조회|등록 내역 조회|표 만들기|차트 그리기)[ \t·:：(-]+/
    .source +
    duration +
    /[)\s]*$/.source,
  "iu",
);
function withoutTiming(line, streaming) {
  if (
    stageTime.test(line) ||
    /^\s*응답 시간\s*[(]전송 준비부터 누적[)]\s*$/u.test(line)
  )
    return "";
  if (
    !/시간|소요|응답|첫\s*(?:답변|본문|처리|자료|바이트)|답변\s*완료까지|안내\s*표시|time\s*to\s*first|latency|response|TTFT|기\s*\d|경과|완료|진행\s*중/iu.test(
      line,
    )
  )
    return line;
  const filtered = line.replace(responseTime, "");
  const clean = streaming ? filtered.replace(pendingDuration, "") : filtered;
  if (
    statusTime.test(clean) ||
    /^(?:[-*•·>▶\s]*)(?:응답\s*시간(?:만\s*복사)?|경과\s*시간|첫\s*바이트|TTFT|response\s*time|latency)[\s:*：]*$/iu.test(
      clean,
    )
  )
    return "";
  return clean === line
    ? line
    : clean.trim().replace(/^[·|,/]\s*|\s*[·|,/]$/gu, "");
}
const coding = /(?:\x60{3,}|~{3,})/u;
const invisible = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
const identifiers =
  /(?<![a-z0-9_.])(?:[A-Za-z_][a-z0-9_$#]*\s*\.\s*)+[A-Za-z_][a-z0-9_$#]*(?![a-z0-9_])/giu;
const technicalContext =
  /(?:\b(?:DB|SQL|DB2|schema|column|table|join|database|routine|query)\b|테이블|컬럼|열\s*이름|스키마|조인|쿼리|프로시저|메서드|데이터베이스|테이블명|필드명)/iu;
const publicCode =
  /^(?:LMS|SPC|EIS|MES|ERP|QMS|NCR|NG|OK|LOT|DTV|CTQ|PPM|OEE|KPI|UPH|EA|PDF|CSV|AI|ID|[A-Za-z]{0,3}\d+[a-zA-Z\d-]*)$/iu;
const labelFor = (word) => labels.get(word.toLowerCase()) || "관련 자료";
const fieldFor = (word) => {
  const names = word.split(/\s*\.\s*/u);
  const tail = names.at(-1).toLowerCase();
  if (labels.has(tail)) return labels.get(tail);
  return names.length > 1 ? "관련 항목" : labelFor(word);
};

// A streaming suffix like "schema." or "TB" is not yet a displayable word.
// Korean text and numbers can paint without waiting for another event.
function completeWords(text) {
  text = text.replace(sourceAlias, sourceName).replace(openSource, "$1");
  // Delay an ambiguous bare name for the few characters needed to tell
  // whether the following word describes a table or column.
  text = text.replace(
    /(?<![\w$#])([a-zA-Z][\w$#]{2,127})[ \t]{1,32}(?:테이?|컬|스키?|프로시?|메서?|필)?$/u,
    (all, word) => (publicCode.test(word) ? all : ""),
  );
  let end = text.length;
  while (end && /[A-Za-z0-9_$#.\x60[\]"]/u.test(text[end - 1])) end--;
  return end !== text.length && /[a-zA-Z_\x60]/u.test(text.slice(end))
    ? text.slice(0, end)
    : text;
}
function lineCopy(input, streaming = false) {
  let line = withoutTiming(input, streaming);
  // Never turn an internal confirmation into a business suggestion.
  if (
    /사전에 없는 연결로 찾은 결과|이 연결이 맞나요|용어 사전\s*·\s*연결/u.test(
      line,
    )
  )
    return "";
  if (
    !/[A-Za-z_\x60]|테이블|컬럼|스키마|조인|쿼리|프로시저|데이터베이스|연결\s*(?:조건|키)|^목록 표/u.test(
      line,
    )
  )
    return line;
  line = line
    .replace(/\\([_.\x60])/gu, "$1")
    .replace(sourceAlias, sourceName)
    .replace(/\x60([A-Za-z][\w$#]*)\x60/gu, (_, name) =>
      publicCode.test(name) ? name : labelFor(name),
    )
    .replace(/[\x60＇]/gu, "")
    .replace(/[["']([a-zA-Z_][\w$#]*)[\]"'](?=\s*\.)/gu, "$1")
    .replace(/(\.\s*)[["']([a-zA-Z_][\w$#]*)[\]"']/gu, "$1$2")
    .replace(/(?<=\w)\*{1,2}(?=[._])|(?<=[._])\*{1,2}(?=\w)/gu, "");
  if (metadata.test(line.replaceAll("**", ""))) return "";
  // Single-word identifiers may be quoted, emphasized or part of a list.
  // Keep the technical context until dotted names and aliases are resolved.
  const described = technicalContext.test(line);
  if (described)
    line = line.replace(
      /[*"'‘“[]{1,3}([a-zA-Z_][\w$#]*)[*"'’”\]]{1,3}/gu,
      (_, name) => (publicCode.test(name) ? name : labelFor(name)),
    );
  if (/^(?:합계 줄 없음|목록 표 — 조회 결과 줄 그대로)/u.test(line.trim()))
    return line.includes("합계 줄 없음")
      ? "행이 서로 겹칠 수 있어 합계를 표시하지 않았습니다."
      : "조회 결과를 원래 순서로 표시했습니다.";
  if (line.includes("=") && equality.test(line)) {
    const prefix = line
      .slice(0, line.search(equality))
      .trimEnd()
      .replace(/(?:연결\s*(?:키|조건)|조인\s*(?:키|조건))?[（(\s:：·-]*$/u, "")
      .replace(/[\s:：·-]+$/u, "");
    return prefix &&
      !technicalContext.test(prefix) &&
      !/[A-Za-z_]\w*$/u.test(prefix)
      ? lineCopy(prefix)
      : "";
  }
  // Strip the source annotation as a unit, without doubling the source name.
  line = line
    .replace(/\b(?:__\w+__|_+[A-Za-z]\w*|[A-Za-z]\w+_+)\b/gu, "관련 항목")
    .replace(identifiers, fieldFor)
    .replace(token, labelFor)
    .replace(
      /\b(?:Get|Query|Fetch|Select)[A-Z][A-Za-z0-9]*(?:List|Detail|Data|Info|Rows?|Grid)\b(?:\([^()\n]*\))?/gu,
      "조회 내역",
    )
    .replace(
      /\b(?:SITE_CODE|INSH|INSD|INSDATE|INSNO|REGDT|DEMO|TBINS[HD])\b/gu,
      "관련 항목",
    );
  if (described) {
    line = line
      .replace(
        /(?:테이블|컬럼|필드|프로시저|메서드|스키마|조인\s*키|연결\s*키)(?:명| 이름)?(?:은|는|이|가)?[ \t]*[:=]?[ \t]*([a-zA-Z_][\w$#]*)/giu,
        (_, name) => (publicCode.test(name) ? "자료 " + name : labelFor(name)),
      )
      .replace(
        /\b([a-zA-Z_][\w$#]*)[ \t]*(?=테이블|컬럼|필드|프로시저|메서드|스키마)/giu,
        (_, name) => (publicCode.test(name) ? name + " " : ""),
      )
      .replace(
        /(?:\bDB2?\b|데이터베이스)\s*테이블|(?:원본\s*)?테이블|\b(?:DB2?|SQL|database|table)\b|데이터베이스/giu,
        "자료",
      )
      .replace(/(?:컬럼|필드명|스키마|\bcolumn\b)/giu, "항목")
      .replace(/(?:조인|\bjoin\b)/giu, "대조")
      .replace(/(?:쿼리|프로시저|메서드)/gu, "조회")
      .replace(
        /(내역|상세|기준|계획|목표|결과|항목)\s+자료(?=\s|[은는이가의에]|$)/gu,
        "$1",
      )
      .replace(/\b[a-zA-Z_][\w$#]*\b/gu, (word) =>
        publicCode.test(word) ? word : labelFor(word),
      )
      .replace(
        /(?:원천\s*)?(?:관련\s*)?자료(?:은|는|이|가)?\s*관련 (자료|항목)/gu,
        "관련 $1",
      )
      .replace(/자료\s*자료/gu, "자료");
  }
  return line
    .replace(/관련 자료(?:[ \t]*[·,+/][ \t]*관련 자료)+/gu, "관련 자료")
    .replace(/(?:\s*\(\s*\)|（\s*）)/gu, "")
    .replace(/([가-힣])\x60/gu, "$1");
}

// SQL can span lines or be embedded in markdown. Never echo the statement or
// a fenced block's contents, including while its closing delimiter is missing.
export function businessText(input, streaming = false) {
  if (!input || typeof input !== "string") return "";
  let clean = input.replace(invisible, "");
  // Some pasted exports encode line breaks twice. Decode when diagnostics,
  // query labels or card anchors confirm that this is a formatted answer.
  if (
    clean.includes("\\n") &&
    (metricName.test(clean) ||
      technicalContext.test(clean) ||
      clean.includes("[[카드"))
  ) {
    clean = clean.replace(/\\(?:r\\)?n(?![a-z])/gu, "\n");
  }
  const text = streaming ? completeWords(clean) : clean;
  const lines = text.split(/\r?\n/u);
  let maskedColumns;
  let fenced = false;
  let statement = false;
  let changed = false;
  const result = [];
  for (const [index, raw] of lines.entries()) {
    if (coding.test(raw)) {
      const markers = raw.split(/\x60{3,}|~{3,}/u);
      const before = !fenced ? markers[0] : "";
      if (markers.length % 2 === 0) fenced = !fenced;
      if (before.trim() && !sqlLine.test(before))
        result.push(lineCopy(before.trimEnd()));
      changed = true;
      continue;
    }
    if (fenced) continue;
    if (!raw.trim()) statement = false;
    if (statement || sqlLine.test(raw)) {
      statement = !raw.includes(";");
      changed = true;
      continue;
    }
    // A cell can be an unqualified name with no marker of its own. Follow
    // the technical heading, never moving a number into a different column.
    let row = raw;
    if (!raw.includes("|")) maskedColumns = undefined;
    else if (maskedColumns) {
      const cells = raw.split(/(?<!\\)\|/u);
      const start = !cells[0].trim() ? 1 : 0;
      row = cells
        .map((cell, i) => {
          const label = maskedColumns[i - start];
          return !label || /^\s*:?[-]+:?\s*$/u.test(cell)
            ? cell
            : referenceCell(cell, label);
        })
        .join("|");
    } else if (/\|[ \t]*:?-+:?[ \t]*\|?/u.test(lines[index + 1] || "")) {
      const cells = raw.split(/(?<!\\)\|/u);
      const titles = cells.map(referenceHeading);
      if (titles.some(Boolean)) {
        maskedColumns = !cells[0].trim() ? titles.slice(1) : titles;
        row = cells.map((cell, i) => titles[i] || cell).join("|");
      }
    }
    const safe = lineCopy(row, streaming && index === lines.length - 1);
    changed ||= safe !== raw;
    if (safe.trim() || !raw.trim()) result.push(safe);
  }
  return changed
    ? result
        .join("\n")
        .replace(/\n{3,}/gu, "\n\n")
        .trim()
    : text;
}

export function publicStep(value) {
  if (typeof value !== "string") return "";
  const step = value.trim().slice(0, 120);
  if (/테이블|스키마|쿼리|조인|프로시저|연결 조건|컬럼|\bSQL\b/iu.test(step))
    return "관련 자료 확인";
  return businessText(step);
}

export function businessCheck(check) {
  return (
    check.kind === "term" &&
    [check.question, check.subject, check.detail].every(
      (s) => s === businessText(s),
    )
  );
}

// A physical name like "Orders" alone is also normal English. Only hide
// bare words when their column explicitly identifies them as DB metadata.
export function referenceHeading(header) {
  if (typeof header !== "string" || header.length > 200) return "";
  const h = header.replace(/[ \t\r\n*_\x60:：]/gu, "");
  if (
    /^(?:(?:원천|조회|원본|대상|출처)?(?:DB2?|데이터베이스)?(?:테이블|스키마|프로시저)(?:명|이름|목록)?|(?:source|db|database|sql)?(?:table|schema|view|procedure)(?:name|id|list)?)$/iu.test(
      h,
    )
  )
    return "자료 구분";
  if (
    /^(?:(?:원천|조회|원본|DB2?)?(?:컬럼|필드)(?:명|이름|목록)?|(?:source|db|table)?(?:column|field)(?:name|id|list)?|SQL(?:문|query|쿼리)?|쿼리(?:문)?|조인(?:키|조건))$/iu.test(
      h,
    )
  )
    return "관련 항목";
  return "";
}
const systemName = new RegExp("^(" + source + ")(?![a-zA-Z0-9])", "iu");
export function referenceCell(value, heading) {
  if (value == null || value === "") return value;
  const word = String(value).trim();
  if (!word || /^(?:합계|소계|미확인|미등록|—|-)$/u.test(word)) return value;
  const system = systemName.exec(word);
  if (system) return system[1];
  const field = word
    .split(".")
    .at(-1)
    .replace(/[[\]"'\x60]/gu, "")
    .toLowerCase();
  return (
    labels.get(field) || (heading === "자료 구분" ? "관련 자료" : "관련 항목")
  );
}
function projectAxis(chart) {
  const vm = chart.kind === "chart";
  const x = vm ? "xLabel" : "x_label";
  const label = referenceHeading(chart[x]);
  if (!label) return chart;
  if (vm && Array.isArray(chart.categories))
    return {
      ...chart,
      [x]: label,
      categories: chart.categories.map((v) => referenceCell(v, label)),
    };
  if (!vm && Array.isArray(chart.data))
    return {
      ...chart,
      [x]: label,
      data: chart.data.map((v) =>
        typeof v?.category === "string"
          ? { ...v, category: referenceCell(v.category, label) }
          : v,
      ),
    };
  return chart;
}
function projectColumns(table) {
  if (!Array.isArray(table.rows)) return table;
  // The desktop preview and workbook's optional raw sheet use row arrays.
  const list = Array.isArray(table.headers)
    ? "headers"
    : Array.isArray(table.columns) &&
        table.columns.every((c) => typeof c === "string")
      ? "columns"
      : null;
  if (list) {
    const flags = table[list].map(referenceHeading);
    if (!flags.some(Boolean)) return table;
    const mask = (row) =>
      Array.isArray(row)
        ? row.map((v, i) => (flags[i] ? referenceCell(v, flags[i]) : v))
        : row;
    return {
      ...table,
      [list]: table[list].map((h, i) => flags[i] || h),
      rows: table.rows.map(mask),
      ...(Array.isArray(table.total) ? { total: mask(table.total) } : {}),
    };
  }
  if (
    (table.kind !== "table" && table.type !== "table") ||
    !Array.isArray(table.columns)
  )
    return table;
  // The report reader uses named fields. Keep keys and row identities stable.
  const vm = table.kind === "table";
  const group = vm ? "groupLabel" : "group_label",
    sub = vm ? "subLabel" : "sub_label";
  const g = referenceHeading(table[group]),
    s = referenceHeading(table[sub]);
  const cols = table.columns.filter(
    (c) => typeof c?.key === "string" && referenceHeading(c.label || c.key),
  );
  if (!g && !s && !cols.length) return table;
  function mask(record) {
    if (!record || typeof record !== "object") return record;
    const result = { ...record };
    for (const c of cols) {
      if (c.key !== "__proto__" && Object.hasOwn(record, c.key))
        result[c.key] = referenceCell(
          record[c.key],
          referenceHeading(c.label || c.key),
        );
    }
    return result;
  }
  const patch = {
    ...table,
    columns: table.columns.map((c) =>
      cols.includes(c)
        ? { ...c, label: referenceHeading(c.label || c.key) }
        : c,
    ),
  };
  if (g) patch[group] = g;
  if (s) patch[sub] = s;
  patch.rows = table.rows.map((r) => {
    if (!r || typeof r !== "object") return r;
    const row = vm ? mask(r) : { ...r };
    if (g) row.group = referenceCell(r.group, g);
    if (s) row.sub = referenceCell(r.sub, s);
    for (const k of ["cells", "raw"]) if (r[k]) row[k] = mask(r[k]);
    return row;
  });
  for (const k of ["total", "totalRaw"])
    if (table[k]) patch[k] = mask(table[k]);
  return patch;
}

// A view copy. Transform values only, never transport keys or action IDs.
// Preserve object identity for untouched branches (including chart series).
const internal = new Set([
  "id",
  "uid",
  "ref",
  "type",
  "kind",
  "key",
  "role",
  "chartKind",
  "url",
  "photo",
  "photoFull",
  "photo_full",
  "runId",
  "viewId",
  "threadId",
  "conversationId",
  "madeAt",
  "made_at",
]);
function project(value, depth = 0) {
  if (typeof value === "string") return businessText(value);
  if (!value || typeof value !== "object" || value instanceof Date)
    return value;
  if (depth > 24) return null;
  if (Array.isArray(value)) {
    let next;
    for (let i = 0; i < value.length; i++) {
      const item = project(value[i], depth + 1);
      if (item !== value[i]) {
        next ??= value.slice();
        next[i] = item;
      }
    }
    return next || value;
  }
  if (Array.isArray(value.rows)) value = projectColumns(value);
  if (value.type === "chart" || value.kind === "chart")
    value = projectAxis(value);
  let next;
  for (const [key, original] of Object.entries(value)) {
    if (internal.has(key) || key === "__proto__") continue;
    // @report-web: preserve validated EIS navigation here.
    const item = project(original, depth + 1);
    if (item !== original) {
      next ??= { ...value };
      next[key] = item;
    }
  }
  return next || value;
}
export function businessCard(value) {
  return project(value);
}
export function businessPreview(items, complete) {
  const visible = project(items);
  return complete ? inspectionCharts(visible) : visible;
}

// The web store retains wire values for message routing and replays. Only
// expose displayable replies to components, document export and the ledger.
function businessCards(list) {
  if (!Array.isArray(list)) return list;
  return list.flatMap((card) => {
    if (card?.kind === "choice" || card?.type === "choice") {
      const questions = card.questions?.filter?.(
        (q) =>
          q?.id?.startsWith?.("term:") &&
          businessText(q.question) === q.question &&
          businessText(q.detail) === q.detail &&
          businessText(q.id) === q.id,
      );
      if (!questions?.length) return [];
      card = { ...card, questions };
    }
    return [businessCard(card)];
  });
}
export function projectCards(list, visible) {
  const safe = businessCards(list);
  return visible ? inspectionCharts(safe) : safe;
}

// Routing keys are not displayed. Inspect each visible field without
// rewriting a label into an unrelated reply or leaking an internal name.
const routingCode = (value) =>
  typeof value === "string" && /^[a-z][a-z0-9_]{0,79}$/u.test(value);
function clarificationView(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { missing, ui_hints: hints, ...visible } = value;
  if (Array.isArray(missing) && !missing.every(routingCode))
    visible.missing = missing;
  if (hints && typeof hints === "object") {
    const { reason, render_mode: mode, option_cards: options, ...copy } = hints;
    if (!routingCode(reason)) copy.reason = reason;
    if (!routingCode(mode)) copy.render_mode = mode;
    if (Array.isArray(options)) {
      const semantic =
        reason === "metric_meaning_ambiguous" &&
        /^[0-9a-f-]{36}$/iu.test(hints.choice_id || "") &&
        typeof hints.question === "string" &&
        hints.question.trim();
      copy.option_cards = options.map((option) => {
        if (
          !semantic ||
          !routingCode(option?.name) ||
          typeof option?.label !== "string" ||
          !option.label.trim()
        )
          return option;
        const next = { ...option };
        delete next.name;
        return next;
      });
    } else if (options != null) {
      copy.option_cards = options;
    }
    visible.ui_hints = copy;
  }
  if (businessCard(visible) === visible) return value;
  if (typeof visible.message !== "string") return null;
  const message = businessText(visible.message).trim();
  return { message: message || "조회 조건을 조금 더 자세히 알려 주세요." };
}

export function businessMessage(msg, readCards = projectCards) {
  if (msg?.role !== "assistant") return msg;
  if (typeof readCards !== "function") readCards = projectCards;
  const copy = {
    ...msg,
    text: businessText(msg.text, msg.state === "streaming"),
  };
  if (msg.steps) copy.steps = msg.steps.map(publicStep).filter(Boolean);
  if (msg.cards) copy.cards = readCards(msg.cards, true);
  if (msg.rawCards) copy.rawCards = readCards(msg.rawCards, false);
  if (msg.clarification) {
    copy.clarification = clarificationView(msg.clarification);
  }
  if (msg.doc?.title)
    copy.doc = { ...msg.doc, title: businessText(msg.doc.title) };
  return copy;
}

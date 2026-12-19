import type { Turn } from "./harness-contract";

// These are references to already displayed, completed answers. They are
// never appended to a prompt. Never guess a new scope from model prose.
const sources = (q: string) =>
  new Set(q.toUpperCase().match(/\b(?:LMS|SPC|EIS)\b/g) ?? []);
const lines = (q: string) =>
  new Set(q.toUpperCase().match(/\b[A-Z]{1,3}\d{1,4}[A-Z]\b/g) ?? []);
function days(q: string) {
  const values = new Set<string>();
  for (const m of q.matchAll(
    /(?<!\d)(20\d{2})\s*(?:년\s*|[-./])(\d{1,2})\s*(?:월\s*|[-./])(\d{1,2})일?(?!\d)/gu,
  )) {
    const day = [m[1], m[2].padStart(2, "0"), m[3].padStart(2, "0")].join("-");
    const d = new Date(day + "T00:00:00Z");
    if (!Number.isFinite(d.getTime()) || !d.toISOString().startsWith(day))
      values.add("invalid");
    else values.add(day);
  }
  return values;
}

export function priorReportInputs(
  prior: Turn[],
  question: string,
  belongs: (turn: Turn) => boolean,
): string[] {
  if (
    !/^(?:위|앞서(?:\s*조회한)?|이|이전|지금까지의?)\s*(?:내용|결과|대화|답변|자료)(?:을|를|으로|로)?\s*(?:대화\s*)?보고서(?:를|로)?\s*(?:만들|작성|정리|생성)/u.test(
      question,
    )
  )
    return [];
  const dates = days(question),
    codes = lines(question),
    requested = sources(question);
  if (
    dates.has("invalid") ||
    dates.size > 1 ||
    codes.size > 1 ||
    /최근|지난|오늘|어제|주간|연간|부터|까지|[~～]/u.test(
      question.replace("지금까지", ""),
    )
  )
    return [];
  // Restrict a dated/line-specific request to a single explicit scope.
  // Short follow-ups reuse only the most recent unambiguous scope.
  if (
    dates.size !== codes.size ||
    (!dates.size && /라인|월|일자|작업일|\d/u.test(question))
  )
    return [];
  let scoped: { line: string; day: string } | undefined;
  const matching: { id: string; line: string; day: string; key: string }[] = [];
  for (const t of prior) {
    if (t.source !== "server") continue;
    if (!belongs(t) || t.phase !== "done" || t.workdayNote?.scopeMismatch) {
      scoped = undefined;
      matching.length = 0;
      continue;
    }
    const q = t.question;
    if (/보고서|리포트/u.test(q)) continue;
    const d = days(q),
      l = lines(q);
    if (
      l.size === 1 &&
      d.size === 1 &&
      !d.has("invalid") &&
      !/부터|까지|[~～]|제외/u.test(q)
    ) {
      scoped = { line: [...l][0], day: [...d][0] };
    } else if (d.size || l.size || !/같은\s*라인과\s*작업일/u.test(q))
      scoped = undefined;
    const preview = t.preview,
      origins = sources(q);
    if (
      !scoped ||
      !origins.size ||
      !preview ||
      preview.noData ||
      preview.omitted ||
      preview.choices.length ||
      preview.clarification ||
      preview.checks?.length ||
      t.workdayNote?.review === "limited" ||
      t.workdayNote?.review === "unavailable" ||
      (requested.size && [...origins].some((s) => !requested.has(s)))
    )
      continue;
    const { line, day } = scoped;
    const visuals = preview.blocks.filter((b) => typeof b !== "string");
    if (
      !visuals.length ||
      !visuals.every((b) => {
        if ([...lines(b.title)].some((l) => l !== line)) return false;
        if ("type" in b)
          return (
            b.type === "chart" &&
            b.data.length &&
            b.data.every((row) =>
              Object.values(row).every(
                (value) =>
                  typeof value !== "string" ||
                  ![...lines(value)].some((l) => l !== line),
              ),
            )
          );
        if (
          b.issueList ||
          b.issueDetail ||
          b.partial ||
          !b.rows.length ||
          b.count !== b.rows.length
        )
          return false;
        return b.rows.every((row) =>
          row.every((v, i) => {
            if ([...lines(v)].some((l) => l !== line)) return false;
            if (
              /^(?:작업일자?|생산일자?|검사일자?|work_?date|work_?day)$/iu.test(
                b.headers[i].trim(),
              )
            )
              return days(v).size === 1 && days(v).has(day);
            return true;
          }),
        );
      })
    )
      continue;
    matching.push({
      id: t.id,
      line,
      day,
      key: [...origins].sort().join("+") + " " + q,
    });
  }
  const line = [...codes][0] || scoped?.line,
    day = [...dates][0] || scoped?.day;
  const latest = new Map<string, string>();
  for (const t of matching) {
    if (t.line !== line || t.day !== day) continue;
    latest.delete(t.key);
    latest.set(t.key, t.id);
  }
  return [...latest.values()].slice(-6);
}

import {
  businessPreview,
  businessCheck,
  businessText,
} from "./business-copy.mjs";
import type { LegacyPreviewCard, LegacyIssues } from "./legacy-cards";
import {
  readCard,
  readGlossaryChecks,
  choiceText,
  readClarification,
  type Clarification,
  readTaskSuggestion,
  type GlossaryCheck,
} from "./legacy-schema.mjs";
export type { GlossaryCheck } from "./legacy-schema.mjs";
type PreviewItem = ReportTable | LegacyPreviewCard;
// The webview projects a small, inert subset of report cards. Validate again
// at the desktop boundary, including receipts received after a reconnect.
export interface ReportTable {
  ref: number;
  title: string;
  headers: string[];
  rows: string[][];
  total: string[];
  note: string;
  count: number;
  partial: boolean;
  comparison?: true;
  // Built only after validating the wire payload. Never accept a photo from a table.
  issueList?: LegacyIssues;
  issueDetail?: true;
}
export interface BarView {
  label: string;
  names: string[];
  series: { label: string; values: (number | null)[]; texts: string[] }[];
  planActual?: boolean;
}
export interface GraphPreview {
  // Only the desktop's checked metric reader can supply this presentation.
  // parsePreview never accepts it from a report, model or MCP payload.
  verifiedMetrics?: { bars?: BarView };
  choices: string[];
  clarification?: Clarification;
  checks?: GlossaryCheck[];
  task?: import("./task-language").TaskSpec;
  blocks: (string | PreviewItem)[];
  omitted: boolean;
  noData: boolean;
  plain: string;
}
const label = (s: unknown) => typeof s === "string" && s.length <= 160;
const cells = (r: unknown, size: number) =>
  Array.isArray(r) && r.length === size && r.every(label);
function table(t: ReportTable) {
  return (
    t &&
    typeof t === "object" &&
    !("type" in t) &&
    !("issueList" in t) &&
    !("issueDetail" in t) &&
    Number.isSafeInteger(t.ref) &&
    t.ref >= 0 &&
    (t.comparison === undefined || t.comparison === true) &&
    label(t.title) &&
    label(t.note) &&
    Array.isArray(t.headers) &&
    t.headers.length >= 2 &&
    t.headers.length <= 14 &&
    t.headers.every(label) &&
    Array.isArray(t.rows) &&
    t.rows.length <= 100 &&
    t.rows.every((r) => cells(r, t.headers.length)) &&
    (cells(t.total, 0) || cells(t.total, t.headers.length)) &&
    typeof t.partial === "boolean" &&
    Number.isSafeInteger(t.count) &&
    t.count >= t.rows.length
  );
}
export function stripMarks(s: string) {
  return s
    .replace(/\[\[\s*카드\s*\d+\s*\]\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function placeCards(text: string, tables: PreviewItem[]) {
  const blocks: GraphPreview["blocks"] = [];
  const unused = new Set(tables);
  let from = 0;
  for (const mark of text.matchAll(/\[\[\s*카드\s*(\d+)\s*\]\]/g)) {
    const ref = Number(mark[1]);
    const card = tables.find(
      (t) => t.ref > 0 && t.ref === ref && unused.has(t),
    );
    if (!card || mark.index === undefined) continue;
    const prefix = stripMarks(text.slice(from, mark.index));
    if (prefix) blocks.push(prefix);
    blocks.push(card);
    unused.delete(card);
    from = mark.index + mark[0].length;
  }
  const rest = stripMarks(text.slice(from));
  if (rest) blocks.push(rest);
  // The report service can return an unmarked explanation plus comparison
  // cards. Keep the explanation first in the UI, clipboard and report draft.
  // Never move a card past an explicit placement instruction.
  if (
    rest &&
    unused.size === tables.length &&
    tables.some((item) => !("type" in item) && item.comparison)
  )
    return [...blocks, ...tables];
  // Match ChatMessage.vue: unnumbered NCR lists follow the narrative.
  // Explicit references stay in their original position.
  const after = (item: PreviewItem) => "type" in item && item.type === "issues";
  blocks.unshift(...[...unused].filter((item) => !after(item)));
  blocks.push(...[...unused].filter(after));
  return blocks;
}
function issuesText(card: LegacyIssues) {
  // Copy / draft only the visible business information. Photo URLs never
  // belong in a clipboard entry, a question or a generated report.
  return [
    [
      card.title,
      card.period && !card.title.includes(card.period) ? card.period : "",
      card.count,
    ]
      .filter(Boolean)
      .join(" · "),
    ...card.items.map((item) =>
      [
        [item.no, item.severity, item.status, item.title]
          .filter(Boolean)
          .join(" · "),
        item.meta,
        item.reason,
        item.sub,
      ]
        .filter(Boolean)
        .join("\n"),
    ),
    card.more_text || (card.more ? "외 " + card.more + "건" : ""),
  ]
    .filter(Boolean)
    .join("\n");
}
// Older versions of the portal sometimes return just an NCR table. Restore
// its reading view while retaining all original columns in the detail table.
function issueTables(items: PreviewItem[]) {
  const lists = items.filter(
    (b): b is LegacyIssues => "type" in b && b.type === "issues",
  );
  for (const t of items) {
    if (
      "type" in t ||
      t.comparison ||
      !/open\s*issues?|오픈\s*이슈|\bNCR\b/iu.test(t.title)
    )
      continue;
    const headers = t.headers.map((h) =>
      h.replace(/[\s_]/gu, "").toUpperCase(),
    );
    if (new Set(headers).size !== headers.length) continue;
    const col = (...names: string[]) =>
      headers.findIndex((h) => names.includes(h));
    const no = col("NCRNO", "NCR번호", "번호", "관리번호");
    const title = col("제목", "건명", "이슈명");
    const reason = col("현상", "불량현상", "현상내용");
    if (no < 0 || title < 0 || reason < 0 || !t.rows.length) continue;
    const cell = (r: string[], n: number) =>
      r[n] && r[n] !== "—" ? r[n].trim() : "";
    const ids = t.rows.map((r) => cell(r, no));
    if (
      ids.some((id) => !id) ||
      new Set(ids).size !== ids.length ||
      t.rows.some((r) => !cell(r, title))
    )
      continue;
    t.rows = t.rows.map((row) =>
      row.map((v, k) => (k === reason ? v.replace(/<br\s*\/?>/giu, "\n") : v)),
    );
    if (lists.length) {
      // Never merge records based on their position. A second, unrelated
      // table must remain visible and cannot borrow another issue's image.
      if (
        lists.some((list) =>
          ids.every((id) => list.items.some((i) => i.no === id)),
        )
      )
        t.issueDetail = true;
      continue;
    }
    const rows = t.rows.slice(0, 20);
    t.issueList = {
      type: "issues",
      ref: t.ref,
      title: t.title,
      period: "",
      count: t.count + "건",
      more: t.count - rows.length,
      more_text: "",
      items: rows.map((r, i) => ({
        no: ids[i],
        title: cell(r, title),
        reason: cell(r, reason),
        status: [cell(r, col("상태")), cell(r, col("단계"))]
          .filter(Boolean)
          .join(" · "),
        severity: cell(r, col("중요도", "등급")),
        meta: [
          cell(r, col("등록일", "등록일자")),
          cell(r, col("분류")),
          cell(r, col("라인")),
        ]
          .filter(Boolean)
          .join(" · "),
        sub: ["검출처", "귀책사", "품명", "회신기한"]
          .map((name) => {
            const value = cell(r, col(name));
            return value ? name + " " + value : "";
          })
          .filter(Boolean)
          .join(" · "),
        photo: "",
        photo_full: "",
        photo_cap: "",
      })),
    };
  }
}
export function parsePreview(
  raw: string,
  answer: string,
): GraphPreview | undefined {
  if (typeof raw !== "string" || raw.length > 65536) return;
  try {
    const {
      choices,
      clarification: followup,
      tables,
      cards = [],
      omitted,
      noData,
      checks: candidate,
      task: suggested,
    } = JSON.parse(raw);
    const task = readTaskSuggestion(suggested);
    const clarification = readClarification(
      followup,
      (s) => s === businessText(s),
    );
    if (followup !== undefined && !clarification) return;
    const validated = readGlossaryChecks(candidate);
    if (candidate !== undefined && !validated) return;
    const checks = validated?.filter(businessCheck);
    if (
      !Array.isArray(choices) ||
      choices.length > 4 ||
      !choices.every(
        (s: unknown) =>
          typeof s === "string" && s.length > 0 && s.length <= 350,
      ) ||
      !Array.isArray(tables) ||
      !Array.isArray(cards) ||
      tables.length + cards.length > 12 ||
      !tables.every(table) ||
      typeof omitted !== "boolean" ||
      typeof noData !== "boolean"
    )
      return;
    const items: PreviewItem[] = tables.slice();
    let last = -1;
    for (const { index, card } of cards) {
      const item = readCard(card);
      if (
        !item ||
        !Number.isSafeInteger(index) ||
        index <= last ||
        index > items.length
      )
        return;
      last = index;
      items.splice(index, 0, item);
    }
    if (!noData) issueTables(items);
    // Validate first. Only the projected words and the original typed card
    // references may enter rendering, report inputs, copying, and replay.
    const blocks = placeCards(
      businessText(answer),
      businessPreview(items, !omitted && !noData),
    );
    const plain = [
      ...blocks.map((t) =>
        typeof t === "string"
          ? t.replace(/\*\*([^*\r\n]{1,160})\*\*/g, "$1")
          : "type" in t
            ? t.type === "issues"
              ? issuesText(t)
              : t.type === "chart"
                ? [
                    t.title,
                    [t.x_label, t.y_label, t.unit].filter(Boolean).join(" · "),
                    ...t.data.map((row) =>
                      Object.values(row)
                        .map((v) => v ?? "—")
                        .join(" · "),
                    ),
                    t.note,
                  ]
                    .filter(Boolean)
                    .join("\n")
                : [
                    t.title,
                    ...t.sections.map((section) =>
                      [section.title, section.period, section.source]
                        .filter(Boolean)
                        .join(" · "),
                    ),
                  ].join("\n")
            : [
                t.title + (t.partial ? " (일부 표시)" : ""),
                ...[t.headers, ...t.rows, t.total]
                  .filter((r) => r.length)
                  .map((r) => r.join("  ·  ")),
                t.note,
              ]
                .filter(Boolean)
                .join("\n"),
      ),
      noData && "새로 조회된 자료가 없습니다.",
      omitted && "일부 자료는 미리보기에 포함되지 않았습니다.",
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      choices: choices.filter(
        (s: string) => choiceText(s) && s === businessText(s),
      ),
      ...(clarification ? { clarification } : {}),
      blocks,
      omitted,
      noData,
      plain,
      ...(checks?.length ? { checks } : {}),
      ...(!noData &&
      !choices.length &&
      !clarification &&
      !checks?.length &&
      task &&
      businessText(task.title) === task.title
        ? { task }
        : {}),
    };
  } catch {
    return;
  }
}

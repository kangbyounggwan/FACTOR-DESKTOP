import { computed, ref } from "vue";
import type { Turn } from "./harness-contract";
import type { LegacyChart } from "./legacy-cards";
import type { BarView, ReportTable } from "./graph-preview";

export interface ReportSection {
  enterprise?: Turn["enterprise"];
  id: string;
  title: string;
  body: string;
  quantities?: { target: number; actual: number };
  visuals?: (ReportTable | LegacyChart)[];
  bars?: BarView;
  guidance?: string[];
  description?: string;
}
export interface DraftReport {
  id: string;
  thread: string;
  title: string;
  created: number;
  sections: ReportSection[];
  notes: string;
  // Ephemeral ID of the question that grouped the sections, not a server ID.
  request?: string;
}

export const canInclude = (t: Turn) =>
  t.phase === "done" &&
  !t.scheduling &&
  !t.clarification &&
  !t.preview?.clarification &&
  !t.skill &&
  !t.workdayNote?.scopeMismatch &&
  t.workdayNote?.review !== "unavailable" &&
  !t.preview?.choices.length &&
  Boolean(t.answer.trim() || t.preview?.plain?.trim());
// Keep the locally added workday qualification in copies and local drafts.
// The server receipt and the HTML used to save a Report stay unchanged.
export function answerForExport(t: Turn): string {
  const note = t.workdayNote?.cautions.join(" ");
  if (t.workdayNote?.scopeMismatch) return note || "조회한 라인을 확인하세요.";
  return [
    t.intro,
    note && "데스크톱 확인 안내 · " + note,
    t.workdayNote?.qualifyProse &&
      "아래 리포트 원문은 위 안내와 함께 확인하세요.",
    t.preview?.plain || t.answer,
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function sectionFor(t: Turn): ReportSection {
  if (!canInclude(t)) throw Error("완료된 답변을 선택하세요.");
  const row: ReportSection = {
    id: t.id,
    ...(t.enterprise
      ? { enterprise: t.enterprise }
      : t.source === "server"
        ? { enterprise: "report" as const }
        : {}),
    title: t.question,
    body: answerForExport(t),
  };
  if (
    (t.source === "server" ||
      t.enterprise === "company" ||
      (t.enterprise === "gateway" && t.preview?.verifiedMetrics)) &&
    t.preview?.blocks?.length &&
    !t.preview.omitted &&
    !t.preview.noData &&
    t.workdayNote?.review !== "limited"
  ) {
    const visuals: (ReportTable | LegacyChart)[] = [];
    const strings: string[] = [];
    let complete = true;
    for (const block of t.preview.blocks) {
      if (typeof block === "string") {
        strings.push(block);
        continue;
      }
      if ("type" in block) {
        if (block.type !== "chart") {
          complete = false;
          break;
        }
        const {
          type,
          ref,
          title,
          kind,
          unit,
          x_label,
          y_label,
          note,
          grouped,
          data,
        } = block;
        visuals.push({
          type,
          ref,
          title,
          kind,
          unit,
          x_label,
          y_label,
          note,
          grouped,
          data: data.map((point) => ({ ...point })),
        });
      } else {
        if (
          block.issueList ||
          block.issueDetail ||
          block.partial ||
          block.count !== block.rows.length
        ) {
          complete = false;
          break;
        }
        const { ref, title, headers, rows, total, note, count, partial } =
          block;
        visuals.push({
          ref,
          title,
          headers: [...headers],
          rows: rows.map((r) => [...r]),
          total: [...total],
          note,
          count,
          partial,
        });
      }
    }
    if (complete && visuals.length) {
      row.visuals = visuals;
      const bars =
        t.enterprise === "gateway" && t.preview.verifiedMetrics?.bars;
      if (bars)
        row.bars = {
          label: bars.label,
          names: [...bars.names],
          series: bars.series.map(({ label, values, texts }) => ({
            label,
            values: [...values],
            texts: [...texts],
          })),
        };
      row.guidance = t.workdayNote?.cautions.slice() ?? [];
      row.description = t.workdayNote?.qualifyProse
        ? ""
        : [t.intro, ...strings].filter(Boolean).join("\n\n").trim();
    }
  }
  if (t.source === "local" && t.result && typeof t.result === "object") {
    const { target, actual } = t.result as Record<string, unknown>;
    if (
      typeof target === "number" &&
      Number.isSafeInteger(target) &&
      target > 0 &&
      typeof actual === "number" &&
      Number.isSafeInteger(actual) &&
      actual >= 0
    ) {
      row.quantities = { target, actual };
    }
  }
  return row;
}
export const draftTitle = (d: DraftReport) =>
  d.title.trim() || "제목 없는 보고서";
export const hasContent = (d: DraftReport) =>
  !!(d.sections.length || d.notes.trim() || d.title.trim());
export function useReportDrafts() {
  // The same lifetime as the desktop conversation. No browser storage, remote
  // save or telemetry. Only include answers selected by the user.
  const list = ref<DraftReport[]>([]);
  const selected = ref("");
  const entries = computed(() => list.value.filter(hasContent));
  const current = computed(() =>
    list.value.find((d) => d.id === selected.value),
  );
  function start(thread: string) {
    const existing = list.value.find(
      (d) => d.thread === thread && !hasContent(d),
    );
    if (existing) selected.value = existing.id;
    else {
      const id = crypto.randomUUID();
      list.value.unshift({
        id,
        thread,
        created: Date.now(),
        title: "",
        sections: [],
        notes: "",
      });
      selected.value = id;
    }
    return current.value!;
  }
  function include(thread: string, turn: Turn) {
    const section = sectionFor(turn);
    const doc =
      current.value?.thread === thread ? current.value : start(thread);
    if (!doc.title.trim() && !doc.notes.trim() && !doc.sections.length) {
      doc.title = section.quantities ? "생산 실적 보고서" : "업무 보고서";
    }
    if (!doc.sections.some((item) => item.id === section.id))
      doc.sections.push(section);
    return doc;
  }
  function collect(thread: string, request: Turn, turns: Turn[]) {
    const previous = list.value.find(
      (d) => d.thread === thread && d.request === request.id,
    );
    if (previous) {
      selected.value = previous.id;
      return previous;
    }
    const sections = turns
      .filter((t) => request.reportInputs?.includes(t.id) && canInclude(t))
      .map(sectionFor)
      .filter((s) => s.visuals?.length);
    if (!sections.length) return;
    const doc = start(thread);
    doc.request = request.id;
    doc.title = "대화 자료 모음";
    doc.sections = sections;
    return doc;
  }
  function restore(thread: string) {
    selected.value =
      list.value.find((d) => d.thread === thread && hasContent(d))?.id || "";
  }
  function remove(id: string) {
    list.value = list.value.filter((d) => d.id !== id);
    if (id === selected.value) selected.value = "";
  }
  function forget(target: NonNullable<Turn["enterprise"]>) {
    // A mixed draft may also contain notes or a renamed title copied from the
    // revoked source. Discard that document, keeping unrelated drafts.
    for (const doc of list.value)
      if (doc.sections.some((section) => section.enterprise === target))
        remove(doc.id);
  }
  function reset() {
    selected.value = "";
    list.value = [];
  }
  return {
    list,
    entries,
    current,
    selected,
    include,
    collect,
    restore,
    start,
    remove,
    forget,
    reset,
  };
}

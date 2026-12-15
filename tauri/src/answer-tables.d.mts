import type { ReportTable } from "./graph-preview";

export function answerBlocks(text: string): (string | ReportTable)[];
export function answerSections(text: string): (string | null)[];

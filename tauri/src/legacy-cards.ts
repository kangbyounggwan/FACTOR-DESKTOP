export const chartKinds = [
  "line",
  "area",
  "column",
  "bar",
  "pie",
  "scatter",
  "histogram",
  "boxplot",
  "donut",
] as const;

export interface LegacyChart {
  type: "chart";
  ref: number;
  title: string;
  kind: (typeof chartKinds)[number];
  unit: string;
  x_label: string;
  y_label: string;
  note: string;
  grouped: boolean;
  data: Record<string, number | string | null>[];
}
export interface LegacyDocument {
  type: "chat_report";
  ref: number;
  id: string;
  title: string;
  madeAt: string;
  sections: { title: string; period: string; source: string }[];
}
export type LegacyCard = LegacyChart | LegacyDocument;

export interface LegacyIssue {
  no: string;
  title: string;
  severity: string;
  status: string;
  meta: string;
  sub: string;
  reason: string;
  photo: string;
  photo_full: string;
  photo_cap: string;
}

export interface LegacyIssues {
  type: "issues";
  ref: number;
  title: string;
  period: string;
  count: string;
  items: LegacyIssue[];
  more: number;
  more_text: string;
}

export type LegacyPreviewCard = LegacyCard | LegacyIssues;

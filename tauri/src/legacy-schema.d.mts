import type { LegacyPreviewCard } from "./legacy-cards";
export function readTaskSuggestion(
  value: unknown,
): import("./task-language").TaskSpec | undefined;
export function readCard(value: unknown): LegacyPreviewCard | undefined;
export function projectCard(value: unknown): LegacyPreviewCard | undefined;
export function validDocumentId(value: unknown): value is string;
export function photoAddress(value: unknown): string;
export interface GlossaryCheck {
  kind: "term" | "join";
  subject: string;
  question: string;
  detail: string;
}
export function projectGlossaryChecks(
  card: unknown,
): GlossaryCheck[] | undefined;
export function readGlossaryChecks(value: unknown): GlossaryCheck[] | undefined;
export type Clarification = {
  date: string | null;
  options: { label: string; value: string; hint: string }[];
  replace: string;
};
export function choiceText(value: unknown, limit?: number): value is string;
export function readClarification(
  input: unknown,
  allowed?: (s: string) => boolean,
): Clarification | undefined;
export function projectClarification(
  value: unknown,
  allowed?: (s: string) => boolean,
): Clarification | undefined;
export function clarificationDraft(
  input: Clarification,
  question: string,
  index: number | undefined,
  date: string,
  today: string,
): string | undefined;
export function glossaryDraft(
  check: GlossaryCheck,
  answer: "yes" | "no" | "other",
  input?: string,
): string | undefined;

export function projectCompanyPreview(
  cards: unknown,
  clarification: unknown,
): string;

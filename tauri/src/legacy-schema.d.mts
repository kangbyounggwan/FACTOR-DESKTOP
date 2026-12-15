import type { LegacyPreviewCard } from "./legacy-cards";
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
export function glossaryDraft(
  check: GlossaryCheck,
  answer: "yes" | "no" | "other",
  input?: string,
): string | undefined;

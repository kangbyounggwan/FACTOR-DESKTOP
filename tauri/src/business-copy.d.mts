import type { GlossaryCheck } from "./legacy-schema.mjs";

export function businessText(input: string, streaming?: boolean): string;
export function publicStep(value: string): string;
export function businessCheck(check: GlossaryCheck): boolean;
export function businessCard<T>(value: T): T;
export function businessPreview<T>(items: T[], complete: boolean): T[];
export function referenceHeading(value: unknown): string;
export function referenceCell(value: string, heading: string): string;

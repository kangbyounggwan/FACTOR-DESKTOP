import type { Entry } from "./api";
export type Authentication =
  "local" | "public" | "bearer" | "oauth" | "client" | "tenant" | "factor";
export interface CatalogItem {
  readonly id: string;
  readonly group: string;
  readonly name: string;
  readonly summary: string;
  readonly keywords: string;
  readonly auth: Authentication;
  readonly endpoint: string | null;
  readonly reference: string | null;
  readonly requirement: string;
}
export type CatalogAction =
  | { kind: "select"; index: number; label: string }
  | { kind: "form"; label: string }
  | { kind: "info"; label: string };
export type AvailablePlugin = {
  item: CatalogItem;
  action: Exclude<CatalogAction, { kind: "info" }> | { kind: "account" };
};
export const catalog: readonly CatalogItem[];
export function managed(id: string): boolean;
export const groups: readonly string[];
export const authNames: Readonly<Record<Authentication, string>>;
export function filterCatalog(
  query?: string,
  group?: string,
  rows?: readonly CatalogItem[],
): CatalogItem[];
export function catalogAction(
  item: CatalogItem,
  entries: readonly Entry[],
  enterprise: boolean,
  policyStatus?: string,
): CatalogAction;
export function validAccount(link: unknown): boolean;
export function approvalCatalog(
  entries: readonly Entry[],
  enterprise: boolean,
  policyStatus?: string,
  links?: readonly { service: string; state: string; account?: string }[],
): AvailablePlugin[];

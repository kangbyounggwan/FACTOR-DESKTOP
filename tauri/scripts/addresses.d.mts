import type { Endpoints } from '../src/api'
export type Field = keyof Endpoints
export class EndpointError extends Error {}
export const fields: readonly Field[]
export const names: Record<Field, string>
export function address(value: unknown, prefix?: boolean): string | null
export function validate(data: Partial<Record<Field, unknown>>): {
  values: Endpoints | null
  errors: Partial<Record<Field, string>>
}
export function parseAddresses(text: string): Endpoints

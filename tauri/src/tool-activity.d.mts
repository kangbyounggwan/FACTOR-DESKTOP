export type ActivityKind =
  "integration" | "command" | "read" | "write" | "tool";
export type ActivityState =
  "observed" | "running" | "completed" | "failed" | "cancelled" | "uncertain";
export type LocalOrigin = "builtin" | "mcp" | "field" | "claude" | "factor";
export interface Activity {
  key: string;
  name: string;
  kind: ActivityKind;
  origin: LocalOrigin | "report";
  state: ActivityState;
  detail?: string;
  start?: number;
  elapsed?: number;
}
export interface ActivityLog {
  items: Activity[];
  limited: boolean;
}
export type ActivityEvent =
  | (Pick<Activity, "kind" | "name" | "state"> & {
      id?: string;
      skill?: string;
    })
  | { limited: true };
export function projectTrace(payload: unknown): ActivityEvent | undefined;
export function traceStep(payload: unknown): string;
export function tracePacket(
  payload: unknown,
  ids: Map<string, string>,
): string | undefined;
export function traceFromPacket(text: unknown): ActivityEvent | undefined;
export function addTrace(
  log: ActivityLog | undefined,
  event: ActivityEvent | undefined,
  now?: number,
  origin?: LocalOrigin | "report",
): ActivityLog | undefined;
export function startLocal(
  log: ActivityLog | undefined,
  origin: LocalOrigin,
  name: string,
  args?: unknown,
  now?: number,
): ActivityLog;
export function closeCalls(
  log: ActivityLog | undefined,
  outcome: string,
  now?: number,
): ActivityLog | undefined;
export function stateName(state: ActivityState): string;
export function toolLabel(name: string): string | undefined;
export function activityTitle(item: Activity): string;
export function activitySource(item: Activity): string;
export function summarize(log: ActivityLog): string;

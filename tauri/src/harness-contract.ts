export type Phase =
  | "planning"
  | "setup"
  | "login"
  | "approval"
  | "confirming"
  | "running"
  | "streaming"
  | "done"
  | "failed"
  | "cancelled"
  | "uncertain";
export interface Step {
  label: string;
  state: "pending" | "active" | "done" | "failed" | "cancelled" | "uncertain";
}
export interface Turn {
  seohan?: "setup" | "seohan_catalog" | "seohan_query" | "seohan_detail";
  followup?: string;
  timing?: import("./chat-timing").ChatTiming;
  reattached?: boolean;
  id: string;
  question: string;
  answer: string;
  preview?: import("./graph-preview").GraphPreview;
  reportInputs?: string[];
  workdayNote?: import("./answer-insights").AnswerInsight;
  intro?: string;
  phase: Phase;
  source: "none" | "local" | "server" | "mcp" | "claude";
  steps: Step[];
  activity?: import("./tool-activity.mjs").ActivityLog;
  approval?: {
    kind?: "send" | "tool";
    login?: string;
    title: string;
    detail: string;
    destination: string;
    arguments: Record<string, unknown>;
  };
  result?: unknown;
  created: number;
}
export interface Thread {
  id: string;
  title: string;
  draft: string;
  turns: Turn[];
}
export interface Harness {
  threads: Thread[];
  current: Thread;
  active: Turn | null;
  busy: boolean;
  authenticated: boolean;
  generation: number;
  endSession: () => Promise<void>;
  error: string;
  notice: string;
  send: (question: string) => Promise<void>;
  decide: (approved: boolean) => Promise<void>;
  cancel: () => Promise<void>;
  newChat: () => void;
  select: (threadId: string) => void;
  clear: () => void;
}
// src/harness.ts exports useHarness(profile:Ref<Profile|undefined>, openLogin:()=>Promise<void>): Harness
// Returns a Vue reactive object, NOT nested refs. New chats are memory-only.

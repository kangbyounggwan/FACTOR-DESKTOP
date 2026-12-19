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
  /** Login affiliation when sent. Used only to fence same-thread history. */
  workScope?: string;
  /** Only turns eligible for reuse across FACTOR conversations get this key. */
  contextScope?: string;
  learning?: import("./work-context").Suggestion;
  clarification?: import("./clarification").Clarifying;
  clarifiedBy?: string;
  /** The turn graph accepted this user turn as the opening topic or its detail. */
  titleSource?: "question" | "task";
  seohan?: "setup" | "seohan_catalog" | "seohan_query" | "seohan_detail";
  followup?: string;
  taskAction?: import("./task-language").TaskAction;
  scheduling?: boolean;
  skill?: import("./skills/knowledge").SkillResult;
  needsConnector?: boolean;
  // Claude in the chat box needs AI 공급자 계정 first.
  needsAccount?: boolean;
  // Who answered an "account" turn when it was not Claude Code, as its
  // header says it: "MonoGPT · gpt-5".
  via?: string;
  enterprise?: "company" | "report" | "gateway";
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
  // "account": answered by the user's own Claude Code (AI 공급자 계정).
  // "run": a run of the automation of the conversation, and nothing more.
  source:
    | "none"
    | "factor"
    | "local"
    | "server"
    | "mcp"
    | "claude"
    | "account"
    | "run";
  // In the conversation of an automation: the run this turn shows, by its
  // journal record once that is known; the run a question and its answer
  // are kept under; the run whose result the question carries to the AI.
  run?: { session: string; automation: string; scheduled: boolean };
  about?: string;
  share?: string;
  // A question about a run's result sent to FACTOR's own chat, which does
  // not read it: the turn offers to ask the user's AI account instead.
  askAccount?: boolean;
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
  target?: import("./factor-chat").ChatTarget;
  // The automation whose conversation this is, and whether questions in it
  // carry its latest result to the user's AI account (on until turned off).
  automation?: string;
  share?: boolean;
  savedDrafts?: Partial<Record<import("./factor-chat").ChatTarget, string>>;
  id: string;
  title: string;
  draft: string;
  turns: Turn[];
}
// The user's own Claude Code answering the chat box (agent-link.ts).
export interface ClaudeClient {
  // `read` gets each company data read of the answer as it starts and ends.
  // `unread`: the answer was to read company data and could not.
  ask(
    t: Turn,
    conversation: string,
    delta: (text: string) => void,
    read?: (event: import("./tool-activity.mjs").ActivityEvent) => void,
  ): Promise<{ text: string; unread?: boolean; unshared?: boolean }>;
  // Whether the next answer may read company data, for its time limit.
  reads?(): boolean;
  stop(id: string): Promise<void>;
  problem(e: unknown): { line: string; setup: boolean; cancelled: boolean };
  // Who answers the turn, for its status lines; Claude when not given.
  name?(t: Turn): string;
}
export interface Harness {
  threads: Thread[];
  current: Thread;
  active: Turn | null;
  busy: boolean;
  authenticated: boolean;
  generation: number;
  endSession: () => Promise<void>;
  forgetCompany: (target: "company" | "report" | "gateway") => void;
  autoCompany: string;
  stopCompanyRouting: () => void;
  error: string;
  notice: string;
  send: (question: string) => Promise<void>;
  decide: (approved: boolean) => Promise<void>;
  cancel: () => Promise<void>;
  changeTarget: (target: import("./factor-chat").ChatTarget) => void;
  newChat: () => void;
  select: (threadId: string) => void;
  // A conversation kept outside the recent list: an automation's.
  open: (thread: Thread) => void;
  clear: () => void;
}
// What the conversation of an automation asks of its run (skills/conversation.ts).
export type RunAsk =
  | {
      kind: "run";
      conditions: import("./skills/conditions").Condition[];
      // What the user asked besides: answered once the run is over.
      rest: string;
    }
  // Carried out at once, or refused, and told in a line.
  | { kind: "done"; text: string };
export interface RunChat {
  threads(): Iterable<Thread>;
  take(question: string, thread: Thread): RunAsk | undefined;
  // "" once the run is on its way, else why not.
  start(
    turn: Turn,
    thread: Thread,
    conditions: import("./skills/conditions").Condition[],
  ): Promise<string>;
  ended(turn: Turn, alive: () => boolean): Promise<void>;
  share(thread: Thread): string | undefined;
  said(turn: Turn, thread: Thread): void;
}
// src/harness.ts exports useHarness(profile:Ref<Profile|undefined>, openLogin:()=>Promise<void>): Harness
// Returns a Vue reactive object, NOT nested refs. New chats are memory-only.

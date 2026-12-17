import {
  answerSuggestion,
  taskProblem,
  taskEvidence,
  understandTask,
  taskListRequest,
  type TaskSpec,
} from "./task-language";
import type { TodayState } from "./today";
import type { Turn } from "./harness-contract";
import type { TaskResult, Decision } from "./task-graph";

export function chatTasks(
  today: TodayState,
  reveal: (id: string) => void,
  revealList?: () => void,
) {
  async function run(
    intent: Decision,
    allowed: () => boolean,
  ): Promise<TaskResult> {
    // Load the local task tools only when selected by the turn graph.
    try {
      const { runTask } = await import("./task-graph");
      const result = await runTask(today, intent, allowed);
      if (allowed() && result.listed) revealList?.();
      if (allowed() && result.action?.id) reveal(result.action.id);
      return result;
    } catch {
      throw new Error(
        "할 일을 확인하지 못했습니다. 오른쪽 목록을 확인한 뒤 다시 시도해 주세요.",
      );
    }
  }
  return {
    plan(turn: Turn, previous: Turn | undefined) {
      const prior =
        previous?.phase === "done"
          ? (previous.taskAction?.task ?? previous.question)
          : undefined;
      const intent =
        taskListRequest(turn.question) ??
        understandTask(turn.question, new Date(turn.created), prior);
      if (intent.kind === "pass") return;
      const { personal, read } = taskEvidence(turn.question);
      return {
        personal: intent.kind === "list" || personal,
        read: intent.kind !== "list" && read,
        execute: (allowed: () => boolean) => run(intent, allowed),
      };
    },
    suggestion(answer: string, structured?: TaskSpec) {
      const now = new Date();
      const task = structured ?? answerSuggestion(answer, now);
      if (task && (task.record || taskProblem(task, now))) return;
      if (task) return { task, status: "proposed" as const };
    },
    confirm(task: TaskSpec, allowed: () => boolean) {
      return run({ kind: "add", task: { ...task } }, allowed);
    },
  };
}
export type ChatTasks = ReturnType<typeof chatTasks>;

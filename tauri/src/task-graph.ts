// Browser-only LangGraph. There is no model key, remote executor, callback
// tracer, memory saver or filesystem tool. A quote in an answer can only
// reach the review node. Approval is a new command from the local UI.
import { Annotation, END, START, StateGraph } from "@langchain/langgraph/web";
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import {
  taskProblem,
  type Intent,
  type TaskListRequest,
  type TaskAction,
  type TaskSpec,
} from "./task-language";
import { dayOf, findOccurrence, type TodayState } from "./today";

const schema = z.strictObject({
  title: z.string().trim().min(1).max(160),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^(?:|(?:[01]\d|2[0-3]):[0-5]\d)$/),
  daily: z.boolean(),
  record: z.literal(true).optional(),
});
export const taskToolName = "add_today_task";
export type Decision = Exclude<Intent, { kind: "pass" }> | TaskListRequest;
export type TaskResult = {
  message: string;
  action?: TaskAction;
  ran?: boolean;
  listed?: boolean;
};
const State = Annotation.Root({
  intent: Annotation<Decision>(),
  result: Annotation<TaskResult>(),
});
function expired() {
  return new Error("일정 요청이 만료됐습니다. 다시 요청해 주세요.");
}

// The store and the authorization check live in the closure, never in the
// serialized state. The arguments of a tool call cannot choose an account.
export function taskGraph(
  today: TodayState,
  allowed: () => boolean,
  now: () => Date = () => new Date(),
) {
  const add = tool(
    async (input: TaskSpec) => {
      if (!allowed()) throw expired();
      const task = { ...input };
      const error = taskProblem(task, now());
      if (error)
        return { task, status: "proposed", error } satisfies TaskAction;
      const existing = findOccurrence(
        today.items.value,
        task.title,
        task.time,
        task.date,
        task.daily,
      );
      if (existing)
        return {
          task,
          status: "duplicate",
          id: existing.id,
        } satisfies TaskAction;
      // Recheck both the account lifetime and duplicates in add(). No await
      // between this guard and the single point of mutation.
      if (!allowed()) throw expired();
      const issue = today.add(
        task.title,
        task.time,
        task.daily,
        task.date,
        task.record,
      );
      if (issue)
        return { task, status: "proposed", error: issue } satisfies TaskAction;
      return {
        task,
        status: "added",
        id: today.items.value[0].id,
      } satisfies TaskAction;
    },
    {
      name: taskToolName,
      description:
        "사용자가 등록을 요청하거나 확인한 할 일 한 건을 오늘 할 일에 추가합니다.",
      schema,
    },
  );

  const list = tool(
    async ({ day }: { day: TaskListRequest["day"] }) => {
      if (!allowed()) throw expired();
      const clock = new Date(now());
      if (today.loading.value || today.day.value !== dayOf(clock))
        return "일정을 불러오는 중입니다. 잠시 후 목록을 다시 확인해 주세요.";
      if (today.storageIssue.value)
        return "일정을 모두 불러왔는지 확인할 수 없습니다. 할 일 목록에서 저장 상태를 확인해 주세요.";
      const rows = today.items.value;
      if (day === "tomorrow") {
        clock.setDate(clock.getDate() + 1);
        const date = dayOf(clock);
        const recurring = rows.filter(
          (t) => t.daily && t.firstOn <= date,
        ).length;
        const planned = rows.filter(
          (t) => !t.daily && t.firstOn === date && !t.completedOn,
        ).length;
        if (!planned && !recurring) return "내일로 등록된 일정이 없습니다.";
        return (
          "내일 일정은 " +
          (planned + recurring) +
          "건입니다." +
          (recurring ? " 이 중 " + recurring + "건은 매일 반복됩니다." : "")
        );
      }
      // Match the sidebar, including unfinished carry-overs and past records.
      const current = rows.filter((t) => t.firstOn <= today.day.value);
      const done = current.filter((t) => t.completedOn).length;
      return current.length
        ? "오늘 할 일은 " +
            current.length +
            "건입니다. 완료 " +
            done +
            "건, 남은 일 " +
            (current.length - done) +
            "건입니다."
        : "오늘 할 일 목록이 비어 있습니다.";
    },
    {
      name: "list_today_tasks",
      description:
        "로그인한 사용자의 오늘 또는 내일 일정 건수만 이 기기에서 확인합니다.",
      schema: z.strictObject({ day: z.enum(["today", "tomorrow"]) }),
    },
  );
  return new StateGraph(State)
    .addNode("validate", ({ intent }) => {
      if (!allowed()) throw expired();
      if (intent.kind === "clarify")
        return { result: { message: intent.text } };
      if (intent.kind === "list") return { intent };
      const parsed = schema.safeParse(intent.task);
      const message = parsed.success
        ? taskProblem(parsed.data, now())
        : "일정 제목, 날짜와 시각을 확인해 주세요.";
      return message ? { result: { message } } : { intent };
    })
    .addNode("review", ({ intent }) => {
      if (intent.kind !== "suggest") throw expired();
      return {
        result: {
          message: intent.task.record
            ? "이미 지난 시각입니다. 알림 없이 완료된 일정으로 기록할까요?"
            : "이 일정을 오늘 할 일에 추가할까요?",
          action: { task: intent.task, status: "proposed" as const },
        },
      };
    })
    .addNode("list_today_tasks", async ({ intent }) => {
      if (intent.kind !== "list" || !allowed()) throw expired();
      const message = await list.invoke({ day: intent.day });
      if (!allowed()) throw expired();
      return { result: { message, listed: true, ran: true } };
    })
    .addNode("add_today_task", async ({ intent }) => {
      if (intent.kind !== "add" || !allowed()) throw expired();
      const action: TaskAction = await add.invoke(intent.task);
      return {
        result: {
          ran: true,
          message: action.error
            ? "일정을 확인해 주세요."
            : action.status === "duplicate"
              ? "같은 일정이 있습니다."
              : "오늘 할 일",
          action,
        },
      };
    })
    .addEdge(START, "validate")
    .addConditionalEdges(
      "validate",
      (s) =>
        s.result
          ? END
          : s.intent.kind === "list"
            ? "list_today_tasks"
            : s.intent.kind === "add"
              ? "add_today_task"
              : "review",
      [END, "list_today_tasks", "add_today_task", "review"],
    )
    .addEdge("list_today_tasks", END)
    .addEdge("review", END)
    .addEdge("add_today_task", END)
    .compile();
}
export async function runTask(
  today: TodayState,
  intent: Decision,
  allowed: () => boolean,
): Promise<TaskResult> {
  const { result } = await taskGraph(today, allowed).invoke(
    { intent },
    { recursionLimit: 5 },
  );
  return result;
}

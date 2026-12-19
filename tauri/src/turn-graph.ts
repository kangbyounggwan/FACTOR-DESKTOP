import { Annotation, END, START, StateGraph } from "@langchain/langgraph/web";
import type { ChatTarget } from "./factor-chat";

// Only decisions travel through the graph. In particular no user messages,
// company identity, tokens, tools or executable callbacks enter graph state.
export type TurnFacts = {
  target: ChatTarget;
  origin: "user" | "option" | "business-reply";
  automation?: "run" | "thread";
  data: boolean;
  gateway: "none" | "setup" | "legacy";
  task: "none" | "personal" | "candidate";
  read: boolean;
  skill: boolean;
  builtin: boolean;
  opening: boolean;
  detail: boolean;
};

type Route =
  | ChatTarget
  | "business-reply"
  | "blocked-option"
  | "run"
  | "ask-account"
  | "review"
  | "setup-gateway"
  | "task"
  | "clarify"
  | "skill"
  | "builtin";
type Topic = "open" | "refine" | "task" | "keep";
const State = Annotation.Root({
  facts: Annotation<TurnFacts>(),
  route: Annotation<Route | "pending">(),
  topic: Annotation<Topic>(),
});

// Bind replies before considering tools. A generated option is never
// authority to read corporate data or run a local command.
function bind(f: TurnFacts): Route | "pending" {
  if (f.origin === "business-reply") return "business-reply";
  if (f.origin === "option") return f.data ? "blocked-option" : "factor";
  return "pending";
}

function arbitrate(f: TurnFacts): Route | "pending" {
  if (f.automation === "run") return "run";
  if (f.skill) return "skill";
  if (f.task === "personal") return f.read && f.data ? "clarify" : "task";
  if (f.builtin) return "builtin";
  // A date plus a generic write verb can describe a formatting instruction.
  // A read proceeds to the normal channel gates. A genuine conflict has no
  // side effect until the user supplies a destination.
  if (f.task === "candidate" && !f.read) return f.data ? "clarify" : "task";
  return "pending";
}

function channel(f: TurnFacts): Route {
  if (f.target === "claude") return "claude";
  // Never turn a question about a local run into an automatic company read.
  if (f.automation === "thread" && f.target === "factor" && f.data)
    return "ask-account";
  if (f.gateway === "setup") return "setup-gateway";
  if (f.gateway === "legacy") return "gateway";
  if (f.target === "factor" && f.data) return "review";
  return f.target;
}

function topic(f: TurnFacts, route: Route | "pending"): Topic {
  if (f.automation) return "keep";
  if (route === "task" && (f.opening || f.detail)) return "task";
  if (f.opening) return "open";
  if (f.origin === "user" && f.detail && route === "factor") return "refine";
  return "keep";
}

// Compile once, invoke with fresh state per turn. Side effects are dispatched
// once by the owner of the active turn, after checking its lifetime again.
const graph = new StateGraph(State)
  .addNode("context", ({ facts }) => ({ route: bind(facts) }))
  .addNode("tools", ({ facts }) => ({ route: arbitrate(facts) }))
  .addNode("channel", ({ facts }) => ({ route: channel(facts) }))
  .addNode("title", ({ facts, route }) => ({ topic: topic(facts, route) }))
  .addEdge(START, "context")
  .addConditionalEdges(
    "context",
    ({ route }) => (route === "pending" ? "tools" : "title"),
    ["tools", "title"],
  )
  .addConditionalEdges(
    "tools",
    ({ route }) => (route === "pending" ? "channel" : "title"),
    ["channel", "title"],
  )
  .addEdge("channel", "title")
  .addEdge("title", END)
  .compile();

export async function planTurn(
  facts: TurnFacts,
): Promise<{ route: Route; topic: Topic }> {
  const { route, topic } = await graph.invoke({ facts }, { recursionLimit: 7 });
  if (!route || route === "pending" || !topic)
    throw new Error("질문을 처리할 경로를 확인하지 못했습니다.");
  return { route, topic };
}

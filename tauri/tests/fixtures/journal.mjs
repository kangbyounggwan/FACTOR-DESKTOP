import { createHash } from "node:crypto";

// Mirror the Python journal. Deterministic key ordering matters for read claims.
export const sha = (text) => createHash("sha256").update(text).digest("hex");
const ordered = (v) =>
  Array.isArray(v)
    ? v.map(ordered)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, ordered(v[k])]),
        )
      : v;
export const canonical = (v) => JSON.stringify(ordered(v));
export const message = (text) => ({ type: "text", payload: { text } });
export const bytes = (lines) =>
  lines.map((line) => "data: " + line + "\n\n").join("");
export function frames(
  turn,
  conversation,
  items = [message("37"), message("개")],
) {
  const list = [{ type: "start", payload: { version: 3 } }, ...items].map(
    (item, i) => ({
      harness: 3,
      turn_id: turn,
      conversation_id: conversation,
      step_id: i + 1,
      attempt_id: 1,
      seq: i + 1,
      ...item,
      ...(item.type === "desktop_tool_call"
        ? {
            call_id: item.payload.callId,
            call_hash: sha(canonical(item.payload)),
          }
        : {}),
    }),
  );
  const data = list.map(canonical);
  const seq = list.length + 1;
  const end = canonical({
    harness: 3,
    turn_id: turn,
    conversation_id: conversation,
    step_id: seq,
    attempt_id: 1,
    seq,
    type: "done",
    payload: { status: "completed", sha256: sha(data.join("\n") + "\n") },
  });
  return [...data, end, "[DONE]"];
}

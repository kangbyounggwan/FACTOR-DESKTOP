// The conversation of an automation: one per automation among the recent
// conversations, made of its runs and of what the user said about them.
// Each run is a turn of it, started by hand, on its schedule or by a
// message, in the order the runs started. A message that asks to run the
// automation, stop it or answer its question goes to the run and nowhere
// else; one that asks about what it read is answered by the model the user
// picked, with the latest result once the user allowed that. What was said
// is kept with the run it followed, sealed on this PC in the journal.
import { reactive, shallowReactive, watch } from "vue";
import type { RunChat, RunAsk, Thread, Turn } from "../harness-contract";
import { started } from "../chat-timing";
import {
  choiceNames,
  live,
  runOf,
  type Head,
  type Session,
  type Talk,
  type Sessions,
} from "./automation";
import {
  fieldsOf,
  intentOf,
  resolve,
  type Condition,
  type Field,
} from "./conditions";
import type { Studio } from "./store";

const seenKey = "factor.run-chat-seen";
function readSeen(): Record<string, string> {
  try {
    const kept = JSON.parse(localStorage.getItem(seenKey) ?? "{}");
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
  } catch {
    return {};
  }
}
/** What a message asked for over what the automation keeps: a day or a field
 * it names takes the place of the kept one of its kind or name. */
export function merged(
  kept: readonly Condition[],
  asked: readonly Condition[],
) {
  const same = (a: Condition, b: Condition) =>
    a.kind === b.kind &&
    (a.kind === "days" ||
      (b.kind === "field" &&
        a.name.replace(/\s+/gu, "") === b.name.replace(/\s+/gu, "")));
  return [
    ...kept.filter((k) => !asked.some((a) => same(a, k))),
    ...asked,
  ].slice(0, 6);
}
// A turn that came back from the journal reads as an answer that is over.
const told = (): Turn["timing"] => ({
  ...started(),
  start: -1e9,
  text: 0,
  end: 0,
});

export function useRunChats(o: {
  studio: Studio;
  sessions: Sessions;
  // The source a new conversation of an automation asks first.
  target: () => Thread["target"];
}) {
  const { studio, sessions } = o;
  const runs = studio.runs;
  const threads = reactive(new Map<string, Thread>());
  // Records read for the conversations, by run.
  const records = shallowReactive(new Map<string, Session>());
  // The run of each automation last seen in its conversation.
  const seen = reactive<Record<string, string>>(readSeen());
  const talked = new Set<string>();
  let listed = false;

  function nameOf(automation: string, fallback = "") {
    return (
      studio.db.automations?.find((a) => a.id === automation)?.name ?? fallback
    );
  }
  function thread(automation: string, name = "") {
    let t = threads.get(automation);
    if (!t) {
      t = reactive<Thread>({
        id: crypto.randomUUID(),
        title: nameOf(automation, name) || "자동화",
        draft: "",
        turns: [],
        target: o.target(),
        automation,
      });
      threads.set(automation, t);
    }
    return t;
  }
  const at = (t: Thread, turn: Turn) => {
    const i = t.turns.findIndex((x) => x.created > turn.created);
    if (i < 0) t.turns.push(turn);
    else t.turns.splice(i, 0, turn);
  };
  // A run of the journal takes the turn that asked for it, or a turn of
  // its own at its place.
  function place(t: Thread, head: Head) {
    if (t.turns.some((x) => x.run?.session === head.id)) return;
    const waiting = t.turns.find(
      (x) => x.run && !x.run.session && x.created <= head.started + 2000,
    );
    if (waiting?.run) {
      waiting.run.session = head.id;
      return;
    }
    at(t, {
      id: crypto.randomUUID(),
      question: "",
      answer: "",
      phase: "done",
      source: "run",
      steps: [],
      created: head.started,
      run: {
        session: head.id,
        automation: head.automationId,
        scheduled: head.scheduled,
      },
    });
  }
  const liveSession = () =>
    live(runs.state.live) ? (runs.state.live.session ?? "") : "";
  function sync() {
    const list = sessions.state.list;
    const by = new Map<string, Head[]>();
    for (const head of list)
      by.set(head.automationId, [...(by.get(head.automationId) ?? []), head]);
    for (const [automation, heads] of by) {
      const t = thread(automation, heads[0].name);
      t.title = nameOf(automation, heads[0].name) || t.title;
      for (const head of [...heads].reverse()) place(t, head);
    }
    if (!listed) return;
    // A run deleted, or let go by the journal, leaves with what was said
    // under it.
    const kept = new Set(list.map((h) => h.id));
    const going = liveSession();
    for (const t of threads.values()) {
      const gone = new Set(
        t.turns.flatMap((x) =>
          x.run?.session && !kept.has(x.run.session) && x.run.session !== going
            ? [x.run.session]
            : [],
        ),
      );
      if (!gone.size) continue;
      t.turns = t.turns.filter(
        (x) =>
          !(x.run?.session && gone.has(x.run.session)) &&
          !(x.about && gone.has(x.about)),
      );
      for (const id of gone) records.delete(id);
    }
  }
  watch(
    () => sessions.state.list,
    () => {
      listed = true;
      sync();
    },
  );
  watch(
    () => studio.db.automations?.map((a) => a.id + " " + a.name).join("\n"),
    sync,
  );
  // A record is read again once its run is over, or when it changed.
  watch(
    () =>
      sessions.state.list.map((h) => h.id + (h.reason ?? "") + (h.talk ?? "")),
    () => {
      for (const [id, record] of records) {
        const head = sessions.state.list.find((h) => h.id === id);
        if (head && head.reason !== record.reason) void load(id, true);
      }
    },
  );
  const reading = new Map<string, Promise<Session | undefined>>();
  function load(id: string, again = false) {
    if (!again && records.has(id)) return Promise.resolve(records.get(id));
    const going = reading.get(id);
    if (going && !again) return going;
    const read = sessions.load(id).then((record) => {
      reading.delete(id);
      if (record) records.set(id, record);
      return record;
    });
    reading.set(id, read);
    return read;
  }
  /** The conversation on show: the runs read, what was said under them
   * brought back, and its latest run marked as seen. */
  async function open(automation: string) {
    const t = thread(automation);
    const last = lastRun(t);
    if (last) {
      seen[automation] = last;
      keepSeen();
      void load(last);
    }
    if (talked.has(automation)) return t;
    talked.add(automation);
    const talk = await sessions.talk(automation);
    if (!talk) {
      talked.delete(automation);
      return t;
    }
    for (const [run, said] of Object.entries(talk))
      for (const s of said) bring(t, run, s);
    return t;
  }
  function bring(t: Thread, run: string, s: Talk) {
    if (t.turns.some((x) => x.id === s.id)) return;
    const claude = s.by === "Claude";
    at(t, {
      id: s.id,
      question: s.question,
      answer: s.answer,
      phase: "done",
      source: s.by === "FACTOR" ? "factor" : "account",
      ...(claude || s.by === "FACTOR" ? {} : { via: s.by }),
      steps: [{ label: "작업 완료", state: "done" }],
      created: s.at,
      about: run,
      timing: told(),
    });
  }
  function keepSeen() {
    try {
      localStorage.setItem(seenKey, JSON.stringify(seen));
    } catch {
      // Kept for this window only.
    }
  }
  // The last run of a conversation the journal knows of.
  function lastRun(t: Thread) {
    for (let i = t.turns.length - 1; i >= 0; i--) {
      const session = t.turns[i].run?.session;
      if (session) return session;
    }
    return "";
  }
  /** A run of the automation ended since its conversation was last seen. */
  function unread(automation: string) {
    const last = sessions.state.list.find(
      (h) => h.automationId === automation && h.reason !== null,
    );
    return !!last && seen[automation] !== last.id && last.id !== liveSession();
  }
  function markSeen(automation: string, session: string) {
    if (seen[automation] === session) return;
    seen[automation] = session;
    keepSeen();
  }

  // ── For the harness ──
  const conditionsOf = (head?: Head): Condition[] =>
    (head?.conditions ?? []).map(({ met: _met, ...c }) => c);
  function context(automation: string) {
    const heads = sessions.state.list.filter(
      (h) => h.automationId === automation,
    );
    const fields: Field[] = fieldsOf(
      heads.flatMap((h) => records.get(h.id)?.pages ?? []),
    );
    const last = heads.find((h) => h.reason !== null);
    const now = runs.state.live;
    const mine = live(now) && now.run?.id === automation;
    return {
      fields,
      last: last
        ? { conditions: conditionsOf(last), started: last.started }
        : undefined,
      asking:
        mine && now.state === "asking" ? (now.question?.choices ?? []) : [],
      running: mine,
    };
  }
  /** What a message asks of the automation of its conversation. A stop or
   * an answer is carried out here at once. */
  function take(text: string, t: Thread): RunAsk | undefined {
    const automation = t.automation;
    if (!automation) return;
    const known = context(automation);
    const intent = intentOf(text, known, new Date());
    if (!intent) return;
    switch (intent.kind) {
      case "stop":
        runs.stop();
        return { kind: "done", text: "실행 중지 요청" };
      case "answer": {
        const q = runs.state.live.question;
        if (!q) return { kind: "done", text: "응답할 확인 요청 없음" };
        runs.answer(q.id, intent.choice);
        return { kind: "done", text: choiceNames[intent.choice] + " 선택" };
      }
      case "schedule":
        return {
          kind: "done",
          text: "일정은 업무 스킬 → 예약 → 자동화에서 변경",
        };
      case "unclear":
        return {
          kind: "done",
          text:
            intent.fields.map((f) => "‘" + f + "’").join(" · ") +
            " 항목에 맞는 이름이 여럿 · 이름 전체로 다시 입력",
        };
      case "run": {
        if (known.running)
          return { kind: "done", text: "실행 중 · 끝난 뒤 다시 요청" };
        const a = studio.db.automations?.find((x) => x.id === automation);
        const kept = resolve(a?.conditions ?? [], new Date());
        return {
          kind: "run",
          conditions: merged(kept, intent.conditions),
          rest: intent.rest,
        };
      }
    }
  }
  /** Starts the automation for a turn: "" once it is on its way, else why
   * it is not. The turn follows the run from here. */
  async function start(turn: Turn, t: Thread, conditions: Condition[]) {
    const a = studio.db.automations?.find((x) => x.id === t.automation);
    if (!a) return "자동화 없음 · 업무 스킬 → 예약 → 자동화에서 다시 만들기";
    const skill = studio.db.skills.find((s) => s.id === a.skillId);
    if (!skill) return "자동화의 스킬 없음 · 업무 스킬에서 확인";
    if (runs.pending(a.id)) return "이미 실행 중 · 이 대화에서 진행 확인";
    turn.run = { session: "", automation: a.id, scheduled: false };
    if (!runs.start(runOf(a, skill, false, conditions))) {
      delete turn.run;
      return "실행 시작 실패 · 잠시 후 다시 요청";
    }
    return "";
  }
  // Over: its record has an end, or this window kept its result, or it
  // never started.
  function over(turn: Turn) {
    const run = turn.run;
    if (!run) return true;
    if (!run.session) return !runs.pending(run.automation);
    if (run.session === liveSession()) return false;
    return (
      runs.state.results.some((r) => r.session === run.session) ||
      sessions.state.list.some((h) => h.id === run.session && !!h.reason)
    );
  }
  function ended(turn: Turn, alive: () => boolean) {
    return new Promise<void>((done) => {
      const stop = watch(
        () => over(turn) || !alive(),
        (yes) => {
          if (!yes) return;
          queueMicrotask(() => stop());
          void sessions.list().then(() => done());
        },
        { immediate: true },
      );
    });
  }
  /** The run whose result a question in this conversation carries: the
   * latest that read a page, while the user leaves that on. */
  function share(t: Thread) {
    if (t.share === false) return undefined;
    for (let i = t.turns.length - 1; i >= 0; i--) {
      const session = t.turns[i].run?.session;
      const head = sessions.state.list.find((h) => h.id === session);
      if (session && head?.reason && head.reason !== "interrupted")
        return session;
    }
  }
  /** Keeps a question and its answer under the run before it. */
  function said(turn: Turn, t: Thread) {
    let about = turn.run?.session;
    for (let i = t.turns.indexOf(turn) - 1; i >= 0 && !about; i--)
      about = t.turns[i].run?.session;
    if (!about || !turn.question.trim() || !turn.answer.trim()) return;
    turn.about = about;
    void sessions.say(about, {
      id: turn.id,
      at: turn.created,
      question: turn.question.slice(0, 4000),
      answer: turn.answer.slice(0, 16000),
      by: turn.source === "factor" ? "FACTOR" : (turn.via ?? "Claude"),
    });
  }
  const harness: RunChat = {
    threads: () => threads.values(),
    take,
    start,
    ended,
    share,
    said,
  };
  /** A run started from the schedule screen: its turn waits in the
   * conversation for the record. */
  function expect(automation: string) {
    const t = thread(automation);
    if (t.turns.some((x) => x.run && !x.run.session)) return t;
    at(t, {
      id: crypto.randomUUID(),
      question: "",
      answer: "",
      phase: "done",
      source: "run",
      steps: [],
      created: Date.now(),
      run: { session: "", automation, scheduled: false },
    });
    return t;
  }
  /** The automation a run belongs to. */
  const ownerOf = (session: string) =>
    sessions.state.list.find((h) => h.id === session)?.automationId ??
    (runs.state.live.session === session ? runs.state.live.run?.id : "") ??
    "";
  /** Every run of the conversation that is over, with what was said. */
  async function erase(automation: string) {
    const t = threads.get(automation);
    if (!(await sessions.erase(automation))) return false;
    if (t) {
      const going = liveSession();
      t.turns = t.turns.filter((x) => x.run?.session === going);
    }
    return true;
  }
  return {
    threads,
    records,
    thread,
    open,
    load,
    unread,
    markSeen,
    expect,
    ownerOf,
    erase,
    harness,
    context,
  };
}
export type RunChats = ReturnType<typeof useRunChats>;

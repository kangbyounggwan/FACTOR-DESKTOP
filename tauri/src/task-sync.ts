import {
  computed,
  onMounted,
  onBeforeUnmount,
  reactive,
  ref,
  watch,
} from "vue";
import type { TodayState, Todo } from "./today";
import {
  identical,
  reconcile,
  snapshot,
  validLink,
  type SyncAction,
  type SyncPhase,
  type TaskRequest,
  type TaskResult,
} from "./task-sync-core";

type Transport = (generation: number, data: TaskRequest) => Promise<TaskResult>;
type Side = "web" | "desktop";
const explanation: Record<string, string> = {
  auth: "로그인을 다시 확인해 주세요.",
  invalid: "일정이나 연결 정보의 형식을 확인해 주세요.",
  code: "연결 코드를 확인해 주세요. 이미 사용했거나 만료된 코드는 다시 만들 수 있습니다.",
  pin: "웹에 표시된 확인번호를 다시 확인해 주세요.",
  waiting: "먼저 리포트 웹에서 연결 코드를 입력해 주세요.",
  expired: "연결이 취소됐거나 5분이 지났습니다. 새 코드로 시작해 주세요.",
  linked: "이미 연결된 계정입니다. 기존 연결을 먼저 확인해 주세요.",
  rate: "확인 요청이 많습니다. 1분 뒤 다시 시도해 주세요.",
  limit:
    "두 목록을 합치면 100개가 넘습니다. 할 일을 정리한 뒤 다시 시도해 주세요.",
  unavailable:
    "동기화 서버에 연결할 수 없습니다. 연결을 확인한 뒤 다시 시도해 주세요.",
};
const problem = (kind: string) => explanation[kind] || explanation.unavailable!;

/** One controller per login, independent of whether the task panel is visible.
 * Send an edit promptly and poll with an opaque revision for other devices.
 * Neither an old response nor an old edit can be applied to another account.
 */
export function useTaskSync(
  today: TodayState,
  side: Side,
  identity: () => number | null,
  call: Transport,
) {
  const clashes = ref<string[]>([]);
  const describe = (row?: Todo) => {
    if (!row) return "삭제";
    return [
      row.title,
      row.firstOn,
      row.time,
      row.daily && "매일",
      row.completedOn && "완료",
      row.snoozeUntil
        ? "다시 알림 " + new Date(row.snoozeUntil).toLocaleString("ko-KR")
        : row.dismissedOn && "알림 닫음",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const model = reactive({
    differences: computed(() =>
      clashes.value.map((id) => ({
        local: describe(today.items.value.find((t) => t.id === id)),
        remote: describe(base.find((t) => t.id === id)),
      })),
    ),
    side,
    phase: "off" as SyncPhase,
    busy: false,
    pending: false,
    failed: false,
    error: "",
    code: "",
    pin: "",
    count: 0,
    overCapacity: false,
  });
  let live = false,
    sequence = 0,
    ticket = "",
    link = "",
    revision = 0,
    deadline = 0;
  let base: Todo[] = [];
  let seed: Todo[] | null = null;
  let conflictBase: Todo[] | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  let nextPull = false;
  let consecutiveErrors = 0;
  watch(
    () => today.items.value.length,
    (n) => {
      model.count = n;
    },
    { immediate: true },
  );

  function endPair() {
    seed = null;
    ticket = "";
    deadline = 0;
    model.code = model.pin = "";
  }
  function reset() {
    clearTimeout(timer);
    sequence++;
    queue = Promise.resolve();
    nextPull = false;
    consecutiveErrors = 0;
    endPair();
    base = [];
    link = "";
    revision = 0;
    conflictBase = null;
    clashes.value = [];
    model.overCapacity = false;
    model.phase = "off";
    model.busy = model.failed = model.pending = false;
    model.error = "";
  }
  function schedule(delay?: number) {
    clearTimeout(timer);
    if (!live || identity() === null || model.phase === "conflict") return;
    const ordinary = ticket
      ? 2000
      : link
        ? document.hidden
          ? 20000
          : 5000
        : 60000;
    const pause = consecutiveErrors
      ? Math.min(60000, 2000 * 2 ** Math.min(5, consecutiveErrors - 1))
      : ordinary;
    let wait = delay ?? pause;
    if (deadline) wait = Math.min(wait, Math.max(50, deadline - Date.now()));
    timer = setTimeout(check, wait);
  }
  function onEdit() {
    if (!live || !link) return;
    model.pending = true;
    // Recompute conflicts as the user cleans up locally. In particular, two
    // additions to lists of 99 items must have a way to get below the cap.
    if (conflictBase) mergeCurrent(conflictBase, snapshot(today.items.value));
    schedule(0);
  }
  function replace(rows: Todo[]) {
    today.useShared(rows, onEdit);
    model.pending = !identical(base, snapshot(today.items.value));
  }
  function applyLinked(result: TaskResult, sent?: Todo[]) {
    const rev = result.revision;
    if (
      !validLink(result.link) ||
      typeof rev !== "number" ||
      !Number.isSafeInteger(rev) ||
      rev < 1
    )
      throw new Error();
    const changedPair = link !== result.link;
    if (!changedPair && rev < revision) throw new Error();
    const latest = result.items ? snapshot(result.items) : sent;
    if (!latest) {
      if (changedPair || rev !== revision) throw new Error();
      if (model.phase === "linked") model.error = "";
      return;
    }
    const local = snapshot(today.items.value);
    const previous = base;
    const original = seed;
    endPair();
    link = result.link;
    revision = rev;
    base = latest;
    model.phase = "linked";
    model.error = "";
    conflictBase = null;
    clashes.value = [];
    // A write may finish while the user edits their next item. The server
    // acknowledged the submitted version, not the subsequent changes.
    if (sent && !result.stale) {
      model.pending = !identical(latest, local);
      return;
    }
    const ancestor = changedPair ? original : previous;
    if (!ancestor || identical(local, ancestor)) {
      replace(latest);
      return;
    }
    mergeCurrent(ancestor, local);
  }
  function mergeCurrent(ancestor: Todo[], local: Todo[]) {
    const { rows, collisions } = reconcile(ancestor, local, base);
    model.overCapacity = rows.length > 100;
    if (collisions.length || rows.length > 100) {
      conflictBase = ancestor;
      clashes.value = collisions;
      model.phase = "conflict";
      model.pending = true;
      if (!today.shared.value) today.useShared(local, onEdit);
      model.error =
        rows.length > 100
          ? problem("limit")
          : collisions.length + "개 항목이 양쪽에서 변경됐습니다.";
    } else {
      conflictBase = null;
      clashes.value = [];
      model.phase = "linked";
      model.error = "";
      replace(rows);
    }
  }
  async function detached(message = "") {
    endPair();
    link = "";
    revision = 0;
    base = [];
    conflictBase = null;
    clashes.value = [];
    model.overCapacity = false;
    model.phase = "off";
    model.error = message;
    model.pending = model.failed = false;
    if (today.shared.value) await today.leaveShared();
  }
  async function round(op: SyncAction | "poll", text: string, seq: number) {
    const who = identity();
    if (!live || who === null || seq !== sequence) return;
    if (op === "local" || op === "remote") {
      if (!conflictBase || model.phase !== "conflict") return;
      const { rows } = reconcile(
        conflictBase,
        snapshot(today.items.value),
        base,
        op,
      );
      if (rows.length > 100) {
        model.overCapacity = true;
        model.error = problem("limit");
        return;
      }
      conflictBase = null;
      clashes.value = [];
      model.phase = "linked";
      model.overCapacity = false;
      model.error = "";
      replace(rows);
      return;
    }
    if (model.phase === "conflict") return;
    if (ticket && Date.now() >= deadline) {
      await detached(problem("expired"));
      return 50;
    }
    let payload: TaskRequest;
    let sent: Todo[] | undefined;
    const ready = !today.loading.value && !today.saving.value;
    // Local storage often finishes after the session is ready. Do not
    // discard the first server result or delay restoring a link for a minute.
    if (!link && !ticket && !ready && op === "poll") return 200;
    if (op === "start" || op === "claim" || op === "confirm") {
      if (!ready || today.storageIssue.value) {
        model.error =
          "할 일 목록을 불러오고 저장을 마친 뒤 다시 시도해 주세요.";
        return;
      }
      if (op === "start" && side === "desktop" && !link && !ticket)
        payload = { op };
      else if (op === "claim" && side === "web" && !link && !ticket) {
        if (!/^[A-Z0-9]{12}$/.test(text)) {
          model.error = problem("code");
          return;
        }
        seed = snapshot(today.items.value);
        payload = { op, code: text, items: seed };
      } else if (op === "confirm" && side === "desktop" && ticket) {
        if (!/^[0-9]{6}$/.test(text)) {
          model.error = problem("pin");
          return;
        }
        seed = snapshot(today.items.value);
        payload = { op, pin: text, ticket, items: seed };
      } else return;
    } else if (op === "cancel" && ticket) payload = { op, ticket };
    else if (op === "unlink" && link && !model.pending)
      payload = { op, link, revision };
    else if (link && model.pending) {
      sent = snapshot(today.items.value);
      payload = { op: "sync", link, revision, items: sent };
    } else
      payload = {
        op: "status",
        ...(link ? { link, revision } : ticket ? { ticket } : {}),
      };
    const reply = await call(who, payload);
    if (!live || seq !== sequence || identity() !== who) return;
    if (!reply || (reply.state === "error" && reply.kind === "unavailable"))
      throw new Error();
    if (reply.state === "unavailable") {
      // Disabled deployments should not poll as if the network failed.
      // A configured site can be rechecked immediately from the panel.
      if (link || ticket) throw new Error();
      model.phase = "unavailable";
      model.failed = false;
      model.error = "";
      consecutiveErrors = 0;
      return 300000;
    }
    consecutiveErrors = 0;
    model.failed = false;
    if (reply.state === "linked") {
      if (!link && op === "poll" && (today.loading.value || today.saving.value))
        return 200;
      applyLinked(reply, sent);
      if (op === "unlink" && reply.stale)
        model.error =
          "다른 기기에서 일정이 변경됐습니다. 내용을 확인하고 다시 해제해 주세요.";
    } else if (reply.state === "error") {
      if (payload.op === "claim" || payload.op === "confirm") seed = null;
      const reason = reply.kind || "invalid";
      if (reason === "detached" || reason === "expired" || reason === "auth") {
        await detached(
          reason === "detached"
            ? "연결이 해제돼 이 기기의 목록으로 돌아왔습니다."
            : problem(reason),
        );
      } else {
        model.error = problem(reason);
        if (reason === "linked") return 50;
        if (payload.op === "sync") {
          model.failed = true;
          consecutiveErrors = 1;
        }
      }
    } else if (reply.state === "off") {
      if (link || ticket || model.phase === "unavailable") {
        const warning =
          ticket && op !== "cancel"
            ? problem("expired")
            : link && op !== "unlink"
              ? "다른 기기에서 연결을 해제했습니다."
              : "";
        await detached(warning);
      } else if (op === "retry") model.error = "";
    } else if (reply.state === "invite" || reply.state === "claim") {
      const invite = reply.state === "invite";
      if (
        !validLink(reply.ticket) ||
        !reply.ttl ||
        !Number.isInteger(reply.ttl) ||
        reply.ttl < 1 ||
        reply.ttl > 300 ||
        (invite
          ? side !== "desktop" || !/^[A-Z0-9]{12}$/.test(reply.code || "")
          : side !== "web" || !/^[0-9]{6}$/.test(reply.pin || ""))
      )
        throw new Error();
      ticket = reply.ticket;
      deadline = Date.now() + reply.ttl * 1000;
      model.phase = reply.state;
      model.error = "";
      model.code = reply.code || "";
      model.pin = reply.pin || "";
    } else if (reply.state !== "pending" || !ticket || ticket !== reply.ticket)
      throw new Error();
  }

  function push(op: SyncAction | "poll", text = "") {
    if (!live || identity() === null) return;
    if (op === "poll") {
      if (nextPull || model.busy || model.phase === "conflict") return;
      nextPull = true;
    } else {
      if (model.busy) return;
      model.busy = true;
      model.error = "";
    }
    const seq = sequence;
    clearTimeout(timer);
    queue = queue.then(async () => {
      if (seq !== sequence || !live) return;
      let delay: number | undefined;
      try {
        delay = await round(op, text, seq);
      } catch (e) {
        if (seq !== sequence || !live) return;
        consecutiveErrors++;
        model.failed = true;
        if (!link && !ticket) model.phase = "unavailable";
        model.error = problem(e instanceof Error ? e.message : "unavailable");
        if (link && model.pending)
          model.error +=
            " 아직 저장하지 못한 변경이 있습니다. 이 창을 열어 두면 자동으로 다시 시도합니다.";
      } finally {
        if (seq === sequence && live) {
          if (op === "poll") nextPull = false;
          else model.busy = false;
          if (!nextPull && !model.busy) {
            schedule(
              delay ??
                (model.pending && !consecutiveErrors
                  ? 0
                  : op === "cancel" || op === "unlink"
                    ? 300
                    : undefined),
            );
          }
        }
      }
    });
    return queue;
  }
  function check() {
    void push("poll");
  }
  function action(op: SyncAction, value = "") {
    void push(op, value);
  }
  // A pending edit can precede a sign-out/close click in the same frame.
  // Flush it before retiring the account. Never keep retrying on sign-out.
  async function flushPending() {
    const seq = sequence;
    for (let i = 0; i < 3 && seq === sequence && live && model.pending; i++) {
      if (model.phase !== "linked") break;
      await (push("poll") ?? queue);
      if (model.failed) break;
    }
    return seq !== sequence || !model.pending;
  }
  function beforeClose(event: BeforeUnloadEvent) {
    if (model.pending) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  function onVisible() {
    if (!document.hidden) check();
  }
  watch(
    identity,
    () => {
      reset();
      if (live) schedule(0);
    },
    { flush: "sync" },
  );
  onMounted(() => {
    live = true;
    schedule(0);
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("beforeunload", beforeClose);
    document.addEventListener("visibilitychange", onVisible);
  });
  onBeforeUnmount(() => {
    live = false;
    reset();
    window.removeEventListener("online", check);
    window.removeEventListener("focus", check);
    window.removeEventListener("pageshow", check);
    window.removeEventListener("beforeunload", beforeClose);
    document.removeEventListener("visibilitychange", onVisible);
  });
  return { model, action, check, flushPending };
}

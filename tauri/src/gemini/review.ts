import { Channel, invoke } from "@tauri-apps/api/core";
import { onBeforeUnmount, reactive, watch } from "vue";
import { LiveMedia, type Packet } from "./media";
import { initial, problem, warning, type Snapshot } from "./state";

type AccountRequest =
  | { kind: "status" | "disconnect" | "verify" | "sample" | "studio" }
  | { kind: "connect"; key: string };
type Input =
  | { kind: "stop" }
  | { kind: "renew"; cycle: number; enabled: boolean }
  | { kind: "send"; cycle: number; packet: Packet };
type Feed =
  | { kind: "time"; snapshot: Snapshot }
  | { kind: "audio"; data: string }
  | { kind: "caption"; text: string }
  | { kind: "turn" | "interrupted" };

const blank = () => ({
  saved: false,
  verified: false,
  loaded: false,
  checking: "",
  microphone: false,
  sound: false,
  phase: "idle" as "idle" | "selecting" | "connecting" | "live" | "ending",
  snapshot: { ...initial },
  message: "",
  error: "",
  question: "",
  sending: false,
});
export type LiveReview = ReturnType<typeof useLiveReview>;

// The owner lives in App, outside the settings page. Leaving settings keeps
// the visible ticket, leaving the account closes every track and socket.
export function useLiveReview(identity: () => number) {
  const state = reactive(blank());
  let epoch = 0;
  let media: LiveMedia | undefined;
  let token = "";
  let session = 0;
  let timer: number | undefined;
  let lastTurn = false;
  const active = () => state.phase !== "idle";
  async function account(request: AccountRequest) {
    if (state.checking || active() || identity() <= 0) return false;
    const here = epoch,
      generation = identity();
    state.checking = request.kind;
    state.error = state.message = "";
    try {
      const status = await invoke<{
        saved: boolean;
        verified: boolean;
        sample?: string;
      }>("gemini_account", { generation, request });
      if (here !== epoch || generation !== identity()) return false;
      if (request.kind !== "studio") {
        state.saved = status.saved === true;
        state.verified = state.saved && status.verified === true;
        state.loaded = true;
        if (request.kind === "disconnect")
          state.message = "이 PC에서 Gemini 키를 삭제했습니다.";
        if (request.kind === "sample" && status.sample) {
          state.message = "Gemini Live 1 응답 · " + status.sample;
        } else if (state.verified)
          state.message =
            "Gemini Live 1 연결을 확인했습니다. 시작할 때 공유할 창을 선택하세요.";
      }
      return true;
    } catch (e) {
      if (here === epoch) {
        state.error = problem(e);
        if (
          request.kind === "verify" ||
          (request.kind === "sample" && e !== "NO_REPLY")
        )
          state.verified = false;
        if (request.kind === "status") state.loaded = true;
      }
      return false;
    } finally {
      if (here === epoch) state.checking = "";
    }
  }
  const load = () => {
    if (!state.loaded) void account({ kind: "status" });
  };
  function command(request: Input) {
    return invoke<boolean>("gemini_input", {
      generation: session,
      id: token,
      request,
    });
  }
  function finish(message = "", error = "") {
    ++epoch;
    const old = media;
    media = undefined;
    token = "";
    session = 0;
    window.clearTimeout(timer);
    old?.stop();
    lastTurn = false;
    Object.assign(state, {
      phase: "idle",
      snapshot: { ...initial },
      microphone: false,
      sound: false,
      question: "",
      sending: false,
      message,
      error,
    });
  }
  function stop(error?: string) {
    if (!active()) return;
    if (token) void command({ kind: "stop" }).catch(() => {});
    finish(
      error ? "" : "라이브를 종료했습니다. 창 공유와 음성 처리를 중지했습니다.",
      error ?? "",
    );
  }
  function reset() {
    stop();
    ++epoch;
    Object.assign(state, blank());
  }
  watch(identity, reset, { flush: "sync" });
  window.addEventListener("pagehide", reset);
  onBeforeUnmount(() => {
    window.removeEventListener("pagehide", reset);
    reset();
  });
  function watchdog(mine: number, ms: number) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (mine === epoch) stop(problem("TIMEOUT"));
    }, ms);
  }
  async function start() {
    if (active() || state.checking || !state.saved || identity() <= 0) return;
    const mine = ++epoch;
    session = identity();
    state.error = state.message = "";
    state.phase = "selecting";
    const microphone = state.microphone,
      sound = state.sound;
    const input = new LiveMedia(
      (reason) => {
        if (mine === epoch) stop(reason ? problem(reason) : undefined);
      },
      (cycle, packet) => {
        if (
          mine !== epoch ||
          state.phase !== "live" ||
          state.snapshot.cycle !== cycle
        )
          return;
        void command({ kind: "send", cycle, packet }).catch((e) => {
          if (mine === epoch && e !== "ENDED") stop(problem(e));
        });
      },
    );
    media = input;
    try {
      await input.start(microphone, sound);
      if (mine !== epoch) return;
      state.phase = "connecting";
      token = crypto.randomUUID().replaceAll("-", "");
      const sink = new Channel<Feed>();
      watchdog(mine, 25000);
      sink.onmessage = (event) => {
        if (mine !== epoch) return;
        if (event.kind === "time") {
          const s = event.snapshot;
          if (s.cycle !== state.snapshot.cycle) {
            lastTurn = false;
            state.question = "";
            state.sending = false;
          }
          state.snapshot = s;
          state.phase = s.connecting
            ? "connecting"
            : s.remaining
              ? "live"
              : "ending";
          watchdog(mine, s.connecting ? 25000 : 15000);
          if (state.phase === "live") {
            state.verified = true;
            input.tick(s.cycle);
          } else input.tick(0);
        } else if (state.phase === "live") {
          if (event.kind === "interrupted") {
            input.silence();
            state.snapshot.caption = "";
            lastTurn = true;
          } else if (event.kind === "turn") {
            lastTurn = true;
          } else if (event.kind === "caption") {
            state.snapshot.caption = (
              (lastTurn ? "" : state.snapshot.caption) + event.text
            ).slice(-2800);
            lastTurn = false;
          } else if (event.kind === "audio" && sound) {
            try {
              input.play(event.data);
            } catch {
              stop(problem("PROTOCOL"));
            }
          }
        }
      };
      await invoke<void>("gemini_stream", {
        generation: session,
        id: token,
        microphone,
        sink,
      });
      if (mine === epoch)
        finish("라이브가 끝났습니다. 창 공유와 음성 처리를 중지했습니다.");
    } catch (e) {
      if (mine !== epoch) return;
      if (e === "CANCELLED")
        finish("창 선택을 취소했습니다. 공유를 시작하지 않았습니다.");
      else if (e === "ENDED") finish("라이브를 종료했습니다.");
      else {
        if (e === "NO_KEY" || e === "KEY" || e === "ACCESS")
          state.verified = false;
        stop(problem(e));
      }
    }
  }
  async function renew() {
    if (state.phase !== "live" || !warning(state.snapshot)) return;
    const mine = epoch,
      cycle = state.snapshot.cycle,
      enabled = !state.snapshot.extend;
    try {
      if (
        (await command({ kind: "renew", cycle, enabled })) &&
        epoch === mine &&
        state.snapshot.cycle === cycle
      )
        state.snapshot.extend = enabled;
    } catch (e) {
      if (mine === epoch && e !== "ENDED") stop(problem(e));
    }
  }
  async function ask() {
    const text = state.question.trim();
    if (!text || state.phase !== "live" || state.sending || text.length > 600)
      return;
    state.sending = true;
    state.error = "";
    const mine = epoch,
      cycle = state.snapshot.cycle;
    try {
      const sent = await command({
        kind: "send",
        cycle,
        packet: { kind: "question", text },
      });
      if (epoch !== mine || cycle !== state.snapshot.cycle) return;
      if (sent) state.question = "";
      else state.error = "질문을 보내지 못했습니다. 잠시 후 다시 시도하세요.";
    } catch (e) {
      if (mine === epoch) state.error = problem(e);
    } finally {
      if (mine === epoch && cycle === state.snapshot.cycle)
        state.sending = false;
    }
  }
  return { state, account, load, active, start, stop, renew, ask };
}

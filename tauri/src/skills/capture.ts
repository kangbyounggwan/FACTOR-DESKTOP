import { onBeforeUnmount, reactive, shallowRef } from "vue";
import { newSkill, stepLimit, type Skill, type Step } from "./model";
import {
  desktopSource,
  organise,
  recorded,
  watchable,
  type Click,
  type Drained,
  type Program,
  type Screen,
  type Summary,
  type Trace,
  type WatchEvent,
  type Watcher,
} from "./clicks";

export type Recording = {
  skill: Skill;
  url: string;
  note: string;
  trace?: Trace;
  summary?: Summary;
};
/** One window the user picks, or every window of the PC. */
export type Scope = "window" | "desktop";
const maxBytes = 64 * 1024 * 1024;
const maxTime = 600;
const full = "기록 한도 " + stepLimit + "단계 도달 · 종료 후 정리";
// Two signals, kept apart. The video gives coarse luminance only: a scene
// boundary is a prompt to annotate, never a recognised operation. While one
// window is recorded the native watcher adds, for each mouse press inside
// that window, the role, caption and automation id of the control, the
// address of the page it is on, the position of the press and the window
// title, and once the program that owns the window. A recording of the whole
// PC takes presses in every program but FACTOR and the shell, each with its
// program, with or without a video of one screen. No OCR, keystroke, typed
// value, clipboard or DOM text is collected, and presses in other windows
// than a recorded one are ignored.
export function changedScene(prev: Uint8ClampedArray, next: Uint8ClampedArray) {
  if (!prev.length || prev.length !== next.length) return false;
  let different = 0;
  for (let i = 0; i < next.length; i += 4)
    if (
      Math.abs(prev[i] - next[i]) +
        Math.abs(prev[i + 1] - next[i + 1]) +
        Math.abs(prev[i + 2] - next[i + 2]) >
      130
    )
      different++;
  return different > (next.length / 4) * 0.16;
}
export function captureIssue(error: unknown) {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "AbortError")
    return "창 선택을 취소했거나 권한이 없습니다. 다시 선택하거나 동작만 기록하세요.";
  if (name === "NotReadableError")
    return "선택한 창을 읽을 수 없습니다. 창이 열려 있는지 확인해 주세요.";
  return "이 환경에서는 창을 녹화하지 못했습니다. 동작만 기록하거나 영상을 불러올 수 있습니다.";
}
export function useCapture(ready: (recording: Recording) => void) {
  const state = reactive({
    phase: "idle" as "idle" | "choosing" | "recording" | "paused" | "stopping",
    window: false,
    scope: "window" as Scope,
    seconds: 0,
    steps: [] as Step[],
    error: "",
    warning: "",
    watching: false,
    // Clicks were recorded up to a point and no longer are.
    lost: false,
    clicks: 0,
  });
  // Review-only click detail of the last recording. Dropped with the review.
  const review = shallowRef<{ id: string; trace: Trace; summary: Summary }>();
  let stopTimeout: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0,
    timer: ReturnType<typeof setInterval> | undefined;
  let shown: HTMLVideoElement | undefined,
    stream: MediaStream | undefined,
    rec: MediaRecorder | undefined;
  let chunks: Blob[] = [],
    bytes = 0,
    previous: Uint8ClampedArray | undefined,
    lastScene = 0,
    lastTick = 0,
    running = 0;
  let skill = newSkill("purchase");
  let watcher: Watcher | undefined,
    source = "",
    armed = false,
    draining = false,
    restarts = 0,
    order: Promise<unknown> = Promise.resolve(),
    flushed: Promise<void> | undefined;
  let presses: Click[] = [],
    screens: Screen[] = [],
    spans: { from: number; base: number; to?: number }[] = [],
    program: Program | undefined;
  // One native request at a time, in the order asked.
  function call<T>(run: (w: Watcher) => Promise<T>, fallback: T) {
    const w = watcher;
    if (!w) return Promise.resolve(fallback);
    const next = order.then(() => run(w)).catch(() => fallback);
    order = next;
    return next;
  }
  // The recording clock of a past instant. Paused spans do not count.
  function clockAt(instant: number) {
    let ms = 0;
    for (const span of spans) {
      if (span.from > instant) break;
      ms = span.base + Math.min(instant, span.to ?? instant) - span.from;
    }
    return ms;
  }
  function take(events: WatchEvent[], heard: number) {
    for (const e of events) {
      const at = Math.min(maxTime, Math.round(clockAt(heard - e.ageMs)) / 1000);
      if (e.kind === "screen") {
        if (screens.length < 200) screens.push({ at, name: e.name });
        continue;
      }
      state.clicks++;
      if (presses.length < 400) {
        const { kind, ageMs, ...press } = e;
        presses.push({ at, ...press });
      }
    }
  }
  async function arm(lifetime: number) {
    const label = source;
    const ok = await call((w) => w.start(label), false);
    // discard() has already queued a stop behind this start.
    if (lifetime !== epoch) return;
    armed = state.watching = ok;
    // A first start that is refused is a window that cannot be watched.
    state.lost = !ok && restarts > 0;
    if (!ok) return;
    if (state.phase === "paused") void call((w) => w.pause(), false);
    else if (state.phase !== "recording") flushed ??= flush(lifetime);
  }
  // The watcher stops itself when it is not drained in time, for example
  // while timers are throttled. Start it again for the rest of the recording.
  function lost(lifetime: number) {
    armed = state.watching = false;
    if (state.phase !== "recording" && state.phase !== "paused") return;
    if (restarts++ < 12) void arm(lifetime);
    else state.lost = true;
  }
  async function drain(lifetime: number) {
    if (!armed) return;
    const idle: Drained = { watching: false, events: [] };
    const result = await call<{ reply: Drained; heard: number } | undefined>(
      async (w) => {
        const asked = performance.now();
        const reply = await w.drain();
        return { reply, heard: (asked + performance.now()) / 2 };
      },
      undefined,
    );
    if (lifetime !== epoch) return;
    const { reply, heard } = result ?? { reply: idle, heard: 0 };
    program = reply.program ?? program;
    take(reply.events, heard);
    if (!reply.watching && armed) lost(lifetime);
  }
  async function flush(lifetime: number) {
    let late = false;
    await Promise.race([
      drain(lifetime),
      new Promise<void>((done) =>
        setTimeout(() => {
          late = true;
          done();
        }, 800),
      ),
    ]);
    if (lifetime !== epoch) return;
    armed = state.watching = false;
    source = "";
    // A request that never answers must not hold back the stop.
    if (late) order = Promise.resolve();
    void call((w) => w.stop(), undefined);
  }
  function add(action: string, from: Step["from"] = "factor") {
    if (state.phase !== "recording") return;
    if (state.steps.length >= stepLimit) {
      state.warning = full;
      return;
    }
    const last = state.steps.at(-1);
    if (
      from === "factor" &&
      last?.action === action &&
      state.seconds - (last.at || 0) < 3
    )
      return;
    // Keep sub-second positions for seeking. Displayed seconds are rounded
    // down, which can point to the previous scene on a short recording.
    const at = Math.min(
      maxTime,
      Math.floor(running + performance.now() - lastTick) / 1000,
    );
    state.steps.push({ action, from, reason: "", at });
  }
  function clear() {
    clearTimeout(stopTimeout);
    stopTimeout = undefined;
    clearInterval(timer);
    timer = undefined;
    if (rec) {
      rec.ondataavailable = rec.onstop = rec.onerror = null;
      if (rec.state !== "inactive")
        try {
          rec.stop();
        } catch {}
    }
    rec = undefined;
    stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    stream = undefined;
    if (shown) {
      shown.pause();
      shown.srcObject = null;
      shown = undefined;
    }
    previous = undefined;
    chunks = [];
    bytes = 0;
    if (source) void call((w) => w.stop(), undefined);
    source = "";
    armed = draining = false;
    restarts = 0;
    flushed = undefined;
    presses = [];
    screens = [];
    spans = [];
    program = undefined;
  }
  function discard() {
    epoch++;
    clear();
    state.phase = "idle";
    state.steps = [];
    state.error = "";
    state.warning = "";
    state.seconds = 0;
    state.watching = state.lost = false;
    state.clicks = 0;
    review.value = undefined;
  }
  onBeforeUnmount(discard);
  function finish(lifetime: number, usable: boolean) {
    if (epoch !== lifetime) return;
    const url =
      usable && bytes && rec
        ? URL.createObjectURL(
            new Blob(chunks, { type: rec.mimeType || "video/webm" }),
          )
        : "";
    const scene = (step: Step) => step.from === "scene";
    const { steps, trace, summary } = organise({
      clicks: presses,
      screens,
      scenes: state.steps.filter(scene).map((step) => step.at ?? 0),
      steps: state.steps.filter((step) => !scene(step)),
    });
    // Steps left out at the limit are counted in the summary line.
    const note =
      state.warning ||
      (state.window && !url ? "영상이 없어 기록한 동작만 불러왔습니다." : "");
    skill.steps = steps;
    const target = recorded(presses, program);
    if (target) skill.target = target;
    discard();
    review.value = { id: skill.id, trace, summary };
    ready({ skill, url, note, trace, summary });
  }
  // The last presses are still in the native buffer when recording ends.
  function finalize(lifetime: number, usable = true) {
    if (epoch !== lifetime) return;
    if (!flushed && !armed) return finish(lifetime, usable);
    if (state.phase !== "stopping") {
      state.phase = "stopping";
      clearInterval(timer);
    }
    void (flushed ??= flush(lifetime)).then(() => finish(lifetime, usable));
  }
  function stop() {
    if (!["recording", "paused"].includes(state.phase)) return;
    const open = spans.at(-1);
    if (open && state.phase === "recording") open.to = performance.now();
    state.phase = "stopping";
    clearInterval(timer);
    const lifetime = epoch;
    if (armed) flushed = flush(lifetime);
    if (!rec || rec.state === "inactive") {
      finalize(lifetime);
      return;
    }
    // A dropped WebView media callback must not trap the user in "stopping".
    stopTimeout = setTimeout(() => finalize(lifetime, false), 4500);
    try {
      rec.stop();
    } catch {
      finalize(lifetime, false);
    }
    stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
  }
  function pause() {
    try {
      if (state.phase === "recording") {
        const now = performance.now();
        running += now - lastTick;
        const open = spans.at(-1);
        if (open) open.to = now;
        rec?.pause();
        stream?.getTracks().forEach((t) => {
          t.enabled = false;
        });
        state.phase = "paused";
        if (armed) void call((w) => w.pause(), false);
      } else if (state.phase === "paused") {
        previous = undefined;
        stream?.getTracks().forEach((t) => {
          t.enabled = true;
        });
        rec?.resume();
        lastTick = performance.now();
        spans.push({ from: lastTick, base: running });
        state.phase = "recording";
        const lifetime = epoch;
        if (armed)
          void call((w) => w.resume(), false).then((ok) => {
            if (!ok && armed && lifetime === epoch) lost(lifetime);
          });
      }
    } catch {
      stop();
    }
  }
  function startClock() {
    running = 0;
    lastTick = performance.now();
    spans = [{ from: lastTick, base: 0 }];
    lastScene = 0;
    state.seconds = 0;
    state.phase = "recording";
    const lifetime = epoch;
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 27;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    timer = setInterval(() => {
      // Also while paused: the watcher gives up when nobody drains it.
      if (armed && !draining && state.phase !== "stopping") {
        draining = true;
        void drain(lifetime).finally(() => {
          if (lifetime === epoch) draining = false;
        });
      }
      if (state.phase !== "recording") return;
      state.seconds = Math.floor(
        (running + performance.now() - lastTick) / 1000,
      );
      if (state.seconds >= maxTime) {
        state.warning = "10분이 지나 녹화를 마쳤습니다.";
        stop();
        return;
      }
      if (!shown || shown.readyState < 2 || !ctx) return;
      try {
        ctx.drawImage(shown, 0, 0, 48, 27);
        const pixels = ctx.getImageData(0, 0, 48, 27).data;
        if (
          previous &&
          state.seconds - lastScene >= 4 &&
          changedScene(previous, pixels) &&
          state.steps.length < 30
        ) {
          add("", "scene");
          lastScene = state.seconds;
        }
        previous = pixels;
      } catch {
        state.warning =
          "화면 전환을 표시할 수 없습니다. 필요한 장면에서 표식을 남겨 주세요.";
      }
    }, 700);
  }
  function setup(kind: Skill["kind"], dept: string, name: string) {
    discard();
    skill = newSkill(kind);
    skill.dept = dept.trim() || skill.dept;
    skill.name = name.trim();
  }
  async function start(
    kind: Skill["kind"],
    dept: string,
    name: string,
    video: boolean,
    scope: Scope = "window",
  ) {
    if (state.phase !== "idle") return;
    setup(kind, dept, name);
    const lifetime = epoch;
    state.window = video;
    state.scope = scope;
    if (!video) {
      startClock();
      if (scope === "desktop" && watcher) {
        source = desktopSource;
        void arm(lifetime);
      }
      return;
    }
    state.phase = "choosing";
    try {
      if (
        !navigator.mediaDevices?.getDisplayMedia ||
        typeof MediaRecorder === "undefined"
      )
        throw Error("unsupported");
      const desktop = scope === "desktop";
      const options = {
        video: {
          displaySurface: desktop ? "monitor" : "window",
          frameRate: { ideal: 8, max: 12 },
          width: { ideal: 1280, max: 1600 },
        },
        audio: false,
        monitorTypeSurfaces: desktop ? "include" : "exclude",
        surfaceSwitching: "exclude",
        systemAudio: "exclude",
        ...(desktop && { selfBrowserSurface: "exclude" }),
      } as DisplayMediaStreamOptions;
      const selected = await navigator.mediaDevices.getDisplayMedia(options);
      if (lifetime !== epoch) {
        selected.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = selected;
      const track = selected.getVideoTracks()[0];
      if (
        !track ||
        track.getSettings().displaySurface !==
          (desktop ? "monitor" : "window") ||
        selected.getAudioTracks().length
      ) {
        clear();
        state.error = desktop
          ? "PC 전체 녹화는 모니터 화면을 선택하세요. 창 하나만 기록하려면 ‘창 하나’를 고르세요."
          : "녹화할 창 하나만 선택하세요. 전체 화면과 브라우저 탭은 저장하지 않습니다.";
        state.phase = "idle";
        return;
      }
      const mimeType = ["video/webm;codecs=vp8", "video/webm"].find((t) =>
        MediaRecorder.isTypeSupported(t),
      );
      if (!mimeType) throw Error("format");
      rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 800000 });
      rec.ondataavailable = (e) => {
        if (lifetime !== epoch || !e.data.size) return;
        if (bytes + e.data.size > maxBytes) {
          state.warning =
            "영상이 64MB에 도달해 기록을 마쳤습니다. 마지막 장면은 생략될 수 있습니다.";
          stop();
          return;
        }
        bytes += e.data.size;
        chunks.push(e.data);
      };
      rec.onstop = () => finalize(lifetime);
      rec.onerror = () => {
        if (lifetime === epoch) {
          state.warning = "녹화가 중단돼 동작만 남겼습니다.";
          finalize(lifetime, false);
        }
      };
      track.onended = () => {
        if (lifetime === epoch) stop();
      };
      shown = document.createElement("video");
      shown.playsInline = true;
      shown.muted = true;
      shown.srcObject = stream;
      void shown.play().catch(() => {
        if (lifetime === epoch)
          state.warning =
            "장면을 자동으로 표시하지 못했습니다. 필요한 장면에서 표식을 남겨 주세요.";
      });
      rec.start(1000);
      startClock();
      const spot = desktop
        ? desktopSource
        : watchable(track.label)
          ? track.label
          : "";
      if (watcher && spot) {
        source = spot;
        void arm(lifetime);
      }
    } catch (err) {
      if (lifetime !== epoch) return;
      clear();
      state.phase = "idle";
      state.error = captureIssue(err);
    }
  }
  function importVideo(
    file: File,
    kind: Skill["kind"],
    dept: string,
    name: string,
  ) {
    if (state.phase !== "idle") return;
    if (
      !["video/mp4", "video/webm"].includes(file.type) ||
      file.size > maxBytes ||
      file.size === 0
    ) {
      state.error = "64MB 이하의 MP4 또는 WebM 영상을 선택해 주세요.";
      return;
    }
    setup(kind, dept, name);
    ready({
      skill,
      url: URL.createObjectURL(file),
      note: "영상을 보면서 업무 단계마다 ‘현재 장면 추가’를 누르세요.",
    });
  }
  function attach(next?: Watcher) {
    watcher = next;
  }
  return {
    state,
    review,
    attach,
    start,
    stop,
    add,
    pause,
    discard,
    importVideo,
  };
}
export type Capture = ReturnType<typeof useCapture>;

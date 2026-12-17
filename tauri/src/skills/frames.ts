import { onBeforeUnmount, ref } from "vue";

// Still frames for the review list. A second, detached video element seeks
// the same object URL, one position after another. Frames stay in memory as
// canvases, are never encoded into a URL and go away with the review.
export type Dot = { x: number; y: number };
const width = 320;
const key = (at: number) => at.toFixed(3);
export function useFrames(source: () => string) {
  const version = ref(0),
    ratio = ref(16 / 9),
    failed = ref(false);
  const frames = new Map<string, HTMLCanvasElement>();
  let queue: number[] = [],
    busy = false,
    alive = true,
    video: HTMLVideoElement | undefined;
  function seek(v: HTMLVideoElement, at: number) {
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(limit);
        v.removeEventListener("seeked", found);
        v.removeEventListener("error", lost);
        resolve(ok);
      };
      const found = () => done(true),
        lost = () => done(false);
      const limit = setTimeout(lost, 3000);
      v.addEventListener("seeked", found);
      v.addEventListener("error", lost);
      try {
        v.currentTime = at;
      } catch {
        done(false);
      }
    });
  }
  async function run() {
    const v = video;
    if (busy || !v || v.readyState < 1) return;
    busy = true;
    while (alive && queue.length) {
      const at = queue.shift()!;
      if (frames.has(key(at)) || !(await seek(v, at)) || !alive) continue;
      const still = document.createElement("canvas");
      still.width = width;
      still.height = Math.round(width / ratio.value);
      try {
        still.getContext("2d")?.drawImage(v, 0, 0, still.width, still.height);
      } catch {
        continue;
      }
      if (frames.size >= 80) {
        const oldest = frames.keys().next().value;
        if (oldest !== undefined) frames.delete(oldest);
      }
      frames.set(key(at), still);
      version.value++;
    }
    busy = false;
  }
  function open() {
    const url = source();
    if (video || !url) return;
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.addEventListener("loadedmetadata", () => {
      if (v.videoWidth && v.videoHeight)
        ratio.value = Math.min(
          2.4,
          Math.max(0.8, v.videoWidth / v.videoHeight),
        );
      void run();
    });
    v.addEventListener("error", () => {
      failed.value = true;
      queue = [];
    });
    v.src = url;
    video = v;
  }
  function want(at: number) {
    if (!alive || failed.value || frames.has(key(at)) || queue.includes(at))
      return;
    open();
    queue.push(at);
    void run();
  }
  // Returns false until the frame is ready. The marker is drawn on the copy
  // shown in the list, never on the cached frame.
  function draw(canvas: HTMLCanvasElement, at: number, dot?: Dot) {
    const still = frames.get(key(at));
    const ctx = still && canvas.getContext("2d");
    if (!still || !ctx) return false;
    if (canvas.width !== still.width || canvas.height !== still.height) {
      canvas.width = still.width;
      canvas.height = still.height;
    }
    ctx.drawImage(still, 0, 0);
    if (dot) {
      const x = dot.x * still.width,
        y = dot.y * still.height;
      ctx.beginPath();
      ctx.arc(x, y, 15, 0, Math.PI * 2);
      ctx.fillStyle = "rgb(214 57 46 / 22%)";
      ctx.fill();
      ctx.lineWidth = 7;
      ctx.strokeStyle = "#fff";
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#d6392e";
      ctx.stroke();
    }
    return true;
  }
  function close() {
    alive = false;
    queue = [];
    for (const still of frames.values()) still.width = still.height = 0;
    frames.clear();
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video = undefined;
    }
  }
  onBeforeUnmount(close);
  return { version, ratio, failed, want, draw };
}

import { nextTick, onUnmounted, ref, watch } from "vue";
import { fitReport, launch, type ReportLink, type Viewport } from "./api";

// The report has its own WebView, private storage and command allowlist. The
// shell owns the surrounding navigation. Only share the slot's physical bounds.
export function useReportPane() {
  const surface = ref<HTMLElement>();
  const route = ref("chat");
  const opening = ref(false);
  const failure = ref("");
  let attached = false,
    paused = false,
    frame = 0;
  let serial = Promise.resolve();
  let last = "";
  function enqueue(run: () => Promise<void>) {
    const result = serial.then(run);
    serial = result.catch(() => {});
    return result;
  }
  function bounds(): Viewport | null {
    const box = surface.value?.getBoundingClientRect();
    if (!box || paused || box.width < 80 || box.height < 60) return null;
    const px = (v: number) =>
      Math.max(0, Math.round(v * window.devicePixelRatio));
    return {
      left: px(box.left),
      top: px(box.top),
      width: px(box.width),
      height: px(box.height),
    };
  }
  function fit() {
    return enqueue(async () => {
      if (!attached) return;
      const area = bounds(),
        key = JSON.stringify(area);
      if (key === last) return;
      try {
        await fitReport(area);
        last = key;
        failure.value = "";
      } catch (e) {
        last = "";
        failure.value = String(e);
      }
    });
  }
  function resize() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      void fit();
    });
  }
  const observer = new ResizeObserver(resize);
  watch(
    surface,
    (slot) => {
      observer.disconnect();
      if (slot) observer.observe(slot);
      else void fit();
    },
    { flush: "post" },
  );
  window.addEventListener("resize", resize);
  onUnmounted(() => {
    observer.disconnect();
    window.removeEventListener("resize", resize);
    cancelAnimationFrame(frame);
  });
  async function open(next: string, document?: ReportLink) {
    route.value = next;
    opening.value = true;
    failure.value = "";
    try {
      await nextTick();
      await enqueue(async () => {
        const area = bounds();
        if (!area) throw Error("보고서를 표시할 공간이 없습니다.");
        await launch(next, area, document);
        last = JSON.stringify(area);
        attached = true;
      });
      await fit();
    } catch (e) {
      failure.value = String(e);
      throw e;
    } finally {
      opening.value = false;
    }
  }
  function pause(hide: boolean) {
    paused = hide;
    return fit();
  }
  return { surface, route, opening, failure, open, pause };
}

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { X } from "@lucide/vue";
import { dockOf, type Runs } from "./automation";

// The FACTOR browser docked on the right of the window. The native side
// draws the browser over the slot, so the slot stays an empty element that
// nothing of the app covers; the header above it is the app's own. `run`
// shows the browser of the run going on, `open` the start address 미리
// 로그인 asked for, which closes with the automation dialog.
const props = defineProps<{ runs: Runs; mode: "run" | "open" }>();
const emit = defineEmits<{ close: []; size: [pane: number, body: number] }>();
const pane = ref<HTMLElement>(),
  slot = ref<HTMLElement>();
const page = computed(() => props.runs.state.live.page);
let frame = 0,
  alive = true;
// Minimised, the window is hidden or has no size at all.
const away = () =>
  document.visibilityState === "hidden" ||
  window.innerWidth < 1 ||
  window.innerHeight < 1;
// Sent with every change of the slot: a divider drag, a window resize, a
// zoom or a move to a screen of another scale, one per animation frame.
// Nothing while the window is away: a run that ends meanwhile keeps its
// last page.
function fit() {
  const box = pane.value?.getBoundingClientRect();
  if (!alive || !box || !slot.value) return;
  const area = dockOf(
    slot.value.getBoundingClientRect(),
    window.devicePixelRatio,
    away(),
  );
  if (area === undefined) return;
  // The app's dialogs keep to the left of the pane.
  document.documentElement.style.setProperty(
    "--docked",
    Math.max(0, Math.round(window.innerWidth - box.left)) + "px",
  );
  emit("size", box.width, pane.value?.parentElement?.clientWidth ?? 0);
  if (props.mode === "open" && props.runs.state.preview?.opened === undefined)
    void props.runs.open(area);
  else props.runs.dock(area);
}
function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    fit();
  });
}
const observer = new ResizeObserver(schedule);
let scale: MediaQueryList | undefined;
function rescale() {
  scale?.removeEventListener("change", rescale);
  scale = matchMedia("(resolution: " + window.devicePixelRatio + "dppx)");
  scale.addEventListener("change", rescale);
  schedule();
}
onMounted(() => {
  if (slot.value) observer.observe(slot.value);
  window.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", schedule);
  document.documentElement.dataset.docked = "";
  rescale();
});
onBeforeUnmount(() => {
  alive = false;
  observer.disconnect();
  window.removeEventListener("resize", schedule);
  document.removeEventListener("visibilitychange", schedule);
  scale?.removeEventListener("change", rescale);
  cancelAnimationFrame(frame);
  delete document.documentElement.dataset.docked;
  document.documentElement.style.removeProperty("--docked");
  props.runs.dock(null);
});
// Measured again with each reply: the browser not drawn yet is asked for
// again, and a change no event told of (a scale that came after its resize)
// is sent. An area already drawn is not sent twice. Opened by 미리 로그인:
// drawn at the size the slot has by then.
watch(() => props.runs.state.live, schedule);
watch(
  () => props.runs.state.preview?.opened,
  (opened) => {
    if (opened) schedule();
  },
);
</script>
<template>
  <aside
    ref="pane"
    class="browser-pane"
    aria-label="FACTOR 브라우저"
    data-testid="browser-pane"
    :data-docked="runs.state.live.docked"
  >
    <header class="browser-head">
      <div class="browser-page">
        <b data-testid="browser-title">{{
          page?.title || "FACTOR 브라우저"
        }}</b>
        <span v-if="page?.address" data-testid="browser-address">{{
          page.address
        }}</span>
      </div>
      <button
        v-if="mode === 'run'"
        class="browser-close"
        aria-label="닫기"
        title="닫기"
        data-testid="browser-close"
        @click="emit('close')"
      >
        <X />
      </button>
    </header>
    <div ref="slot" class="browser-slot" data-testid="browser-slot"></div>
  </aside>
</template>
<style scoped>
.browser-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: #f4f4f5;
}
/* Of one height, with an address or without: the slot below stays put. */
.browser-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 48px;
  padding: 0 8px 0 14px;
  border-bottom: 1px solid var(--line);
  background: white;
}
.browser-page {
  display: grid;
  flex: 1;
  min-width: 0;
  line-height: 1.35;
}
.browser-page :is(b, span) {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.browser-page b {
  font-size: 13px;
  font-weight: 600;
  color: #1c1d20;
}
.browser-page span {
  font-size: 12px;
  color: #686b73;
}
.browser-close {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  color: #555860;
}
.browser-close:hover {
  background: #f1f1f2;
  color: #1c1d20;
}
.browser-close svg {
  width: 18px;
  height: 18px;
}
/* The native browser is drawn here: nothing of the app goes on top. */
.browser-slot {
  flex: 1;
  min-height: 0;
}
</style>

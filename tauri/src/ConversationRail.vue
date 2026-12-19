<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted, nextTick } from "vue";
interface RailTurn {
  id: string;
  question: string;
  answer: string;
  intro?: string;
}

const props = defineProps<{
  turns: RailTurn[];
  target?: HTMLElement | null;
  saved: Set<string>;
  web?: boolean;
  streaming?: boolean;
}>();
const emit = defineEmits<{ pin: [id: string]; jump: [id: string] }>();
const rail = ref<HTMLElement>();
const panel = ref<HTMLElement>();
const current = ref(0),
  inspected = ref<number>(),
  height = ref(260);
const preview = computed(() =>
  inspected.value === undefined ? null : props.turns[inspected.value],
);
const interval = computed(() =>
  Math.min(
    16,
    Math.max(20, height.value - 8) / Math.max(props.turns.length, 1),
  ),
);
const previewY = computed(() =>
  Math.max(
    62,
    Math.min(
      height.value - 62,
      4 + ((inspected.value ?? 0) + 0.5) * interval.value,
    ),
  ),
);
const caption = (item: RailTurn) =>
  (item.answer || item.intro || "답변을 기다리고 있습니다.")
    .replace(/\s+/g, " ")
    .slice(0, 210);
let observer: ResizeObserver | undefined,
  frame = 0,
  hideTimer: ReturnType<typeof setTimeout> | undefined;
let nodes: HTMLElement[] = [];
function update() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const list = props.target;
    if (!list || !nodes.length) return;
    height.value = rail.value?.clientHeight || 260;
    const start =
      list.getBoundingClientRect().top +
      Math.min(114, list.clientHeight * 0.26);
    let idx = 0;
    if (
      list.scrollHeight - list.scrollTop - list.clientHeight <= 4 &&
      list.scrollTop > 0
    )
      idx = nodes.length - 1;
    else
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].getBoundingClientRect().top <= start) idx = i;
        else break;
      }
    current.value = idx;
  });
}
function refresh() {
  observer?.disconnect();
  if (rail.value) observer?.observe(rail.value);
  nodes = Array.from(
    props.target?.querySelectorAll<HTMLElement>(
      props.web ? "[data-chat-user]" : ".turn[data-turn]",
    ) ?? [],
  );
  for (const node of nodes) observer?.observe(node);
  update();
}
function show(i: number) {
  clearTimeout(hideTimer);
  inspected.value = i;
}
function hide() {
  clearTimeout(hideTimer);
  inspected.value = undefined;
}
function leave() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (!(
      panel.value?.contains(document.activeElement) &&
      document.activeElement?.matches(":focus-visible")
    ))
      hide();
  }, 150);
}
function jump(i: number) {
  const node = nodes[i],
    list = props.target;
  if (!node || !list) return;
  hide();
  const top =
    node.getBoundingClientRect().top -
    list.getBoundingClientRect().top +
    list.scrollTop -
    16;
  list.scrollTo({
    top: Math.max(0, top),
    // A live paint can interrupt the smooth scroll before its first frame.
    // Reach the target now so the parent can suspend auto-follow immediately.
    behavior:
      props.streaming || matchMedia("(prefers-reduced-motion:reduce)").matches
        ? "instant"
        : "smooth",
  });
  emit("jump", props.turns[i].id);
}
function keydown(e: KeyboardEvent, i: number) {
  if (e.key === "Escape") {
    hide();
    return;
  }
  if (e.key.toLowerCase() === "b" && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    emit("pin", props.turns[i].id);
    return;
  }
  const last = props.turns.length - 1;
  const n = (
    { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: last } as Record<
      string,
      number
    >
  )[e.key];
  if (n === undefined) return;
  e.preventDefault();
  const j = Math.max(0, Math.min(n, last));
  rail.value
    ?.querySelectorAll<HTMLButtonElement>(".tick")
    [j]?.focus({ preventScroll: true });
  show(j);
}
function wheel(e: WheelEvent) {
  if (e.ctrlKey || !props.target || !e.deltaY) return;
  e.preventDefault();
  hide();
  const unit =
    e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? props.target.clientHeight : 1;
  props.target.scrollBy({ top: e.deltaY * unit, behavior: "instant" });
}
function hover(e: PointerEvent) {
  const box = rail.value?.getBoundingClientRect();
  if (!box || e.pointerType === "touch") return;
  const i = Math.floor((e.clientY - box.top - 4) / interval.value);
  if (i >= 0 && i < props.turns.length) show(i);
}
watch(
  () => props.target,
  (target, prev) => {
    prev?.removeEventListener("scroll", update);
    target?.addEventListener("scroll", update, { passive: true });
    nextTick(refresh);
  },
  { immediate: true },
);
watch(
  () => [props.turns.length, props.turns[0]?.id],
  () => {
    hide();
    nextTick(refresh);
  },
);
onMounted(() => {
  observer = new ResizeObserver(update);
  refresh();
});
onUnmounted(() => {
  observer?.disconnect();
  props.target?.removeEventListener("scroll", update);
  cancelAnimationFrame(frame);
  clearTimeout(hideTimer);
});
</script>
<template>
  <nav
    @wheel="wheel"
    ref="rail"
    class="turn-rail"
    data-testid="conversation-rail"
    aria-label="대화 빠른 이동"
    :style="{ '--gap': interval + 'px' }"
    @pointerleave="leave"
    @keydown.esc.stop="hide"
    @focusout="leave"
  >
    <div class="ticks" @pointermove="hover" @pointerleave="leave">
      <button
        v-for="(t, i) in turns"
        :key="t.id"
        type="button"
        class="tick"
        :data-index="i"
        :tabindex="current === i ? 0 : -1"
        :aria-current="i === current ? 'location' : undefined"
        :aria-label="
          i +
          1 +
          '번째 질문으로 이동 · ' +
          t.question.slice(0, 80) +
          (saved.has(t.id) ? ' · 북마크' : '')
        "
        :class="{
          here: i === current,
          pointed: i === inspected,
          pin: saved.has(t.id),
        }"
        :style="{
          '--length':
            (inspected === undefined
              ? i === current
                ? 21
                : i % 5 === 0
                  ? 12
                  : 7
              : [30, 23, 17, 12, 9][Math.abs(i - inspected)] || 7) + 'px',
        }"
        @focus="show(i)"
        @pointerenter="show(i)"
        @keydown="keydown($event, i)"
        @click="jump(i)"
      >
        <span></span>
      </button>
    </div>
    <div
      v-if="preview && inspected !== undefined"
      :key="preview.id"
      ref="panel"
      class="rail-preview"
      data-testid="rail-preview"
      :style="{ top: previewY + 'px' }"
      @pointerenter="show(inspected)"
      @pointerleave="leave"
      @focusin="show(inspected)"
    >
      <button type="button" class="excerpt" @click="jump(inspected)">
        <b>{{ preview.question }}</b>
        <span>{{ caption(preview) }}</span>
      </button>
      <button
        class="pin-action"
        :aria-pressed="saved.has(preview.id)"
        :title="saved.has(preview.id) ? '북마크 해제' : '북마크 추가'"
        :aria-label="saved.has(preview.id) ? '북마크 해제' : '북마크 추가'"
        @click="emit('pin', preview.id)"
      >
        <svg
          viewBox="0 0 24 24"
          width="16"
          height="16"
          stroke="currentColor"
          :fill="saved.has(preview.id) ? 'currentColor' : 'none'"
          aria-hidden="true"
        >
          <path d="M5 20.5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v15.5L12 16z" />
        </svg>
      </button>
      <div class="where">
        <span>질문 {{ inspected + 1 }} / {{ turns.length }}</span>
        <button
          aria-label="이전 질문"
          :disabled="inspected === 0"
          @click="show(inspected - 1)"
        >
          <svg
            viewBox="0 0 24 24"
            width="15"
            height="15"
            stroke="currentColor"
            fill="none"
            aria-hidden="true"
          >
            <path d="m6 15 6-6 6 6" />
          </svg>
        </button>
        <button
          aria-label="다음 질문"
          :disabled="inspected === turns.length - 1"
          @click="show(inspected + 1)"
        >
          <svg
            viewBox="0 0 24 24"
            width="15"
            height="15"
            stroke="currentColor"
            fill="none"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      </div>
    </div>
  </nav>
</template>
<style scoped>
.turn-rail button {
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  border: 0;
  background: none;
}
.turn-rail button:disabled {
  opacity: 0.48;
  cursor: default;
}
.turn-rail button:focus-visible {
  outline: 2px solid #2460cf;
  outline-offset: 1px;
}
.turn-rail svg {
  stroke-width: 1.7;
}
.turn-rail {
  direction: ltr;
  position: absolute;
  top: 26px;
  bottom: 24px;
  left: 10px;
  width: 43px;
  z-index: 5;
  pointer-events: none;
  padding-top: 4px;
}
.ticks {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
}
.ticks .tick {
  position: relative;
  flex: none;
  width: 100%;
  height: var(--gap);
  min-height: 0;
  justify-content: flex-start;
  padding: 0 0 0 9px;
  border-radius: 2px;
  gap: 0;
}
.tick span {
  width: var(--length);
  height: min(2px, calc(var(--gap) * 0.42));
  border-radius: 2px;
  background: #c7c8cb;
  transition:
    width 0.13s,
    background 0.12s;
}
.tick.here span,
.tick.pointed span,
.tick:focus-visible span {
  background: #22252a;
}
.tick.pin:not(.pointed):not(.here):not(:focus-visible) span {
  background: #2661d5;
}
.tick.pin:before {
  content: "";
  position: absolute;
  height: 4px;
  width: 4px;
  left: 1px;
  background: #2661d5;
  border-radius: 50%;
}
.rail-preview {
  pointer-events: auto;
  position: absolute;
  left: 48px;
  transform: translateY(-50%);
  padding: 11px 14px 5px;
  width: min(342px, calc(100vw - 108px));
  max-width: calc(100cqi - 70px);
  box-shadow:
    0 5px 22px #1a21311a,
    0 1px 5px #181a2010;
  text-align: left;
  background: #fff;
  border: 1px solid #e2e3e6;
  border-radius: 15px;
}
.rail-preview::before {
  content: "";
  position: absolute;
  inset: 0 100% 0 auto;
  width: 6px;
}
.turn-rail .excerpt {
  display: block;
  text-align: left;
  color: #25282c;
  width: 100%;
  font-size: 14px;
  line-height: 1.55;
}
.excerpt b {
  font-weight: 610;
  display: block;
  padding-right: 32px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.excerpt span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  color: #676b72;
  font-weight: 400;
  margin-top: 5px;
}
.pin-action {
  position: absolute;
  top: 6px;
  right: 8px;
  border-radius: 6px;
  color: #6c727e;
  width: 30px;
  height: 30px;
}
.turn-rail .pin-action[aria-pressed="true"] {
  color: #2459bd;
}
.where {
  color: #737984;
  display: flex;
  align-items: center;
  font-size: 12px;
  margin-top: 4px;
}
.where span {
  margin-right: auto;
}
.where button {
  width: 28px;
  height: 27px;
  border-radius: 6px;
}
.where button:hover,
.pin-action:hover {
  background: #f3f3f4;
}
@container (max-width:590px) {
  .turn-rail {
    left: 8px;
    width: 31px;
  }
  .ticks .tick {
    padding-left: 6px;
  }
  .tick span {
    max-width: 21px;
  }
  .rail-preview {
    left: 36px;
    width: min(295px, calc(100cqi - 56px));
  }
}
</style>

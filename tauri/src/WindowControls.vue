<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";

const props = defineProps<{ beforeClose?: () => Promise<boolean> }>();
const emit = defineEmits<{ failure: [message: string] }>();
const frame = isTauri() ? getCurrentWindow() : null;
const maximized = ref(false);
const sizeLabel = computed(() =>
  maximized.value ? "이전 크기로 복원" : "최대화",
);
let resizeFrame = 0;
let revision = 0;

// Windows can change the placement outside these buttons (double click,
// snapping or the keyboard). Never infer maximization from viewport size.
async function readPlacement() {
  if (!frame) return;
  const ticket = ++revision;
  try {
    const value = await frame.isMaximized();
    if (ticket === revision) maximized.value = value;
  } catch {
    if (ticket === revision)
      emit("failure", "창 크기 상태를 확인하지 못했습니다.");
  }
}
function refresh() {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    void readPlacement();
  });
}
async function control(action: "minimize" | "toggleMaximize" | "close") {
  if (!frame) return;
  try {
    if (action === "close" && props.beforeClose && !(await props.beforeClose()))
      return;
    await frame[action]();
    if (action === "toggleMaximize") refresh();
  } catch {
    emit("failure", "창을 제어하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
}
onMounted(() => {
  if (!frame) return;
  window.addEventListener("resize", refresh);
  window.addEventListener("focus", refresh);
  void readPlacement();
});
onUnmounted(() => {
  revision++;
  cancelAnimationFrame(resizeFrame);
  window.removeEventListener("resize", refresh);
  window.removeEventListener("focus", refresh);
});
</script>

<template>
  <div
    v-if="frame"
    class="window-controls"
    role="group"
    aria-label="창 제어"
    data-testid="window-controls"
    data-tauri-drag-region="false"
  >
    <button
      type="button"
      aria-label="최소화"
      title="최소화"
      data-testid="window-minimize"
      @click="control('minimize')"
    >
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path d="M1 6.5h10" />
      </svg>
    </button>
    <button
      type="button"
      :aria-label="sizeLabel"
      :title="sizeLabel"
      :data-maximized="maximized"
      data-testid="window-maximize"
      @click="control('toggleMaximize')"
    >
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path v-if="maximized" d="M3.5 3.5v-2h7v7h-2M1.5 3.5h7v7h-7z" />
        <rect v-else x="1.5" y="1.5" width="9" height="9" rx="1" />
      </svg>
    </button>
    <button
      type="button"
      class="close"
      aria-label="창 닫기"
      title="닫기 (Alt+F4)"
      aria-keyshortcuts="Alt+F4"
      data-testid="window-close"
      @click="control('close')"
    >
      <svg viewBox="0 0 12 12" aria-hidden="true">
        <path d="m1.25 1.25 9.5 9.5m0-9.5-9.5 9.5" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.window-controls {
  flex: none;
  display: flex;
  align-self: stretch;
  align-items: stretch;
  margin-left: 5px;
}
.window-controls::before {
  content: "";
  width: 1px;
  height: 18px;
  background: var(--line);
  align-self: center;
  margin-right: 4px;
}
.window-controls button {
  width: 46px;
  color: #303239;
  border-radius: 0;
  cursor: default;
  outline-offset: -4px;
}
.window-controls svg {
  width: 12px;
  height: 12px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.1;
  pointer-events: none;
}
.window-controls button:hover {
  color: #111318;
  background: #ececef;
}
.window-controls button:active {
  background: #dfdfe3;
}
.window-controls .close:hover {
  color: #fff;
  background: #c42b1c;
}
.window-controls .close:active {
  background: #a4261b;
}
@media (max-width: 760px) {
  .window-controls {
    margin-left: 2px;
  }
  .window-controls button {
    width: 36px;
  }
}
@media (forced-colors: active) {
  .window-controls button:hover {
    color: HighlightText;
    background: Highlight;
    forced-color-adjust: none;
  }
}
</style>

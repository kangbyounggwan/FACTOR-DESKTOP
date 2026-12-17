<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { onBeforeUnmount, ref, nextTick } from "vue";
import { Mic, MicOff, Square } from "@lucide/vue";
import { initial, clockLabel, warning, type Snapshot } from "./state";

const id = (window as Window & { __metisTicket?: string }).__metisTicket;
const snapshot = ref<Snapshot>({ ...initial });
const text = ref<HTMLElement>();
const busy = ref(false);
const ending = ref(false);
let count = 0;
let closed = false;
let serial = 0;
let timer: number | undefined;
async function act(kind: "read" | "stop" | "renew") {
  if (closed || (kind === "read" && busy.value)) return;
  const current = ++serial;
  window.clearTimeout(timer);
  if (kind !== "read") busy.value = true;
  const request =
    kind === "renew"
      ? { kind, cycle: snapshot.value.cycle, enabled: !snapshot.value.extend }
      : { kind };
  try {
    const result = await invoke<Snapshot>("gemini_ticket", { id, request });
    if (current !== serial || closed) return;
    if (kind === "stop") {
      ending.value = true;
      closed = true;
      return;
    }
    const changed = result.caption !== snapshot.value.caption;
    snapshot.value = result;
    count = 0;
    if (changed) {
      await nextTick();
      if (text.value) text.value.scrollTop = text.value.scrollHeight;
    }
  } catch {
    if (current !== serial) return;
    if (++count >= 3) {
      ending.value = true;
    }
  } finally {
    if (current === serial && !closed) {
      busy.value = false;
      timer = window.setTimeout(() => void act("read"), 400);
    }
  }
}
void act("read");
onBeforeUnmount(() => {
  closed = true;
  window.clearTimeout(timer);
});
</script>
<template>
  <main
    class="ticket"
    data-testid="gemini-ticket"
    :class="{ soon: warning(snapshot) }"
  >
    <header data-tauri-drag-region>
      <i aria-hidden="true"></i><b>메티스라이브</b>
      <span>Gemini Live 1</span>
      <strong data-testid="ticket-clock">{{
        snapshot.connecting ? "연결 중" : clockLabel(snapshot.remaining)
      }}</strong>
    </header>
    <div v-if="ending" role="status" class="notice">라이브를 종료합니다.</div>
    <div
      v-else-if="warning(snapshot)"
      class="notice"
      role="status"
      data-testid="ticket-renewal"
    >
      <b>{{
        snapshot.extend ? "15분 연장 예정" : "1분 안에 창 공유가 종료됩니다"
      }}</b>
      <span>{{
        snapshot.extend
          ? "같은 창으로 새로운 검토를 시작합니다."
          : "연장하면 이전 맥락을 비우고 새로 시작합니다."
      }}</span>
    </div>
    <p v-else ref="text" dir="auto" data-testid="ticket-caption">
      {{
        snapshot.connecting
          ? "Google에 연결하고 있습니다."
          : snapshot.caption ||
            "창을 살펴보다가 필요한 내용이 있으면 알려드릴게요."
      }}
    </p>
    <footer>
      <span :title="snapshot.microphone ? '마이크 켜짐' : '마이크 꺼짐'">
        <Mic v-if="snapshot.microphone" :size="14" /><MicOff
          v-else
          :size="14"
        />
        {{ snapshot.connecting ? "공유 준비" : "창 1개 공유 중" }}
      </span>
      <button
        v-if="warning(snapshot)"
        type="button"
        :disabled="busy"
        data-testid="ticket-extend"
        @click="act('renew')"
      >
        {{ snapshot.extend ? "연장 취소" : "15분 연장" }}
      </button>
      <button
        type="button"
        class="stop"
        data-testid="ticket-stop"
        @click="act('stop')"
      >
        <Square :size="10" fill="currentColor" />종료
      </button>
    </footer>
  </main>
</template>
<style>
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  font-family: "Pretendard Variable", "Malgun Gothic", sans-serif;
  color: #1b2029;
  font-size: 14px;
  line-height: 1.45;
  overflow: hidden;
}
.ticket {
  height: 100vh;
  padding: 12px 15px 11px;
  display: grid;
  grid-template-rows: 24px minmax(0, 1fr) 29px;
  gap: 9px;
  border: 1px solid #d8dee8;
  background: white;
}
.ticket.soon {
  border-color: #eac783;
  background: #fffbf3;
}
header,
footer,
footer span,
button {
  display: flex;
  align-items: center;
  gap: 7px;
  user-select: none;
}
header {
  cursor: move;
  white-space: nowrap;
}
header > * {
  pointer-events: none;
}
header i {
  height: 8px;
  width: 8px;
  background: #147c5d;
  border-radius: 50%;
}
.soon header i {
  background: #b15f05;
}
header span,
footer span {
  font-size: 12px;
  color: #5d6677;
}
header strong {
  font-size: 15px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  margin-left: auto;
}
.soon header strong,
.notice b {
  color: #905007;
}
p,
.notice {
  margin: 0;
  align-self: center;
  max-height: 100%;
  overflow: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  scrollbar-width: thin;
}
.notice {
  display: grid;
  gap: 2px;
  line-height: 1.35;
  white-space: normal;
}
.notice span {
  font-size: 12.5px;
  color: #505766;
}
footer span {
  margin-right: auto;
}
button {
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  border: 1px solid #d9dfe9;
  background: #fff;
  color: #263241;
  border-radius: 7px;
  cursor: pointer;
  height: 29px;
  padding: 0 10px;
  white-space: nowrap;
}
button:hover {
  background: #f1f4f9;
}
button:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 1px;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
button.stop {
  color: #ac2d26;
  border-color: #e7c9c6;
}
@media (max-width: 280px) {
  header span,
  footer span {
    display: none;
  }
  footer {
    justify-content: flex-end;
  }
}
@media (max-height: 155px) {
  .ticket {
    padding-block: 7px;
    gap: 5px;
  }
}
</style>

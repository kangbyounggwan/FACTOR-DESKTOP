<script setup lang="ts">
import {
  Bookmark,
  CircleAlert,
  CircleCheck,
  MessagesSquare,
  Pause,
  Play,
  ShieldQuestion,
  Square,
  Trash2,
  FileCheck2,
  X,
  Zap,
} from "@lucide/vue";
import type { Capture } from "./capture";
import type { Studio } from "./store";
import { timestr } from "./model";
import {
  choiceText,
  endedText,
  live,
  passedText,
  questionText,
  type Choice,
} from "./automation";
import { computed, nextTick, ref, watch } from "vue";
const props = defineProps<{
  capture: Capture;
  studio: Studio;
  canResume: boolean;
  // The run session on show, which says all this by itself.
  viewing: string;
}>();
const emit = defineEmits<{ open: []; session: [id: string]; away: [] }>();
const state = props.capture.state;
const confirm = ref(false);
watch(
  () => state.phase,
  () => {
    confirm.value = false;
  },
);
// An automation runs, asks and ends here, whatever view is open: a small
// pill while it goes on, the whole bar while it asks.
const runs = props.studio.runs,
  auto = runs.state;
const run = computed(() =>
  live(auto.live) && !(auto.live.session && auto.live.session === props.viewing)
    ? auto.live
    : undefined,
);
const question = computed(() =>
  run.value?.state === "asking" ? run.value.question : undefined,
);
const starting = computed(() =>
  !live(auto.live) && auto.run ? auto.run.name : "",
);
const ended = computed(() => auto.results.find((r) => !r.seen));
// What ends on show needs no notice.
watch(
  [ended, () => props.viewing],
  ([o, viewing]) => {
    if (o?.session && o.session === viewing) runs.seen(o.key);
  },
  { immediate: true },
);
// A control that goes takes the focus with it: it moves to the run's pill,
// a result, the next button of the bar, or else to the page's heading.
async function regain() {
  await nextTick();
  const next = document
    .querySelector(".shell-status")
    ?.querySelector<HTMLElement>(
      'button[data-testid="run-pill"], button[data-testid="run-result-open"], .track button:not(:disabled)',
    );
  if (next) next.focus();
  else emit("away");
}
// An answer given in the bar: once the question goes, so does its button.
let answering = false;
function answer(id: number, choice: Choice) {
  answering = true;
  runs.answer(id, choice);
}
watch(question, (q, old) => {
  if (!answering || !old || q?.id === old.id) return;
  answering = false;
  void regain();
});
function close(what: () => void) {
  what();
  void regain();
}
function drafts() {
  const s = props.studio.state;
  if (s.dirty || s.page === "review")
    s.alert = "작성 중인 내용을 마친 뒤 초안함을 열어 주세요.";
  else props.studio.show("drafts");
  emit("open");
}
</script>
<template>
  <div
    v-if="question && run?.run"
    class="track"
    data-testid="run-bar"
    data-state="asking"
  >
    <Zap /><strong data-testid="run-name">{{ run.run.name }}</strong
    ><span class="sr-only">, </span>
    <span class="ask" data-testid="run-question">{{
      questionText(question, auto.run)
    }}</span>
    <q
      v-if="question.kind === 'risky' && question.text"
      class="said"
      data-testid="run-question-said"
      >{{ question.text }}</q
    >
    <button
      v-for="(choice, i) in question.choices"
      :key="choice"
      :class="{ end: !i, choice: i }"
      :disabled="auto.answered === question.id"
      :data-testid="'run-choice-' + choice"
      @click="answer(question.id, choice)"
    >
      {{ choiceText(question, choice) }}
    </button>
    <button
      v-if="run.session"
      data-testid="run-session-open"
      @click="emit('session', run.session)"
    >
      <MessagesSquare />세션 보기
    </button>
    <span v-if="auto.queue.length" data-testid="run-queue"
      >실행 대기 {{ auto.queue.length }}건</span
    >
  </div>
  <div
    v-if="(run?.run && !question) || starting || ended"
    class="track compact"
    data-testid="run-compact"
  >
    <component
      :is="run?.session ? 'button' : 'span'"
      v-if="run?.run && !question"
      class="pill"
      data-testid="run-pill"
      :data-state="run.state"
      :title="
        run.state === 'approval'
          ? undefined
          : '단계 ' + Math.min(run.index + 1, run.total) + '/' + run.total
      "
      @click="run.session && emit('session', run.session)"
    >
      <template v-if="run.state === 'approval'"
        ><ShieldQuestion /><span>허용 대기</span></template
      >
      <template v-else><Zap /><span>자동화 실행 중</span></template>
      <span class="dot" aria-hidden="true">·</span
      ><span class="sr-only">, </span>
      <span class="name">{{ run.run.name }}</span>
      <!-- Seen, never read out: the bar is a live region, and the count
           moves at every step. -->
      <span v-if="run.state !== 'approval'" class="count" aria-hidden="true"
        >{{ Math.min(run.index + 1, run.total) }}/{{ run.total }}</span
      >
    </component>
    <span
      v-else-if="starting"
      class="pill"
      data-testid="run-pill"
      data-state="starting"
      ><Zap /><span>자동화 시작 중</span
      ><span class="dot" aria-hidden="true">·</span
      ><span class="sr-only">, </span
      ><span class="name">{{ starting }}</span></span
    >
    <span
      v-if="auto.queue.length && !question"
      class="queue"
      data-testid="run-queue"
      >실행 대기 {{ auto.queue.length }}건</span
    >
    <span
      v-if="ended"
      class="pill ended"
      data-testid="run-ended"
      :data-state="
        ended.result.reason === 'finished' && !ended.result.unsure.length
          ? 'done'
          : 'check'
      "
    >
      <component
        :is="ended.session ? 'button' : 'span'"
        class="open"
        data-testid="run-result-open"
        @click="ended.session && emit('session', ended.session)"
        ><component
          :is="
            ended.result.reason === 'finished' && !ended.result.unsure.length
              ? CircleCheck
              : CircleAlert
          "
        /><span>{{ endedText(ended) }}</span
        ><span class="dot" aria-hidden="true">·</span
        ><span class="sr-only">, </span
        ><span class="name">{{ ended.run.name }}</span
        ><template v-if="ended.session"
          ><span class="dot" aria-hidden="true">·</span
          ><span class="sr-only">, </span><b>결과 보기</b></template
        ></component
      ><button
        class="dismiss"
        aria-label="실행 결과 알림 닫기"
        @click="close(() => ended && runs.seen(ended.key))"
      >
        <X />
      </button>
    </span>
  </div>
  <div v-if="auto.waiting.length" class="track" data-testid="run-waiting">
    <ShieldQuestion /><strong>허용 대기 {{ auto.waiting.length }}건</strong
    ><span>{{ auto.waiting[0].name }}</span>
    <button
      class="end"
      data-testid="run-allow"
      @click="runs.allow(auto.waiting[0].id)"
    >
      허용
    </button>
    <button
      class="choice"
      data-testid="run-allow-cancel"
      @click="runs.drop(auto.waiting[0].id)"
    >
      취소
    </button>
  </div>
  <div v-if="auto.problem" class="track" data-testid="run-problem">
    <CircleAlert /><span>{{ auto.problem }}</span>
    <button
      aria-label="자동화 알림 닫기"
      @click="close(() => (auto.problem = ''))"
    >
      <X />
    </button>
  </div>
  <div v-if="studio.state.passed" class="track" data-testid="run-passed">
    <CircleAlert /><span>{{ passedText(studio.state.passed) }}</span>
    <button
      aria-label="지난 일정 알림 닫기"
      @click="close(() => (studio.state.passed = 0))"
    >
      <X />
    </button>
  </div>
  <div v-if="state.phase !== 'idle'" class="track" data-testid="capture-bar">
    <i :class="{ paused: state.phase !== 'recording' }"></i>
    <strong>{{
      state.phase === "choosing"
        ? state.scope === "desktop"
          ? "화면 선택 중"
          : "창 선택 중"
        : state.phase === "stopping"
          ? "마치는 중"
          : state.phase === "paused"
            ? "일시 정지"
            : state.scope === "desktop"
              ? state.window
                ? "PC 전체 녹화 중"
                : "PC 전체 클릭 기록 중"
              : state.window
                ? "창 녹화 중"
                : "동작 기록 중"
    }}</strong>
    <span aria-hidden="true">{{ timestr(state.seconds) }}</span>
    <span>{{ state.steps.length }}단계</span>
    <span v-if="state.watching" data-testid="capture-clicks"
      >클릭 {{ state.clicks }}건</span
    >
    <span v-else-if="state.lost" data-testid="capture-clicks-lost"
      >클릭 기록 중단</span
    >
    <template v-if="confirm">
      <b>기록을 버릴까요?</b><button @click="confirm = false">아니요</button>
      <button @click="capture.discard()">기록 버리기</button>
    </template>
    <template
      v-else-if="state.phase === 'recording' || state.phase === 'paused'"
    >
      <button
        v-if="state.phase === 'recording'"
        data-testid="capture-mark"
        @click="capture.add('', 'manual')"
      >
        <Bookmark />표식
      </button>
      <button
        :disabled="state.phase === 'paused' && !canResume"
        data-testid="capture-pause"
        @click="capture.pause()"
      >
        <component :is="state.phase === 'paused' ? Play : Pause" />{{
          state.phase === "paused" ? "계속" : "일시 정지"
        }}
      </button>
      <button class="end" data-testid="capture-stop" @click="capture.stop()">
        <Square />종료 후 검토
      </button>
      <button aria-label="기록 버리기" @click="confirm = true">
        <Trash2 />
      </button>
    </template>
    <span v-if="state.warning">{{ state.warning }}</span>
    <span v-if="state.phase === 'paused' && !canResume"
      >업무 대화로 돌아가면 계속할 수 있습니다.</span
    >
  </div>
  <div
    v-else-if="studio.state.newCount"
    class="track"
    data-testid="ready-draft"
  >
    <FileCheck2 />예약 초안 {{ studio.state.newCount }}건이 준비됐습니다.
    <button @click="drafts">초안함 열기</button>
    <button aria-label="초안 알림 닫기" @click="studio.state.newCount = 0">
      <X />
    </button>
  </div>
</template>
<style scoped>
.track {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 5px 14px;
  font-size: 13px;
  padding: 7px 10px;
  background: #f8f8f9;
  border-block: 1px solid #eee;
  color: #303238;
  font-variant-numeric: tabular-nums;
}
.track i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #cc342a;
}
.track .paused {
  background: #86898e;
}
.track button {
  padding: 5px 8px;
  border-radius: 7px;
  gap: 5px;
}
.track button:hover {
  background: #e7e7e9;
  color: #17181c;
}
.track svg {
  width: 15px;
  height: 15px;
}
.track .end {
  background: #1c1d20;
  color: white;
}
.track .end svg,
.track .stop {
  fill: currentColor;
  width: 10px;
}
.track + .track {
  border-top: 0;
}
.track .ask {
  min-width: 0;
  overflow-wrap: anywhere;
}
.track .said {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: #5d6068;
}
.track .choice {
  background: white;
  border: 1px solid #d9dadd;
  padding-block: 4px;
}
.track :is(.choice, .end):disabled {
  opacity: 0.5;
  pointer-events: none;
}
/* The run while nothing is asked, and how it ended: a pill on a slim
   line, so the page below keeps its place. */
.track.compact {
  gap: 4px 10px;
  padding: 4px 10px;
  background: white;
  border-top: 0;
}
.track .pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  min-height: 28px;
  padding: 0 12px;
  border-radius: 14px;
  background: #f1f2f4;
  font-size: 12.5px;
  font-weight: 520;
  white-space: nowrap;
}
.track button.pill:hover,
.track .pill .open:hover {
  background: #e6e7ea;
}
.track .pill .name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 620;
  color: #1c1d20;
}
.track .pill .count,
.track .pill .dot,
.track .queue {
  font-size: 12.5px;
  color: #5d6068;
}
.track .pill[data-state="running"] > svg {
  color: #2156bd;
}
.track .pill[data-state="approval"] > svg {
  color: #8d5100;
}
.track .pill.ended {
  gap: 0;
  padding: 0;
  background: none;
}
.track .pill .open {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 28px;
  padding: 0 12px;
  border-radius: 14px;
  background: #f1f2f4;
}
.track .pill .open b {
  color: #234fba;
  font-weight: 600;
}
.track .pill.ended[data-state="done"] .open > svg {
  color: #1f9d6c;
}
.track .pill.ended[data-state="check"] .open > svg {
  color: #b26b00;
}
.track .pill .dismiss {
  padding: 5px;
  margin-left: 2px;
  border-radius: 14px;
}
</style>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { AppWindow, Pin, Play, Square, SquareStack, Zap } from "@lucide/vue";
import RunResult from "./RunResult.vue";
import {
  choiceText,
  endedOf,
  live,
  liveState,
  progress,
  questionText,
  sessionState,
  sessionStates,
  sessionsMost,
  stamp,
  whereText,
  type Choice,
  type Ended,
  type Session,
  type SessionState,
  type Sessions,
} from "./automation";
import { headline, earlierOf } from "./runInsight";
import {
  conditionText,
  keptText,
  ruleOf,
  type Kept,
  type Saved,
} from "./conditions";
import type { RunChats } from "./conversation";
import type { Studio } from "./store";
import type { Turn } from "../harness-contract";
import "./studio.css";

// One run in the conversation of its automation: how it goes while it
// runs, with its question and the choices to answer it, and what it found
// once it is over. The newest run of the conversation opens on its result;
// an earlier one folds to its line on top.
const props = defineProps<{
  turn: Turn;
  studio: Studio;
  sessions: Sessions;
  chats: RunChats;
  // The newest run of its conversation.
  latest: boolean;
  // Its FACTOR browser is docked beside the conversation.
  pane: boolean;
}>();
const emit = defineEmits<{
  record: [session: string];
  again: [];
  browser: [];
  task: [title: string, told: (issue: string) => void];
  pin: [conditions: Saved[]];
}>();
const runs = props.studio.runs,
  auto = runs.state;
const run = computed(() => props.turn.run!);
const session = computed(() => run.value.session);
const head = computed(() =>
  props.sessions.state.list.find((h) => h.id === session.value),
);
const now = computed(() =>
  session.value && live(auto.live) && auto.live.session === session.value
    ? auto.live
    : undefined,
);
const question = computed(() =>
  now.value?.state === "asking" ? now.value.question : undefined,
);
const automation = computed(() =>
  props.studio.db.automations?.find((a) => a.id === run.value.automation),
);
// Before the journal has the run: on its way, waiting its turn, waiting
// for an allow, or not started.
const before = computed(() => {
  if (session.value) return "";
  const id = run.value.automation;
  if (auto.waiting.some((w) => w.id === id))
    return "허용 대기 · 실행 막대에서 허용";
  if (auto.queue.some((q) => q.id === id)) return "실행 대기 · 다른 자동화 뒤";
  if (auto.run?.id === id || runs.pending(id)) return "시작 중";
  return "시작 안 됨" + (auto.problem ? " · " + auto.problem : "");
});
const outcome = computed(() =>
  auto.results.find((r) => !!session.value && r.session === session.value),
);
const record = computed(() => props.chats.records.get(session.value));
const where = computed(() =>
  whereText(
    automation.value?.target ?? { kind: head.value?.kind ?? "browser" },
    true,
  ),
);
const finished = computed((): Ended | undefined => {
  if (now.value || !session.value) return;
  const s = record.value;
  if (s && (s.result || s.interrupted || s.reason === "interrupted"))
    return endedOf(s, where.value);
  if (outcome.value) return { ...outcome.value, where: where.value };
});
// The record is read once the run is over, and again when the journal
// tells of its end.
watch(
  () => [session.value, head.value?.reason ?? ""] as const,
  ([id, reason]) => {
    if (id && reason)
      void props.chats.load(id, !!record.value && !record.value.reason);
  },
  { immediate: true },
);
const state = computed((): SessionState => {
  if (now.value) return liveState(now.value);
  const h = head.value,
    o = outcome.value;
  if (h && (h.reason || h.interrupted || !o)) return sessionState(h);
  if (!o) return "running";
  return o.result.unsure.length
    ? "check"
    : o.result.reason === "finished"
      ? "done"
      : "stopped";
});
const started = computed(() => head.value?.started ?? record.value?.started);
const kept = computed((): Kept[] => head.value?.conditions ?? []);
const line = computed(() => (finished.value ? headline(finished.value) : ""));
// The run's line is its answer in the conversation: its rail and search
// read it.
watch(
  line,
  (text) => {
    if (text) props.turn.answer = text;
  },
  { immediate: true },
);
const open = ref(props.latest);
watch(
  () => props.latest,
  (latest) => {
    if (latest) open.value = true;
  },
);
// The last earlier run of the same automation that read a page, for 바뀐 점.
const previous = shallowRef<Session | null>();
watch(
  () => (finished.value && open.value ? head.value : undefined),
  async (h) => {
    if (!h) return;
    const list = props.sessions.state.list;
    const earlier = earlierOf(list, h).slice(0, 3);
    if (
      !list.some(
        (s) => s.automationId === h.automationId && s.started < h.started,
      )
    ) {
      previous.value = list.length < sessionsMost ? null : undefined;
      return;
    }
    for (const e of earlier) {
      const read = await props.chats.load(e.id);
      if (read?.pages.length) {
        previous.value = read;
        return;
      }
    }
    previous.value = undefined;
  },
  { immediate: true },
);
const busy = computed(
  () => !!automation.value && runs.pending(automation.value.id),
);
// The conditions of this run as the automation would keep them, when each
// can be kept: days by the rule they had on the day it ran.
const pinnable = computed((): Saved[] | undefined => {
  const a = automation.value;
  if (!a || !kept.value.length || started.value === undefined) return;
  const saved: Saved[] = [];
  for (const c of kept.value) {
    if (c.kind === "field")
      saved.push({ kind: "field", name: c.name, value: c.value });
    else {
      const rule = ruleOf(c.from, c.to, new Date(started.value));
      if (!rule) return;
      saved.push({ kind: "days", rule });
    }
  }
  const same =
    JSON.stringify(saved.map(conditionText).sort()) ===
    JSON.stringify((a.conditions ?? []).map(conditionText).sort());
  return same ? undefined : saved;
});
const browser = computed(
  () => !!now.value && now.value.run?.kind === "browser",
);
function choose(choice: Choice) {
  const q = question.value;
  if (q) runs.answer(q.id, choice);
}
const taskNote = ref("");
function addTask(title: string) {
  emit("task", title, (issue) => {
    taskNote.value = issue || "오늘 할 일에 추가 완료";
  });
}
</script>
<template>
  <section
    class="run-turn"
    :data-state="before ? 'waiting' : state"
    data-testid="run-turn"
    :data-session="session || undefined"
  >
    <header class="run-turn-head">
      <Zap class="mark" aria-hidden="true" />
      <b>{{ run.scheduled ? "예약 실행" : "실행" }}</b>
      <span
        class="session-state"
        :data-state="before ? 'approval' : state"
        data-testid="run-turn-state"
        >{{ before || sessionStates[state] }}</span
      >
      <time v-if="started" data-testid="run-turn-started">{{
        stamp(started).slice(0, 16)
      }}</time>
    </header>
    <p
      v-if="kept.length"
      class="run-turn-conditions"
      data-testid="run-turn-conditions"
    >
      조건 · {{ keptText(kept) }}
    </p>
    <template v-if="now">
      <p class="progress" data-testid="run-turn-progress">
        <span class="dot" aria-hidden="true"></span>
        <template v-if="now.state === 'approval'"
          >허용 대기 · 허용 창에서 허용을 누르면 실행</template
        >
        <template v-else
          >{{ progress(now) }}{{ question ? " · 응답 대기" : "" }}</template
        >
      </p>
      <article
        v-if="question"
        class="card ask"
        data-state="pending"
        data-testid="run-turn-question"
      >
        <p class="ask-text">{{ questionText(question) }}</p>
        <q v-if="question.kind === 'risky' && question.text" class="said">{{
          question.text
        }}</q>
        <div class="choices">
          <button
            v-for="(choice, i) in question.choices"
            :key="choice"
            :class="i ? 'sk-ghost' : 'sk-primary'"
            :disabled="auto.answered === question.id"
            :data-testid="'run-turn-choice-' + choice"
            @click="choose(choice)"
          >
            {{ choiceText(question, choice) }}
          </button>
        </div>
      </article>
      <div class="sk-actions">
        <button
          v-if="browser && !pane"
          class="sk-ghost"
          data-testid="run-turn-browser"
          @click="emit('browser')"
        >
          <AppWindow />브라우저 보기
        </button>
        <button
          class="sk-ghost"
          data-testid="run-turn-stop"
          @click="runs.stop()"
        >
          <Square class="stop" />중지
        </button>
      </div>
    </template>
    <template v-else-if="finished">
      <RunResult
        v-if="open"
        :ended="finished"
        :previous="previous"
        :again="!!automation"
        tasks
        :task-note="taskNote"
        @task="addTask"
      >
        <template #actions>
          <button
            v-if="automation"
            class="sk-ghost"
            data-testid="run-turn-again"
            :disabled="busy"
            @click="emit('again')"
          >
            <Play />{{ busy ? "실행 대기" : "다시 실행" }}
          </button>
          <button
            v-if="session"
            class="sk-ghost"
            data-testid="run-turn-record"
            @click="emit('record', session)"
          >
            <SquareStack />실행 기록
          </button>
          <button
            v-if="pinnable"
            class="sk-ghost"
            data-testid="run-turn-pin"
            :title="'예약 실행마다 ' + pinnable.map(conditionText).join(' · ')"
            @click="emit('pin', pinnable)"
          >
            <Pin />예약에 이 조건 사용
          </button>
        </template>
      </RunResult>
      <button
        v-else
        type="button"
        class="run-turn-fold"
        data-testid="run-turn-fold"
        :aria-expanded="false"
        @click="open = true"
      >
        <span>{{ line }}</span><b>결과 펼치기</b>
      </button>
    </template>
  </section>
</template>
<style scoped>
.run-turn {
  display: grid;
  gap: 10px;
  max-width: 760px;
  margin-top: 4px;
}
.run-turn-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-size: 14px;
}
.run-turn-head .mark {
  width: 16px;
  height: 16px;
  color: #2156bd;
}
.run-turn-head time {
  color: var(--sk-faint);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.session-state {
  flex: none;
  padding: 2px 8px;
  border-radius: 6px;
  background: #f1f2f3;
  color: #5a5d66;
  font-size: 12px;
  font-weight: 600;
}
.session-state[data-state="running"] {
  background: #eaf1fd;
  color: #1d4fb0;
}
.session-state[data-state="done"] {
  background: #e9f5ef;
  color: #176249;
}
.session-state:is(
  [data-state="check"],
  [data-state="interrupted"],
  [data-state="approval"],
  [data-state="asking"]
) {
  background: #fff3dc;
  color: #7a4a06;
}
.session-state[data-state="stopped"] {
  background: #fbeeec;
  color: #9a2f21;
}
.run-turn-conditions {
  font-size: 13px;
  color: #43464d;
  overflow-wrap: anywhere;
}
.card {
  border: 1px solid var(--sk-line);
  border-radius: 12px;
  padding: 14px 16px;
}
.ask[data-state="pending"] {
  border-color: #efc879;
  background: #fffaf0;
}
.ask-text {
  font-size: 14.5px;
  line-height: 1.6;
}
.said {
  display: block;
  margin-top: 6px;
  font-size: 13px;
  color: #5d6068;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
.progress {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 13.5px;
  color: var(--sk-faint);
  font-variant-numeric: tabular-nums;
}
.dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #2156bd;
  animation: beat 1.6s ease-in-out infinite;
}
@keyframes beat {
  50% {
    opacity: 0.35;
  }
}
.stop {
  fill: currentColor;
}
.run-turn-fold {
  display: flex;
  align-items: baseline;
  gap: 12px;
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--sk-line);
  border-radius: 10px;
  background: white;
  text-align: left;
  font-size: 13.5px;
  color: #3d4048;
}
.run-turn-fold span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.run-turn-fold b {
  flex: none;
  font-size: 13px;
  font-weight: 560;
  color: #1d4fb0;
}
.run-turn-fold:hover {
  background: var(--sk-hover);
}
@media (prefers-reduced-motion: reduce) {
  .dot {
    animation: none;
  }
}
</style>

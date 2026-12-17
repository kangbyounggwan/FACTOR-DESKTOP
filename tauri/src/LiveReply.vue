<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from "vue";
import { replyOpening } from "./reply-opening";
import TurnProgress from "./TurnProgress.vue";
import ToolActivity from "./ToolActivity.vue";
import AnswerText from "./AnswerText.vue";
import type { Turn } from "./harness-contract";
import { useTypingReveal } from "../scripts/live-typing.mjs";
import {
  elapsed,
  phases,
  waitingForAnswer,
  streamingProse,
} from "./chat-timing";

const props = defineProps<{ turn: Turn; instant?: boolean }>();
const emit = defineEmits<{
  paint: [string, string];
  opening: [string, number];
}>();
// A history entry or a completed message remounted on navigation paints once.
const animate = props.turn.phase === "streaming";
const live = computed(() => props.turn.phase === "streaming");
const timing = computed(() => props.turn.timing!);
const prose = computed(() =>
  live.value ? streamingProse(props.turn.answer) : props.turn.answer,
);
const { visible, typing } = useTypingReveal(() => prose.value, {
  instant: () =>
    !!props.instant ||
    !animate ||
    !["streaming", "done"].includes(props.turn.phase),
});
// Only matched strong-emphasis pairs get markup, as in AnswerText. A
// partially received heading should not flash raw markdown on the screen.
const parts = computed(() => {
  const pieces = visible.value.split(/\*\*([^*\r\n]{1,160})\*\*/g);
  const tail = pieces.length - 1;
  pieces[tail] = pieces[tail].replace(/\*\*([^*\r\n]{0,160})\*?$/u, "$1");
  if (prose.value.startsWith(visible.value + "*") && pieces[tail].endsWith("*"))
    pieces[tail] = pieces[tail].slice(0, -1);
  return pieces;
});
const waiting = computed(() => waitingForAnswer(props.turn));
// This short, question-specific line is UI only. It never enters the
// conversation, receipt, prompt, export, report or first-answer timer.
const opening = computed(() =>
  waiting.value &&
  props.turn.source === "server" &&
  !props.turn.reattached &&
  timing.value.previousText === undefined
    ? replyOpening(props.turn.question)
    : "",
);
const { visible: preface, typing: writingOpening } = useTypingReveal(
  () => opening.value,
  {
    instant: () => !!props.instant || !animate,
  },
);
onMounted(() => {
  if (preface.value && timing.value.opening === undefined && !document.hidden)
    emit("opening", props.turn.id, elapsed(timing.value));
});
const expanded = ref(false);
const detailsId = useId();
const region = ref<HTMLElement>();
const summary = computed(() => {
  const log = props.turn.activity;
  if (!log?.items.length) return "";
  return "도구 " + log.items.length + "건";
});
function keepFocus() {
  if (region.value?.contains(document.activeElement))
    region.value.closest<HTMLElement>(".turn")?.focus({ preventScroll: true });
}
const message = computed(() => {
  const t = timing.value;
  if (!waiting.value) return phases.text;
  if (props.turn.source !== "server") return "답변 작성 중";
  if (t.detail) return t.detail;
  switch (t.stage) {
    case "prepare":
      return "질문 전송 준비 중";
    case "request":
      return "서버 응답 대기 중";
    case "headers":
    case "bytes":
      return "서버에 연결됨";
    case "retry":
      return "답변 복구 중";
    case "interpret":
      return "질문 범위 확인 중";
    case "lookup":
      return "관련 자료 조회 중";
    case "results":
      return "조회 결과 확인 중";
    case "card":
      return "자료 카드 수신";
    case "compose":
      return "답변 정리 중";
    default:
      return phases[t.stage];
  }
});
const details = ref<HTMLElement>();
async function toggleDetails() {
  expanded.value = !expanded.value;
  if (!expanded.value) return;
  await nextTick();
  // Only an explicit expansion may move a reader who scrolled up.
  if (expanded.value && live.value)
    details.value?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
watch(live, (value) => {
  if (!value) {
    keepFocus();
    expanded.value = false;
  }
});
onBeforeUnmount(keepFocus);
watch(
  [visible, preface, expanded, waiting, message, summary],
  () => emit("paint", props.turn.id, parts.value.join("")),
  { flush: "post" },
);
</script>

<template>
  <div
    v-if="live"
    ref="region"
    class="live-wait"
    :data-testid="waiting ? 'waiting-for-answer' : 'receiving-answer'"
  >
    <p
      v-if="opening"
      class="opening"
      :class="{ writing: writingOpening }"
      data-testid="reply-opening"
      :data-typing="writingOpening"
    >
      <span aria-hidden="true">{{ preface }}</span>
      <span class="sr-only">{{ opening }}</span>
    </p>
    <TurnProgress
      :label="message"
      :summary="summary"
      :expanded="expanded"
      :controls="detailsId"
      @toggle="toggleDetails"
    />
    <div
      v-show="expanded"
      ref="details"
      :id="detailsId"
      class="progress-details"
      data-testid="progress-details"
      role="region"
      tabindex="0"
      aria-label="처리 과정"
    >
      <template v-if="expanded">
        <div class="route">
          <span
            v-for="(step, index) in turn.steps"
            :key="index"
            :data-state="step.state"
            >{{ step.label }}</span
          >
        </div>
        <ToolActivity v-if="turn.activity" :log="turn.activity" live inline />
      </template>
    </div>
  </div>
  <div v-if="!waiting" class="live-body" :data-typing="typing">
    <AnswerText
      v-if="!live && !typing"
      :text="visible"
      :question="turn.question"
    />
    <p
      v-else
      class="answer-text writing"
      :aria-hidden="typing ? 'true' : undefined"
    >
      <template v-for="(part, i) in parts" :key="i"
        ><strong v-if="i % 2">{{ part }}</strong
        ><template v-else>{{ part }}</template></template
      >
    </p>
    <span v-if="typing" class="sr-only">{{ prose }}</span>
  </div>
</template>
<style scoped>
.live-wait {
  margin-top: -4px;
  min-width: 0;
}
.opening {
  margin: 0 0 6px;
  line-height: 1.66;
  font-size: var(--chat-size, 16px);
  color: #26282e;
  overflow-wrap: anywhere;
  word-break: keep-all;
}
.progress-details {
  max-height: clamp(100px, 30vh, 320px);
  overflow: auto;
  scrollbar-width: thin;
  margin: 6px 0 12px 5px;
  padding: 2px 0 2px 15px;
  border-left: 1px solid #dedfe2;
  white-space: normal;
  color: #616671;
  line-height: 1.65;
  font-size: 12.5px;
  overflow-wrap: anywhere;
}
.route {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 6px;
}
.route span + span::before {
  content: "›";
  margin-right: 6px;
  color: #94989e;
}
.route [data-state="active"] {
  color: #272b32;
}
.writing::after {
  content: "";
  display: inline-block;
  vertical-align: -0.12em;
  height: 1.05em;
  width: 2px;
  background: var(--blue);
  margin-left: 3px;
  animation: caret 1s ease-in-out infinite;
}
@keyframes caret {
  0%,
  38%,
  100% {
    opacity: 1;
  }
  70% {
    opacity: 0.2;
  }
}
@media (prefers-reduced-motion: reduce) {
  .writing:after {
    animation: none;
  }
}
</style>

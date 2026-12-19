<script setup lang="ts">
import { computed, useId } from "vue";
import { CalendarDays, Check, Plus, Repeat, X } from "@lucide/vue";

const props = defineProps<{
  task: {
    title: string;
    date: string;
    time: string;
    daily: boolean;
    record?: boolean;
  };
  status: "proposed" | "added" | "duplicate" | "removed";
  busy: boolean;
  local?: boolean;
  adding?: boolean;
  error: string;
}>();
const emit = defineEmits<{ add: []; open: []; dismiss: [] }>();
const id = useId();

// Display only: a date that cannot be read is shown as it was sent.
const date = computed(() => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(props.task.date);
  if (!match) return props.task.date;
  const at = new Date(+match[1], +match[2] - 1, +match[3]);
  if (Number.isNaN(at.getTime()) || at.getDate() !== +match[3])
    return props.task.date;
  return at.toLocaleDateString("ko-KR", {
    year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
});
const state = computed(
  () =>
    ({
      proposed: "",
      added: props.task.record
        ? "알림 없이 완료된 일정으로 기록했습니다."
        : props.local
          ? "이 PC의 할 일에 추가했습니다."
          : "할 일에 추가했습니다.",
      duplicate: "이미 할 일에 있는 일정입니다.",
      removed: "삭제된 일정입니다.",
    })[props.status],
);
// One press, one request: ignore a second press that lands before the
// parent has had time to answer with busy.
let last = 0;
function once(run: () => void) {
  const now = Date.now();
  if (props.busy || now - last < 600) return;
  last = now;
  run();
}
</script>
<template>
  <section
    class="task-action"
    data-testid="task-action"
    :data-status="status"
    :aria-labelledby="id + '-title'"
    :aria-busy="!!adding"
  >
    <span class="mark" aria-hidden="true"><CalendarDays :size="17" /></span>
    <div class="body">
      <h3 :id="id + '-title'">{{ task.title || "(제목 없음)" }}</h3>
      <p v-if="date || task.time || task.daily" class="at">
        <span v-if="task.daily" class="daily"
          ><Repeat :size="12" aria-hidden="true" />매일</span
        >
        <time v-if="date" :datetime="task.date"
          >{{ date }}<template v-if="task.daily">부터</template></time
        >
        <time v-if="task.time" :datetime="task.time">{{ task.time }}</time>
      </p>
      <p v-if="state" class="state" role="status" data-testid="task-state">
        <Check v-if="status === 'added'" :size="13" aria-hidden="true" />{{
          state
        }}
      </p>
      <p v-if="error" class="error" role="alert" data-testid="task-error">
        {{ error }}
      </p>
    </div>
    <div v-if="status !== 'removed'" class="buttons">
      <template v-if="status === 'proposed'">
        <button
          type="button"
          class="go"
          data-testid="task-add"
          :disabled="busy"
          @click="once(() => emit('add'))"
        >
          <Plus :size="15" aria-hidden="true" />{{
            adding
              ? "추가하는 중"
              : task.record
                ? "완료로 기록"
                : "할 일에 추가"
          }}
        </button>
        <button
          type="button"
          class="quiet"
          data-testid="task-dismiss"
          :disabled="busy"
          @click="once(() => emit('dismiss'))"
        >
          <X :size="14" aria-hidden="true" />닫기
        </button>
      </template>
      <button
        v-else
        type="button"
        class="quiet line"
        data-testid="task-open"
        :disabled="busy"
        @click="once(() => emit('open'))"
      >
        할 일 보기
      </button>
    </div>
  </section>
</template>
<style scoped>
.task-action {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 10px 12px;
  width: 100%;
  max-width: 640px;
  margin: 12px 0;
  padding: 12px 14px;
  border: 1px solid #e3e3e6;
  border-radius: 12px;
  background: #fff;
  color: #1b1c20;
  /* Answer text keeps line breaks; the card lays out its own. */
  white-space: normal;
}
.mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: #f3f3f4;
  color: #43464d;
}
.body {
  flex: 1 1 180px;
  min-width: 0;
}
h3 {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.5;
  font-weight: 600;
  letter-spacing: -0.2px;
  overflow-wrap: anywhere;
}
p {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.at {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 8px;
  color: #55585f;
  font-variant-numeric: tabular-nums;
}
.at time {
  color: #34363b;
  font-weight: 550;
}
.daily,
.state {
  display: flex;
  align-items: center;
  gap: 3px;
}
.state {
  gap: 5px;
  margin-top: 3px;
  color: #62656e;
}
[data-status="added"] .state {
  color: #146956;
  font-weight: 550;
}
[data-status="removed"] h3 {
  color: #74777f;
  text-decoration: line-through;
}
[data-status="removed"] .at time {
  color: #74777f;
}
.error {
  margin-top: 3px;
  color: #a3332d;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
}
.buttons button {
  gap: 6px;
  min-height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 550;
  white-space: nowrap;
}
.go {
  background: #1c1c1f;
  color: #fff;
}
.go:hover {
  color: #fff;
}
.go:not(:disabled):hover {
  background: #34353a;
}
.quiet {
  color: #55585f;
}
.quiet:not(:disabled):hover {
  background: #f1f1f2;
  color: #18191d;
}
.quiet:disabled:hover {
  color: #55585f;
}
.line {
  border: 1px solid #dcdcdf;
  background: #fff;
  color: #34363b;
}
@media (forced-colors: active) {
  .go {
    border: 1px solid ButtonText;
  }
}
@media print {
  .buttons {
    display: none;
  }
}
</style>

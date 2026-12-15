<script setup lang="ts">
import { computed } from "vue";
import { BellRing, X } from "@lucide/vue";
import type { Todo } from "./today";
const props = withDefaults(
  defineProps<{ item: Todo; count: number; showTitle?: boolean }>(),
  { showTitle: true },
);
const emit = defineEmits<{
  open: [];
  done: [];
  later: [];
  dismiss: [];
}>();
const more = computed(() => Math.max(0, props.count - 1));
const label = computed(() =>
  props.showTitle ? props.item.title : "예정된 할 일",
);
</script>

<template>
  <div class="today-reminder" data-testid="todo-reminder">
    <button
      type="button"
      class="open"
      data-testid="reminder-open"
      title="오늘 할 일에서 열기"
      @click="emit('open')"
    >
      <BellRing :size="15" aria-hidden="true" />
      <span class="sr-only">할 일 알림</span>
      <time v-if="item.time" :datetime="item.time">{{ item.time }}</time>
      <span class="title">{{ label }}</span>
      <span v-if="more" class="more"
        ><span aria-hidden="true">+{{ more }}</span
        ><span class="sr-only">외 {{ more }}건</span></span
      >
    </button>
    <button
      type="button"
      class="act done"
      data-testid="reminder-done"
      :aria-label="label + ' 완료'"
      @click="emit('done')"
    >
      완료
    </button>
    <button
      type="button"
      class="act"
      data-testid="reminder-later"
      aria-label="10분 뒤 다시 알림"
      title="10분 뒤 다시 알림"
      @click="emit('later')"
    >
      10분 뒤
    </button>
    <button
      type="button"
      class="close"
      data-testid="reminder-dismiss"
      aria-label="알림 닫기"
      title="알림 닫기"
      @click="emit('dismiss')"
    >
      <X :size="16" aria-hidden="true" />
    </button>
  </div>
</template>
<style scoped>
.today-reminder {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 40px;
  padding: 4px 18px 4px 25px;
  border-bottom: 1px solid var(--line);
  background: #f7f7f8;
  color: #25262a;
  font-size: 13px;
}
.open {
  flex: 1;
  min-width: 0;
  min-height: 32px;
  justify-content: flex-start;
  gap: 8px;
  padding: 0 6px;
  margin-left: -6px;
  border-radius: 7px;
  font-weight: 540;
}
.open:hover {
  background: #ededf0;
  color: #151719;
}
.open svg {
  color: #a5471a;
}
time {
  flex: none;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.more {
  flex: none;
  padding: 0 6px;
  border-radius: 9px;
  background: #e6e6e9;
  color: #4d5059;
  font-size: 12px;
  font-weight: 620;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
.act,
.close {
  flex: none;
  height: 30px;
  border-radius: 7px;
  white-space: nowrap;
}
.act {
  padding: 0 10px;
  border: 1px solid #dcdce0;
  background: #fff;
  color: #34363b;
  font-size: 12px;
}
.act:hover {
  border-color: #b9bbc2;
  color: #151719;
}
.act.done {
  border-color: #2a2b2f;
  background: #2a2b2f;
  color: #fff;
}
.act.done:hover {
  background: #000;
  color: #fff;
}
.close {
  width: 30px;
  color: #666a72;
}
.close:hover {
  background: #ededf0;
  color: #151719;
}
@media (max-width: 560px) {
  .today-reminder {
    gap: 4px;
    padding: 4px 8px 4px 12px;
  }
  .act {
    padding: 0 7px;
  }
}
</style>

<script setup lang="ts">
import { ChevronDown } from "@lucide/vue";

defineProps<{
  label: string;
  summary: string;
  expanded: boolean;
  controls?: string;
}>();
const emit = defineEmits<{ toggle: [] }>();
</script>
<template>
  <div class="turn-progress" data-testid="turn-progress">
    <button
      type="button"
      class="line"
      data-testid="progress-toggle"
      :aria-expanded="expanded"
      :aria-controls="controls || undefined"
      :title="expanded ? '처리 과정 접기' : '처리 과정 보기'"
      @click="emit('toggle')"
    >
      <span class="wait" aria-hidden="true"></span>
      <span class="stage" data-testid="live-stage">{{ label }}</span>
      <span v-if="summary" class="calls" data-testid="live-summary">{{
        summary
      }}</span>
      <ChevronDown class="arrow" :size="15" aria-hidden="true" />
      <span class="sr-only">처리 과정</span>
    </button>
    <span class="sr-only" role="status">{{ label }}</span>
  </div>
</template>
<style scoped>
.turn-progress {
  position: relative;
  min-width: 0;
  container: progress / inline-size;
  color: #55585f;
  font-size: 13.5px;
  line-height: 1.5;
  white-space: normal;
}
.line {
  justify-content: flex-start;
  gap: 8px;
  max-width: 100%;
  min-height: 30px;
  margin-left: -8px;
  padding: 3px 8px;
  border-radius: 8px;
  color: inherit;
  text-align: left;
  outline-offset: -2px;
}
.line:hover {
  background: #f4f4f5;
  color: #34363b;
}
.line > span {
  min-width: 0;
}
/* One quiet ring; the only motion while waiting. */
.wait {
  flex: none;
  box-sizing: border-box;
  width: 13px;
  height: 13px;
  border: 1.5px solid #d6d7db;
  border-top-color: #6b6e76;
  border-radius: 50%;
  animation: turn-progress-spin 1.1s linear infinite;
}
.stage {
  flex: 0 1 auto;
  overflow: hidden;
  color: #34363b;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.calls {
  flex: 0 10 auto;
  overflow: hidden;
  color: #74777f;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.calls::before {
  content: "·";
  margin-right: 8px;
  color: #b3b5bb;
}
.arrow {
  flex: none;
  margin-left: -3px;
  color: #8a8d95;
  transition: transform 0.15s;
}
.line[aria-expanded="true"] .arrow {
  transform: rotate(180deg);
}
@keyframes turn-progress-spin {
  to {
    transform: rotate(360deg);
  }
}
@container progress (max-width: 340px) {
  .calls {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .wait {
    animation: none;
    border-color: #a9abb2;
  }
  .arrow {
    transition: none;
  }
}
@media (forced-colors: active) {
  .wait {
    border-color: GrayText;
    border-top-color: CanvasText;
  }
}
@media print {
  .turn-progress {
    display: none;
  }
}
</style>

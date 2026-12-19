<script setup lang="ts">
import { Ban, Check, Circle, TriangleAlert } from "@lucide/vue";
import type { Step, Turn } from "./harness-contract";
defineProps<{ turn: Turn }>();
const stepStates: Record<Step["state"], string> = {
  pending: "대기",
  active: "진행 중",
  done: "완료",
  failed: "실패",
  cancelled: "취소됨",
  uncertain: "확인 필요",
};
</script>
<template>
  <ol class="steps" :class="{ finished: turn.phase === 'done' }">
    <li
      v-for="(step, index) in turn.steps"
      :key="index"
      :data-state="step.state"
    >
      <Check v-if="step.state === 'done'" :size="16" />
      <TriangleAlert
        v-else-if="['failed', 'uncertain'].includes(step.state)"
        :size="16"
      />
      <Ban v-else-if="step.state === 'cancelled'" :size="16" />
      <Circle v-else :size="16" /><span
        >{{
          turn.phase === "done" && step.label === "도구와 입력값 승인 대기"
            ? "도구와 입력값 승인"
            : turn.phase === "done" && step.label === "답변 수신 중"
              ? "답변 수신"
              : step.label
        }}<small
          :class="{
            'sr-only': turn.phase === 'done',
          }"
          >{{ stepStates[step.state] }}</small
        ></span
      >
    </li>
  </ol>
</template>

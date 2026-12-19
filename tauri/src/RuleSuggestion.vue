<script setup lang="ts">
import { Bookmark, Check } from "@lucide/vue";
import type { Suggestion } from "./work-context";

defineProps<{ candidate: Suggestion; busy: boolean; error: string }>();
defineEmits<{ remember: []; dismiss: []; manage: [] }>();
</script>
<template>
  <aside
    class="remember"
    data-testid="rule-suggestion"
    :data-status="candidate.status"
    aria-label="업무 기준"
  >
    <template v-if="candidate.status === 'review'">
      <h4>
        <Bookmark :size="16" aria-hidden="true" />{{
          candidate.previous
            ? "이 기준을 바꿔 둘까요?"
            : "다음에도 이 기준을 쓸까요?"
        }}
      </h4>
      <p class="applies">{{ candidate.topic }} · {{ candidate.condition }}</p>
      <p v-if="candidate.previous" class="before">
        기존 · {{ candidate.previous.topic }} ·
        {{ candidate.previous.condition }} · {{ candidate.previous.rule }}
      </p>
      <p class="criterion" data-testid="rule-content">{{ candidate.rule }}</p>
      <p v-if="error" class="problem" role="alert">{{ error }}</p>
      <div class="actions">
        <button
          class="accept"
          type="button"
          data-testid="rule-save"
          :disabled="busy"
          @click="$emit('remember')"
        >
          {{ candidate.previous ? "기준 변경" : "기억하기" }}
        </button>
        <button
          type="button"
          data-testid="rule-dismiss"
          :disabled="busy"
          @click="$emit('dismiss')"
        >
          이번만
        </button>
        <span>이 PC의 내 계정에만 저장</span>
      </div>
    </template>
    <div class="saved" v-else-if="candidate.status === 'saved'">
      <span role="status"
        ><Check :size="15" aria-hidden="true" />업무 기준을 저장했습니다.</span
      >
      <button
        type="button"
        data-testid="rule-manage"
        :disabled="busy"
        @click="$emit('manage')"
      >
        기억 관리
      </button>
    </div>
  </aside>
</template>
<style scoped>
.remember {
  max-width: 600px;
  margin: 16px 0 5px;
  padding: 16px 18px;
  border-radius: 15px;
  border: 1px solid #e4e5e6;
  background: #fbfbfb;
  font-size: 14px;
  line-height: 1.6;
  color: #1b1d20;
  overflow-wrap: anywhere;
}
h4,
.saved,
.saved span,
.actions {
  display: flex;
  align-items: center;
  gap: 7px;
}
h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}
h4 svg {
  flex-shrink: 0;
}
.actions,
.saved {
  flex-wrap: wrap;
}
.actions {
  margin-top: 12px;
}
p {
  margin: 5px 0 0;
  white-space: normal;
}
.applies,
.before,
.actions span,
.saved {
  color: #60646d;
  font-size: 13px;
}
.before {
  text-decoration: line-through;
  text-decoration-color: #999ca1;
}
.actions span {
  margin-left: 4px;
}
button {
  background: transparent;
  border: 0;
  color: #41444b;
  border-radius: 8px;
  min-height: 34px;
  padding: 6px 12px;
  font-size: 14px;
  font-weight: 550;
}
button:hover {
  background: #eee;
}
button.accept {
  color: #fff;
  background: #1d1e21;
}
.accept:hover {
  background: #35363a;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
.saved button {
  font-size: 13px;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.remember[data-status="saved"] {
  padding: 0;
  border: 0;
  background: none;
}
.problem {
  color: #9c3128;
}
@media print {
  .remember {
    display: none;
  }
}
</style>

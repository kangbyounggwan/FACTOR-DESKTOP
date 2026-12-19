<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { Calculator, ArrowRight, RotateCcw } from "@lucide/vue";
import { local, request } from "./api";
const emit = defineEmits<{ used: [] }>();
const target = ref<number>(),
  actual = ref<number>(),
  busy = ref(false),
  error = ref(""),
  result = ref<{ rate: number; remaining: number; excess: number }>();
const first = ref<HTMLInputElement>(),
  outcome = ref<HTMLElement>(),
  failure = ref<HTMLElement>();
async function restart() {
  target.value = actual.value = undefined;
  await nextTick();
  first.value?.focus();
}
watch([target, actual], () => {
  result.value = undefined;
  error.value = "";
});
async function calculate() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const reply = await request(local.server, {
      name: "production_rate",
      arguments: { target: target.value, actual: actual.value },
    });
    if (!reply.structuredContent || reply.isError)
      throw reply.content?.[0]?.text || "계산에 실패했습니다.";
    const data = reply.structuredContent as Record<string, unknown>;
    if (
      typeof data.rate !== "number" ||
      typeof data.remaining !== "number" ||
      !Number.isFinite(data.rate) ||
      !Number.isFinite(data.remaining)
    )
      throw "계산 결과 형식을 확인할 수 없습니다.";
    result.value = {
      rate: data.rate,
      remaining: data.remaining,
      excess:
        typeof data.excess === "number" && Number.isFinite(data.excess)
          ? data.excess
          : 0,
    };
    emit("used");
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
    // The submit button is replaced by the result; keep focus on what changed.
    await nextTick();
    (result.value ? outcome.value : failure.value)?.focus();
  }
}
</script>
<template>
  <form class="calc" @submit.prevent="calculate">
    <div class="row">
      <Calculator :size="20" />
      <h2>생산 달성률</h2>
      <button
        v-if="result"
        type="button"
        class="icon push"
        aria-label="다시 계산"
        @click="restart"
      >
        <RotateCcw :size="17" />
      </button>
    </div>
    <p>입력한 수량은 이 PC에서만 계산합니다.</p>
    <div class="fields">
      <label
        >목표 수량<input
          ref="first"
          v-model.number="target"
          :disabled="busy"
          type="number"
          min="1"
          max="999999999"
          step="1"
          required
          placeholder="목표 입력"
      /></label>
      <label
        >생산 수량<input
          v-model.number="actual"
          :disabled="busy"
          type="number"
          min="0"
          max="999999999"
          step="1"
          required
          placeholder="실적 입력"
      /></label>
    </div>
    <div
      v-if="result"
      ref="outcome"
      class="result row"
      role="status"
      tabindex="-1"
    >
      <b>{{ result.rate.toFixed(1) }}%</b>
      <span v-if="result.excess"
        >목표 초과 {{ result.excess.toLocaleString() }}개</span
      >
      <span v-else-if="result.remaining"
        >잔여 {{ result.remaining.toLocaleString() }}개</span
      >
      <span v-else>목표 달성</span>
    </div>
    <button v-else class="primary full" :disabled="busy">
      {{ busy ? "계산 중…" : "달성률 계산" }}<ArrowRight :size="16" />
    </button>
    <p ref="failure" role="alert" tabindex="-1" v-if="error">{{ error }}</p>
  </form>
</template>

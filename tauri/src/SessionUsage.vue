<script setup lang="ts">
import { computed } from "vue";
import {
  usageLabels,
  type SessionUsage,
  type UsageKind,
} from "./session-usage";

const props = defineProps<{
  usage: SessionUsage;
  field: boolean;
  cloud: boolean;
}>();
const emit = defineEmits<{ chat: [] }>();
const rows = computed(() =>
  (Object.keys(usageLabels) as UsageKind[])
    .filter((key) => {
      if (props.usage.counts[key]) return true;
      if (key === "field" || key === "claude") return props.field;
      if (key === "report" || key === "account") return !props.cloud;
      return true;
    })
    .map((key) => ({
      key,
      label: usageLabels[key],
      value: props.usage.counts[key],
    })),
);
const total = computed(() => rows.value.reduce((n, item) => n + item.value, 0));
</script>
<template>
  <div data-testid="usage-details" class="usage">
    <div class="summary">
      <h3>이번 세션의 사용량</h3>
      <strong data-testid="usage-total"
        >총 {{ total.toLocaleString("ko-KR") }}건</strong
      >
    </div>
    <p>이 창의 업무 대화와 도구에서 완료된 요청만 집계합니다.</p>
    <dl class="breakdown">
      <div v-for="item in rows" :key="item.key">
        <dt>{{ item.label }}</dt>
        <dd>
          <span class="line" aria-hidden="true"
            ><span
              :style="{ width: (total ? (item.value / total) * 100 : 0) + '%' }"
            ></span
          ></span>
          <strong :data-testid="'usage-' + item.key"
            >{{ item.value.toLocaleString("ko-KR") }}건</strong
          >
        </dd>
      </div>
    </dl>
    <div v-if="!total" class="empty">
      <p>아직 완료한 요청이 없습니다.</p>
      <button type="button" class="secondary" @click="emit('chat')">
        업무 대화로 이동
      </button>
    </div>
    <details>
      <summary>집계 기준과 보관 기간</summary>
      <p>
        목록 조회, 취소, 오류와 재접속은 세지 않습니다. 업무 대화와 별도로
        승인해 실행한 도구는 각각 1건입니다.<template v-if="field">
          ‘이전 질문 3개’는 한 번에 실행하므로 현장 조회 1건으로
          셉니다.</template
        >
      </p>
      <p>
        별도 리포트 화면에서 보낸 질문, 회사 전체 사용량, 토큰 수와 요금은
        포함하지 않습니다.
      </p>
      <p>
        집계는 이 창의 메모리에서만 유지합니다. FACTOR 계정이 바뀌거나 대화를
        모두 지우거나 창을 닫으면 초기화됩니다.
      </p>
    </details>
  </div>
</template>
<style scoped>
.usage {
  font-size: 14px;
  color: #1b1c20;
  font-variant-numeric: tabular-nums;
}
.summary,
.empty,
dl div,
dd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.summary,
.empty {
  flex-wrap: wrap;
}
.summary strong {
  color: var(--blue);
  font-size: 16px;
}
h3 {
  font-size: 17px;
  font-weight: 650;
}
p {
  color: #62656e;
  line-height: 1.65;
  font-size: 13px;
}
p {
  margin: 7px 0 0;
}
dl {
  display: block;
  margin: 20px 0 0;
}
dl div {
  min-height: 42px;
}
dt {
  color: #393b41;
  line-height: 1.5;
  margin: 0;
  text-align: left;
}
dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: normal;
  justify-content: flex-end;
}
.breakdown dd {
  flex: 1;
}
.breakdown dt {
  width: clamp(120px, 29%, 165px);
}
dd strong {
  min-width: 54px;
  text-align: right;
  font-weight: 600;
}
.line {
  flex: 1;
  min-width: 0;
  height: 7px;
  overflow: hidden;
  border-radius: 8px;
  background: #ededef;
}
.line span {
  display: block;
  background: var(--blue);
  height: 100%;
  border-radius: inherit;
}
.empty {
  background: var(--panel-bg);
  padding: 14px 18px;
  border-radius: 12px;
  margin-top: 12px;
}
.empty p {
  margin: 0;
}
details {
  border-top: 1px solid var(--nav-line);
  margin-top: 30px;
  padding-top: 25px;
}
summary {
  font-size: 14px;
  cursor: pointer;
  color: #383a40;
  font-weight: 560;
}
@container settings (max-width: 420px) {
  dl div,
  dd {
    gap: 6px;
  }
  .breakdown dt {
    width: 124px;
  }
}
</style>

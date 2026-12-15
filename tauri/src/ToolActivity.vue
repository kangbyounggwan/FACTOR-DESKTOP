<script setup lang="ts">
import { computed } from "vue";
import {
  activitySource,
  activityTitle,
  closeCalls,
  stateName,
  summarize,
  type ActivityLog,
} from "./tool-activity.mjs";

const props = defineProps<{
  log: ActivityLog;
  live: boolean;
  inline?: boolean;
  process?: boolean;
}>();
// The report renderer can close a message without a final status for each call.
const log = computed(() =>
  props.live ? props.log : closeCalls(props.log, "ended")!,
);
const headline = computed(() => {
  if (!props.process) return summarize(log.value);
  const n = log.value.items.length;
  const status = log.value.items.some((x) =>
    ["failed", "uncertain"].includes(x.state),
  )
    ? " · 확인 필요"
    : "";
  return (
    "처리 과정 · 도구 " + n + (log.value.limited ? "건 이상" : "건") + status
  );
});
const rows = computed(() => {
  const entries = log.value.items.map((entry, i) => ({
    ...entry,
    order: i + 1,
  }));
  return entries
    .filter((v) => v.state === "running")
    .reverse()
    .concat(
      entries.filter((v) => v.state === "failed" || v.state === "uncertain"),
      entries.filter(
        (v) => !["running", "failed", "uncertain"].includes(v.state),
      ),
    );
});
const preview = computed(() =>
  rows.value[0]?.state === "running" ? rows.value[0] : undefined,
);
const notices = computed(() => rows.value.some((x) => x.state === "observed"));
const uncertain = computed(() =>
  rows.value.some((x) => x.state === "uncertain"),
);
</script>
<template>
  <component
    :is="inline ? 'div' : 'details'"
    v-if="rows.length"
    class="calls"
    :class="{ inline }"
    data-testid="tool-activity"
  >
    <summary v-if="!inline" class="call-summary">
      <span class="call-line">
        <svg
          class="arrow"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="m6 3 5 5-5 5" />
        </svg>
        <span
          class="call-label"
          data-testid="tool-summary"
          role="status"
          aria-atomic="true"
          >{{ headline }}</span
        >
      </span>
      <span v-if="preview" class="current" data-testid="tool-current">
        <i aria-hidden="true" class="busy-dot" />
        <span>{{ activityTitle(preview) }}</span>
        <code v-if="preview.detail && preview.origin !== 'report'">{{
          preview.detail
        }}</code>
      </span>
    </summary>
    <div v-else class="inline-summary" data-testid="tool-summary">
      {{ headline }}
    </div>
    <div
      class="call-list"
      role="region"
      aria-label="도구 호출 상세"
      :tabindex="!inline && rows.length > 4 ? 0 : undefined"
    >
      <ol>
        <li
          v-for="c in rows"
          :key="c.key"
          :data-kind="c.kind"
          :data-state="c.state"
          data-testid="tool-call"
        >
          <i class="mark" aria-hidden="true">
            <i v-if="c.state === 'running'" class="busy-dot" />
            <svg
              v-else-if="c.state === 'completed'"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M3 8.5 6.5 12 13 4.5" />
            </svg>
            <span v-else-if="c.state === 'failed' || c.state === 'uncertain'"
              >!</span
            >
            <span v-else-if="c.state === 'cancelled'">–</span>
            <span v-else>·</span>
          </i>
          <div class="call-body">
            <div class="call-name">
              <strong>{{ activityTitle(c) }}</strong><code
                v-if="c.detail && c.origin !== 'report'"
                >{{ c.detail }}</code
              >
            </div>
            <div class="call-source">
              <span
                class="ordinal"
                v-if="rows.length > 1"
                :aria-label="c.order + '번째 호출'"
                >#{{ c.order }} ·
              </span>
              {{ activitySource(c) }}
            </div>
          </div>
          <div class="call-state">{{ stateName(c.state) }}</div>
        </li>
      </ol>
      <p v-if="notices">
        호출 알림만 받은 작업은 개별 실행 결과를 확인할 수 없습니다.
      </p>
      <p v-if="uncertain">
        종료 상태를 받지 못했습니다. 다시 실행하기 전에 결과를 확인하세요.
      </p>
      <p v-if="log.limited">한 질문의 호출 내역은 최대 64건까지 표시합니다.</p>
    </div>
    <div v-if="process" class="timeline"><slot /></div>
  </component>
</template>

<style scoped>
.timeline {
  padding: 0 8px;
}
.timeline :deep(.steps) {
  margin: 8px 0 12px;
}

.inline-summary {
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 550;
  margin-bottom: 6px;
}
.calls {
  --muted: #575f6d;
  --ink: #292d35;
  --line: #e1e5ea;
  min-width: 0;
  max-width: 100%;
  margin: 8px 0 10px;
  padding: 0;
  border: 0;
  background: none;
  font-size: 14px;
  line-height: 1.5;
  text-align: left;
  color: var(--muted);
  overflow-wrap: anywhere;
  container-type: inline-size;
}
.calls .call-summary {
  margin: 0;
  padding: 5px 0;
  width: fit-content;
  max-width: 100%;
  min-height: 32px;
  cursor: pointer;
  list-style: none;
  font: inherit;
  color: inherit;
  border-radius: 5px;
  display: block;
  user-select: none;
}
.call-summary::-webkit-details-marker {
  display: none;
}
.call-summary::marker {
  content: "";
}
.call-line,
.current,
.call-name {
  display: flex;
  gap: 7px;
  align-items: baseline;
}
.call-line {
  align-items: flex-start;
}
.call-label {
  font-weight: 500;
  word-break: keep-all;
}
.arrow {
  flex: none;
  margin-top: 4px;
  transition: transform 0.14s ease;
}
.calls[open] .arrow {
  transform: rotate(90deg);
}
.calls[open] .call-summary,
.call-summary:hover {
  color: var(--ink);
}
.call-summary:focus-visible,
.call-list:focus-visible {
  outline: 2px solid #2054bb;
  outline-offset: 3px;
}
.current {
  margin: 5px 0 0 4px;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
  font-size: 13px;
  color: var(--ink);
}
.current span {
  min-width: 0;
  font-weight: 600;
}
.calls[open] .current {
  display: none;
}
.busy-dot {
  flex: none;
  width: 7px;
  height: 7px;
  display: inline-block;
  border-radius: 50%;
  background: #2054bb;
  animation: pulse 1.5s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.45;
  }
}
@media (prefers-reduced-motion: reduce) {
  .busy-dot {
    animation: none;
  }
  .arrow {
    transition: none;
  }
}
.calls.inline .call-list {
  max-height: none;
  overflow: visible;
}
.calls .call-list {
  padding: 0 8px 0 0;
  margin: 2px 0 10px;
  max-height: min(315px, 39vh);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.calls ol,
.calls li {
  padding: 0;
  margin: 0;
  list-style: none;
}
.calls li {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  gap: 0 9px;
  align-items: start;
  padding: 8px 0;
  position: relative;
}
.calls li + li .call-body::before {
  content: "";
  position: absolute;
  top: 0;
  left: 25px;
  right: 0;
  height: 1px;
  background: var(--line);
}
.calls .mark {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 21px;
  font-style: normal;
  font-weight: bold;
  font-size: 15px;
}
.calls [data-state="completed"] .mark {
  color: #14614c;
}
.calls [data-state="failed"] .mark,
.calls [data-state="failed"] .call-state {
  color: #a12220;
}
.calls [data-state="uncertain"] .mark,
.calls [data-state="uncertain"] .call-state {
  color: #875214;
}
.calls [data-state="running"] .call-state {
  color: #2054bb;
}
.call-name {
  flex-wrap: wrap;
  gap: 4px 8px;
  color: var(--ink);
}
.call-name strong {
  font-weight: 600;
  min-width: 0;
}
.calls code {
  font:
    13px/1.45 Consolas,
    monospace;
  white-space: pre-wrap;
  word-break: break-all;
  overflow-wrap: anywhere;
  min-width: 0;
  max-width: 100%;
  border: 0;
  border-radius: 4px;
  padding: 1px 4px;
  background: #f3f4f6;
  color: #434955;
}
.call-source,
.call-state,
.call-list p {
  font-size: 12px;
  line-height: 1.65;
}
.call-source {
  display: block;
  font-weight: 400;
  color: var(--muted);
}
.call-source {
  margin-top: 1px;
}
.ordinal {
  font-variant-numeric: tabular-nums;
}
.call-state {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.call-list p {
  margin: 6px 0 2px 25px;
  color: var(--muted);
}
@container (max-width: 280px) {
  .calls li {
    grid-template-columns: 16px minmax(0, 1fr);
    column-gap: 7px;
  }
  .call-state {
    grid-column: 2;
    display: flex;
    gap: 8px;
    text-align: left;
  }
  .calls code {
    font-size: 12px;
  }
  .current code {
    margin-left: 13px;
    flex-basis: 100%;
  }
}
</style>

<script setup lang="ts">
import { computed, ref } from "vue";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Minus,
  RefreshCw,
  TriangleAlert,
} from "@lucide/vue";
import CopyText from "./CopyText.vue";
import type { SiteStatusModel } from "./site-status";

// Presentation only: every label, time and tone is decided by the model.
const props = defineProps<{ model: SiteStatusModel }>();
const emit = defineEmits<{ diagnose: []; open: []; plugins: [] }>();

const heading = ref<HTMLElement>();
const hasResult = computed(() => !!props.model.date);
const locked = computed(() => props.model.busy || props.model.opening);
const servers = computed(() => props.model.rows.slice(0, 3));
const settings = computed(() => props.model.rows.slice(3));
const groups = computed(() => [
  { key: "servers", title: "서버", list: servers.value },
  { key: "settings", title: "채팅 설정", list: settings.value },
]);
const marks = { ok: Check, warn: TriangleAlert, idle: Minus };
defineExpose({ focusSummary: () => heading.value?.focus() });
</script>

<template>
  <section
    class="site-status"
    data-testid="site-profile"
    aria-labelledby="site-status-name"
    :aria-busy="model.busy"
  >
    <header class="head">
      <div class="identity">
        <h2 id="site-status-name">사내 서버</h2>
        <p class="account" :data-on="model.authenticated">
          <i aria-hidden="true"></i
          >{{ model.authenticated ? "리포트 연결됨" : "리포트 연결 필요" }}
        </p>
      </div>
      <button
        type="button"
        class="quiet"
        data-testid="diagnose"
        :disabled="locked"
        @click="emit('diagnose')"
      >
        <RefreshCw
          :size="15"
          :class="{ spin: model.busy }"
          aria-hidden="true"
        />
        {{ model.busy ? "진단 중…" : hasResult ? "다시 진단" : "연결 진단" }}
      </button>
    </header>

    <div class="summary" :data-tone="model.tone">
      <div class="summary-text" role="status">
        <h3 ref="heading" tabindex="-1">
          <component
            :is="marks[model.tone]"
            v-if="model.tone !== 'idle'"
            :size="17"
            aria-hidden="true"
          />{{ model.title }}
        </h3>
        <p v-if="model.guidance" class="guidance">{{ model.guidance }}</p>
        <p v-if="hasResult" class="meta">
          {{ model.score }}<span aria-hidden="true"> · </span>최근 진단
          <time :datetime="model.date">{{ model.time }}</time>
        </p>
      </div>
      <div class="summary-actions">
        <button
          v-if="model.route"
          type="button"
          class="go"
          data-testid="open-pending"
          :disabled="locked"
          @click="emit('open')"
        >
          {{
            model.opening
              ? "불러오는 중…"
              : !model.authenticated
                ? "리포트 연결 화면 열기"
                : model.route === "history"
                  ? "보고서 이력"
                  : "리포트 대화"
          }}<ArrowUpRight :size="16" aria-hidden="true" />
        </button>
        <CopyText
          v-if="model.support"
          :text="model.support"
          label="진단 요약 복사"
        />
      </div>
    </div>

    <p v-if="model.error" class="error" role="alert">{{ model.error }}</p>

    <div
      v-if="hasResult"
      class="checks"
      data-testid="diagnostic-result"
      :data-stale="model.busy || undefined"
    >
      <section
        v-for="group in groups"
        :key="group.key"
        class="group"
        :aria-labelledby="'site-status-' + group.key"
      >
        <h4 :id="'site-status-' + group.key">{{ group.title }}</h4>
        <ul>
          <li
            v-for="row in group.list"
            :key="row.key"
            :data-check="row.key"
            :data-tone="row.tone"
          >
            <span class="name">{{ row.label }}</span>
            <span class="state">
              <component
                :is="marks[row.tone]"
                :size="14"
                aria-hidden="true"
              />{{ row.state }}
            </span>
            <span class="ms">{{ row.ms === null ? "" : row.ms + " ms" }}</span>
            <span v-if="row.detail && row.tone !== 'ok'" class="detail">{{
              row.detail
            }}</span>
          </li>
        </ul>
      </section>
    </div>

    <div class="mcp" :data-tone="model.mcp.tone">
      <span class="name">내부 MCP</span>
      <span class="state">
        <component
          :is="marks[model.mcp.tone]"
          :size="14"
          aria-hidden="true"
        />{{ model.mcp.state }}
      </span>
      <button type="button" class="link" @click="emit('plugins')">
        플러그인<ChevronRight :size="14" aria-hidden="true" />
      </button>
      <span v-if="model.mcp.detail" class="detail">{{ model.mcp.detail }}</span>
    </div>

    <details class="admin">
      <summary>
        <ChevronRight :size="15" aria-hidden="true" />서버 주소와 관리자 진단
        내역
      </summary>
      <dl v-if="model.endpoints.length">
        <template v-for="item in model.endpoints" :key="item.label">
          <dt>{{ item.label }}</dt>
          <dd>{{ item.value }}</dd>
        </template>
      </dl>
      <template v-if="model.support">
        <p class="admin-note">
          진단 요약에는 사내 주소, 사번, 토큰, 서버 응답 본문이 포함되지
          않습니다.
        </p>
        <pre data-testid="diagnostic-text" tabindex="0">{{
          model.support
        }}</pre>
      </template>
    </details>
  </section>
</template>

<style scoped>
.site-status {
  --ink: #191b21;
  --soft: #666a72;
  --rule: #e8e9ec;
  --good: #11684f;
  --caution: #90500c;
  container: site / inline-size;
  min-width: 0;
  color: var(--ink);
  font-size: 14px;
  line-height: 1.5;
  text-align: left;
}
.site-status p,
.site-status h2,
.site-status h3,
.site-status h4,
.site-status ul,
.site-status dl,
.site-status dd,
.site-status pre {
  margin: 0;
}
.site-status ul {
  padding: 0;
  list-style: none;
}

/* Name, account state, re-run. */
.head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.identity {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 12px;
  min-width: 0;
}
.head h2 {
  color: var(--ink);
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.3px;
}
.account {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--soft);
  font-size: 13px;
  line-height: 1.5;
  white-space: nowrap;
}
.account i {
  width: 7px;
  height: 7px;
  border: 1.5px solid #a3a6ae;
  border-radius: 50%;
}
.account[data-on="true"] i {
  border-color: var(--good);
  background: var(--good);
}
.quiet {
  flex: none;
  gap: 6px;
  min-height: 34px;
  padding: 0 11px;
  border: 1px solid #dcdce0;
  border-radius: 9px;
  background: #fff;
  color: var(--ink);
  font-size: 13px;
  font-weight: 560;
  white-space: nowrap;
}
.quiet:hover:not(:disabled) {
  border-color: #b9bbc2;
  background: #f7f7f8;
  color: var(--ink);
}
.spin {
  animation: site-status-spin 0.9s linear infinite;
}
@keyframes site-status-spin {
  to {
    transform: rotate(360deg);
  }
}

/* The one prominent area: what this means for work, and what to do next. */
.summary {
  display: flex;
  align-items: center;
  gap: 14px 20px;
  margin-top: 16px;
  padding: 16px 18px;
  border-radius: 12px;
  background: #f5f5f6;
}
.summary[data-tone="ok"] {
  background: #f1f7f4;
}
.summary[data-tone="warn"] {
  background: #fcf5ea;
}
.summary-text {
  flex: 1;
  min-width: 0;
}
.summary h3 {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  color: var(--ink);
  font-size: 16px;
  font-weight: 650;
  line-height: 1.4;
  letter-spacing: -0.2px;
  word-break: keep-all;
  overflow-wrap: anywhere;
  outline: none;
}
.summary h3:focus-visible {
  border-radius: 4px;
  outline: 3px solid #5790e7;
  outline-offset: 3px;
}
.summary h3 svg {
  margin-top: 3px;
}
.summary[data-tone="ok"] h3 {
  color: var(--good);
}
.summary[data-tone="warn"] h3 {
  color: var(--caution);
}
.guidance {
  margin-top: 4px;
  color: #34363b;
  font-size: 14px;
  line-height: 1.55;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
.meta {
  margin-top: 6px;
  color: var(--soft);
  font-size: 12.5px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.summary-actions {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.go {
  gap: 5px;
  min-height: 38px;
  padding: 0 14px;
  border-radius: 10px;
  background: var(--ink);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}
.go:hover:not(:disabled) {
  background: #000;
  color: #fff;
}
.summary-actions :deep(.copy-button) {
  color: var(--soft);
  font-weight: 520;
}
.summary-actions :deep(.copy-button:hover:not(:disabled)) {
  color: var(--ink);
}
.error {
  margin-top: 10px;
  color: #a22c1f;
  font-size: 13px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

/* Checks: short quiet rows; only a warning carries a second line. */
.checks[data-stale] {
  opacity: 0.55;
}
.group {
  margin-top: 20px;
}
.group h4 {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--rule);
  color: var(--soft);
  font-size: 12px;
  font-weight: 600;
}
.group li,
.mcp {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 58px;
  align-items: center;
  gap: 0 12px;
  min-height: 40px;
  padding: 8px 0;
  border-bottom: 1px solid var(--rule);
}
.name {
  min-width: 0;
  color: var(--ink);
  font-weight: 540;
  overflow-wrap: anywhere;
}
.state {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  min-width: 0;
  color: var(--soft);
  font-size: 13px;
  text-align: right;
}
[data-tone="ok"] > .state svg {
  color: var(--good);
}
[data-tone="warn"] > .state {
  color: var(--caution);
  font-weight: 620;
}
.ms {
  color: var(--soft);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}
.detail {
  grid-column: 1 / -1;
  margin-top: 2px;
  color: var(--soft);
  font-size: 13px;
  line-height: 1.55;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
.mcp {
  grid-template-columns: minmax(0, 1fr) auto auto;
}
/* Before the first result the row follows the summary directly. */
.summary + .mcp,
.error + .mcp {
  margin-top: 8px;
}
.link {
  gap: 2px;
  min-height: 28px;
  padding: 0 2px 0 8px;
  border-radius: 7px;
  color: var(--ink);
  font-size: 13px;
  font-weight: 560;
  white-space: nowrap;
}
.link:hover {
  background: #f0f0f2;
  color: var(--ink);
}

/* Exact addresses and the technical summary stay folded away. */
.admin {
  margin-top: 14px;
}
.admin summary {
  display: flex;
  align-items: center;
  gap: 5px;
  width: fit-content;
  max-width: 100%;
  min-height: 32px;
  padding: 0 8px 0 0;
  border-radius: 7px;
  color: var(--soft);
  font-size: 13px;
  font-weight: 540;
  cursor: pointer;
  list-style: none;
}
.admin summary::-webkit-details-marker {
  display: none;
}
.admin summary:hover {
  color: var(--ink);
}
.admin summary:focus-visible {
  outline: 3px solid #5790e7;
  outline-offset: 2px;
}
.admin[open] summary svg {
  transform: rotate(90deg);
}
.admin dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 16px;
  margin-top: 8px;
  font-size: 13px;
}
.admin dt {
  color: var(--soft);
}
.admin dd,
.admin pre {
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 12.5px;
}
.admin dd {
  min-width: 0;
  color: var(--ink);
  overflow-wrap: anywhere;
  user-select: all;
}
.admin-note {
  margin-top: 14px;
  color: var(--soft);
  font-size: 12.5px;
  line-height: 1.55;
}
.admin pre {
  max-height: 240px;
  margin-top: 8px;
  padding: 11px 12px;
  overflow: auto;
  border-radius: 9px;
  background: #f5f5f6;
  color: #34363b;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.admin pre:focus-visible {
  outline: 3px solid #5790e7;
  outline-offset: 2px;
}

@container site (max-width: 560px) {
  .summary {
    flex-direction: column;
    align-items: stretch;
    padding: 14px;
  }
  .summary-actions {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
  }
}
@container site (max-width: 380px) {
  .group li {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .group li .ms {
    grid-column: 2;
    grid-row: 2;
  }
  .group li .ms:empty {
    display: none;
  }
  .group li .detail {
    grid-row: 3;
  }
  .admin dl {
    grid-template-columns: minmax(0, 1fr);
    gap: 1px;
  }
  .admin dd {
    margin-bottom: 8px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
@media (forced-colors: active) {
  .summary {
    border: 1px solid CanvasText;
  }
}
</style>

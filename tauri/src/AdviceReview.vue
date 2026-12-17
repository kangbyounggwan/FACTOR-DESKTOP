<script setup lang="ts">
// One review of 화면 조언: the verdict as a state word and its glyph, then
// each finding by its level, title and detail. In the card beside the
// pointer every part has a fixed height, the one the Rust side sizes the
// window by; in 시험해 보기 the lines may wrap.
import { computed } from "vue";
import { adviceCopy, type AdviceReview } from "./advice";
import "./account-design.css";

const props = defineProps<{
  review: AdviceReview;
  app?: string;
  card?: boolean;
}>();
const tone = computed(() =>
  props.review.level === "risk"
    ? "error"
    : props.review.level === "caution"
      ? "pending"
      : "connected",
);
</script>
<template>
  <section
    class="review"
    :class="{ card }"
    :data-level="review.level ?? 'none'"
    data-testid="advice-review"
    :aria-label="adviceCopy.title + ' · ' + review.verdict"
  >
    <header class="head">
      <span
        class="account-status"
        :data-state="tone"
        data-testid="advice-verdict"
        >{{ review.verdict }}</span
      >
      <span v-if="app" class="app">{{ app }}</span>
    </header>
    <ul v-if="review.findings.length" class="findings">
      <li
        v-for="finding in review.findings"
        :key="finding.rule"
        :data-level="finding.level"
        :data-rule="finding.rule"
        data-testid="advice-finding"
      >
        <p class="title">
          <b class="level">{{ adviceCopy.level[finding.level] }}</b>{{
            finding.title
          }}
        </p>
        <p class="detail" :title="card ? finding.detail : undefined">
          {{ finding.detail }}
        </p>
      </li>
    </ul>
    <p v-else class="none" data-testid="advice-none">{{ adviceCopy.none }}</p>
    <footer v-if="card" class="foot">{{ adviceCopy.footer }}</footer>
  </section>
</template>
<style scoped>
.review {
  --risk: #b03a2e;
  --caution: #8f5a06;
  --note: #5f626a;
  color: #25262a;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.head .account-status {
  font-size: 13.5px;
}
.app {
  min-width: 0;
  overflow: hidden;
  color: #666a72;
  font-size: 12.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.findings {
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}
.findings li {
  padding: 7px 0 7px 12px;
  border-left: 3px solid var(--note);
}
.findings li + li {
  margin-top: 4px;
}
.findings li[data-level="risk"] {
  border-left-color: var(--risk);
}
.findings li[data-level="caution"] {
  border-left-color: var(--caution);
}
.title,
.detail {
  margin: 0;
  overflow-wrap: anywhere;
}
.title {
  color: #1b1c20;
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1.45;
}
.level {
  margin-right: 6px;
  color: var(--note);
  font-weight: 700;
}
[data-level="risk"] .level {
  color: var(--risk);
}
[data-level="caution"] .level {
  color: var(--caution);
}
.detail {
  color: #55585f;
  font-size: 12.5px;
  line-height: 1.5;
}
.none {
  margin: 8px 0 0;
  color: #55585f;
  font-size: 13px;
}
/* The card: heights fixed to what the window was sized for (12 top, 40
   header, 52 per finding or 32 for none, 30 footer). */
.review.card {
  height: 100vh;
  padding: 12px 14px 0;
  overflow: hidden;
}
.review.card .head {
  height: 40px;
  padding-bottom: 8px;
  border-bottom: 1px solid #ececef;
}
.review.card .findings {
  margin: 0;
}
.review.card .findings li {
  height: 52px;
  margin: 0;
  padding: 7px 0 0 12px;
  border-left: 0;
  position: relative;
}
.review.card .findings li::before {
  content: "";
  position: absolute;
  top: 10px;
  bottom: 6px;
  left: 0;
  width: 3px;
  border-radius: 2px;
  background: var(--note);
}
.review.card .findings li[data-level="risk"]::before {
  background: var(--risk);
}
.review.card .findings li[data-level="caution"]::before {
  background: var(--caution);
}
.review.card .title,
.review.card .detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review.card .none {
  height: 32px;
  margin: 0;
  padding-top: 8px;
}
.foot {
  height: 30px;
  padding-top: 7px;
  border-top: 1px solid #ececef;
  color: #7a7d85;
  font-size: 11.5px;
}
@media (forced-colors: active) {
  .findings li {
    border-left-color: CanvasText;
  }
  .review.card .findings li::before {
    forced-color-adjust: none;
    background: CanvasText;
  }
}
</style>

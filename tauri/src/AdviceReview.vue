<script setup lang="ts">
// One review of 메티스라이브: the verdict as a state word and its glyph, then
// each finding by its level, title and detail. In the card beside the
// pointer the host measures this same layout including wrapping.
import { computed } from "vue";
import {
  adviceCopy,
  type AdviceOpinion,
  type AdviceReview,
  type AdviceProvider,
} from "./advice";
import { providerIcons } from "./provider-icons";
import "./account-design.css";

const props = defineProps<{
  review: AdviceReview;
  app?: string;
  card?: boolean;
  opinion?: AdviceOpinion;
  provider?: AdviceProvider;
}>();
const brand = computed(() =>
  props.provider === "FACTOR" ? providerIcons.factor : providerIcons.claude,
);
const footer = computed(() =>
  !props.opinion
    ? adviceCopy.footer
    : props.opinion.state === "answer"
      ? adviceCopy.footerAnswer
      : adviceCopy.footerAsk,
);
const tone = computed(() =>
  props.review.level === "risk"
    ? "error"
    : props.review.level === "caution"
      ? "pending"
      : "idle",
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
        <p class="detail">
          {{ finding.detail }}
        </p>
      </li>
    </ul>
    <p v-else class="none" data-testid="advice-none">{{ adviceCopy.none }}</p>
    <!-- This non-activating window never invokes IPC. Rust confirms both
         ends of the physical gesture against the rendered row. -->
    <div
      v-if="opinion && provider"
      class="opinion"
      :data-state="opinion.state"
      data-testid="advice-opinion"
    >
      <p v-if="opinion.state !== 'answer'" class="ask">
        <img :src="brand" alt="" />
        <span v-if="opinion.state === 'failed'" class="why">{{
          opinion.why
        }}</span>
        <template v-else
          ><b>{{
            provider + (opinion.state === "ask" ? " 의견 보기" : " 검토 중")
          }}</b
          ><span v-if="opinion.state === 'ask'">{{
            adviceCopy.askNote
          }}</span></template
        >
      </p>
      <template v-else>
        <p class="by">
          <img :src="brand" alt="" /><b>{{ provider }} 의견</b>
        </p>
        <p
          v-for="(line, i) in opinion.lines"
          :key="i"
          class="line"
          :data-rows="line.rows"
          data-testid="advice-opinion-line"
        >
          {{ line.text }}
        </p>
      </template>
    </div>
    <footer v-if="card" class="foot">{{ footer }}</footer>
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
/* On short displays keep the verdict and source visible, with only the
   findings scrolling. Normal windows are sized to the unabridged text. */
.review.card {
  display: flex;
  flex-direction: column;
  height: 100vh;
  padding: 10px 14px 0;
}
.review.card[data-measuring] {
  height: auto;
}
.review.card .head,
.foot {
  flex: none;
}
.review.card .head .account-status {
  flex: none;
}
.review.card .head {
  min-height: 36px;
  padding-bottom: 8px;
  border-bottom: 1px solid #ececef;
}
.review.card .findings,
.review.card .none {
  min-height: 0;
  flex: 1 1 auto;
  overflow: auto;
  overscroll-behavior: contain;
  margin: 0;
}
.review.card .findings li {
  margin: 0;
  padding: 7px 0 6px 12px;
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
.review.card .none {
  padding: 7px 0;
}
.opinion {
  display: flow-root;
  border-top: 1px solid #ececef;
}
.opinion img {
  flex: none;
  width: 14px;
  height: 14px;
}
.ask,
.by {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  min-width: 0;
  font-size: 12.5px;
  overflow-wrap: anywhere;
  flex-wrap: wrap;
}
.ask {
  min-height: 41px;
  padding-block: 6px;
}
.ask b,
.by b {
  color: #1b1c20;
  font-weight: 650;
}
.ask span {
  min-width: 0;
  color: #585d68;
}
.opinion[data-state="ask"] {
  margin: 0 -14px;
  padding: 0 14px;
  cursor: pointer;
}
.opinion[data-state="ask"]:hover {
  background: #f4f5f7;
}
.opinion[data-state="ask"] b {
  color: #2156bd;
}
.ask .why {
  color: #8f5a06;
}
.by {
  min-height: 29px;
  padding-top: 5px;
}
.line {
  margin: 0 0 4px;
  color: #33363c;
  font-size: 12.5px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.review.card .opinion {
  flex: 0 1 auto;
  min-height: 0;
  overflow: auto;
}
.review.card .opinion[data-state="ask"] {
  flex-shrink: 0;
}
.foot {
  padding: 6px 0;
  border-top: 1px solid #ececef;
  color: #646873;
  font-size: 11.5px;
  overflow-wrap: anywhere;
}
@media (max-height: 130px) {
  .review.card:not([data-measuring]) {
    padding: 4px 10px 0;
  }
  .review.card:not([data-measuring]) .head {
    min-height: 25px;
    padding-bottom: 3px;
  }
  .review.card:not([data-measuring]) .findings li {
    padding-block: 3px;
  }
  .review.card:not([data-measuring]) .foot {
    padding-block: 3px;
  }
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

<script setup lang="ts">
import { computed } from "vue";
import { amount, integer, won, type Skill, type Values } from "./model";
const props = defineProps<{ skill: Skill; values: Values; day: string }>();
const sum = computed(() => amount(props.values));
const count = computed(() => integer(props.values.quantity));
const price = computed(() => integer(props.values.price));
const purchase = computed(() => props.skill.kind === "purchase");
const text = (value?: string) => value?.trim() || "미입력";
</script>
<template>
  <article
    class="sk-sheet"
    aria-label="문서 미리보기"
    data-testid="draft-paper"
  >
    <header>
      <span>{{ skill.dept }}</span><strong>검토용 초안</strong>
    </header>
    <h2>{{ purchase ? "발주서" : skill.name }}</h2>
    <p class="date">작성일 {{ day }}</p>
    <template v-if="purchase">
      <p class="recipient" data-testid="draft-vendor">
        {{ text(values.vendor) }} <span v-if="values.vendor?.trim()">귀중</span>
      </p>
      <section class="line-item">
        <p>품목·규격</p>
        <h3 data-testid="draft-item">{{ text(values.item) }}</h3>
        <div class="math">
          <div>
            <p>수량</p>
            <strong data-testid="draft-quantity">{{
              count
                ? count.toLocaleString("ko-KR") + (values.unit || "")
                : values.quantity
                  ? "수량 확인"
                  : "미입력"
            }}</strong>
          </div>
          <span>×</span>
          <div>
            <p>단가</p>
            <strong>{{
              price !== undefined
                ? won(price)
                : values.price
                  ? "단가 확인"
                  : "미입력"
            }}</strong>
          </div>
        </div>
      </section>
      <div class="total">
        <span>발주 금액</span>
        <strong
          data-testid="draft-total"
          :class="{ unknown: sum === undefined }"
          >{{ sum === undefined ? "단가·수량 확인 필요" : won(sum) }}</strong
        >
      </div>
      <dl>
        <template v-for="pair in skill.fields.slice(5)" :key="pair.key">
          <dt>{{ pair.label }}</dt>
          <dd>{{ text(values[pair.key]) }}</dd>
        </template>
      </dl>
    </template>
    <div class="doc-blocks" v-else>
      <section v-for="f in skill.fields" :key="f.key">
        <h3>{{ f.label }}</h3>
        <p>{{ text(values[f.key]) }}</p>
      </section>
    </div>
    <footer>
      {{
        purchase
          ? "입력한 단가 기준입니다. 세액과 운송비를 별도로 더하지 않았습니다."
          : "담당자 검토 전 문서입니다."
      }}
    </footer>
  </article>
</template>
<style scoped>
.sk-sheet {
  container-type: inline-size;
  border: 1px solid #dcdde1;
  background: white;
  border-radius: 5px;
  padding: clamp(18px, 3.5cqi, 42px);
  box-shadow:
    0 2px 5px #18191d08,
    0 12px 25px #18191d06;
  color: #191a1e;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
header,
.math,
.total {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
header {
  color: #525661;
  font-size: 13px;
  flex-wrap: wrap;
}
header strong {
  background: #f1f3f6;
  border-radius: 5px;
  padding: 4px 8px;
  letter-spacing: 0.1px;
  font-weight: 550;
}
.sk-sheet h2 {
  font-size: 26px;
  line-height: 1.35;
  letter-spacing: -0.025em;
  margin-top: 28px;
}
.date {
  margin-top: 4px;
}
.recipient {
  font-size: 17px;
  font-weight: 650;
  margin: 25px 0 10px;
  color: inherit;
}
.recipient span {
  font-weight: 450;
  font-size: 14px;
  color: #545960;
}
.line-item {
  border-block: 1px solid #dedfe2;
  border-top: 2px solid #2d3037;
  padding: 16px 0 20px;
}
.line-item h3 {
  font-size: 16px;
  margin: 4px 0 18px;
}
.math {
  align-items: flex-start;
  gap: 12px;
}
.math > div {
  flex: 1;
}
.math > div + span + div {
  text-align: right;
}
.math strong {
  font-size: 16px;
  display: block;
  margin-top: 3px;
  font-weight: 550;
}
.math span {
  color: var(--sk-faint);
  align-self: end;
}
.math p,
.line-item > p,
.date {
  font-size: 13px;
  color: var(--sk-faint);
}
.total {
  padding: 17px 0;
  border-bottom: 1px solid #d5d7db;
  flex-wrap: wrap;
}
.total strong {
  font-size: 23px;
  letter-spacing: -0.45px;
}
.total .unknown {
  font-size: 14px;
  font-weight: 500;
  color: var(--sk-faint);
}
dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 12px 20px;
  font-size: 14px;
  padding-top: 10px;
}
dt {
  color: var(--sk-faint);
}
dd {
  margin: 0;
  white-space: pre-wrap;
}
.doc-blocks {
  border-top: 2px solid #2d3037;
  margin-top: 25px;
}
.doc-blocks section {
  padding: 19px 0 16px;
}
.doc-blocks section + section {
  border-top: 1px solid var(--sk-line);
}
.doc-blocks p {
  margin-top: 7px;
  color: #383a41;
  white-space: pre-wrap;
}
footer {
  font-size: 12px;
  color: #646870;
  margin-top: 26px;
}
@container (max-width:245px) {
  .math {
    display: grid;
    gap: 8px;
  }
  .math span {
    display: none;
  }
  .math > div + span + div {
    text-align: left;
  }
  dl {
    grid-template-columns: 1fr;
    gap: 6px;
  }
}
@media print {
  .sk-sheet {
    border: 0;
    box-shadow: none;
    padding: 0;
    container-type: normal;
  }
  .sk-sheet section,
  .total,
  dl {
    break-inside: avoid;
  }
}
</style>

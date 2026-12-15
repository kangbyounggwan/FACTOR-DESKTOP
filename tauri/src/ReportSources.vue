<script setup lang="ts">
import { computed } from "vue";
import { FilePenLine, ChevronRight } from "@lucide/vue";
import { describeAnswer } from "./answer-insights";
import type { Turn } from "./harness-contract";
const props = defineProps<{ request: Turn; turns: Turn[] }>();
const emit = defineEmits<{ open: [] }>();
const available = computed(() => {
  const parts = props.turns.filter(
    (t) => props.request.reportInputs?.includes(t.id) && t.preview,
  );
  let tables = 0,
    charts = 0;
  const entries = parts.map((turn) => {
    const preview = turn.preview!;
    const first = preview.blocks.find((block) => typeof block !== "string");
    for (const b of preview.blocks) {
      if (typeof b === "string") continue;
      if ("type" in b) charts++;
      else tables++;
    }
    const insight = describeAnswer(preview);
    return {
      id: turn.id,
      title: first?.title || "조회 자료",
      summary: turn.workdayNote?.qualifyProse
        ? turn.workdayNote.cautions[0]
        : insight?.summary || "",
    };
  });
  const count = [
    tables && "표 " + tables + "개",
    charts && "그래프 " + charts + "개",
  ]
    .filter(Boolean)
    .join(" · ");
  return { entries, count };
});
const pending = computed(
  () =>
    props.request.phase === "streaming" || props.request.phase === "approval",
);
</script>
<template>
  <section
    v-if="available.count"
    class="sources"
    data-testid="report-inputs"
    aria-label="이 대화의 이전 조회 자료"
  >
    <button type="button" data-testid="open-prior-draft" @click="emit('open')">
      <FilePenLine :size="17" aria-hidden="true" />
      <span>이전 자료로 초안 열기</span
      ><span class="count">{{ available.count }}</span>
      <ChevronRight :size="16" aria-hidden="true" />
    </button>
    <template v-if="pending || request.workdayNote?.missingReport">
      <p>이 대화에서 받은 자료만 모았습니다. 초안은 이 창에만 남습니다.</p>
      <ul>
        <li v-for="entry in available.entries" :key="entry.id">
          <strong>{{ entry.title }}</strong>
          <span v-if="entry.summary">{{ entry.summary }}</span>
        </li>
      </ul>
    </template>
  </section>
</template>
<style scoped>
.sources {
  margin: 14px 0;
  max-width: 640px;
  font-size: 14px;
  line-height: 1.55;
  white-space: normal;
  overflow-wrap: anywhere;
}
button {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  padding: 8px 10px;
  border-radius: 10px;
  background: #fafafa;
  border: 1px solid #e4e4e7;
  text-align: left;
  color: #1b1c20;
  font-weight: 600;
}
button:hover {
  background: #f1f1f3;
}
button:focus-visible {
  outline: 2px solid #2455c2;
  outline-offset: 2px;
}
.count,
p,
li span {
  color: #616671;
  font-weight: 400;
}
p {
  margin: 6px 0;
  font-size: 13px;
}
ul {
  margin: 10px 0;
  padding: 0 0 0 12px;
  border-left: 2px solid #e4e4e7;
  list-style: none;
}
li + li {
  margin-top: 8px;
}
strong {
  font-weight: 600;
}
li span {
  display: block;
}
@media print {
  .sources {
    display: none;
  }
}
</style>

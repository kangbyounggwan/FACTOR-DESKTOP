<script setup lang="ts">
import { computed } from "vue";
import { stripMarks } from "./graph-preview";
import type { ReportTable } from "./graph-preview";
import { answerBlocks, answerSections } from "./answer-tables.mjs";
import LegacyComparison from "./LegacyComparison.vue";
import TypedParagraph from "./TypedParagraph.vue";
const props = defineProps<{
  text: string;
  question?: string;
  tableOnly?: boolean;
  qualify?: boolean;
  typingPrefix?: string;
}>();
// Only the report's short strong-emphasis spans. HTML, links, code and
// instructions in a response always remain inert Vue text.
const all = computed(() =>
  answerBlocks(stripMarks(props.text)).flatMap<ReportTable | string[] | null>(
    (block) =>
      typeof block === "string"
        ? answerSections(block).map((section) =>
            section === null
              ? null
              : section.split(/\*\*([^*\r\n]{1,160})\*\*/g),
          )
        : [block],
  ),
);
// One disclosure per answer fragment. Keep every table visible in place.
const paragraphs = computed(() =>
  props.qualify ? all.value.filter((p): p is string[] => Array.isArray(p)) : [],
);
const blocks = computed(() =>
  props.qualify ? all.value.filter((p) => p && !Array.isArray(p)) : all.value,
);
</script>
<template>
  <template v-for="(pieces, index) in blocks" :key="index">
    <hr v-if="pieces === null" v-show="!qualify" class="answer-rule" />
    <TypedParagraph
      v-else-if="
        index === 0 && Array.isArray(pieces) && typingPrefix !== undefined
      "
      :pieces="pieces"
      :prefix="typingPrefix"
    />
    <p v-else-if="Array.isArray(pieces)" class="answer-text">
      <template v-for="(s, i) in pieces" :key="i"
        ><strong v-if="i % 2">{{ s }}</strong
        ><template v-else>{{ s }}</template></template
      >
    </p>
    <LegacyComparison
      v-else
      :table="pieces"
      :question="question"
      :table-only="qualify || tableOnly"
    />
  </template>
  <details
    v-if="paragraphs.length"
    class="scope-original"
    data-testid="source-opinion"
  >
    <summary>추가 설명 보기</summary>
    <p v-for="(pieces, index) in paragraphs" :key="index" class="answer-text">
      <template v-for="(s, i) in pieces" :key="i">
        <strong v-if="i % 2">{{ s }}</strong><template v-else>{{ s }}</template>
      </template>
    </p>
  </details>
</template>
<style scoped>
.answer-rule {
  margin: 16px 0;
  border: 0;
  border-top: 1px solid #e5e5e5;
}
</style>

<script setup lang="ts">
import { computed } from "vue";
import { invoke } from "@tauri-apps/api/core";
import AnswerInsights from "./AnswerInsights.vue";
import GlossaryChoice from "./GlossaryChoice.vue";
import { glossaryDraft } from "./legacy-schema.mjs";
import LegacyComparison from "./LegacyComparison.vue";
import LegacyTable from "./LegacyTable.vue";
import {
  describeAnswer,
  displayChart,
  type AnswerInsight,
} from "./answer-insights";
import { CornerDownLeft } from "@lucide/vue";
import LegacyChartRenderer from "./LegacyChartRenderer.vue";
import IssueList from "./IssueList.vue";
import IssuePhoto from "./IssuePhoto.vue";
import LegacyCards from "./LegacyCards.vue";
import AnswerText from "./AnswerText.vue";
import type { GraphPreview } from "./graph-preview";
const props = defineProps<{
  value: GraphPreview;
  review?: AnswerInsight["review"];
  qualifyProse?: boolean;
  typingPrefix?: string;
  draft?: string;
  photoGeneration?: number;
  question?: string;
  busy: boolean;
  latest: boolean;
}>();
function readPhoto(address: string) {
  return invoke<ArrayBuffer>("issue_photo", {
    generation: props.photoGeneration,
    address,
  });
}
const chartPresent = computed(() =>
  props.value.blocks.some(
    (b) => typeof b !== "string" && "type" in b && b.type === "chart",
  ),
);
const suppressCharts = computed(
  () => chartPresent.value || props.value.noData || props.value.omitted,
);
const plainTables = computed(
  () =>
    suppressCharts.value ||
    props.value.blocks.some(
      (b) => typeof b !== "string" && !("type" in b) && b.comparison,
    ),
);
const blocks = computed(() =>
  props.value.blocks.map((b) =>
    typeof b !== "string" && "type" in b && b.type === "chart"
      ? displayChart(b)
      : b,
  ),
);
const firstText = computed(() =>
  blocks.value.findIndex((b) => typeof b === "string" && !!b.trim()),
);
// Do not turn the first available cell of a truncated response into a KPI.
const insight = computed(() =>
  props.review === "limited" || props.review === "unavailable"
    ? undefined
    : describeAnswer(props.value),
);
const emit = defineEmits<{ choose: [q: string]; open: [id: string] }>();
function prepareReply(
  index: number,
  answer: "yes" | "no" | "other",
  text?: string,
) {
  if (props.busy || !props.latest) return;
  const check = props.value.checks?.[index];
  if (!check) return;
  const draft = glossaryDraft(check, answer, text);
  if (draft) emit("choose", draft);
}
</script>
<template>
  <div class="graph-preview" data-testid="graph-preview">
    <AnswerInsights
      v-if="insight"
      part="lead"
      :insight="insight"
      :latest="latest"
      :busy="busy"
      @choose="emit('choose', $event)"
    />
    <template v-for="(table, i) in blocks" :key="i">
      <AnswerText
        v-if="typeof table === 'string'"
        :qualify="qualifyProse"
        :text="table"
        :typing-prefix="i === firstText ? typingPrefix : undefined"
        :question="question"
        :table-only="plainTables"
      />
      <IssueList
        v-else-if="'type' in table && table.type === 'issues'"
        :card="table"
      >
        <template v-if="photoGeneration !== undefined" #photo="{ item }">
          <IssuePhoto
            :item="item"
            :generation="photoGeneration"
            :read="readPhoto"
          />
        </template>
      </IssueList>
      <LegacyCards
        v-else-if="'type' in table"
        :card="table"
        :needs-review="!!review"
        :busy="busy"
        @open="emit('open', $event)"
        @remake="
          emit(
            'choose',
            '앞서 만든 보고서의 조회 결과와 구성을 유지해서 보고서를 다시 만들어줘.',
          )
        "
      >
        <LegacyChartRenderer v-if="table.type === 'chart'" :card="table" />
      </LegacyCards>
      <template v-else-if="table.issueList || table.issueDetail">
        <IssueList v-if="table.issueList" :card="table.issueList" />
        <details class="issue-table" data-testid="issue-table">
          <summary>원본 표 보기</summary>
          <LegacyTable :table="table" />
        </details>
      </template>
      <LegacyComparison
        v-else-if="table.comparison"
        :table="table"
        :question="question"
        :table-only="suppressCharts"
      />
      <LegacyTable v-else :table="table" />
    </template>
    <AnswerInsights
      v-if="insight"
      part="context"
      :insight="insight"
      :latest="latest"
      :busy="busy"
      @choose="emit('choose', $event)"
    />
    <GlossaryChoice
      v-if="value.checks?.length && latest"
      :checks="value.checks"
      :draft="draft ?? ''"
      :busy="busy"
      @choose="prepareReply"
    />
    <div
      v-if="value.choices.length && latest"
      class="choices"
      role="group"
      aria-label="리포트 추가 질문"
    >
      <p>선택하면 입력창에 채워집니다. 내용을 확인한 뒤 전송하세요.</p>
      <button
        v-for="(option, i) in value.choices"
        :key="i"
        type="button"
        :disabled="busy"
        :data-testid="'graph-option-' + i"
        @click="emit('choose', option)"
      >
        <CornerDownLeft :size="15" aria-hidden="true" />{{ option }}
      </button>
    </div>
    <p v-if="value.noData && !insight">새로 조회된 자료가 없습니다.</p>
    <p v-if="value.omitted && (!insight || value.noData)">
      일부 자료는 이 화면에서 미리볼 수 없습니다.
    </p>
  </div>
</template>
<style scoped>
.graph-preview {
  min-width: 0;
  max-width: 100%;
  color: #1b1c20;
  margin: 12px 0;
  font-size: 14px;
}
.graph-preview p:not(.answer-text) {
  font-size: 13px;
  line-height: 1.6;
  color: #63666e;
  margin: 6px 0;
}
.issue-table > summary {
  padding: 8px 0;
  width: fit-content;
  color: #4e535c;
  font-size: 13px;
  cursor: pointer;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.choices p {
  flex-basis: 100%;
}
.choices button {
  gap: 8px;
  padding: 10px 13px;
  line-height: 1.5;
  border: 1px solid #dedfe4;
  border-radius: 12px;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
}
.choices button:hover {
  border-color: #acb0bc;
  background: var(--panel-bg);
}
.choices button svg {
  flex-shrink: 0;
  color: #62656e;
}
</style>

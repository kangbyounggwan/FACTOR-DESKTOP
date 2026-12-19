<script setup lang="ts">
import { computed } from "vue";
import { ChevronRight, FilePenLine } from "@lucide/vue";
import { templates, type Skill } from "./model";
import type { SkillResult } from "./knowledge";
const props = defineProps<{ result: SkillResult; skills: Skill[] }>();
defineEmits<{ open: [id?: string] }>();
const list = computed(() =>
  props.result.options.flatMap((id) => props.skills.filter((s) => s.id === id)),
);
const info = computed(() => {
  const v = props.result.values;
  return [
    v.vendor || "업체 미입력",
    v.item || "품목 미입력",
    v.quantity ? v.quantity + (v.unit || "") : "수량 미입력",
    v.delivery,
  ]
    .filter(Boolean)
    .join(" · ");
});
</script>
<template>
  <div class="matched" data-testid="skill-response">
    <button
      v-for="s in list"
      :key="s.id"
      :data-testid="'open-result-' + s.id"
      @click="$emit('open', s.id)"
    >
      <FilePenLine :size="18" /><span
        ><strong
          >{{ templates.some((t) => t.id === s.id) ? "예시 · " : ""
          }}{{ s.name }}</strong
        >
        <small>{{
          result.kind === "draft" ? info : s.dept + " · " + s.purpose
        }}</small></span
      ><b>{{ result.kind === "draft" ? "초안 열기" : "사용" }}</b
      ><ChevronRight :size="16" />
    </button>
    <button v-if="!list.length" @click="$emit('open')">
      업무 스킬 열기<ChevronRight :size="16" />
    </button>
  </div>
</template>
<style scoped>
.matched {
  display: grid;
  max-width: 580px;
  border: 1px solid #e3e5e8;
  border-radius: 15px;
  margin-top: 13px;
  overflow: hidden;
  white-space: normal;
}
.matched button {
  width: 100%;
  padding: 15px;
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: start;
  font-size: 14px;
}
.matched button + button {
  border-top: 1px solid #eee;
}
.matched button:hover {
  color: inherit;
  background: #f9f9fa;
}
.matched span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.matched small {
  font-weight: 400;
  color: #646870;
  margin-top: 3px;
  font-size: 13px;
}
.matched b {
  font-size: 13px;
  flex-shrink: 0;
  font-weight: 550;
}
.matched button:focus-visible {
  outline-offset: -4px;
}
</style>

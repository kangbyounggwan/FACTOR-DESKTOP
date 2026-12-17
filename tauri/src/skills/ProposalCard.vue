<script setup lang="ts">
// A proposal from Claude Code or Codex, shown before anything changes. 적용
// hands the merged copy to the caller, which saves it; 취소 drops it. A
// proposal that cannot apply offers 취소 only. For a skill that is not
// changed in place, 적용 reads 사본으로 검토: a skill that plans use, and a
// built-in template; a skill a session drafted from nothing opens in review
// as a new one.
import { computed, ref, watch } from "vue";
import { ListPlus } from "@lucide/vue";
import { agentCopy, type Proposal } from "../agent-link";
import { applyProposal, controlText, type Merged } from "./proposal";
import type { Skill } from "./model";

const props = defineProps<{
  proposal: Proposal;
  skill?: Skill;
  busy?: boolean;
  copying?: boolean;
  // Why it is not changed in place, when not for plans.
  kind?: "template" | "draft";
}>();
const emit = defineEmits<{ apply: [skill: Skill]; cancel: [] }>();
const copy = agentCopy.proposal;
const ways = {
  template: { next: "기본 양식 · 사본으로 검토 후 저장", apply: copy.copy },
  draft: {
    next: "새 스킬로 검토 · 이름 · 부서 · 사용 목적 입력 후 저장",
    apply: "새 스킬로 검토",
  },
};
const way = computed(() =>
  props.kind
    ? ways[props.kind]
    : props.copying
      ? { next: copy.planned, apply: copy.copy }
      : { next: copy.next, apply: copy.apply },
);
// The names of the controls a step presses, as the run's questions say them.
const roles: Record<string, string> = {
  button: "버튼",
  link: "링크",
  menu: "메뉴",
  tab: "탭",
  check: "체크박스",
  radio: "라디오 버튼",
};
const result = ref<Merged | null>(null);
let asked = 0;
watch(
  () => [props.proposal, props.skill] as const,
  async ([proposal, skill]) => {
    const at = ++asked;
    result.value = null;
    const merged = skill
      ? await applyProposal(skill, proposal)
      : ({ ok: false, reason: "other" } as const);
    if (at === asked) result.value = merged;
  },
  { immediate: true },
);
const heading = computed(() =>
  copy.heading(
    props.proposal.tool,
    props.proposal.add.length,
    props.proposal.edits.length,
  ),
);
const source = computed(() =>
  props.proposal.source.kind === "run"
    ? copy.run(props.proposal.title)
    : copy.skill(props.proposal.title),
);
const problem = computed(() =>
  !result.value || result.value.ok
    ? ""
    : result.value.reason === "control"
      ? controlText
      : copy[result.value.reason],
);
// The steps as they would be, with what is new or changed marked.
const steps = computed(() => {
  const merged = result.value;
  if (!merged?.ok) return [];
  const before = props.skill?.steps ?? [];
  return merged.skill.steps.map((step, i) => {
    const added = merged.added.includes(i);
    const edited = merged.edited.includes(i);
    const origin = i - merged.added.filter((a) => a < i).length;
    const previous = edited ? before[origin]?.action : undefined;
    return {
      n: i + 1,
      action: step.action,
      reason: step.reason,
      control:
        added && step.event
          ? "‘" + step.event.name + "’ " + (roles[step.event.role] ?? "항목")
          : "",
      kind: added ? "added" : edited ? "edited" : "",
      mark: added ? copy.added : edited ? copy.edited : "",
      previous: previous && previous !== step.action ? previous : "",
    };
  });
});
function apply() {
  const merged = result.value;
  if (merged?.ok && !props.busy) emit("apply", merged.skill);
}
// Several cards may show at once.
const headingId = computed(() => "proposal-heading-" + props.proposal.id);
</script>
<template>
  <section
    class="proposal"
    tabindex="-1"
    data-testid="proposal-card"
    :data-state="!result ? 'checking' : result.ok ? 'ready' : 'refused'"
    :data-proposal="proposal.id"
    :aria-labelledby="headingId"
  >
    <header>
      <span class="mark" aria-hidden="true"><ListPlus :size="18" /></span>
      <div>
        <h3 :id="headingId" data-testid="proposal-heading">
          {{ heading }}
        </h3>
        <p>{{ source }}</p>
      </div>
    </header>
    <p v-if="!result" class="wait" role="status">{{ copy.checking }}</p>
    <p
      v-else-if="problem"
      class="problem"
      role="alert"
      data-testid="proposal-problem"
    >
      {{ problem }}
    </p>
    <ol v-else class="changes">
      <li
        v-for="step in steps"
        :key="step.n"
        :data-mark="step.kind || undefined"
        :data-testid="'proposal-step-' + step.n"
      >
        <span class="n">{{ step.n }}</span>
        <div class="body">
          <strong>
            {{ step.action }}
            <em v-if="step.mark" class="badge">{{ step.mark }}</em>
          </strong>
          <small v-if="step.control">{{ step.control }}</small>
          <small v-if="step.reason">{{ step.reason }}</small>
          <small v-if="step.previous" class="before"
            >이전 · <del>{{ step.previous }}</del></small
          >
        </div>
      </li>
    </ol>
    <div v-if="proposal.note" class="note" data-testid="proposal-note">
      <b>{{ copy.note }}</b>
      <p>{{ proposal.note }}</p>
    </div>
    <footer>
      <p v-if="result?.ok" data-testid="proposal-next">
        {{ way.next }}
      </p>
      <div class="buttons">
        <button
          type="button"
          class="secondary"
          data-testid="proposal-cancel"
          :disabled="busy"
          @click="emit('cancel')"
        >
          {{ copy.cancel }}
        </button>
        <button
          v-if="!problem"
          type="button"
          class="primary"
          data-testid="proposal-apply"
          :disabled="busy || !result?.ok"
          @click="apply"
        >
          {{ way.apply }}
        </button>
      </div>
    </footer>
  </section>
</template>
<style scoped>
.proposal {
  display: grid;
  gap: 12px;
  max-width: 720px;
  padding: 16px 18px;
  border: 1px solid var(--line, #e8e9ec);
  border-radius: 12px;
  background: #fff;
  color: #25262a;
  outline: none;
}
.proposal:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
header {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: #eef3fc;
  color: #2156bd;
}
h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.5;
}
header p {
  margin: 1px 0 0;
  color: #62656e;
  font-size: 13px;
  line-height: 1.5;
}
.wait,
.problem {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}
.problem {
  padding: 10px 12px;
  border: 1px solid #efd3ce;
  border-radius: 9px;
  background: #fdf6f5;
  color: #7c2d26;
}
.changes {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.changes li {
  display: flex;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 9px;
}
.changes li[data-mark="added"] {
  background: #f3f7ff;
}
.changes li[data-mark="edited"] {
  background: #fffaf0;
}
.n {
  flex: none;
  width: 22px;
  color: #74777f;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.6;
  text-align: right;
}
.body {
  display: grid;
  gap: 1px;
  min-width: 0;
}
.body strong {
  font-size: 14px;
  font-weight: 560;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.body small {
  margin: 0;
  color: #62656e;
  font-size: 12.5px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.badge {
  display: inline-block;
  margin-left: 6px;
  padding: 0 7px;
  border-radius: 9px;
  background: #e3edff;
  color: #1b54b8;
  font-size: 11.5px;
  font-style: normal;
  font-weight: 600;
  line-height: 1.7;
  vertical-align: 1px;
}
li[data-mark="edited"] .badge {
  background: #fff1d6;
  color: #7a4c06;
}
.before del {
  text-decoration: line-through;
}
.note {
  padding: 10px 12px;
  border-radius: 9px;
  background: #fafafb;
  font-size: 13px;
  line-height: 1.6;
}
.note b {
  font-weight: 600;
}
.note p {
  margin: 2px 0 0;
  color: #2c2e33;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
}
footer p {
  flex: 1 1 200px;
  margin: 0;
  color: #62656e;
  font-size: 12.5px;
}
.buttons {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.buttons button {
  min-height: 34px;
  padding: 5px 16px;
  font-size: 13px;
}
</style>

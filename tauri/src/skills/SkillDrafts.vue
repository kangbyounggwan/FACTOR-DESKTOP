<script setup lang="ts">
// A new skill drafted in Claude Code or Codex, from the skill list. An empty
// skill is shared; what comes back for it shows on the list as cards, below
// the list's header. 적용 opens the proposed steps in review as a new
// skill, whose name, department and purpose the user gives there. The
// actions render where this component sits, beside 스킬 만들기; the cards go
// to `cards`, a place in the list.
import { nextTick, ref } from "vue";
import {
  ChevronRight,
  ExternalLink,
  SquareTerminal,
  Terminal,
} from "@lucide/vue";
import {
  ackLine,
  agentCopy,
  useAgentShare,
  type AgentTool,
  type Proposal,
  type ShareButton,
} from "../agent-link";
import type { Skill } from "./model";
import ProposalCard from "./ProposalCard.vue";
import {
  applyProposal,
  controlText,
  draftId,
  draftSkill,
  isDraft,
  noteName,
  revisionOf,
  skillItem,
  staleText,
} from "./proposal";
import type { Studio } from "./store";

const props = defineProps<{
  studio: Studio;
  agents: AgentTool[];
  active: boolean;
  // A recording is going on: a skill may not open in review now.
  recording: boolean;
  // Where the cards go.
  cards: string;
}>();
const emit = defineEmits<{ settings: [] }>();
const share = useAgentShare({
  generation: () => props.studio.generation,
  tools: () => props.agents,
  skillId: () => "",
  matches: isDraft,
  active: () => props.active,
  place: () => "skills:new",
  item: async () => {
    const skill = draftSkill(draftId());
    return skillItem(skill, await revisionOf(skill));
  },
});
const label: Record<AgentTool, string> = {
  claude: "Claude Code로 만들기",
  codex: "Codex로 만들기",
};
const title: Record<AgentTool, string> = {
  claude: "내 PC의 Claude Code에서 새 스킬 단계 작성",
  codex: "내 PC의 Codex에서 새 스킬 단계 작성",
};
const made: Record<AgentTool, string> = {
  claude: "Claude Code 제안으로 만든 새 스킬 · 이름 · 부서 · 사용 목적 입력",
  codex: "Codex 제안으로 만든 새 스킬 · 이름 · 부서 · 사용 목적 입력",
};
const hint =
  "열린 창에서 새 스킬의 단계 요청 · 제안은 스킬 목록에 확인 카드로 도착";
// An open action stands out; a state that needs AI 공급자 계정 reads as a link.
const kinds = { open: "sk-ghost", settings: "sk-text", wait: "sk-plain" };
function press(button: ShareButton) {
  if (button.act === "open") void share.open(button.tool);
  else if (button.act === "settings") emit("settings");
}
// The same empty skill for the same id, so that a card keeps its merge.
const blanks = new Map<string, Skill>();
function blankOf(id: string) {
  if (!blanks.has(id)) blanks.set(id, draftSkill(id));
  return blanks.get(id)!;
}
const working = ref(""),
  failure = ref(""),
  list = ref<HTMLElement>();
// A card that goes leaves the focus on the card that takes its place.
async function settle(at: number) {
  await nextTick();
  const left = list.value?.querySelectorAll<HTMLElement>("section.proposal");
  if (left?.length) left[Math.min(at, left.length - 1)].focus();
}
function cancel(proposal: Proposal) {
  const at = share.proposals.findIndex((p) => p.id === proposal.id);
  share.drop(proposal.id);
  void settle(Math.max(0, at));
}
// The proposal leaves FACTOR's inbox before the review opens: another
// window may have taken it first.
async function adopt(proposal: Proposal) {
  if (working.value) return;
  failure.value = "";
  if (props.recording) {
    failure.value = agentCopy.proposal.recording;
    return;
  }
  working.value = proposal.id;
  const merged = await applyProposal(blankOf(proposal.skillId), proposal);
  const claimed = merged.ok && (await share.claim(proposal));
  working.value = "";
  if (!merged.ok)
    failure.value =
      merged.reason === "control"
        ? controlText
        : agentCopy.proposal[merged.reason];
  if (!merged.ok || !claimed) return;
  props.studio.proposalDraft(
    merged.skill,
    noteName(proposal.note),
    made[proposal.tool],
  );
  share.handed(proposal.id);
}
</script>
<template>
  <button
    v-if="share.failed"
    type="button"
    class="sk-ghost"
    data-testid="draft-retry"
    :disabled="share.busy"
    @click="share.retry()"
  >
    {{ agentCopy.recheck }}
  </button>
  <template v-else>
    <button
      v-for="button in share.buttons"
      :key="button.tool"
      type="button"
      :class="kinds[button.act]"
      :data-testid="'draft-' + button.tool"
      :data-state="button.view"
      :title="button.act === 'open' ? title[button.tool] : button.title"
      :disabled="
        button.act === 'wait' ||
        (button.act === 'open' && (share.busy || !share.acknowledged))
      "
      @click="press(button)"
    >
      <component
        :is="button.tool === 'claude' ? SquareTerminal : Terminal"
        aria-hidden="true"
      />{{ button.act === "open" ? label[button.tool] : button.label
      }}<ExternalLink
        v-if="button.act === 'open'"
        class="out"
        aria-hidden="true"
      /><ChevronRight
        v-else-if="button.act === 'settings'"
        aria-hidden="true"
      />
    </button>
  </template>
  <Teleport defer :to="cards">
    <div
      v-if="
        (share.asked && share.usable) ||
        share.state.opened ||
        share.stalled ||
        share.state.error
      "
      class="sk-share"
      data-testid="draft-share"
    >
      <label
        v-if="share.asked && share.usable"
        class="sk-check"
        data-testid="draft-ack"
        ><input
          type="checkbox"
          :checked="share.acknowledged"
          :disabled="share.busy"
          @change="share.ack"
        /><span>{{ ackLine(share.state.status) }}</span></label
      >
      <p
        v-if="share.state.opened && share.line(hint, staleText)"
        role="status"
        data-testid="draft-line"
      >
        {{ share.line(hint, staleText) }}
      </p>
      <p
        v-if="share.stalled"
        class="stalled"
        role="alert"
        data-testid="draft-stalled"
      >
        {{ agentCopy.share.stalled }}
      </p>
      <p
        v-if="share.state.error"
        class="warn"
        role="alert"
        data-testid="draft-error"
      >
        {{ share.state.error }}
      </p>
    </div>
    <section
      v-if="share.proposals.length || failure"
      ref="list"
      class="sk-proposals"
      :aria-label="agentCopy.proposal.list"
      data-testid="draft-proposals"
    >
      <ProposalCard
        v-for="proposal in share.proposals"
        :key="proposal.id"
        :proposal="proposal"
        :skill="blankOf(proposal.skillId)"
        :busy="!!working"
        kind="draft"
        @apply="adopt(proposal)"
        @cancel="cancel(proposal)"
      />
      <p v-if="failure" class="fail" role="alert" data-testid="draft-failure">
        {{ failure }}
      </p>
    </section>
  </Teleport>
</template>

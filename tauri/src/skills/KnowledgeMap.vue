<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  Building2,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  FileOutput,
  FilePenLine,
  CopyPlus,
  Download,
  PenLine,
  SquareTerminal,
  Terminal,
  Trash2,
  Share,
  Workflow,
  X,
  Zap,
} from "@lucide/vue";
import CopyText from "../CopyText.vue";
import {
  ackLine,
  agentCopy,
  useAgentShare,
  type AgentTool,
  type Proposal,
  type ShareButton,
} from "../agent-link";
import {
  neighbors,
  exportSkill,
  skillMarkdown,
  ontologyJSON,
} from "./knowledge";
import { ruleLabels, timestr, type Skill } from "./model";
import ProposalCard from "./ProposalCard.vue";
import {
  applyProposal,
  controlText,
  revisionOf,
  skillItem,
  staleText,
} from "./proposal";
import type { Studio } from "./store";
const props = defineProps<{
  studio: Studio;
  skill: Skill;
  results: Skill[];
  // The programs this build may open, whether the page is on show, and
  // whether a recording is going on.
  agents?: AgentTool[];
  active?: boolean;
  recording?: boolean;
}>();
const emit = defineEmits<{
  select: [skill: Skill];
  launch: [skill: Skill];
  edit: [skill: Skill, clone: boolean];
  remove: [skill: Skill];
  related: [skill: Skill];
  automate: [skill: Skill];
  settings: [];
}>();
const mine = computed(() => props.skill.id.startsWith("s-"));
const related = computed(() =>
  neighbors(props.skill, props.studio.graph, props.studio.all),
);
const planned = computed(() =>
  props.studio.db.plans.some((p) => p.skillId === props.skill.id),
);
const locked = computed(
  () =>
    planned.value ||
    !!props.studio.db.automations?.some((a) => a.skillId === props.skill.id),
);
const personalGroup = computed(() =>
  props.studio.db.skills.filter((s) => s.dept === props.skill.dept),
);
const department = ref(false);
const selection = computed(() =>
  department.value && mine.value && downloadType.value === "graph"
    ? personalGroup.value
    : [props.skill],
);
const modal = ref<HTMLDialogElement>();
const downloadType = ref<"skill" | "md" | "graph">("skill");
const data = computed(() =>
  downloadType.value === "md"
    ? skillMarkdown(props.skill)
    : downloadType.value === "graph"
      ? ontologyJSON(selection.value)
      : exportSkill(props.skill),
);
const names = {
  skill: "factor-skill.json",
  md: "SKILL.md",
  graph: "factor-ontology.json",
};
const fileName = computed(() =>
  selection.value.length > 1
    ? "factor-department.json"
    : names[downloadType.value],
);
const actionSource = {
  scene: "화면 전환",
  manual: "직접 작성",
  factor: "동작 기록",
  template: "기본 양식",
  click: "클릭",
};
const areas = computed(() =>
  [
    { title: "도구와 자료", items: props.skill.systems, kind: "system" },
    { title: "관련 개념", items: props.skill.terms, kind: "term" },
    {
      title: "입력 항목",
      items: props.skill.fields.map((x) => x.label),
      kind: "field",
    },
  ].filter((x) => x.items.length),
);
const state = props.studio.state;
function choose(e: Event) {
  const next = props.results.find(
    (s) => s.id === (e.target as HTMLSelectElement).value,
  );
  if (next) emit("select", next);
}
function filter(term: string) {
  state.dept = props.skill.dept;
  state.filter = term;
  state.focusId = props.skill.id;
}
function exportOpen() {
  department.value = false;
  downloadType.value = "skill";
  modal.value?.showModal();
}
function download() {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([data.value], {
      type:
        downloadType.value === "md"
          ? "text/markdown;charset=utf-8"
          : "application/json;charset=utf-8",
    }),
  );
  link.download = fileName.value;
  link.click();
  const href = link.href;
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
// Claude Code or Codex with this skill's steps. What they propose comes back
// here as cards, and 적용 saves it as on a run session. A built-in template
// is shared as well: what is proposed for it opens as a copy in review.
const sharing = computed(() => !!props.agents?.length);
const shareCopy = agentCopy.share,
  cardCopy = agentCopy.proposal;
const share = useAgentShare({
  generation: () => props.studio.generation,
  tools: () => props.agents ?? [],
  skillId: () => (sharing.value ? props.skill.id : ""),
  active: () => props.active !== false,
  place: () => "skill:" + props.skill.id,
  item: async () => skillItem(props.skill, await revisionOf(props.skill)),
});
// An open action stands out; a state that needs AI 공급자 계정 reads as a link.
const kinds = { open: "sk-ghost", settings: "sk-text", wait: "sk-plain" };
function press(button: ShareButton) {
  if (button.act === "open") void share.open(button.tool);
  else if (button.act === "settings") emit("settings");
}
const rule = computed(() => props.studio.proposalRule(props.skill.id));
const working = ref(""),
  failure = ref(""),
  proposals = ref<HTMLElement>();
// Why a card was not applied, in its words.
type Refusal = "changed" | "invalid" | "other" | "control" | "gone" | "failed";
const problem = (reason: Refusal) =>
  reason === "control" ? controlText : cardCopy[reason];
// The note of a copy that took a template's proposal into review.
const templateCopied = {
  claude: "Claude Code 제안 반영 사본 · 기본 양식은 그대로",
  codex: "Codex 제안 반영 사본 · 기본 양식은 그대로",
};
// A card that goes leaves the focus on the card that takes its place, the
// line of one applied, or the page.
async function settle(at: number) {
  await nextTick();
  const left = proposals.value?.querySelectorAll<HTMLElement>(
    "section.proposal, .applied",
  );
  const next = left?.length ? left[Math.min(at, left.length - 1)] : undefined;
  next?.focus({ preventScroll: true });
}
function cancel(proposal: Proposal) {
  const at = share.cards.findIndex(
    (c) => c.type === "proposal" && c.proposal.id === proposal.id,
  );
  share.drop(proposal.id);
  void settle(Math.max(0, at));
}
// Merged again against the skill as it is at the click, which the card may
// not have caught up with yet. The proposal leaves FACTOR's inbox before the
// skill is saved: another window may have taken it first.
async function adopt(proposal: Proposal) {
  const base = props.skill;
  if (working.value) return;
  failure.value = "";
  working.value = proposal.id;
  const merged = await applyProposal(base, proposal);
  const result = !merged.ok
    ? merged.reason
    : rule.value === "copy"
      ? "copy"
      : !(await share.claim(proposal))
        ? "taken"
        : await props.studio.applyProposal(base, merged.skill);
  working.value = "";
  if (result === "saved") {
    share.done(proposal);
    void settle(share.cards.length);
  } else if (result === "copy" && merged.ok)
    await copyOut(proposal, merged.skill);
  else if (result !== "copy" && result !== "taken") {
    failure.value = problem(result);
    if (!props.studio.state.loaded) void props.studio.read();
  }
}
// This page never shows beside an open review, so the copy opens at once;
// should one be open all the same, it is left as it is.
async function copyOut(proposal: Proposal, merged: Skill) {
  if (props.recording || props.studio.reviewOpen()) {
    failure.value = props.recording ? cardCopy.recording : cardCopy.reviewing;
    return;
  }
  if (!(await share.claim(proposal))) return;
  props.studio.proposalCopy(
    props.skill,
    merged,
    (mine.value ? cardCopy.copied : templateCopied)[proposal.tool],
  );
  share.handed(proposal.id);
}
watch(
  () => props.skill.id,
  () => {
    modal.value?.close();
    failure.value = "";
  },
);
</script>
<template>
  <section class="map-pane" data-testid="skill-knowledge">
    <div class="sk-row map-head">
      <label
        >업무 선택<select
          data-testid="map-select"
          :value="skill.id"
          @change="choose"
        >
          <option v-for="x in results" :key="x.id" :value="x.id">
            {{ x.name }} · {{ x.dept }}
          </option>
        </select></label
      >
      <div class="sk-actions">
        <button class="sk-plain" @click="exportOpen" data-testid="skill-export">
          <Share />내보내기
        </button>
        <button
          v-if="sharing && share.failed"
          type="button"
          class="sk-ghost"
          data-testid="skill-share-retry"
          :disabled="share.busy"
          @click="share.retry()"
        >
          {{ agentCopy.recheck }}
        </button>
        <template v-else-if="sharing">
          <button
            v-for="button in share.buttons"
            :key="button.tool"
            type="button"
            :class="kinds[button.act]"
            :data-testid="'skill-share-' + button.tool"
            :data-state="button.view"
            :title="button.title"
            :disabled="
              button.act === 'wait' ||
              (button.act === 'open' && (share.busy || !share.acknowledged))
            "
            @click="press(button)"
          >
            <component
              :is="button.tool === 'claude' ? SquareTerminal : Terminal"
              aria-hidden="true"
            />{{ button.label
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
        <button
          v-if="mine"
          class="sk-ghost"
          data-testid="skill-automate"
          @click="emit('automate', skill)"
        >
          <Zap />자동화
        </button>
        <button
          class="sk-ghost"
          data-testid="skill-clone"
          @click="emit('edit', skill, true)"
        >
          <CopyPlus />복제
        </button>
        <button
          class="sk-primary"
          data-testid="map-launch"
          @click="emit('launch', skill)"
        >
          <FilePenLine />초안 작성
        </button>
      </div>
    </div>
    <div
      v-if="
        sharing &&
        ((share.asked && share.usable) ||
          share.state.opened ||
          share.changed ||
          share.stalled ||
          share.state.error)
      "
      class="map-share"
      data-testid="skill-share"
    >
      <label
        v-if="share.asked && share.usable"
        class="sk-check"
        data-testid="skill-share-ack"
        ><input
          type="checkbox"
          :checked="share.acknowledged"
          :disabled="share.busy"
          @change="share.ack"
        /><span>{{ ackLine(share.state.status) }}</span></label
      >
      <p
        v-if="
          (share.state.opened || share.changed) &&
          share.line(shareCopy.hint.skill, staleText)
        "
        role="status"
        data-testid="skill-share-line"
      >
        {{ share.line(shareCopy.hint.skill, staleText) }}
      </p>
      <p
        v-if="share.stalled"
        class="stalled"
        role="alert"
        data-testid="skill-share-stalled"
      >
        {{ shareCopy.stalled }}
      </p>
      <p
        v-if="share.state.error"
        class="warn"
        role="alert"
        data-testid="skill-share-error"
      >
        {{ share.state.error }}
      </p>
    </div>
    <section
      v-if="sharing && (share.cards.length || failure)"
      ref="proposals"
      class="map-proposals"
      :aria-label="cardCopy.list"
      data-testid="skill-proposals"
    >
      <template v-for="card in share.cards" :key="card.key">
        <ProposalCard
          v-if="card.type === 'proposal'"
          :proposal="card.proposal"
          :skill="skill"
          :busy="!!working"
          :copying="rule === 'copy'"
          :kind="mine ? undefined : 'template'"
          @apply="adopt(card.proposal)"
          @cancel="cancel(card.proposal)"
        />
        <p
          v-else
          class="applied"
          role="status"
          tabindex="-1"
          data-testid="proposal-applied"
        >
          <CircleCheck aria-hidden="true" />{{
            cardCopy.done(
              card.applied.tool,
              card.applied.added,
              card.applied.edited,
            )
          }}
        </p>
      </template>
      <p
        v-if="failure"
        class="fail"
        role="alert"
        data-testid="proposal-failure"
      >
        {{ failure }}
      </p>
    </section>
    <div class="path" aria-label="부서와 업무, 결과물의 관계">
      <div>
        <Building2 /><span>담당 부서</span><strong>{{ skill.dept }}</strong>
      </div>
      <div class="edge"><ChevronRight /></div>
      <div class="main-node">
        <Workflow /><span>{{ mine ? "내 스킬" : "기본 양식" }}</span
        ><strong data-testid="map-name">{{ skill.name }}</strong>
      </div>
      <div class="edge"><ChevronRight /></div>
      <div>
        <FileOutput /><span>결과물</span
        ><strong
          >{{ skill.kind === "purchase" ? "발주서" : skill.name }} 초안</strong
        >
      </div>
    </div>
    <div class="map-grid">
      <div>
        <h2>절차와 판단 기준</h2>
        <p class="sk-muted">{{ skill.purpose }}</p>
        <ol data-testid="map-steps">
          <li v-for="(step, i) in skill.steps" :key="i">
            <span>{{ i + 1 }}</span>
            <div>
              <h3>{{ step.action }}</h3>
              <p v-if="step.reason">{{ step.reason }}</p>
              <small v-if="mine"
                >{{ actionSource[step.from]
                }}{{ step.at !== null ? " · " + timestr(step.at) : "" }}</small
              >
            </div>
          </li>
        </ol>
        <template v-if="mine">
          <p v-if="planned" class="sk-muted">
            예약에서 사용 중 · 변경은 복제하거나 예약 삭제 뒤 가능
          </p>
          <p v-else-if="locked" class="sk-muted" data-testid="skill-automated">
            자동화에서 사용 중 · 변경은 복제하거나 자동화 삭제 뒤 가능
          </p>
          <div class="sk-actions">
            <button
              class="sk-ghost"
              data-testid="skill-edit"
              :disabled="locked || state.busy"
              @click="emit('edit', skill, false)"
            >
              <PenLine />수정
            </button>
            <button
              class="sk-plain"
              data-testid="skill-delete"
              :disabled="locked || state.busy"
              @click="emit('remove', skill)"
            >
              <Trash2 />삭제
            </button>
          </div>
        </template>
      </div>
      <aside>
        <section v-if="skill.orderRules" data-testid="map-rules">
          <h3>발주 판단 기준</h3>
          <p v-for="r in ruleLabels(skill)" :key="r" class="sk-muted">
            {{ r }}
          </p>
        </section>
        <section v-for="group in areas" :key="group.kind">
          <h3>{{ group.title }}</h3>
          <div class="tags">
            <button
              v-for="item in group.items"
              :key="item"
              :title="skill.dept + '에서 ' + item + ' 검색'"
              @click="filter(item)"
            >
              {{ item }}
            </button>
          </div>
        </section>
        <section>
          <h3>함께 쓰는 스킬</h3>
          <p v-if="!related.length" class="sk-muted">
            같은 부서에서 도구, 개념 또는 입력 항목을 공유하는 스킬이 여기에
            연결됩니다.
          </p>
          <button
            v-for="r in related"
            :key="r.skill.id"
            class="neighbor"
            data-testid="map-related"
            @click="emit('related', r.skill)"
          >
            <span
              >{{ r.skill.name
              }}<small>{{ r.topics.slice(0, 3).join(" · ") }} 공통</small></span
            >
            <ChevronRight />
          </button>
        </section>
      </aside>
    </div>
    <dialog ref="modal" class="sk-modal" aria-labelledby="export-heading">
      <button
        class="sk-round sk-close"
        aria-label="닫기"
        @click="modal?.close()"
      >
        <X />
      </button>
      <h2 id="export-heading">스킬 내보내기</h2>
      <p>
        선택한 업무의 절차와 판단 기준을 먼저 확인하세요. 실제 초안과 예약,
        영상은 포함하지 않습니다.
      </p>
      <div class="sk-switch">
        <button
          :aria-pressed="downloadType === 'skill'"
          @click="downloadType = 'skill'"
        >
          FACTOR 스킬</button
        ><button
          data-testid="skill-md"
          :aria-pressed="downloadType === 'md'"
          @click="downloadType = 'md'"
        >
          SKILL.md</button
        ><button
          data-testid="skill-graph"
          :aria-pressed="downloadType === 'graph'"
          @click="downloadType = 'graph'"
        >
          관계 JSON
        </button>
      </div>
      <p class="sk-muted">
        {{
          downloadType === "skill"
            ? "같은 형식의 스킬을 다른 PC에서 검토한 뒤 가져올 수 있습니다."
            : downloadType === "md"
              ? "사람과 AI가 읽을 수 있는 업무 지침입니다."
              : "선택한 업무의 부서, 단계, 판단 기준을 개체와 관계로 저장합니다."
        }}
      </p>
      <template
        v-if="mine && downloadType === 'graph' && personalGroup.length > 1"
      >
        <label class="sk-check include-dept"
          ><input
            type="checkbox"
            v-model="department"
            data-testid="include-department"
          />{{ skill.dept }}에서 내가 저장한 스킬 {{ personalGroup.length }}개
          모두 포함</label
        >
        <p v-if="department" class="sk-muted">
          포함할 업무 · {{ selection.map((s) => s.name).join(" · ") }}
        </p>
      </template>
      <textarea
        data-testid="export-content"
        :value="data"
        aria-label="내보낼 내용 확인"
        readonly
        rows="9"
        spellcheck="false"
      />
      <div class="sk-modal-actions">
        <CopyText label="내용 복사" :text="data" />
        <button class="sk-primary" @click="download">
          <Download />{{ fileName }} 저장
        </button>
      </div>
    </dialog>
  </section>
</template>
<style scoped>
.map-head {
  margin: 26px 0 18px;
}
.map-head label {
  display: flex;
  gap: 12px;
  align-items: center;
  min-width: 0;
  flex-wrap: wrap;
  font-weight: 550;
}
.map-head select {
  max-width: min(300px, 100%);
  font-weight: 450;
}
.map-head .out {
  width: 14px;
  height: 14px;
  color: var(--sk-faint);
}
.map-head .sk-text {
  padding-inline: 6px;
}
/* Where a session opened from here stands, and what came back, in one
   column as wide as a card. */
.map-share {
  display: grid;
  gap: 6px;
  max-width: 720px;
  margin: -6px 0 18px;
  padding: 10px 14px;
  border-radius: 10px;
  background: #f6f7f9;
  font-size: 13px;
  line-height: 1.55;
  color: #43464d;
}
.map-share .sk-check {
  font-size: 13px;
  font-weight: 450;
  line-height: 1.55;
}
.map-share .sk-check input {
  margin-top: 2px;
}
.map-share .warn,
.map-proposals .fail {
  color: #93302a;
}
.map-share .stalled {
  color: #8d5100;
}
.map-proposals {
  display: grid;
  gap: 10px;
  margin: 0 0 22px;
}
.map-proposals .applied {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 720px;
  padding: 10px 14px;
  border-radius: 12px;
  background: #eef7f2;
  color: #176249;
  font-size: 13.5px;
  font-weight: 540;
  line-height: 1.55;
}
.map-proposals .applied svg {
  flex: none;
  width: 17px;
  height: 17px;
  margin-top: 1px;
}
.map-proposals .fail {
  max-width: 720px;
  padding: 10px 14px;
  border-radius: 12px;
  background: #fff3f0;
  font-size: 13px;
}
.path {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 6% minmax(0, 1.35fr) 6% minmax(0, 1fr);
  background:
    radial-gradient(#e6e6e8 0.8px, transparent 0.8px) 0 0 /14px 14px,
    #f9f9fa;
  border: 1px solid #ececef;
  border-radius: 16px;
  padding: 26px 3%;
}
.path > div:not(.edge) {
  padding: 16px;
  display: grid;
  grid-template-columns: 22px 1fr;
  gap: 7px 5px;
  align-content: center;
  align-items: center;
  border-radius: 12px;
  border: 1px solid #e1e2e4;
  background: white;
  box-shadow: 0 2px 4px #1111;
}
.path > div.main-node {
  background: #202126;
  color: white;
  border-color: #202126;
}
.path span {
  font-size: 13px;
  opacity: 0.8;
}
.path strong {
  grid-column: 1/-1;
  font-weight: 600;
  font-size: 16px;
  line-height: 1.45;
}
.edge {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  color: #979ba3;
}
.edge:before {
  content: "";
  height: 1px;
  background: currentColor;
  width: 100%;
}
.edge svg {
  margin-left: -12px;
  margin-right: -5px;
}
.map-grid {
  margin-top: 32px;
  display: grid;
  grid-template-columns: minmax(0, 1.8fr) minmax(0, 1fr);
  gap: 6%;
}
.map-grid aside {
  border-left: 1px solid var(--sk-line);
  padding-left: 9%;
}
.map-grid aside section + section {
  margin-top: 22px;
}
.map-grid .sk-muted {
  margin-top: 6px;
}
ol {
  list-style: none;
  margin: 22px 0 0;
  padding: 0;
}
li {
  display: flex;
  gap: 14px;
  position: relative;
  padding-bottom: 25px;
}
li:not(:last-child):before {
  content: "";
  position: absolute;
  left: 12px;
  top: 27px;
  bottom: 2px;
  border-left: 1px solid #dddfe3;
}
li > span {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: #f1f2f3;
  display: grid;
  place-items: center;
  flex: none;
  font-size: 13px;
  font-weight: 600;
}
li h3 {
  line-height: 26px;
}
li p {
  margin-top: 4px;
  color: #4a4c51;
  white-space: pre-wrap;
}
small {
  color: var(--sk-faint);
  font-size: 12px;
  margin-top: 4px;
  display: block;
}
.tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 9px;
}
.tags button {
  background: #f4f4f5;
  color: #474950;
  border-radius: 7px;
  padding: 5px 9px;
  font-size: 13px;
}
.tags button:hover,
.neighbor:hover {
  background: #e9e9ea;
}
.neighbor {
  width: 100%;
  text-align: left;
  border-radius: 9px;
  padding: 9px 6px;
  margin-top: 5px;
  justify-content: space-between;
  gap: 7px;
}
.include-dept {
  margin: 12px 0;
}
.map-pane textarea {
  margin-top: 10px;
  font:
    12px/1.6 Consolas,
    monospace;
}
@container studio (max-width:760px) {
  .map-grid {
    grid-template-columns: 1fr;
    gap: 20px;
  }
  .map-grid aside {
    border: 0;
    border-top: 1px solid var(--sk-line);
    padding: 20px 0 0;
  }
}
@container studio (max-width:580px) {
  .path {
    grid-template-columns: 1fr;
    padding: 14px;
  }
  .path > div:not(.edge) {
    padding: 10px 12px;
    grid-template-columns: 18px minmax(56px, auto) 1fr;
    gap: 8px;
  }
  .path strong {
    grid-column: auto;
    font-size: 14px;
  }
  .edge {
    height: 21px;
    justify-content: center;
  }
  .edge:before {
    display: none;
  }
  .edge svg {
    transform: rotate(90deg);
    margin: 0;
  }
}
</style>

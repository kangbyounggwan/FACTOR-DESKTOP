<script setup lang="ts">
// 설정 › AI 공급자 계정. Sign-in runs in each program's own window, which
// opens the provider's login page in the browser; FACTOR shows no account
// field and keeps no account details. Connecting Claude Code is always its
// own sign-in on claude.ai, and one that ends well is recorded as the user's
// own; Codex keeps its sign-in button. The page lists what is in use, then
// what can still be connected. Each row is two lines, its state and its
// account, with at most one button for what the state needs; the rest of a
// row's actions wait in its menu. Claude's model and effort are picked in the
// composer's menu alone.
import { computed, useId } from "vue";
import { ExternalLink, RefreshCw } from "@lucide/vue";
import { providerIcons } from "./provider-icons";
import {
  agentCopy,
  summaryOf,
  toneOf,
  toolName,
  useAgentLink,
  viewOf,
  type AgentTool,
  type AgentView,
} from "./agent-link";
import SettingsApiProviders from "./SettingsApiProviders.vue";
import RowMenu, { type RowAction } from "./RowMenu.vue";
import "./account-design.css";

const props = defineProps<{ generation: number }>();
// '대화 시작': back to the chat with Claude picked in the composer.
const emit = defineEmits<{ chat: [] }>();
const id = useId();
const link = useAgentLink(() => props.generation);
const state = link.state;
const busy = computed(() => !!state.pending || !!state.checking);
const acknowledged = computed(() => !!state.status?.acknowledged);
const tools: AgentTool[] = ["claude", "codex"];
// Claude Code is connected once it is signed in and acknowledged.
type Pill = AgentView | "connected" | "unconfirmed";
const rows = computed(() =>
  tools.map((tool) => {
    const info = state.status?.tools[tool];
    const view = viewOf(info);
    const pill: Pill =
      tool === "claude" && view === "ready"
        ? acknowledged.value
          ? "connected"
          : "unconfirmed"
        : view;
    // A sign-in window that closed before signing in says so until the
    // next try; a connected row keeps its account line.
    const unfinished =
      !!info?.signInFailed &&
      ["unconfirmed", "signed_out", "unknown"].includes(pill);
    return {
      tool,
      info,
      view,
      pill,
      summary: unfinished ? agentCopy.signInFailed : summaryOf(tool, info),
    };
  }),
);
type Row = (typeof rows.value)[number];
// In use: Claude Code once connected, Codex once its program is signed in.
// A program this build leaves off is not listed at all.
const inUse = (row: Row) =>
  row.pill === "connected" || (row.tool === "codex" && row.view === "ready");
const loaded = computed(() => !!state.status);
const offered = computed(() => rows.value.filter((row) => row.view !== "off"));
const parts = computed(() => [
  {
    key: "applied" as const,
    title: agentCopy.applied,
    rows: offered.value.filter(inUse),
  },
  ...(loaded.value
    ? [
        {
          key: "available" as const,
          title: agentCopy.available,
          rows: offered.value.filter((row) => !inUse(row)),
        },
      ]
    : []),
]);
// The programs this build offers, for the withdrawal's title.
const names = computed(
  () =>
    offered.value
      .filter((row) => row.view !== "checking")
      .map((row) => toolName[row.tool])
      .join(" · ") || toolName.claude,
);
// The one acknowledgement covers every program: its withdrawal sits in the
// menu of the first program in use.
const withdrawAt = computed(
  () => (acknowledged.value && offered.value.find(inUse)?.tool) || null,
);
function checking(tool: AgentTool) {
  return state.checking === "all" || state.checking === tool;
}
function pillOf(row: Row): Pill {
  return checking(row.tool) ? "checking" : row.pill;
}
function tone(pill: Pill) {
  return pill === "connected"
    ? "connected"
    : pill === "unconfirmed"
      ? "pending"
      : toneOf(pill);
}
const signingOut = (view: AgentView) =>
  ["signed_out", "unknown", "signing"].includes(view);
// Reinstalling cannot settle a company certificate: no install guide then.
const canGuide = (row: Row) =>
  row.view === "missing" ||
  (row.view === "untrusted" && row.info?.reason !== "certificate");
const canConnect = (row: Row) =>
  row.tool === "claude" && (signingOut(row.view) || row.pill === "unconfirmed");
const canSwitch = (row: Row) =>
  row.tool === "claude" && row.pill === "connected";
const canSignIn = (row: Row) => row.tool === "codex" && signingOut(row.view);
// A row's other actions: another account, then the withdrawal.
function actions(row: Row): RowAction[] {
  const list: RowAction[] = [];
  if (canSwitch(row))
    list.push({
      id: "switch",
      label: agentCopy.connect.again,
      title: agentCopy.connect.title,
      testid: "agent-switch-claude",
      disabled: busy.value,
    });
  if (withdrawAt.value === row.tool)
    list.push({
      id: "withdraw",
      label: agentCopy.connect.withdraw,
      title: agentCopy.connect.withdrawTitle(names.value),
      testid: "agent-ack-withdraw",
      danger: true,
      disabled: busy.value,
    });
  return list;
}
function picked(action: string) {
  if (action === "switch") void link.signIn("claude");
  else if (action === "withdraw") void link.acknowledge(false);
}
</script>
<template>
  <div class="agents" data-testid="agent-accounts">
    <p class="lead">{{ agentCopy.providerHint }}</p>
    <section
      v-for="part in parts"
      :key="part.key"
      class="part"
      :aria-labelledby="id + '-' + part.key"
      :data-testid="'agent-' + part.key"
    >
      <header class="part-head">
        <h3 :id="id + '-' + part.key">{{ part.title }}</h3>
        <button
          v-if="part.key === 'applied'"
          type="button"
          class="refresh"
          data-testid="agent-refresh"
          :title="agentCopy.refreshTitle"
          :disabled="busy"
          @click="link.load(true)"
        >
          <RefreshCw
            :size="14"
            aria-hidden="true"
            :class="{ turning: !!state.checking }"
          />{{ agentCopy.refresh }}
        </button>
      </header>
      <ul class="card">
        <li
          v-if="part.key === 'applied'"
          class="provider"
          data-testid="agent-row-factor"
        >
          <span class="mark" aria-hidden="true"
            ><img class="brand" :src="providerIcons.factor" alt=""
          /></span>
          <div class="about">
            <h4>{{ agentCopy.factor.name }}</h4>
            <p class="meta">
              <span class="account-status" data-state="connected">{{
                agentCopy.factor.pill
              }}</span>
              <span class="summary">{{ agentCopy.factor.summary }}</span>
            </p>
          </div>
        </li>
        <li
          v-if="part.key === 'applied' && !loaded"
          class="provider"
          data-testid="agent-loading"
        >
          <span class="mark" aria-hidden="true"
            ><img class="brand" :src="providerIcons.claude" alt=""
          /></span>
          <div class="about">
            <h4>{{ toolName.claude }}</h4>
            <p class="meta">
              <span class="account-status" data-state="pending">{{
                agentCopy.state.checking
              }}</span>
              <span class="summary">{{ agentCopy.checking }}</span>
            </p>
          </div>
        </li>
        <li
          v-for="row in part.rows"
          :key="row.tool"
          class="provider"
          :data-testid="'agent-row-' + row.tool"
          :data-state="row.pill"
        >
          <span class="mark" aria-hidden="true">
            <img class="brand" :src="providerIcons[row.tool]" alt="" />
          </span>
          <div class="about">
            <h4>{{ toolName[row.tool] }}</h4>
            <p class="meta">
              <span
                class="account-status"
                :data-state="tone(pillOf(row))"
                :data-testid="'agent-state-' + row.tool"
                >{{ agentCopy.state[pillOf(row)] }}</span
              >
              <span
                class="summary"
                :data-testid="'agent-summary-' + row.tool"
                >{{ row.summary }}</span
              >
            </p>
          </div>
          <div class="actions">
            <button
              v-if="canConnect(row)"
              type="button"
              class="account-primary"
              data-testid="agent-connect-claude"
              :title="agentCopy.connect.title"
              :disabled="busy || row.view === 'signing'"
              @click="link.signIn('claude')"
            >
              {{ agentCopy.connect.button }}
            </button>
            <button
              v-else-if="canSignIn(row)"
              type="button"
              class="account-primary"
              :data-testid="'agent-sign-in-' + row.tool"
              :disabled="busy || row.view === 'signing'"
              @click="link.signIn(row.tool)"
            >
              {{ agentCopy.signIn[row.tool] }}
            </button>
            <button
              v-else-if="canGuide(row)"
              type="button"
              class="account-primary"
              :data-testid="'agent-guide-' + row.tool"
              :disabled="busy"
              @click="link.guide(row.tool)"
            >
              {{ agentCopy.guide }}
              <ExternalLink :size="14" aria-hidden="true" />
            </button>
            <button
              v-else-if="row.tool === 'claude' && row.pill === 'connected'"
              type="button"
              class="account-tonal"
              data-testid="agent-chat-claude"
              :title="agentCopy.connect.startTitle"
              @click="emit('chat')"
            >
              {{ agentCopy.connect.start }}
            </button>
            <RowMenu
              v-if="actions(row).length"
              :actions="actions(row)"
              :label="agentCopy.more(toolName[row.tool])"
              :testid="'agent-menu-' + row.tool"
              @pick="picked($event)"
            />
          </div>
        </li>
        <SettingsApiProviders
          :part="part.key === 'applied' ? 'rows' : 'add'"
          :generation="generation"
        />
      </ul>
    </section>
    <p
      v-if="state.error"
      class="account-error"
      role="alert"
      data-testid="agent-accounts-error"
    >
      {{ state.error }}
    </p>
  </div>
</template>
<style scoped>
.agents {
  --account-line: var(--line, #e8e9ec);
  --account-muted: var(--muted, #666a72);
  --account-blue: var(--blue, #2156bd);
  --account-subtle: var(--subtle, #f5f5f6);
  display: grid;
  gap: 26px;
  color: #25262a;
}
.lead {
  margin: 0;
  color: var(--account-muted);
  font-size: 13.5px;
  line-height: 1.6;
}
.part {
  display: grid;
  gap: 10px;
  min-width: 0;
}
/* A list's name above it, and what reads the whole list again. */
.part-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 30px;
  padding: 0 2px;
}
h3 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
  letter-spacing: -0.2px;
}
.refresh {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 8px;
  border: 0;
  border-radius: 8px;
  background: none;
  color: #3b3d43;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.refresh:hover:not(:disabled) {
  background: #f0f0f2;
  color: #1b1c20;
}
.refresh:disabled {
  color: #9a9ca3;
  cursor: default;
}
.refresh:focus-visible {
  outline: 3px solid #5790e7;
  outline-offset: 1px;
}
.turning {
  animation: turn 0.9s linear infinite;
}
@keyframes turn {
  to {
    transform: rotate(360deg);
  }
}
.card {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--account-line);
  border-radius: 12px;
  background: #fff;
  container: providers / inline-size;
}
/* Rows part one another; the first stands at the card's edge. */
.card :deep(> li:first-child) {
  border-top: 0;
}
/* One row: the mark, the name over its state and account, the actions. */
.provider {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  grid-template-areas: "mark about actions";
  align-items: center;
  gap: 10px 14px;
  min-height: 68px;
  padding: 12px 16px 12px 20px;
  border-top: 1px solid var(--account-line);
}
.mark {
  grid-area: mark;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 1px solid #ececef;
  border-radius: 9px;
  background: #fff;
  color: #43464d;
}
/* A vendor's mark: the bundled file as it is, only sized. */
.mark .brand {
  width: 20px;
  height: 20px;
  object-fit: contain;
}
.about {
  grid-area: about;
  min-width: 0;
}
h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.45;
}
/* The state, then what it is about: the account, or what to do. */
.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 1px 10px;
  margin: 3px 0 0;
  color: var(--account-muted);
  font-size: 13px;
  line-height: 1.55;
}
.meta .account-status {
  align-self: center;
}
.summary {
  min-width: 0;
  overflow-wrap: anywhere;
}
.actions {
  grid-area: actions;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.actions .account-primary {
  gap: 6px;
  min-height: 32px;
  padding: 5px 12px;
  border-radius: 8px;
}
@container providers (max-width: 440px) {
  .provider {
    grid-template-columns: 36px minmax(0, 1fr);
    grid-template-areas:
      "mark about"
      ". actions";
    padding-inline: 16px;
  }
  .actions {
    justify-content: flex-start;
  }
}
@media (prefers-reduced-motion: reduce) {
  .turning {
    animation: none;
  }
}
</style>

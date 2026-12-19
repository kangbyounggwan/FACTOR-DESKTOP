<script setup lang="ts">
// Shown in place of the question box when Codex, or the Claude Code window,
// is picked. Nothing typed in FACTOR is sent: the program opens in its own
// window and the user works there.
import { computed, ref, watch } from "vue";
import { ExternalLink, RefreshCw } from "@lucide/vue";
import { providerIcons } from "./provider-icons";
import {
  ackLine,
  agentCopy,
  summaryOf,
  toneOf,
  toolName,
  useAgentLink,
  viewOf,
  type AgentTool,
} from "./agent-link";
import "./account-design.css";

const props = defineProps<{ tool: AgentTool; generation: number }>();
const emit = defineEmits<{ settings: [] }>();
const link = useAgentLink(() => props.generation);
const state = link.state;
const info = computed(() => state.status?.tools[props.tool]);
const view = computed(() => viewOf(info.value));
const acknowledged = computed(() => !!state.status?.acknowledged);
// Once asked, the box stays in view, ticked, while this panel is open.
const asked = ref(false);
watch(
  () => state.status && !state.status.acknowledged,
  (missing) => missing && (asked.value = true),
);
const busy = computed(() => !!state.pending || !!state.checking);
const line = computed(() =>
  view.value === "ready"
    ? state.opened === props.tool
      ? agentCopy.opened[props.tool]
      : agentCopy.ready
    : summaryOf(props.tool, info.value),
);
const meta = computed(() =>
  view.value === "ready" ? summaryOf(props.tool, info.value) : "",
);
// Opening is offered once the program is found, signed and not signed out.
const canOpen = computed(() => ["ready", "unknown"].includes(view.value));
const canSignIn = computed(() =>
  ["signed_out", "unknown", "signing"].includes(view.value),
);
// Reinstalling cannot settle a company certificate: no install guide then.
const canGuide = computed(
  () =>
    view.value === "missing" ||
    (view.value === "untrusted" && info.value?.reason !== "certificate"),
);
// The box shows what FACTOR stored, also when the change was refused.
async function ack(event: Event) {
  const box = event.target as HTMLInputElement;
  await link.acknowledge(box.checked);
  box.checked = acknowledged.value;
}
</script>
<template>
  <section
    class="agent-panel"
    data-testid="agent-panel"
    :data-tool="tool"
    :data-state="view"
    :aria-label="toolName[tool]"
  >
    <div class="head">
      <img class="mark brand" :src="providerIcons[tool]" alt="" />
      <strong>{{ toolName[tool] }}</strong>
      <span
        class="account-status"
        :data-state="toneOf(view)"
        data-testid="agent-panel-state"
        >{{ agentCopy.state[view] }}</span
      >
      <span v-if="meta" class="meta">{{ meta }}</span>
    </div>
    <p class="line" role="status" data-testid="agent-panel-line">{{ line }}</p>
    <label v-if="canOpen && asked" class="ack" data-testid="agent-panel-ack">
      <input
        type="checkbox"
        :checked="acknowledged"
        :disabled="busy"
        @change="ack"
      />
      <span>{{ ackLine(state.status) }}</span>
    </label>
    <div class="actions">
      <button
        v-if="canOpen"
        type="button"
        class="account-primary"
        data-testid="agent-open"
        :title="agentCopy.openTitle[tool]"
        :disabled="busy || !acknowledged"
        @click="link.open(tool)"
      >
        {{ agentCopy.open[tool] }}
        <ExternalLink :size="14" aria-hidden="true" />
      </button>
      <button
        v-if="canSignIn"
        type="button"
        :class="view === 'unknown' ? 'account-secondary' : 'account-primary'"
        data-testid="agent-sign-in"
        :disabled="busy || view === 'signing'"
        @click="link.signIn(tool)"
      >
        {{ agentCopy.signIn[tool] }}
      </button>
      <button
        v-if="canGuide"
        type="button"
        class="account-primary"
        data-testid="agent-guide"
        :disabled="busy"
        @click="link.guide(tool)"
      >
        {{ agentCopy.guide }}
        <ExternalLink :size="14" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="account-secondary"
        data-testid="agent-recheck"
        :disabled="busy"
        @click="link.load(true, tool)"
      >
        <RefreshCw :size="14" aria-hidden="true" />{{ agentCopy.recheck }}
      </button>
      <button
        v-if="canSignIn"
        type="button"
        class="link"
        data-testid="agent-settings"
        @click="emit('settings')"
      >
        {{ agentCopy.toSettings }}
      </button>
    </div>
    <p v-if="state.error" class="error" role="alert" data-testid="agent-error">
      {{ state.error }}
    </p>
  </section>
</template>
<style scoped>
.agent-panel {
  --account-line: var(--line, #e8e9ec);
  --account-muted: var(--muted, #666a72);
  --account-blue: var(--blue, #2156bd);
  --account-subtle: var(--subtle, #f5f5f6);
  display: grid;
  gap: 8px;
  min-height: 46px;
  padding: 1px 4px 2px;
  color: #25262a;
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
}
.mark {
  flex: none;
  color: #43464d;
}
/* A vendor's mark: the bundled file as it is, only sized. */
.brand {
  width: 18px;
  height: 18px;
  object-fit: contain;
}
.head strong {
  font-size: 15px;
  font-weight: 650;
}
.head .account-status {
  min-height: 22px;
  padding-block: 1px;
}
.meta {
  color: #62656e;
  font-size: 13px;
}
.line {
  margin: 0;
  color: #43464d;
  font-size: 13.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.ack {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: #2c2e33;
  font-size: 13px;
  line-height: 1.55;
  cursor: pointer;
}
.ack input {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 2px 0 0;
  accent-color: var(--account-blue, #2156bd);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}
.actions :is(.account-primary, .account-secondary) {
  min-height: 34px;
  padding: 5px 12px;
}
.link {
  min-height: 34px;
  padding: 5px 4px;
  border: 0;
  background: none;
  color: var(--account-blue, #2156bd);
  font-size: 13px;
  font-weight: 560;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.link:hover {
  background: none;
  color: #1648a5;
}
.error {
  margin: 0;
  color: #93302a;
  font-size: 13px;
  line-height: 1.55;
}
</style>

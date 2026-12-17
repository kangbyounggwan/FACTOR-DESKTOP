<script setup lang="ts">
// The local watch and the optional, user-initiated opinion have independent
// consent. The model is scoped to this FACTOR login, separate from chat.
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { claudeModels } from "./claude-models";
import { AppWindow, Eye, Globe, RefreshCw, ScanText } from "@lucide/vue";
import RowMenu, { type RowAction } from "./RowMenu.vue";
import AdviceReview from "./AdviceReview.vue";
import { providerIcons } from "./provider-icons";
import {
  advice,
  adviceCopy,
  applyAdvice,
  beginAdvice,
  changeAdvice,
  reviewSelection,
  providerOf,
  domainsOf,
  scanApps,
  type AdviceProgram,
  type AdviceResult,
} from "./advice";
import "./account-design.css";

const props = defineProps<{
  generation: number;
  agents?: boolean;
}>();
const emit = defineEmits<{ agents: [] }>();
const id = useId();
const root = ref<HTMLElement>();
const config = computed(() => advice.config);

type Mode = "on" | "off" | "failed";
const mode = computed<Mode>(() =>
  !config.value.on ? "off" : advice.watching || advice.busy ? "on" : "failed",
);
const summary = computed(() =>
  mode.value === "on"
    ? adviceCopy.onAbout(config.value.apps.length, config.value.always)
    : config.value.apps.length
      ? adviceCopy.offAbout
      : adviceCopy.needApps,
);
const tone = (m: Mode) =>
  m === "on" ? "connected" : m === "failed" ? "error" : "idle";
const free = computed(() =>
  advice.apps.filter(
    (app) =>
      !config.value.apps.some(
        (mine) => mine.file.toLowerCase() === app.file.toLowerCase(),
      ),
  ),
);
const full = computed(() => config.value.apps.length >= 20);

function find(testid: string) {
  return root.value?.querySelector<HTMLElement>(
    '[data-testid="' + testid + '"]',
  );
}
// Turning on asks once, in the row, its safe answer first.
const asking = ref(false);
async function ask() {
  if (!config.value.apps.length || advice.busy) return;
  asking.value = true;
  await nextTick();
  find("advice-consent-cancel")?.focus();
}
async function answer(yes: boolean) {
  asking.value = false;
  if (yes) await changeAdvice(props.generation, { on: true });
  await nextTick();
  find(yes ? "advice-off" : "advice-on")?.focus();
}
async function turnOff() {
  await changeAdvice(props.generation, { on: false });
  await nextTick();
  find("advice-on")?.focus();
}
function add(app: AdviceProgram) {
  if (full.value || advice.busy) return;
  void changeAdvice(props.generation, { apps: [...config.value.apps, app] });
}
const removing: RowAction[] = [
  {
    id: "remove",
    label: adviceCopy.remove,
    testid: "advice-remove",
    danger: true,
  },
];
function remove(app: AdviceProgram) {
  void changeAdvice(props.generation, {
    apps: config.value.apps.filter((mine) => mine.file !== app.file),
  });
}

const editing = ref(false);
const typed = ref("");
const bad = ref(false);
async function editDomains() {
  typed.value = config.value.domains.join(", ");
  bad.value = false;
  editing.value = true;
  await nextTick();
  find("advice-domains-input")?.focus();
}
async function closeDomains() {
  editing.value = false;
  await nextTick();
  find("advice-domains-edit")?.focus();
}
async function saveDomains() {
  const list = domainsOf(typed.value);
  bad.value = !list;
  if (!list) return find("advice-domains-input")?.focus();
  await changeAdvice(props.generation, { domains: list });
  await closeDomains();
}

const model = computed(() => config.value.model);
const provider = computed(() => providerOf(model.value));
const usingFactor = computed(() => model.value === "factor");
const linked = computed(() => !!props.agents && advice.claude === true);
const available = computed(() => usingFactor.value || linked.value);
const choices = computed(() =>
  claudeModels.filter((m) => linked.value || m.id === model.value),
);
const opinion = computed(() =>
  !available.value ? "unconnected" : config.value.opinion ? "on" : "off",
);
const allowing = ref(false);
function pick(event: Event) {
  const selected = (event.target as HTMLSelectElement).value;
  const value =
    selected === "factor"
      ? "factor"
      : choices.value.find((m) => m.id === selected && linked.value)?.id;
  if (!value || advice.busy || value === model.value) return;
  allowing.value = false;
  void changeAdvice(props.generation, { model: value, opinion: false });
}
async function askOpinion() {
  if (!available.value || advice.busy) return;
  allowing.value = true;
  await nextTick();
  find("advice-opinion-cancel")?.focus();
}
async function setOpinion(on: boolean | null) {
  if (on && (!allowing.value || !available.value)) return;
  allowing.value = false;
  if (on !== null) await changeAdvice(props.generation, { opinion: on });
  await nextTick();
  find("advice-opinion-toggle")?.focus();
}

const trial = ref("");
const result = ref<AdviceResult | null>(null);
const checking = ref<"model" | "local" | null>(null);
const composing = ref(false);
let serial = 0;
function invalidate() {
  ++serial;
  checking.value = null;
  result.value = null;
}
watch(
  [trial, model, () => config.value.domains, () => config.value.opinion],
  invalidate,
  { flush: "sync" },
);
watch([model, available], () => {
  allowing.value = false;
});
watch(
  () => props.generation,
  async (generation) => {
    invalidate();
    asking.value =
      allowing.value =
      editing.value =
      composing.value =
      bad.value =
        false;
    trial.value = typed.value = "";
    await beginAdvice(generation);
    if (generation === props.generation) void scanApps(generation);
  },
  { immediate: true },
);
onBeforeUnmount(invalidate);
async function check(withModel = false) {
  if (
    !trial.value.trim() ||
    checking.value ||
    composing.value ||
    (withModel && (opinion.value !== "on" || advice.busy))
  )
    return;
  const mine = ++serial;
  checking.value = withModel ? "model" : "local";
  result.value = null;
  const received = await reviewSelection(
    props.generation,
    trial.value,
    withModel ? model.value : undefined,
    () => mine === serial,
  );
  if (mine !== serial) return;
  result.value = received;
  checking.value = null;
}
</script>
<template>
  <div ref="root" class="advice" data-testid="advice-settings">
    <slot name="live" />
    <p class="lead" data-testid="advice-lead">
      {{ adviceCopy.lead(opinion === "on") }}
    </p>

    <section class="part" :aria-labelledby="id + '-mode'">
      <header class="part-head">
        <h3 :id="id + '-mode'">{{ adviceCopy.mode }}</h3>
      </header>
      <ul class="card">
        <li class="row" data-testid="advice-mode" :data-state="mode">
          <span class="mark" aria-hidden="true"><ScanText :size="18" /></span>
          <div class="about">
            <h4>PC에서 글 검토</h4>
            <p class="meta">
              <span
                class="account-status"
                :data-state="tone(mode)"
                data-testid="advice-state"
                >{{ adviceCopy.state[mode] }}</span
              >
              <span class="summary">{{ summary }}</span>
            </p>
          </div>
          <div v-if="!asking" class="actions">
            <button
              v-if="mode === 'off'"
              type="button"
              class="account-primary"
              data-testid="advice-on"
              :title="config.apps.length ? undefined : adviceCopy.needApps"
              :disabled="!config.apps.length || advice.busy"
              @click="ask"
            >
              {{ adviceCopy.turnOn }}
            </button>
            <button
              v-else-if="mode === 'failed'"
              type="button"
              class="account-primary"
              data-testid="advice-retry"
              @click="applyAdvice(generation)"
            >
              {{ adviceCopy.retry }}
            </button>
            <button
              v-else
              type="button"
              class="account-tonal"
              data-testid="advice-off"
              :disabled="advice.busy"
              @click="turnOff"
            >
              {{ adviceCopy.turnOff }}
            </button>
          </div>
          <div
            v-if="asking"
            class="below confirm"
            role="group"
            :aria-label="adviceCopy.consent(opinion === 'on')"
            data-testid="advice-consent"
            @keydown.esc.stop.prevent="answer(false)"
          >
            <p>{{ adviceCopy.consent(opinion === "on") }}</p>
            <button
              type="button"
              class="account-tonal"
              data-testid="advice-consent-cancel"
              @click="answer(false)"
            >
              {{ adviceCopy.cancel }}
            </button>
            <button
              type="button"
              class="account-primary"
              data-testid="advice-consent-ok"
              @click="answer(true)"
            >
              {{ adviceCopy.turnOn }}
            </button>
          </div>
          <p
            v-if="advice.error"
            class="below row-error"
            role="alert"
            data-testid="advice-error"
          >
            {{ advice.error }}
          </p>
        </li>
      </ul>
    </section>
    <section class="part" :aria-labelledby="id + '-model'">
      <header class="part-head">
        <h3 :id="id + '-model'">선택한 글의 모델 검토</h3>
      </header>
      <ul class="card">
        <li class="row" data-testid="advice-reviewer">
          <span class="mark" aria-hidden="true"
            ><img
              class="brand"
              :src="usingFactor ? providerIcons.factor : providerIcons.claude"
              alt=""
          /></span>
          <div class="about">
            <h4>
              <label :for="id + '-reviewer'">검토 모델</label>
            </h4>
            <select
              :id="id + '-reviewer'"
              class="reviewer"
              :value="model"
              data-testid="advice-model"
              :disabled="advice.busy"
              @change="pick"
            >
              <option value="factor">FACTOR · 공통 Claude</option>
              <option
                v-for="m in choices"
                :key="m.id"
                :value="m.id"
                :disabled="!linked"
              >
                Claude Code · {{ m.label }}{{ linked ? "" : " (연결 필요)" }}
              </option>
            </select>
          </div>
          <div v-if="agents && advice.claude === false" class="actions">
            <button
              type="button"
              class="refresh"
              data-testid="advice-opinion-connect"
              @click="emit('agents')"
            >
              {{ adviceCopy.opinionConnect }}
            </button>
          </div>
        </li>
        <li class="row" data-testid="advice-opinion-row" :data-state="opinion">
          <span class="mark" aria-hidden="true"><ScanText :size="18" /></span>
          <div class="about">
            <h4>{{ adviceCopy.opinion }}</h4>
            <p class="meta">
              <span
                class="account-status"
                :data-state="opinion === 'on' ? 'connected' : 'idle'"
                data-testid="advice-opinion-state"
                >{{
                  opinion === "unconnected"
                    ? adviceCopy.opinionNeeds
                    : adviceCopy.state[opinion]
                }}</span
              >
              <span class="summary">{{
                opinion === "unconnected"
                  ? adviceCopy.opinionNeedsAbout
                  : adviceCopy.opinionAbout
              }}</span>
            </p>
          </div>
          <div v-if="!allowing" class="actions">
            <button
              v-if="available || config.opinion"
              type="button"
              class="account-tonal"
              data-testid="advice-opinion-toggle"
              :aria-pressed="config.opinion"
              :disabled="advice.busy"
              @click="config.opinion ? setOpinion(false) : askOpinion()"
            >
              {{ config.opinion ? adviceCopy.turnOff : adviceCopy.turnOn }}
            </button>
          </div>
          <div
            v-if="allowing"
            class="below confirm"
            role="group"
            :aria-label="adviceCopy.opinionConsent(model)"
            data-testid="advice-opinion-consent"
            @keydown.esc.stop.prevent="setOpinion(null)"
          >
            <p>{{ adviceCopy.opinionConsent(model) }}</p>
            <button
              type="button"
              class="account-tonal"
              data-testid="advice-opinion-cancel"
              @click="setOpinion(null)"
            >
              {{ adviceCopy.cancel }}
            </button>
            <button
              type="button"
              class="account-primary"
              data-testid="advice-opinion-ok"
              @click="setOpinion(true)"
            >
              {{ adviceCopy.turnOn }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <section
      class="part"
      :aria-labelledby="id + '-applied'"
      data-testid="advice-applied"
    >
      <header class="part-head">
        <h3 :id="id + '-applied'">{{ adviceCopy.applied }}</h3>
      </header>
      <ul class="card">
        <li
          v-for="app in config.apps"
          :key="app.file"
          class="row"
          data-testid="advice-app"
          :data-file="app.file"
        >
          <span class="mark" aria-hidden="true"><AppWindow :size="18" /></span>
          <div class="about">
            <h4>{{ app.name }}</h4>
            <p class="meta">
              <span
                class="account-status"
                :data-state="mode === 'on' ? 'connected' : 'idle'"
                >{{
                  mode === "on" ? adviceCopy.watching : adviceCopy.paused
                }}</span
              >
              <span class="summary">{{ app.file }}</span>
            </p>
          </div>
          <div class="actions">
            <RowMenu
              :actions="removing"
              :label="adviceCopy.more(app.name)"
              testid="advice-app-menu"
              :disabled="advice.busy"
              @pick="remove(app)"
            />
          </div>
        </li>
        <li
          v-if="!config.apps.length"
          class="empty"
          data-testid="advice-applied-empty"
        >
          {{ adviceCopy.appliedEmpty }}
        </li>
      </ul>
    </section>

    <section
      class="part"
      :aria-labelledby="id + '-available'"
      data-testid="advice-available"
    >
      <header class="part-head">
        <h3 :id="id + '-available'">{{ adviceCopy.available }}</h3>
        <button
          type="button"
          class="refresh"
          data-testid="advice-rescan"
          :title="adviceCopy.rescanTitle"
          :disabled="advice.scanning"
          @click="scanApps(generation)"
        >
          <RefreshCw
            :size="14"
            aria-hidden="true"
            :class="{ turning: advice.scanning }"
          />{{ adviceCopy.rescan }}
        </button>
      </header>
      <ul class="card">
        <li
          v-for="app in free"
          :key="app.file"
          class="row"
          data-testid="advice-candidate"
          :data-file="app.file"
        >
          <span class="mark" aria-hidden="true"><AppWindow :size="18" /></span>
          <div class="about">
            <h4>{{ app.name }}</h4>
            <p class="meta">
              <span class="summary">{{ app.file }}</span>
            </p>
          </div>
          <div class="actions">
            <button
              type="button"
              class="account-primary"
              data-testid="advice-add"
              :title="full ? adviceCopy.full : undefined"
              :disabled="full || advice.busy"
              @click="add(app)"
            >
              {{ adviceCopy.add }}
            </button>
          </div>
        </li>
        <li v-if="advice.scanning && !advice.scanned" class="empty">
          {{ adviceCopy.scanning }}
        </li>
        <li
          v-else-if="!free.length"
          class="empty"
          data-testid="advice-available-empty"
        >
          {{ adviceCopy.availableEmpty }}
        </li>
      </ul>
    </section>

    <section
      class="part"
      :aria-labelledby="id + '-rules'"
      data-testid="advice-rules"
    >
      <header class="part-head">
        <h3 :id="id + '-rules'">{{ adviceCopy.rules }}</h3>
      </header>
      <ul class="card">
        <li class="row" data-testid="advice-domains">
          <span class="mark" aria-hidden="true"><Globe :size="18" /></span>
          <div class="about">
            <h4>{{ adviceCopy.domains }}</h4>
            <p class="meta">
              <span class="summary" data-testid="advice-domains-summary">{{
                config.domains.length
                  ? config.domains.join(" · ")
                  : adviceCopy.domainsNone
              }}</span>
            </p>
          </div>
          <div v-if="!editing" class="actions">
            <button
              type="button"
              class="account-tonal"
              data-testid="advice-domains-edit"
              :disabled="advice.busy"
              @click="editDomains"
            >
              {{ adviceCopy.domainsEdit }}
            </button>
          </div>
          <form
            v-if="editing"
            class="below sheet"
            novalidate
            :aria-label="adviceCopy.domains"
            @submit.prevent="saveDomains"
            @keydown.esc.stop.prevent="closeDomains"
          >
            <label :for="id + '-domains'">{{ adviceCopy.domains }}</label>
            <div class="line">
              <input
                :id="id + '-domains'"
                v-model="typed"
                spellcheck="false"
                autocomplete="off"
                maxlength="600"
                data-testid="advice-domains-input"
                :aria-invalid="bad"
                :aria-describedby="id + '-domains-help'"
                @input="bad = false"
              />
              <button
                type="button"
                class="account-tonal"
                data-testid="advice-domains-cancel"
                @click="closeDomains"
              >
                {{ adviceCopy.cancel }}
              </button>
              <button
                type="submit"
                class="account-primary"
                data-testid="advice-domains-save"
                :disabled="advice.busy"
              >
                {{ adviceCopy.domainsSave }}
              </button>
            </div>
            <p :id="id + '-domains-help'" class="help" :class="{ error: bad }">
              {{ bad ? adviceCopy.domainsBad : adviceCopy.domainsHint }}
            </p>
          </form>
        </li>
        <li class="row" data-testid="advice-always">
          <span class="mark" aria-hidden="true"><Eye :size="18" /></span>
          <div class="about">
            <h4>{{ adviceCopy.always }}</h4>
            <p class="meta">
              <span
                class="account-status"
                :data-state="config.always ? 'connected' : 'idle'"
                >{{
                  config.always ? adviceCopy.state.on : adviceCopy.state.off
                }}</span
              >
              <span class="summary">{{ adviceCopy.alwaysAbout }}</span>
            </p>
          </div>
          <div class="actions">
            <button
              type="button"
              class="account-tonal"
              data-testid="advice-always-toggle"
              :aria-pressed="config.always"
              :disabled="advice.busy"
              @click="changeAdvice(generation, { always: !config.always })"
            >
              {{ config.always ? adviceCopy.turnOff : adviceCopy.turnOn }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <section
      class="part"
      :aria-labelledby="id + '-trial'"
      data-testid="advice-trial"
    >
      <header class="part-head">
        <h3 :id="id + '-trial'">{{ adviceCopy.trial }}</h3>
      </header>
      <div class="card trial">
        <label :for="id + '-text'">{{ adviceCopy.trialHint }}</label>
        <textarea
          :id="id + '-text'"
          v-model="trial"
          @input="invalidate"
          @compositionstart="
            composing = true;
            invalidate();
          "
          @compositionend="composing = false"
          rows="4"
          maxlength="8000"
          spellcheck="false"
          :placeholder="adviceCopy.trialPlaceholder"
          data-testid="advice-trial-input"
        ></textarea>
        <p v-if="opinion === 'on'" class="help">
          모델 검토는 {{ provider }}에 이 글만 전송합니다. 2,000자 이내로
          입력하고 개인정보를 빼 주세요.
        </p>
        <div class="trial-actions">
          <button
            type="button"
            :class="opinion === 'on' ? 'account-tonal' : 'account-primary'"
            data-testid="advice-check"
            :disabled="!trial.trim() || !!checking || composing"
            @click="check()"
          >
            {{ checking === "local" ? adviceCopy.checking : adviceCopy.check }}
          </button>
          <button
            v-if="opinion === 'on'"
            type="button"
            class="account-primary"
            data-testid="advice-check-model"
            :disabled="!trial.trim() || !!checking || composing || advice.busy"
            @click="check(true)"
          >
            {{
              checking === "model"
                ? provider + " 검토 중"
                : provider + "에 검토 요청"
            }}
          </button>
        </div>
        <div v-if="checking || result" role="status" :aria-busy="!!checking">
          <p v-if="checking" class="help">
            {{ checking === "model" ? provider : "이 PC" }}에서 검토 중입니다.
          </p>
          <AdviceReview v-else-if="result" v-bind="result" />
        </div>
      </div>
    </section>
  </div>
</template>
<style scoped>
.advice {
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
  container: advice-rows / inline-size;
}
.card > li + li {
  border-top: 1px solid var(--account-line);
}
.row {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px 14px;
  min-height: 68px;
  padding: 12px 16px 12px 20px;
}
.mark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 1px solid #ececef;
  border-radius: 9px;
  background: #fff;
  color: #43464d;
}
.mark .brand {
  width: 18px;
  height: 18px;
}
.about {
  min-width: 0;
}
h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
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
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.actions .account-primary,
.below .account-primary,
.trial .account-primary {
  gap: 6px;
  min-height: 32px;
  padding: 5px 12px;
  border-radius: 8px;
}
.below {
  grid-column: 2 / -1;
  margin: 0;
}
.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 9px 10px 9px 12px;
  border-radius: 9px;
  background: #f2f6fd;
}
.confirm p {
  flex: 1 1 240px;
  margin: 0;
  color: #24344a;
  font-size: 13px;
  line-height: 1.55;
}
.sheet {
  display: grid;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid #ececef;
  border-radius: 10px;
  background: #fafafb;
}
.sheet label,
.trial label {
  color: #43464d;
  font-size: 12.5px;
  font-weight: 600;
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.line input {
  flex: 1 1 220px;
  min-width: 0;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid #d5d7dc;
  border-radius: 8px;
  background: #fff;
  color: #1b1c20;
  font: inherit;
  font-size: 13.5px;
}
.line input[aria-invalid="true"] {
  border-color: #c2473d;
}
.line input:focus-visible,
.trial textarea:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: -1px;
}
.help {
  margin: 0;
  color: var(--account-muted);
  font-size: 12.5px;
  line-height: 1.55;
}
.help.error,
.row-error {
  color: #a3332d;
  font-size: 13px;
  line-height: 1.6;
}
.empty {
  padding: 16px 20px;
  color: var(--account-muted);
  font-size: 13px;
  line-height: 1.55;
}
.trial {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 16px 20px;
}
.trial textarea {
  width: 100%;
  min-height: 96px;
  padding: 9px 12px;
  border: 1px solid #d5d7dc;
  border-radius: 9px;
  background: #fff;
  color: #1b1c20;
  font: inherit;
  font-size: 13.5px;
  line-height: 1.6;
  resize: vertical;
}
.about h4 label {
  font: inherit;
  color: inherit;
}
.reviewer {
  display: block;
  width: min(100%, 260px);
  min-width: 0;
  margin: 8px 0;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid #d5d7dc;
  background: #fff;
  color: #25262a;
  font: inherit;
  font-size: 13.5px;
}
.reviewer:focus-visible {
  outline: 2px solid var(--account-blue);
  outline-offset: 1px;
}
.row[data-testid="advice-opinion-row"] .actions {
  flex-wrap: wrap;
  max-width: 154px;
}
.trial-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
}
@container advice-rows (max-width: 440px) {
  .row {
    grid-template-columns: 36px minmax(0, 1fr);
    padding-inline: 16px;
  }
  .row[data-testid="advice-opinion-row"] .actions {
    max-width: none;
    justify-content: flex-start;
  }
  .actions {
    grid-column: 2;
    justify-content: flex-start;
  }
}
@media (prefers-reduced-motion: reduce) {
  .turning {
    animation: none;
  }
}
</style>

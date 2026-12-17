<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
import {
  AppWindow,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ExternalLink,
  Play,
  Square,
  SquareTerminal,
  Terminal,
  Trash2,
  Zap,
} from "@lucide/vue";
import {
  ackLine,
  agentCopy,
  runItem,
  useAgentShare,
  type AgentTool,
  type Proposal,
  type ShareButton,
} from "../agent-link";
import ProposalCard from "./ProposalCard.vue";
import RunResult from "./RunResult.vue";
import { applyProposal, controlText, revisionOf, staleText } from "./proposal";
import { readPrevious, textLines } from "./runInsight";
import type { Automation, Skill } from "./model";
import {
  addressText,
  answerText,
  asks,
  changingText,
  choiceText,
  details,
  endedOf,
  endedText,
  interruptedNote,
  interruptedText,
  lineText,
  live,
  liveState,
  progress,
  questionText,
  reasonText,
  sessionState,
  sessionStates,
  stamp,
  stepName,
  stepsText,
  timeOf,
  timeline,
  whereText,
  withLive,
  type Asked,
  type Choice,
  type Ended,
  type Entry,
  type Session,
  type Sessions,
  type SessionState,
} from "./automation";
import type { Studio } from "./store";
import "./studio.css";

// One automation run as a conversation of its own: what it was, each step,
// each question where it was asked, each page it read and how it ended.
// There is nothing to send from here. Once it has ended, what it found
// comes first, compared with the last earlier run of the same automation,
// and its steps fold under it. The user may then open Claude Code or Codex
// with its record to add steps; what they propose comes back as cards
// under the result.
const props = defineProps<{
  id: string;
  studio: Studio;
  sessions: Sessions;
  // The FACTOR browser is docked beside this view.
  pane: boolean;
  // The programs this build may open.
  agents?: AgentTool[];
  // A recording is going on: a copy may not open in review now.
  recording?: boolean;
}>();
const emit = defineEmits<{
  browser: [];
  again: [automation: Automation];
  removed: [];
  // To AI 공급자 계정, and to the review a copy opened in.
  settings: [];
  review: [];
  // 할 일 추가 of the result: the app adds it and says what became of it.
  task: [title: string, told: (issue: string) => void];
}>();
const runs = props.studio.runs,
  auto = runs.state;
const scroll = ref<HTMLElement>(),
  confirm = ref<HTMLDialogElement>(),
  follows = ref<HTMLElement>();
// The record on show, kept while the journal opens an earlier one to
// compare with.
const kept = shallowRef<Session>();
watch(
  () => props.sessions.state.open,
  (open) => {
    if (open?.id === props.id) kept.value = open;
  },
  { immediate: true },
);
const record = computed(() =>
  props.sessions.state.open?.id === props.id
    ? props.sessions.state.open
    : kept.value,
);
const listed = computed(() =>
  props.sessions.state.list.find((s) => s.id === props.id),
);
const head = computed(() => record.value ?? listed.value);
// The live reply while this is the run going on.
const now = computed(() =>
  live(auto.live) && auto.live.session === props.id ? auto.live : undefined,
);
// The run this window started, with its target and step names.
const run = computed(() =>
  now.value && auto.run?.id === now.value.run?.id ? auto.run : undefined,
);
// Ended in this window: its result, should the journal not have it yet.
const outcome = computed(() =>
  auto.results.find((r) => r.session === props.id),
);
const automationId = computed(
  () => head.value?.automationId ?? now.value?.run?.id ?? outcome.value?.run.id,
);
const automation = computed(() =>
  props.studio.db.automations?.find((a) => a.id === automationId.value),
);
const name = computed(
  () =>
    head.value?.name ?? now.value?.run?.name ?? outcome.value?.run.name ?? "",
);
const kind = computed(
  () =>
    head.value?.kind ??
    now.value?.run?.kind ??
    outcome.value?.run.kind ??
    "browser",
);
const target = computed(
  () => run.value?.target ?? automation.value?.target ?? { kind: kind.value },
);
const where = computed(() => whereText(target.value, true));
const signIn = computed(() =>
  run.value
    ? run.value.signIn
    : automation.value
      ? automation.value.signIn === true
      : undefined,
);
const labels = computed(
  () =>
    record.value?.labels ??
    run.value?.steps.map((s) => s.label) ??
    outcome.value?.labels ??
    [],
);
const named = computed(() => ({ labels: labels.value }));
const place = computed(() => ({
  target: target.value,
  steps: labels.value.map((label) => ({ label })),
}));
// Until the journal has the end of a run that ended in this window, its
// record trails what the run said last: the result kept here tells both.
const behind = computed(() => !!outcome.value && !record.value?.result);
const log = computed(
  () =>
    now.value?.log ??
    (behind.value ? outcome.value?.log : record.value?.log) ??
    [],
);
const pages = computed(
  () =>
    (behind.value ? outcome.value?.result.pages : record.value?.pages) ??
    outcome.value?.result.pages ??
    [],
);
const question = computed(() =>
  now.value?.state === "asking" ? now.value.question : undefined,
);
// Answers given here, until the journal has them.
const given = reactive(new Map<number, Choice>());
const keyOf = (entry: Entry, i: number) =>
  entry.type === "question"
    ? "q" + entry.question.id
    : entry.type === "page"
      ? "p" + pages.value.indexOf(entry.page)
      : entry.type[0] + i;
const entries = computed(() =>
  timeline(
    log.value,
    withLive(record.value?.questions ?? [], question.value),
    pages.value,
  ).map((entry, i) => ({ ...entry, key: keyOf(entry, i) })),
);
const pending = (q: Asked) => question.value?.id === q.id && q.answer === null;
const answered = (q: Asked) =>
  answerText({ ...q, answer: q.answer ?? given.get(q.id) ?? null });
function choose(q: Asked, choice: Choice, event: Event) {
  const card = (event.currentTarget as HTMLElement).closest("article");
  runs.answer(q.id, choice);
  if (auto.answered !== q.id) return;
  given.set(q.id, choice);
  // The buttons wait and then go: the focus stays on the card.
  card?.focus({ preventScroll: true });
}
const finished = computed((): Ended | undefined => {
  if (now.value) return;
  const s = record.value;
  if (s && (s.result || s.interrupted || s.reason === "interrupted"))
    return endedOf(s, where.value);
  if (outcome.value) return { ...outcome.value, where: where.value };
});
// The journal's word, or until it has the end, the result this window kept.
const state = computed((): SessionState => {
  const h = head.value,
    o = outcome.value;
  if (now.value) return liveState(now.value);
  if (h && (h.reason || h.interrupted || !o)) return sessionState(h);
  if (!o) return "running";
  return o.result.unsure.length
    ? "check"
    : o.result.reason === "finished"
      ? "done"
      : "stopped";
});
const interrupted = computed(() => state.value === "interrupted");
const title = computed(() =>
  finished.value
    ? interrupted.value
      ? interruptedText
      : endedText(finished.value)
    : "",
);
const started = computed(() => head.value?.started);
const browser = computed(
  () => !!now.value && now.value.run?.kind === "browser",
);
const busy = computed(
  () => !!automation.value && runs.pending(automation.value.id),
);
// The last earlier run of the same automation that read a page, for 바뀐 점:
// looked for once the run has ended, through the journal's open record.
let alive = true,
  compared = "";
const previous = shallowRef<Session | null>();
watch(
  () => (finished.value ? head.value : undefined),
  async (h) => {
    if (!h || compared === h.id) return;
    compared = h.id;
    const found = await readPrevious(props.sessions, h, () => alive);
    if (alive) previous.value = found;
  },
  { immediate: true },
);
// The steps it went through, folded under the result once it has ended.
const expanded = ref(false);
const folded = (event: Event) =>
  (expanded.value = (event.target as HTMLDetailsElement).open);
// Each new question is said once to a screen reader.
const announce = ref("");
watch(
  question,
  (q, old) => {
    if (q && q.id !== old?.id)
      announce.value = "확인 요청 · " + questionText(q, place.value);
  },
  { immediate: true },
);
// The record is read again as the run moves on, and once it has ended.
let timer: ReturnType<typeof setTimeout> | undefined;
const read = () => void props.sessions.read(props.id);
watch(
  () =>
    now.value
      ? [now.value.log.length, question.value?.id ?? 0, now.value.state].join()
      : "",
  (moving) => {
    clearTimeout(timer);
    timer = setTimeout(read, moving ? 400 : 0);
  },
);
watch(
  () => listed.value?.reason,
  (reason) => {
    if (reason && !record.value?.result) read();
  },
);
// The record is read again together with a result kept here.
watch(
  () => outcome.value?.key,
  (key) => {
    if (key !== undefined && !record.value?.result) read();
  },
);
// 할 일 추가 on the result: what the app made of it shows under the card.
const taskNote = ref("");
function addTask(title: string) {
  emit("task", title, (issue) => {
    taskNote.value = issue || "오늘 할 일에 추가 완료";
  });
}
const failed = ref(false);
async function remove() {
  failed.value = !(await props.sessions.remove(props.id));
  if (failed.value) return;
  confirm.value?.close();
  emit("removed");
}

// Steps are added to the skill the run carried out, as it is now.
const skill = computed(() =>
  props.studio.db.skills.find((s) => s.id === head.value?.skillId),
);
const sharing = computed(() => !!props.agents?.length && !!skill.value);
const shareCopy = agentCopy.share,
  cardCopy = agentCopy.proposal;
// At most `most` UTF-16 units, never ending inside a character.
function clip(text: string, most: number) {
  if (text.length <= most) return text;
  let kept = "";
  for (const c of text) {
    if (kept.length + c.length > most - 1) break;
    kept += c;
  }
  return kept + "…";
}
// What the user shares: the record as this view tells it, with the step
// names of the skill as it is now, which a proposal numbers.
async function shared() {
  const s = skill.value,
    r = record.value;
  if (!s || !r) return null;
  return runItem(
    {
      sessionId: r.id,
      title: clip(name.value || s.name, 60),
      labels: s.steps.map((step) => step.action),
      log: r.log.map((line) =>
        clip(stepName(named.value, line.step) + " · " + lineText(line), 300),
      ),
      pages: r.pages,
    },
    s.id,
    await revisionOf(s),
  );
}
const share = useAgentShare({
  generation: () => props.studio.generation,
  tools: () => props.agents ?? [],
  skillId: () => skill.value?.id ?? "",
  active: () => true,
  place: () => "run:" + props.id,
  item: shared,
});
const follow = computed(() => (sharing.value ? share.cards : []));
// A card that goes leaves the focus on the card that takes its place, the
// line of one applied, or the session.
async function settle(at: number) {
  await nextTick();
  const left = follows.value?.querySelectorAll<HTMLElement>(
    "section.proposal, .applied",
  );
  const next = left?.length ? left[Math.min(at, left.length - 1)] : undefined;
  (next ?? scroll.value)?.focus({ preventScroll: true });
}
function cancel(proposal: Proposal) {
  const at = follow.value.findIndex(
    (c) => c.type === "proposal" && c.proposal.id === proposal.id,
  );
  share.drop(proposal.id);
  void settle(Math.max(0, at));
}
// Why a card was not applied, in its words.
type Refusal = "changed" | "invalid" | "other" | "control" | "gone" | "failed";
const problem = (reason: Refusal) =>
  reason === "control" ? controlText : cardCopy[reason];
// An open action stands out; a state that needs AI 공급자 계정 reads as a link.
const kinds = { open: "sk-ghost", settings: "sk-text", wait: "sk-plain" };
function press(button: ShareButton) {
  if (button.act === "open") void share.open(button.tool);
  else if (button.act === "settings") emit("settings");
}
// 적용 saves the steps in place; a skill that plans use opens as a copy in
// review instead.
const rule = computed(() =>
  skill.value ? props.studio.proposalRule(skill.value.id) : "gone",
);
const working = ref(""),
  failure = ref("");
const waiting = shallowRef<{ proposal: Proposal; skill: Skill }>(),
  replace = ref<HTMLDialogElement>();
// Merged again against the skill as it is at the click, which the card may
// not have caught up with yet. The proposal leaves FACTOR's inbox before the
// skill is saved: another window may have taken it first.
async function adopt(proposal: Proposal) {
  const base = skill.value;
  if (!base || working.value) return;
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
    void settle(follow.value.length);
  } else if (result === "copy" && merged.ok) offer(proposal, merged.skill);
  else if (result !== "copy" && result !== "taken") {
    failure.value = problem(result);
    if (!props.studio.state.loaded) void props.studio.read();
  }
}
function offer(proposal: Proposal, merged: Skill) {
  if (props.recording) {
    failure.value = cardCopy.recording;
    return;
  }
  waiting.value = { proposal, skill: merged };
  // An open review is replaced only on the user's word.
  if (props.studio.reviewOpen()) replace.value?.showModal();
  else toCopy();
}
async function toCopy() {
  const wanted = waiting.value,
    base = skill.value;
  waiting.value = undefined;
  replace.value?.close();
  if (!wanted || !base || !(await share.claim(wanted.proposal))) return;
  props.studio.proposalCopy(
    base,
    wanted.skill,
    cardCopy.copied[wanted.proposal.tool],
  );
  share.handed(wanted.proposal.id);
  emit("review");
}
// As in a conversation while it runs: kept at its end as it grows, unless
// the reader went back up. Once it has ended it opens on what it found, and
// a card or a failure that comes in later is brought into view.
let away = false;
function track() {
  const el = scroll.value;
  if (el) away = el.scrollHeight - el.clientHeight - el.scrollTop > 60;
}
const toEnd = () => scroll.value?.scrollTo({ top: scroll.value.scrollHeight });
watch(
  () =>
    [
      entries.value.length,
      !!finished.value,
      now.value?.index,
      follow.value.length,
      failure.value,
    ] as const,
  async (next, before) => {
    if (next[1]) {
      await nextTick();
      if (next[3] > before[3] || (next[4] && next[4] !== before[4]))
        follows.value?.lastElementChild?.scrollIntoView({ block: "nearest" });
      else if (!before[1]) scroll.value?.scrollTo({ top: 0 });
      return;
    }
    if (away) return;
    await nextTick();
    toEnd();
  },
  { flush: "post" },
);
// Also when the view narrows or widens: a window resize, the pane.
const resized = new ResizeObserver(() => {
  if (!away && !finished.value) toEnd();
});
onMounted(() => {
  read();
  if (scroll.value) resized.observe(scroll.value);
});
onBeforeUnmount(() => {
  alive = false;
  clearTimeout(timer);
  resized.disconnect();
});
</script>
<template>
  <section
    ref="scroll"
    class="skill-desk run-session"
    data-testid="run-session"
    :data-state="state"
    aria-labelledby="session-title"
    tabindex="-1"
    @scroll.passive="track"
  >
    <div class="session-wrap">
      <header class="session-head">
        <span class="sk-icon"><Zap /></span>
        <div class="session-name">
          <h2 id="session-title" data-testid="session-title">{{ name }}</h2>
          <span
            class="session-state"
            :data-state="state"
            data-testid="session-status"
            >{{ sessionStates[state] }}</span
          >
        </div>
        <div class="sk-actions">
          <button
            v-if="browser && !pane"
            class="sk-ghost"
            data-testid="session-browser"
            @click="emit('browser')"
          >
            <AppWindow />브라우저 보기
          </button>
          <button
            v-if="now"
            class="sk-ghost"
            data-testid="session-stop"
            @click="runs.stop()"
          >
            <Square class="stop" />중지
          </button>
          <button
            v-else-if="record"
            class="sk-round"
            aria-label="실행 세션 삭제"
            title="실행 세션 삭제"
            data-testid="session-remove"
            @click="
              failed = false;
              confirm?.showModal();
            "
          >
            <Trash2 />
          </button>
        </div>
        <dl class="session-facts" data-testid="session-facts">
          <div>
            <dt>실행 위치</dt>
            <dd data-testid="session-where">{{ where }}</dd>
          </div>
          <div v-if="started">
            <dt>시작</dt>
            <dd data-testid="session-started">{{ stamp(started) }}</dd>
          </div>
          <div v-if="signIn !== undefined">
            <dt>자동 로그인</dt>
            <dd data-testid="session-signin">
              {{ signIn ? "사용" : "사용 안 함" }}
            </dd>
          </div>
        </dl>
      </header>
      <RunResult
        v-if="finished"
        class="session-result"
        :ended="finished"
        :previous="previous"
        :again="!!automation"
        tasks
        :task-note="taskNote"
        @task="addTask"
      >
        <template #actions>
          <button
            v-if="automation"
            class="sk-ghost"
            data-testid="session-again"
            :disabled="busy"
            @click="emit('again', automation)"
          >
            <Play />{{ busy ? "실행 대기" : "다시 실행" }}
          </button>
        </template>
      </RunResult>
      <ol
        v-if="follow.length || failure"
        ref="follows"
        class="session-flow follows"
        aria-label="단계 제안"
      >
        <li v-for="card in follow" :key="card.key">
          <ProposalCard
            v-if="card.type === 'proposal'"
            :proposal="card.proposal"
            :skill="skill"
            :busy="!!working"
            :copying="rule === 'copy'"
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
        </li>
        <li v-if="failure">
          <p class="share-fail" role="alert" data-testid="proposal-failure">
            {{ failure }}
          </p>
        </li>
      </ol>
      <section
        v-if="sharing && record && finished"
        class="share"
        data-testid="agent-share"
        aria-labelledby="share-title"
      >
        <h3 id="share-title">{{ shareCopy.heading }}</h3>
        <div v-if="share.failed" class="share-tools">
          <button
            type="button"
            class="sk-ghost"
            data-testid="agent-share-retry"
            :disabled="share.busy"
            @click="share.retry()"
          >
            {{ agentCopy.recheck }}
          </button>
        </div>
        <div v-else class="share-tools">
          <button
            v-for="button in share.buttons"
            :key="button.tool"
            type="button"
            :class="kinds[button.act]"
            :data-testid="'agent-share-' + button.tool"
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
        </div>
        <label
          v-if="share.asked && share.usable"
          class="sk-check ack"
          data-testid="agent-share-ack"
          ><input
            type="checkbox"
            :checked="share.acknowledged"
            :disabled="share.busy"
            @change="share.ack"
          /><span>{{ ackLine(share.state.status) }}</span></label
        >
        <p
          v-if="share.line(shareCopy.hint.run, staleText)"
          class="share-line"
          role="status"
          data-testid="agent-share-line"
        >
          {{ share.line(shareCopy.hint.run, staleText) }}
        </p>
        <p
          v-if="share.stalled"
          class="share-stalled"
          role="alert"
          data-testid="agent-share-stalled"
        >
          {{ shareCopy.stalled }}
        </p>
        <p
          v-if="share.state.error"
          class="share-warn"
          role="alert"
          data-testid="agent-share-error"
        >
          {{ share.state.error }}
        </p>
      </section>
      <!-- The steps: the conversation itself while the run goes on, folded
           under its result once it has ended. -->
      <component
        :is="finished ? 'details' : 'div'"
        :class="{ record: finished }"
        :open="finished ? expanded : undefined"
        :data-testid="finished ? 'session-record' : undefined"
        @toggle="folded"
      >
        <summary
          v-if="finished"
          class="record-head"
          data-testid="session-record-toggle"
        >
          <span>단계 기록 · {{ labels.length }}단계</span
          ><span class="record-hint" aria-hidden="true"
            >{{ expanded ? "접기" : "펼치기" }}<ChevronDown
          /></span>
        </summary>
        <ol class="session-flow" aria-label="단계 기록">
          <li v-for="entry in entries" :key="entry.key">
            <ol
              v-if="entry.type === 'lines'"
              class="lines"
              data-testid="session-lines"
            >
              <li
                v-for="(line, n) in entry.lines"
                :key="n"
                :data-status="line.status"
                data-testid="session-line"
              >
                <span>{{ stepName(named, line.step) }}</span><b>{{
                  lineText(line)
                }}</b>
              </li>
            </ol>
            <article
              v-else-if="entry.type === 'question'"
              class="card ask"
              :data-state="pending(entry.question) ? 'pending' : 'answered'"
              data-testid="session-question"
              tabindex="-1"
            >
              <header>
                <b>{{ asks[entry.question.kind] }}</b>
                <span
                  v-if="!pending(entry.question)"
                  class="answer"
                  data-testid="session-answer"
                  >{{ answered(entry.question)
                  }}<template v-if="entry.question.answeredAt">
                    · {{ timeOf(entry.question.answeredAt) }}</template
                  ></span
                >
                <span class="step">{{
                  stepName(named, entry.question.step)
                }}</span>
              </header>
              <template v-if="pending(entry.question) && question">
                <p class="ask-text" data-testid="session-question-text">
                  {{ questionText(question, place) }}
                </p>
                <q
                  v-if="question.kind === 'risky' && question.text"
                  class="said"
                  >{{ question.text }}</q
                >
                <div class="choices">
                  <button
                    v-for="(choice, i) in question.choices"
                    :key="choice"
                    :class="i ? 'sk-ghost' : 'sk-primary'"
                    :disabled="auto.answered === question.id"
                    :data-testid="'session-choice-' + choice"
                    @click="choose(entry.question, choice, $event)"
                  >
                    {{ choiceText(question, choice) }}
                  </button>
                </div>
              </template>
              <q v-else-if="entry.question.text" class="said">{{
                entry.question.text
              }}</q>
            </article>
            <article
              v-else-if="entry.type === 'page'"
              class="card page"
              data-testid="session-page"
            >
              <p class="kicker">
                읽은 화면 · {{ stepName(named, entry.page.step) }}
              </p>
              <h3>{{ entry.page.title || "제목 없는 화면" }}</h3>
              <p
                v-if="addressText(entry.page.address)"
                class="address"
                data-testid="session-page-address"
              >
                {{ addressText(entry.page.address) }}
              </p>
              <p
                v-if="entry.page.changing"
                class="changing"
                data-testid="session-page-changing"
              >
                {{ changingText }}
              </p>
              <ul v-if="entry.page.headings.length" class="headings">
                <li v-for="(heading, n) in entry.page.headings" :key="n">
                  {{ heading }}
                </li>
              </ul>
              <template v-for="(table, n) in entry.page.tables" :key="n">
                <div
                  class="sheet"
                  tabindex="0"
                  role="region"
                  :aria-label="table.caption || '읽은 표'"
                  data-testid="session-table"
                >
                  <table>
                    <caption v-if="table.caption">
                      {{
                        table.caption
                      }}
                    </caption>
                    <thead v-if="table.head.length">
                      <tr>
                        <th
                          v-for="(cell, c) in table.head"
                          :key="c"
                          scope="col"
                        >
                          {{ cell }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="(row, r) in table.rows" :key="r">
                        <td v-for="(cell, c) in row" :key="c">{{ cell }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p
                  v-if="table.more"
                  class="sk-muted more"
                  data-testid="session-table-more"
                >
                  외 {{ table.more }}행
                </p>
              </template>
              <p v-if="textLines(entry.page).length" class="text" tabindex="0">
                {{ textLines(entry.page).join("\n") }}
              </p>
            </article>
            <article v-else class="card unread" data-testid="session-unread">
              <p class="kicker">{{ stepName(named, entry.line.step) }}</p>
              <h3>{{ details.unread[0] }}</h3>
            </article>
          </li>
          <li v-if="now" class="progress" data-testid="session-progress">
            <span class="dot" aria-hidden="true"></span>
            <template v-if="now.state === 'approval'"
              >허용 대기 · 허용 창에서 허용을 누르면 실행</template
            >
            <template v-else
              >{{ progress(now)
              }}{{
                now.state === "asking"
                  ? " · 응답 대기"
                  : labels[now.index]
                    ? " · " + labels[now.index]
                    : ""
              }}</template
            >
          </li>
          <li v-else-if="finished">
            <section
              class="card summary"
              :data-state="state"
              data-testid="session-summary"
              aria-labelledby="session-end"
            >
              <h3 id="session-end">
                <component
                  :is="state === 'done' ? CircleCheck : CircleAlert"
                />{{ title }}
              </h3>
              <p v-if="interrupted" class="note">{{ interruptedNote }}</p>
              <dl class="facts" data-testid="session-end-facts">
                <template v-if="finished.result.ended">
                  <dt>종료</dt>
                  <dd>{{ stamp(finished.result.ended) }}</dd>
                </template>
                <dt>단계</dt>
                <dd>{{ stepsText(finished) }}</dd>
                <template v-if="finished.result.sent">
                  <dt>데이터 전송 요청</dt>
                  <dd>{{ finished.result.sent }}건</dd>
                </template>
                <template v-if="finished.result.reason !== 'finished'">
                  <dt>중지 사유</dt>
                  <dd data-testid="session-reason">
                    {{ reasonText(finished) }}
                  </dd>
                </template>
              </dl>
            </section>
          </li>
        </ol>
      </component>
    </div>
    <p class="sr-only" role="status">{{ announce }}</p>
    <dialog
      ref="confirm"
      class="sk-modal sk-short"
      aria-labelledby="session-remove-title"
      data-testid="session-remove-dialog"
    >
      <h2 id="session-remove-title">실행 세션을 삭제할까요?</h2>
      <p>‘{{ name }}’ 실행 세션을 이 PC에서 삭제</p>
      <p v-if="failed" class="sk-error" role="alert">
        삭제 실패 · 잠시 후 다시 시도
      </p>
      <div class="sk-modal-actions">
        <button class="sk-ghost" autofocus @click="confirm?.close()">
          취소</button
        ><button
          class="sk-danger"
          data-testid="session-remove-yes"
          @click="remove"
        >
          삭제
        </button>
      </div>
    </dialog>
    <dialog
      ref="replace"
      class="sk-modal sk-short"
      aria-labelledby="session-replace-title"
      data-testid="session-replace-dialog"
      @close="waiting = undefined"
    >
      <h2 id="session-replace-title">검토 중인 내용을 바꿀까요?</h2>
      <p>검토 중인 내용 삭제 · 제안 반영 사본 열기</p>
      <div class="sk-modal-actions">
        <button class="sk-ghost" autofocus @click="replace?.close()">
          취소</button
        ><button
          class="sk-danger"
          data-testid="session-replace-yes"
          @click="toCopy"
        >
          사본 열기
        </button>
      </div>
    </dialog>
  </section>
</template>
<style scoped>
/* Kept at its end by the view itself: the browser's own anchoring would
   move it on a resize and read as the reader going back up. */
.run-session {
  overflow-anchor: none;
  /* Holds its own out-of-flow parts, such as the status for screen
     readers, so that nothing stretches the page past the view. */
  position: relative;
  overscroll-behavior: contain;
}
.session-wrap {
  max-width: 840px;
  margin: 0 auto;
  padding: 22px clamp(16px, 4cqi, 40px) 64px;
}
.session-head {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px 14px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--sk-line);
}
.session-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  min-width: 0;
}
.session-name h2 {
  font-size: 20px;
  min-width: 0;
}
.session-state {
  flex: none;
  padding: 2px 8px;
  border-radius: 6px;
  background: #f1f2f3;
  color: #5a5d66;
  font-size: 12px;
  font-weight: 600;
}
.session-state[data-state="running"] {
  background: #eaf1fd;
  color: #1d4fb0;
}
.session-state[data-state="done"] {
  background: #e9f5ef;
  color: #176249;
}
.session-state:is(
  [data-state="check"],
  [data-state="interrupted"],
  [data-state="approval"],
  [data-state="asking"]
) {
  background: #fff3dc;
  color: #7a4a06;
}
.session-state[data-state="stopped"] {
  background: #fbeeec;
  color: #9a2f21;
}
.session-head .sk-actions {
  justify-content: flex-end;
}
.session-head .stop {
  fill: currentColor;
  width: 11px;
}
.session-facts {
  grid-column: 2 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 18px;
  margin: 0;
  font-size: 13px;
}
.session-facts div {
  display: flex;
  gap: 6px;
  min-width: 0;
}
.session-facts dt {
  flex: none;
  color: var(--sk-faint);
}
.session-facts dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
/* A wide table scrolls in its card; it never widens the column. */
.session-flow {
  list-style: none;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  margin: 18px 0 0;
  padding: 0;
}
.lines {
  list-style: none;
  margin: 0;
  padding: 2px 14px;
  border-radius: 12px;
  background: #f8f8f9;
}
.lines li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 16px;
  padding: 7px 0;
  font-size: 13.5px;
}
.lines li + li {
  border-top: 1px solid #ececee;
}
.lines b {
  margin-left: auto;
  font-size: 13px;
  font-weight: 540;
  color: var(--sk-faint);
}
.lines [data-status="done"] b {
  color: #176249;
}
.lines [data-status="asked"] b {
  color: #7a4a06;
}
.lines [data-status="failed"] b {
  color: #9a2f21;
}
.lines [data-status="unsure"] b {
  color: #8d5100;
}
.card {
  border: 1px solid var(--sk-line);
  border-radius: 12px;
  padding: 14px 16px;
  outline: none;
}
.card:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
.card h3 {
  font-size: 15px;
  line-height: 1.5;
}
.kicker {
  font-size: 12.5px;
  color: var(--sk-faint);
}
/* An answered question is one row: what was asked, what was chosen and
   at which step. */
.ask header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 12px;
  font-size: 13px;
}
.ask header b {
  font-size: 14px;
  font-weight: 620;
}
.ask .step {
  margin-left: auto;
  color: var(--sk-faint);
}
.ask[data-state="answered"] {
  padding-block: 10px;
}
.ask[data-state="pending"] {
  border-color: #efc879;
  background: #fffaf0;
}
.ask[data-state="pending"] header b {
  color: #7a4a06;
}
.ask-text {
  margin-top: 6px;
  font-size: 14.5px;
  line-height: 1.6;
}
.said {
  display: block;
  margin-top: 6px;
  font-size: 13px;
  color: #5d6068;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
.choices button {
  min-height: 34px;
}
.answer {
  color: #3d4048;
  font-variant-numeric: tabular-nums;
}
.address {
  font-size: 13px;
  color: var(--sk-faint);
  overflow-wrap: anywhere;
}
.changing {
  margin-top: 6px;
  font-size: 13px;
  font-weight: 520;
  color: #8d5100;
}
.headings {
  margin: 10px 0 0;
  padding-left: 18px;
  font-size: 14px;
}
.sheet {
  margin-top: 12px;
  max-height: 340px;
  overflow: auto;
  border: 1px solid var(--sk-line);
  border-radius: 9px;
  scrollbar-width: thin;
  overflow-wrap: normal;
  word-break: normal;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
caption {
  padding: 8px 10px;
  text-align: left;
  font-weight: 560;
}
th,
td {
  padding: 6px 10px;
  text-align: left;
  vertical-align: top;
  white-space: nowrap;
  border-top: 1px solid var(--sk-line);
}
th {
  position: sticky;
  top: 0;
  background: #f4f4f5;
  font-weight: 560;
}
.more {
  margin-top: 4px;
}
.text {
  margin-top: 12px;
  max-height: 240px;
  overflow: auto;
  padding: 10px 12px;
  border-radius: 9px;
  background: #f8f8f9;
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  scrollbar-width: thin;
}
:is(.sheet, .text):focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
.unread {
  border-style: dashed;
  background: #fafafa;
}
.unread h3 {
  color: #5d6068;
}
.progress {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 4px 4px 0;
  font-size: 13.5px;
  color: var(--sk-faint);
  font-variant-numeric: tabular-nums;
}
.dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #2156bd;
  animation: beat 1.6s ease-in-out infinite;
}
@keyframes beat {
  50% {
    opacity: 0.35;
  }
}
.summary h3 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.summary h3 svg {
  width: 18px;
  height: 18px;
  flex: none;
}
.summary[data-state="done"] h3 svg {
  color: #1f9d6c;
}
.summary:not([data-state="done"]) h3 svg {
  color: #b26b00;
}
.summary .note {
  margin-top: 4px;
  font-size: 13px;
  color: #7a4a06;
}
.facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 18px;
  margin: 12px 0 0;
  padding: 12px 14px;
  border-radius: 10px;
  background: #f8f8f9;
  font-size: 13.5px;
  font-variant-numeric: tabular-nums;
}
.facts dt {
  color: var(--sk-faint);
}
.facts dd {
  margin: 0;
  font-weight: 520;
}
/* What an ended run found, on top. */
.session-result {
  margin-top: 18px;
}
.follows {
  margin-top: 12px;
}
/* Its steps, folded under it: the conversation it was while it ran. */
.record {
  margin-top: 18px;
  border: 1px solid var(--sk-line);
  border-radius: 12px;
}
.record-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 46px;
  padding: 10px 16px;
  border-radius: 12px;
  list-style: none;
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  color: var(--sk-ink);
}
.record-head::-webkit-details-marker {
  display: none;
}
.record-head:hover {
  background: var(--sk-hover);
}
.record-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  font-weight: 520;
  color: var(--sk-faint);
}
.record-hint svg {
  width: 15px;
  height: 15px;
  transition: transform 0.15s;
}
.record[open] .record-hint svg {
  transform: rotate(180deg);
}
.record > .session-flow {
  margin: 0;
  padding: 4px 16px 16px;
}
/* Proposals that came back, and the ones applied, follow the result. A
   card takes the column's width, as the other cards do. */
.session-flow .proposal {
  max-width: none;
}
.applied {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 12px;
  background: #eef7f2;
  color: #176249;
  font-size: 13.5px;
  font-weight: 540;
  line-height: 1.55;
}
.applied svg {
  flex: none;
  width: 17px;
  height: 17px;
  margin-top: 1px;
}
.share-fail,
.share-warn,
.share-stalled {
  font-size: 13px;
  line-height: 1.55;
  color: #93302a;
}
.share-stalled {
  color: #8d5100;
}
.share-fail {
  padding: 10px 14px;
  border-radius: 12px;
  background: #fff3f0;
}
/* Where the user may go on in Claude Code or Codex, as a composer would. */
.share {
  display: grid;
  gap: 8px;
  margin-top: 18px;
  padding: 14px 16px;
  border: 1px solid var(--sk-line);
  border-radius: 12px;
  background: #fafafb;
}
.share h3 {
  font-size: 14px;
  font-weight: 620;
}
.share-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.share-tools button {
  min-height: 34px;
  padding-block: 5px;
}
.share-tools :is(.sk-plain, .sk-text) {
  padding-inline: 8px;
}
.share-tools .out {
  width: 14px;
  height: 14px;
  color: var(--sk-faint);
}
.share .ack {
  font-size: 13px;
  font-weight: 450;
  line-height: 1.55;
}
.share .ack input {
  margin-top: 2px;
}
.share-line {
  font-size: 13px;
  line-height: 1.55;
  color: #43464d;
}
@container studio (max-width: 380px) {
  .session-head {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .session-head .sk-actions {
    grid-column: 1 / -1;
    justify-content: flex-start;
  }
  .session-facts {
    grid-column: 1 / -1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dot {
    animation: none;
  }
  .record-hint svg {
    transition: none;
  }
}
</style>

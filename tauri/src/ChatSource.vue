<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import {
  Check,
  ChevronDown,
  Cloud,
  Database,
  MessagesSquare,
  Search,
  Settings2,
  SquareTerminal,
  Terminal,
} from "@lucide/vue";
import { modelIcon, providerIcons } from "./provider-icons";

type Choice = { id: string; label: string; detail: string };
// A second way in under a choice: its menu label, its tooltip and what the
// button shows while it is in use.
type Link = { id: string; label: string; title: string; current: string };
type Model = { id: string; label: string; detail: string; effort: boolean };
type Level = { id: string; label: string };
// An API the user added in AI 공급자 계정, with the models it lists and its
// mark when FACTOR knows it.
type Api = {
  id: string;
  label: string;
  detail: string;
  models: string[];
  icon?: string;
};
type ApiPick = { provider: string; model: string };
const props = defineProps<{
  modelValue: string;
  options: Choice[];
  // The user's own AI accounts: Claude answers in this chat box; the
  // programs that open in a window of their own receive nothing typed here.
  // Each with its vendor's mark.
  tools?: (Choice & { link?: Link; icon?: string })[];
  toolsTitle?: string;
  disabled: boolean;
  // Claude's answers: the models to pick from, and how much it thinks.
  models?: Model[];
  model?: string;
  efforts?: Level[];
  effort?: string;
  // The user's APIs: one of their models answers instead of Claude Code.
  apis?: Api[];
  api?: ApiPick | null;
  // A company connection that opens reads to Claude, in the switch's words,
  // and whether Claude's answers use it.
  reads?: { label: string; detail: string } | null;
  readsOn?: boolean;
}>();
const emit = defineEmits<{
  "update:modelValue": [id: string];
  "update:model": [id: string];
  "update:effort": [id: string];
  "update:api": [pick: ApiPick];
  "update:readsOn": [on: boolean];
  manage: [];
}>();

const id = useId();
const button = ref<HTMLButtonElement>();
const menu = ref<HTMLElement>();
const search = ref<HTMLInputElement>();
const open = ref(false);
const query = ref("");

// What the menu lists: FACTOR's own sources first, then one group per AI
// account. Claude's group lists its models; picking one picks Claude. Each
// API lists its models; picking one has that API answer for Claude.
type Kind = "source" | "model" | "link" | "api";
type Item = {
  id: string;
  label: string;
  detail: string;
  kind: Kind;
  testid: string;
  title?: string;
  group: string;
  // A model's family mark in an API's list: Claude's or GPT's.
  image?: string;
};
type Group = {
  id: string;
  key: string;
  label: string;
  detail: string;
  icon: typeof MessagesSquare;
  // The vendor's mark, shown in place of the icon when there is one.
  image?: string;
  items: Item[];
};
const testid = (value: string) => "chat-source-" + value.replace(":", "-");
const groups = computed<Group[]>(() => [
  {
    id: "factor",
    key: "factor",
    label: "FACTOR",
    detail: "",
    icon: MessagesSquare,
    image: providerIcons.factor,
    items: props.options.map((o) => ({
      ...o,
      kind: "source" as const,
      testid: testid(o.id),
      group: "factor",
    })),
  },
  ...(props.tools ?? []).map((tool) => {
    const claude = tool.id === "claude" && !!props.models?.length;
    const items: Item[] = claude
      ? (props.models ?? []).map((m) => ({
          id: m.id,
          label: m.label,
          detail: m.detail,
          kind: "model" as const,
          testid: "chat-source-model-" + m.id,
          group: tool.id,
        }))
      : [
          {
            id: tool.id,
            label: tool.label,
            detail: tool.detail,
            kind: "source" as const,
            testid: testid(tool.id),
            group: tool.id,
          },
        ];
    if (tool.link)
      items.push({
        id: tool.link.id,
        label: tool.link.label,
        detail: "",
        title: tool.link.title,
        kind: "link",
        testid: testid(tool.link.id),
        group: tool.id,
      });
    return {
      id: tool.id,
      key: tool.id.replace("agent:", ""),
      label: tool.label,
      detail: tool.detail,
      icon: tool.id === "claude" ? SquareTerminal : Terminal,
      image: tool.icon,
      items,
    };
  }),
  ...(props.apis ?? []).map((api) => ({
    id: "api:" + api.id,
    key: "api-" + api.id,
    label: api.label,
    detail: api.detail,
    icon: Cloud,
    image: api.icon,
    items: api.models.map((model) => ({
      id: model,
      label: model,
      detail: "",
      kind: "api" as const,
      testid: "chat-source-api-" + api.id + "-" + model,
      group: "api:" + api.id,
      image: modelIcon(model),
    })),
  })),
]);
// With AI accounts the menu has a search box and a rail of groups.
const rail = computed(() => groups.value.length > 1);
// The group of what is chosen: an API's while one of its models answers.
const groupOf = (value: string) =>
  value === "claude" && props.api
    ? "api:" + props.api.provider
    : (groups.value.find((g) =>
        g.items.some(
          (item) =>
            item.id === value || (item.kind === "model" && g.id === value),
        ),
      )?.id ?? "factor");
const shown = ref("factor");
const group = computed(
  () => groups.value.find((g) => g.id === shown.value) ?? groups.value[0],
);
const visible = computed<Item[]>(() => {
  const words = query.value.trim().toLowerCase();
  if (!words) return group.value.items;
  return groups.value.flatMap((g) =>
    g.items
      .filter((item) =>
        [item.label, item.detail, g.label]
          .join(" ")
          .toLowerCase()
          .includes(words),
      )
      .map((item) =>
        g.id === "factor" || item.kind === "link"
          ? item
          : {
              ...item,
              detail: [g.label, item.detail].filter(Boolean).join(" · "),
            },
      ),
  );
});
const checked = (item: Item) =>
  item.kind === "model"
    ? props.modelValue === item.group && !props.api && props.model === item.id
    : item.kind === "api"
      ? props.modelValue === "claude" &&
        "api:" + props.api?.provider === item.group &&
        props.api?.model === item.id
      : item.id === props.modelValue;

// Claude's model and effort as the button shows them: "Opus 5.5 · 높음".
const picked = computed(
  () => props.models?.find((m) => m.id === props.model) ?? props.models?.[0],
);
const level = computed(() =>
  picked.value?.effort
    ? props.efforts?.find((e) => e.id === props.effort)
    : undefined,
);
const claudeChosen = computed(
  () => props.modelValue === "claude" && !!picked.value && !props.api,
);
// An API's model as the button shows it, and its API for the label read out.
const apiChosen = computed(() =>
  props.modelValue === "claude" && props.api
    ? props.apis?.find((a) => a.id === props.api?.provider)
    : undefined,
);
const current = computed(
  () =>
    [
      ...props.options,
      ...(props.tools ?? []),
      ...(props.tools ?? []).flatMap((item) =>
        item.link
          ? [
              {
                id: item.link.id,
                label: item.link.current,
                detail: item.link.title,
              },
            ]
          : [],
      ),
    ].find((item) => item.id === props.modelValue) ?? props.options[0],
);
const label = computed(() =>
  apiChosen.value && props.api
    ? props.api.model
    : claudeChosen.value
      ? [picked.value?.label, level.value?.label].filter(Boolean).join(" · ")
      : (current.value?.label ?? "대화 대상"),
);
const spoken = computed(
  () =>
    "대화 대상: " +
    (apiChosen.value
      ? apiChosen.value.label + " · " + label.value
      : claudeChosen.value
        ? (current.value?.label ?? "") + " · " + label.value
        : label.value),
);
const icon = computed(() => {
  const at = groupOf(props.modelValue);
  return at === "factor"
    ? null
    : (groups.value.find((g) => g.id === at)?.icon ?? null);
});
// The chosen group's mark on the button, where the menu has groups.
const image = computed(() =>
  rail.value
    ? groups.value.find((g) => g.id === groupOf(props.modelValue))?.image
    : undefined,
);
// The effort row, under Claude's models: off for a model that takes none.
const showEffort = computed(
  () =>
    rail.value &&
    !query.value.trim() &&
    group.value.items.some((item) => item.kind === "model") &&
    !!props.efforts?.length,
);
const effortOn = computed(() => !!picked.value?.effort);
// Company data for Claude's answers, under Claude's models like the effort.
const showReads = computed(() => showEffort.value && !!props.reads);
const effortAt = computed(
  () => props.efforts?.findIndex((e) => e.id === props.effort) ?? -1,
);
// With FACTOR alone there is nothing to choose yet: say how to get more.
const alone = computed(
  () =>
    !rail.value &&
    props.options.length <= 1 &&
    props.options[0]?.id === "factor",
);
const showFoot = computed(
  () => !query.value.trim() && shown.value === "factor",
);

// The menu is a native popover: Esc and outside presses close it, and it
// draws above the side panels. It is placed by hand, upward from the button.
let anchor: DOMRect | undefined;
// With a rail the menu keeps one height whichever group shows: Claude's
// models fit without a scroll, and FACTOR's short list keeps the same frame.
const RAIL_HEIGHT = 392;
function place() {
  const from = button.value?.getBoundingClientRect();
  const box = menu.value;
  if (!from || !box) return;
  anchor = from;
  const gap = 6;
  const edge = 8;
  const width = Math.min(rail.value ? 400 : 300, window.innerWidth - edge * 2);
  const above = from.top - gap - edge;
  const below = window.innerHeight - from.bottom - gap - edge;
  const wanted = rail.value ? RAIL_HEIGHT : Math.min(box.scrollHeight, 220);
  const up = above >= wanted || above >= below;
  const room = Math.max(96, up ? above : below);
  box.style.width = width + "px";
  box.style.left =
    Math.max(edge, Math.min(from.left, window.innerWidth - width - edge)) +
    "px";
  box.style.height = rail.value ? Math.min(RAIL_HEIGHT, room) + "px" : "";
  box.style.maxHeight = room + "px";
  box.style.top = up ? "auto" : from.bottom + gap + "px";
  box.style.bottom = up ? window.innerHeight - from.top + gap + "px" : "auto";
}
function items() {
  return Array.from(
    menu.value?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [],
  );
}
function close() {
  if (open.value) menu.value?.hidePopover();
}
// A moved or resized layout would leave the menu pointing at nothing. The
// chat scrolling under a composer that stays put does not: an answer that
// just ended still scrolls into view while the menu opens.
function away(event: Event) {
  if (event.type === "scroll") {
    if (menu.value?.contains(event.target as Node)) return;
    const now = button.value?.getBoundingClientRect();
    if (
      now &&
      anchor &&
      Math.abs(now.top - anchor.top) < 1 &&
      Math.abs(now.left - anchor.left) < 1
    )
      return;
  }
  close();
}
function listen(on: boolean) {
  const set = on ? window.addEventListener : window.removeEventListener;
  set("resize", away);
  set("scroll", away, true);
  set("blur", away);
}
async function toggled(event: Event) {
  open.value = (event as ToggleEvent).newState === "open";
  listen(open.value);
  if (!open.value) {
    // Keep focus when it would otherwise be lost with the closed menu.
    const active = document.activeElement;
    if (!active || active === document.body || menu.value?.contains(active))
      button.value?.focus();
    return;
  }
  query.value = "";
  shown.value = groupOf(props.modelValue);
  place();
  await nextTick();
  place();
  if (rail.value) return search.value?.focus();
  const list = items();
  (
    list.find((item) => item.getAttribute("aria-checked") === "true") ?? list[0]
  )?.focus();
}
function move(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  // The search box and the effort row read their own keys.
  if (target === search.value || target.closest(".effort")) return;
  const list = items();
  const here = list.indexOf(document.activeElement as HTMLElement);
  const index = {
    ArrowDown: (here + 1) % list.length,
    ArrowUp: (here + list.length - 1) % list.length,
    Home: 0,
    End: list.length - 1,
  }[event.key];
  if (event.key === "Tab" && here >= 0) return close();
  if (index === undefined) return;
  event.preventDefault();
  list[index]?.focus();
}
function searched(event: KeyboardEvent) {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    items()[0]?.focus();
  } else if (event.key === "Enter") {
    event.preventDefault();
    const first = visible.value[0];
    if (first) choose(first);
  }
}
function choose(item: Item) {
  close();
  if (item.kind === "model") {
    emit("update:model", item.id);
    return;
  }
  if (item.kind === "api") {
    emit("update:api", {
      provider: item.group.slice("api:".length),
      model: item.id,
    });
    return;
  }
  if (item.id !== props.modelValue) emit("update:modelValue", item.id);
}
function show(group: string) {
  shown.value = group;
}
// The effort row: arrows move the level, as a slider does.
function stepped(event: KeyboardEvent) {
  const list = props.efforts ?? [];
  const step = {
    ArrowRight: 1,
    ArrowUp: 1,
    ArrowLeft: -1,
    ArrowDown: -1,
  }[event.key];
  const index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? list.length - 1
        : step === undefined
          ? -1
          : Math.min(list.length - 1, Math.max(0, effortAt.value + step));
  if (index < 0) return;
  event.preventDefault();
  if (list[index] && list[index].id !== props.effort)
    emit("update:effort", list[index].id);
  void nextTick(() =>
    menu.value
      ?.querySelectorAll<HTMLElement>(".effort [role=radio]")
      [index]?.focus(),
  );
}
function manage() {
  close();
  emit("manage");
}
watch(
  () => props.disabled,
  (off) => off && close(),
);
onBeforeUnmount(() => listen(false));
</script>
<template>
  <button
    ref="button"
    type="button"
    class="source"
    data-testid="chat-source"
    aria-haspopup="menu"
    :aria-expanded="open"
    :aria-controls="id"
    :aria-label="spoken"
    :title="
      (apiChosen ? apiChosen.detail : current?.detail) || '대화 대상 선택'
    "
    :popovertarget="id"
    :disabled="disabled"
  >
    <img v-if="image" class="brand" :src="image" alt="" />
    <component :is="icon" v-else-if="icon" :size="15" aria-hidden="true" />
    <span>{{ label }}</span>
    <ChevronDown :size="14" aria-hidden="true" />
  </button>
  <div
    :id="id"
    ref="menu"
    popover="auto"
    class="menu"
    :class="{ wide: rail }"
    :role="rail ? 'dialog' : 'menu'"
    :aria-label="rail ? '대화 대상 · 모델 선택' : '대화 대상'"
    data-testid="chat-source-menu"
    @beforetoggle="place"
    @toggle="toggled"
    @keydown="move"
  >
    <label v-if="rail" class="search">
      <Search :size="15" aria-hidden="true" />
      <span class="sr-only">모델 · 대화 대상 검색</span>
      <input
        ref="search"
        v-model="query"
        type="search"
        spellcheck="false"
        placeholder="모델 · 대화 대상 검색"
        data-testid="chat-source-search"
        @keydown="searched"
      />
    </label>
    <div class="body">
      <div
        v-if="rail && !query.trim()"
        class="rail"
        role="tablist"
        aria-orientation="vertical"
        :aria-label="toolsTitle"
      >
        <button
          v-for="g in groups"
          :key="g.id"
          type="button"
          role="tab"
          :aria-selected="g.id === shown"
          :aria-label="g.label"
          :title="g.label"
          :data-testid="'chat-source-group-' + g.key"
          @click="show(g.id)"
        >
          <img v-if="g.image" class="brand" :src="g.image" alt="" />
          <component :is="g.icon" v-else :size="17" aria-hidden="true" />
          <span class="sr-only">{{ g.label }}</span>
        </button>
      </div>
      <div
        class="list"
        :role="rail ? 'menu' : undefined"
        :aria-label="rail ? group.label : undefined"
      >
        <p v-if="rail && !query.trim() && group.id !== 'factor'" class="group">
          <strong
            ><img
              v-if="group.image"
              class="brand"
              :src="group.image"
              alt=""
            />{{ group.label }}</strong
          >
          <small v-if="group.detail">{{ group.detail }}</small>
        </p>
        <template
          v-for="item in visible"
          :key="item.group + ':' + item.kind + ':' + item.id"
        >
          <button
            type="button"
            role="menuitemradio"
            :aria-checked="checked(item)"
            :class="{
              'tool-link': item.kind === 'link',
              model: item.kind === 'model' || item.kind === 'api',
            }"
            :title="item.title"
            :data-testid="item.testid"
            @click="choose(item)"
          >
            <SquareTerminal
              v-if="item.kind === 'link'"
              :size="14"
              aria-hidden="true"
            />
            <img
              v-else-if="item.kind === 'api' && item.image"
              class="brand"
              :src="item.image"
              alt=""
            />
            <span
              v-else-if="item.kind === 'api'"
              class="brand"
              aria-hidden="true"
            ></span>
            <span class="text">
              <strong>{{ item.label }}</strong>
              <small v-if="item.detail">{{ item.detail }}</small>
            </span>
            <Check
              v-if="checked(item)"
              class="check"
              :size="16"
              aria-hidden="true"
            />
          </button>
        </template>
        <p v-if="query.trim() && !visible.length" class="empty">
          검색 결과 없음
        </p>
      </div>
    </div>
    <div v-if="showEffort" class="effort" data-testid="chat-source-effort">
      <span :id="id + '-effort'" class="effort-label">
        <small>생각 수준</small>
        <strong>{{ effortOn ? level?.label : "없음" }}</strong>
      </span>
      <div
        class="track"
        role="radiogroup"
        :aria-labelledby="id + '-effort'"
        :aria-disabled="!effortOn"
        :title="effortOn ? undefined : '이 모델은 생각 수준 없음'"
        @keydown="stepped"
      >
        <button
          v-for="(item, index) in efforts"
          :key="item.id"
          type="button"
          role="radio"
          :aria-checked="effortOn && item.id === effort"
          :aria-label="item.label"
          :tabindex="item.id === effort ? 0 : -1"
          :disabled="!effortOn"
          :class="{ past: effortOn && index <= effortAt }"
          :data-testid="'chat-source-effort-' + item.id"
          @click="item.id !== effort && emit('update:effort', item.id)"
        >
          <i aria-hidden="true"></i>
        </button>
      </div>
    </div>
    <div v-if="showReads" class="reads" data-testid="chat-source-reads">
      <button
        type="button"
        role="menuitemcheckbox"
        :aria-checked="!!readsOn"
        data-testid="chat-source-reads-toggle"
        @click="emit('update:readsOn', !readsOn)"
      >
        <Database class="glyph" :size="16" aria-hidden="true" />
        <span class="text">
          <strong>{{ reads?.label }}</strong>
          <small>{{ reads?.detail }}</small>
        </span>
        <span class="switch" :class="{ on: readsOn }" aria-hidden="true"
          ><i></i
        ></span>
      </button>
    </div>
    <div v-if="showFoot" class="foot">
      <p v-if="alone" :id="id + '-hint'">
        기업 MCP를 연결하면 사내 데이터를 조회할 수 있습니다.
      </p>
      <button
        type="button"
        role="menuitem"
        class="manage"
        data-testid="chat-source-manage"
        :aria-describedby="alone ? id + '-hint' : undefined"
        @click="manage"
      >
        <Settings2 :size="15" aria-hidden="true" />기업 MCP 연결 관리
      </button>
    </div>
  </div>
</template>
<style scoped>
.source {
  flex: 0 1 auto;
  gap: 5px;
  min-width: 0;
  min-height: 34px;
  max-width: min(240px, 50%);
  padding: 5px 6px 5px 8px;
  border-radius: 8px;
  color: #34363b;
  font-size: 13px;
  font-weight: 560;
}
.source span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source svg {
  flex: none;
  color: #74777f;
  transition: transform 0.15s;
}
.source svg:first-child:not(:last-child) {
  color: #43464d;
}
/* A vendor's mark: the bundled file as it is, only sized. */
.brand {
  display: block;
  flex: none;
  object-fit: contain;
}
.source .brand {
  width: 16px;
  height: 16px;
}
.menu .rail .brand {
  width: 19px;
  height: 19px;
}
.group strong .brand {
  display: inline-block;
  width: 14px;
  height: 14px;
  margin-right: 6px;
  vertical-align: -2px;
}
.menu .model .brand {
  width: 15px;
  height: 15px;
}
.source:not(:disabled):hover,
.source[aria-expanded="true"] {
  background: var(--subtle, #f5f5f6);
  color: #121316;
}
.source[aria-expanded="true"] svg:last-child {
  transform: rotate(180deg);
}

.menu {
  position: fixed;
  inset: auto;
  box-sizing: border-box;
  margin: 0;
  padding: 5px;
  overflow: hidden auto;
  border: 1px solid #dedee2;
  border-radius: 12px;
  background: #fff;
  color: #1b1c20;
  box-shadow:
    0 8px 28px rgb(17 17 17 / 12%),
    0 1px 3px rgb(17 17 17 / 8%);
}
/* With a rail: search on top, groups at the left, the effort row below. */
.menu.wide {
  padding: 0;
  overflow: hidden;
}
.menu.wide:popover-open {
  display: flex;
  flex-direction: column;
}
.search {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid #ececef;
  color: #74777f;
}
.search input {
  flex: 1;
  min-width: 0;
  padding: 2px 0;
  border: 0;
  outline: 0;
  background: none;
  color: #1b1c20;
  font: inherit;
  font-size: 13.5px;
}
.search input::placeholder {
  color: #8a8d94;
}
.search:focus-within {
  color: #34363b;
}
.wide .body {
  flex: 1 1 auto;
  display: flex;
  min-height: 0;
}
.rail {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border-right: 1px solid #ececef;
  background: #fafafb;
}
.menu .rail button {
  justify-content: center;
  width: 36px;
  min-height: 36px;
  padding: 0;
  border-radius: 9px;
  color: #6b6e76;
}
.menu .rail button:hover {
  background: #efeff1;
  color: #1b1c20;
}
.menu .rail [aria-selected="true"] {
  background: #e7e7ea;
  color: #121316;
}
.wide .list {
  flex: 1;
  min-width: 0;
  padding: 5px;
  overflow: hidden auto;
}
.menu button {
  justify-content: flex-start;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 7px 9px;
  border-radius: 8px;
  color: #1b1c20;
  text-align: left;
  outline-offset: -2px;
}
.menu button:hover,
.menu button:focus-visible {
  background: #f3f3f4;
  color: #1b1c20;
}
.menu .list [aria-checked="true"] {
  background: #ececee;
}
.text {
  flex: 1;
  display: grid;
  min-width: 0;
}
strong {
  font-size: 13.5px;
  line-height: 1.5;
  font-weight: 600;
  overflow-wrap: anywhere;
}
small {
  color: #62656e;
  font-size: 12px;
  line-height: 1.5;
  font-weight: 400;
  overflow-wrap: anywhere;
}
/* A model is one line: its name, and what it is good at after it. */
.menu .model {
  min-height: 34px;
  padding: 6px 10px;
}
.model .text {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.model strong {
  flex: none;
  font-weight: 560;
}
.model small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.check {
  flex: none;
  color: #1c1c1f;
  stroke-width: 2.2;
}
/* The group's name and how it answers, on one line. */
.group {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
  padding: 5px 9px 6px;
}
.group strong {
  flex: none;
  font-size: 12.5px;
  font-weight: 600;
  color: #43464d;
}
.group small {
  min-width: 0;
  overflow: hidden;
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty {
  margin: 0;
  padding: 12px 9px;
  color: #62656e;
  font-size: 13px;
}
.menu .tool-link {
  gap: 7px;
  min-height: 30px;
  margin-top: 4px;
  padding: 4px 9px 4px 12px;
  border-top: 1px solid #ececef;
  border-radius: 0 0 8px 8px;
  color: #43464d;
  font-size: 12.5px;
  font-weight: 500;
}
.menu .tool-link strong {
  font-size: 12.5px;
  font-weight: 500;
}
.menu .tool-link svg:first-child {
  flex: none;
  color: #6b6e76;
}
/* How much Claude thinks: a track of five stops, as a slider reads. */
.effort {
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 14px;
  border-top: 1px solid #ececef;
}
.effort-label {
  flex: none;
  display: grid;
  min-width: 62px;
}
.effort-label small {
  font-size: 11px;
  line-height: 1.4;
}
.effort-label strong {
  font-size: 13px;
  line-height: 1.4;
}
.track {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 26px;
  padding: 0 4px;
  border-radius: 13px;
  background: #1c1c1f;
}
.track[aria-disabled="true"] {
  background: #d3d4d8;
}
.menu .track button {
  justify-content: center;
  width: 22px;
  min-height: 22px;
  padding: 0;
  border-radius: 50%;
  background: none;
}
.menu .track button:hover,
.menu .track button:focus-visible {
  background: rgb(255 255 255 / 14%);
}
.track i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: rgb(255 255 255 / 55%);
}
.track .past i {
  background: #fff;
}
.track [aria-checked="true"] i {
  width: 16px;
  height: 16px;
  background: #fff;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 18%);
}
.track button:disabled {
  cursor: default;
}
.track button:disabled i {
  background: rgb(255 255 255 / 70%);
}
/* Company data for Claude: a switch under the effort row. */
.reads {
  flex: none;
  padding: 4px 5px 5px;
  border-top: 1px solid #ececef;
}
.reads .glyph {
  flex: none;
  color: #4b4e56;
}
.switch {
  flex: none;
  display: flex;
  align-items: center;
  width: 30px;
  height: 18px;
  padding: 2px;
  border-radius: 9px;
  background: #c9cad0;
  transition: background 0.15s;
}
.switch i {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.15s;
}
.switch.on {
  background: #1c1c1f;
}
.switch.on i {
  transform: translateX(12px);
}
.foot {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid #ececef;
}
.wide .foot {
  margin: 0;
  padding: 5px;
}
.foot p {
  margin: 0;
  padding: 4px 9px 5px;
  color: #62656e;
  font-size: 12px;
  line-height: 1.5;
}
.menu .manage {
  gap: 8px;
  color: #43464d;
  font-size: 13px;
  font-weight: 500;
}
@media (prefers-reduced-motion: reduce) {
  .source svg,
  .switch,
  .switch i {
    transition: none;
  }
}
@media (forced-colors: active) {
  .menu {
    border-color: CanvasText;
  }
  .track {
    border: 1px solid CanvasText;
  }
  .track [aria-checked="true"] i {
    outline: 2px solid Highlight;
  }
  .switch {
    border: 1px solid CanvasText;
  }
  .switch.on i {
    background: Highlight;
  }
}
@media print {
  .source svg {
    display: none;
  }
}
</style>

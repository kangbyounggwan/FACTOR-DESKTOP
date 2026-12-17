<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { ArrowLeft, Building2, Search, X } from "@lucide/vue";
import { filterSettings, type SettingsSection } from "./settings";

const props = defineProps<{
  active: SettingsSection;
  name: string;
  status: string;
  applying: boolean;
  compact?: boolean;
  agents?: boolean;
  advice?: boolean;
}>();
const emit = defineEmits<{ select: [section: SettingsSection]; close: [] }>();

const query = ref("");
const field = ref<HTMLInputElement>();
const menu = ref<HTMLElement>();
const search = ref<HTMLElement>();
let searchFocus = false;
// The icon rail has no search field, so it never keeps a filter.
const items = computed(() =>
  filterSettings(props.compact ? "" : query.value, props.agents, props.advice),
);
const searching = computed(() => !props.compact && !!query.value.trim());

// Leaving for another section always returns to the full list.
watch(
  () => props.active,
  () => (query.value = ""),
);
// Entering the icon rail hides the search field: drop the filter and hand
// focus from the hidden field to the current section.
watch(
  () => !!props.compact,
  async (compact) => {
    if (!compact) return;
    query.value = "";
    // The browser may already have dropped focus from the hidden field.
    const here = document.activeElement;
    const lost = !here || here === document.body;
    if (!search.value?.contains(here) && !(lost && searchFocus)) return;
    searchFocus = false;
    await nextTick();
    const list = buttons();
    (
      menu.value?.querySelector<HTMLButtonElement>(
        "button[aria-current]:not(:disabled)",
      ) ??
      list[0] ??
      menu.value
    )?.focus();
  },
);
function select(id: SettingsSection) {
  query.value = "";
  emit("select", id);
}
function clear() {
  query.value = "";
  field.value?.focus();
}
function buttons() {
  return Array.from(
    menu.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ??
      [],
  );
}
function searchKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") {
    // Only swallow Escape while there is something to clear.
    if (!query.value) return;
    event.preventDefault();
    event.stopPropagation();
    query.value = "";
  } else if (event.key === "Enter") {
    event.preventDefault();
    const first = items.value[0];
    if (first && !props.applying) select(first.id);
  } else if (event.key === "ArrowDown") {
    const first = buttons()[0];
    if (!first) return;
    event.preventDefault();
    first.focus();
  }
}
// Use normal page links for Tab navigation. Arrow keys only move focus, so
// reviewing the available sections cannot discard pending changes.
function move(event: KeyboardEvent) {
  const list = buttons();
  if (!list.length) return;
  const here = list.indexOf(event.target as HTMLButtonElement);
  const index = {
    ArrowUp: (here + list.length - 1) % list.length,
    ArrowDown: (here + 1) % list.length,
    Home: 0,
    End: list.length - 1,
  }[event.key];
  if (index === undefined) return;
  event.preventDefault();
  list[index].focus();
}
</script>
<template>
  <div class="rail" data-testid="settings-rail">
    <button
      type="button"
      class="back"
      data-testid="settings-close"
      title="업무 대화"
      aria-label="업무 대화로 돌아가기"
      @click="emit('close')"
    >
      <ArrowLeft :size="17" aria-hidden="true" />
      <span class="long">업무 대화로 돌아가기</span>
      <span class="short">돌아가기</span>
    </button>
    <div
      ref="search"
      class="search"
      role="search"
      @focusin="searchFocus = true"
      @focusout="searchFocus = !$event.relatedTarget"
    >
      <Search :size="15" aria-hidden="true" />
      <input
        ref="field"
        v-model="query"
        type="text"
        aria-label="설정 검색"
        data-testid="settings-search"
        placeholder="검색"
        autocomplete="off"
        spellcheck="false"
        enterkeyhint="go"
        aria-controls="settings-rail-menu"
        @keydown="searchKey"
      />
      <button
        v-if="query"
        type="button"
        class="clear"
        data-testid="settings-search-clear"
        aria-label="검색 지우기"
        title="검색 지우기"
        @click="clear"
      >
        <X :size="14" aria-hidden="true" />
      </button>
    </div>
    <nav
      id="settings-rail-menu"
      ref="menu"
      tabindex="-1"
      aria-label="설정 메뉴"
      @keydown="move"
    >
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        :title="item.title"
        :aria-label="item.title"
        :data-testid="'settings-' + item.id"
        :aria-current="active === item.id ? 'page' : undefined"
        :disabled="applying"
        aria-controls="settings-pane"
        @click="select(item.id)"
      >
        <component :is="item.icon" :size="17" aria-hidden="true" />
        <span>{{ item.title }}</span>
      </button>
    </nav>
    <p class="status" role="status" data-testid="settings-search-status">
      <span v-if="searching && !items.length" class="empty"
        >검색 결과 없음</span
      >
      <span v-else-if="searching" class="sr-only"
        >검색 결과 {{ items.length }}개</span
      >
    </p>
    <button
      class="identity"
      type="button"
      :disabled="applying"
      :aria-label="name + ' · ' + status + ' · 계정 보기'"
      :title="name + ' · ' + status"
      @click="select('account')"
    >
      <Building2 :size="17" aria-hidden="true" />
      <span
        ><strong>{{ name }}</strong
        ><small>{{ status }}</small></span
      >
    </button>
  </div>
</template>
<style scoped>
.rail {
  display: flex;
  flex-direction: column;
  gap: 2px;
  height: 100%;
  min-width: 0;
  padding: 10px 10px 10px;
  overflow: hidden auto;
  container: rail / inline-size;
  color: #25262a;
}
.back,
nav button,
.identity {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 0 10px;
  border-radius: 9px;
  color: #34363b;
  font-size: 14px;
  font-weight: 500;
  letter-spacing: -0.2px;
  text-align: left;
}
.back span,
nav button span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.back:hover,
nav button:not(:disabled):hover,
.identity:not(:disabled):hover {
  background: var(--nav-hover);
  color: #18191d;
}
.back:active,
nav button:not(:disabled):active,
nav button[aria-current]:hover {
  background: var(--nav-pressed);
}
.back,
.clear,
nav button,
.identity {
  outline-offset: -2px;
}
.back {
  flex: none;
  color: #55585f;
}
.back .short {
  display: none;
}

.search {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  margin: 6px 0 8px;
  color: #74777f;
}
.search > svg {
  position: absolute;
  left: 10px;
  pointer-events: none;
}
.search input {
  width: 100%;
  min-width: 0;
  height: 32px;
  margin: 0;
  padding: 0 30px 0 31px;
  border: 1px solid #dcdcdf;
  border-radius: 9px;
  background: #fff;
  color: #18191d;
  font-size: 13px;
}
.search input::placeholder {
  color: #797b83;
}
.search input:focus {
  border-color: #5790e7;
  outline: 2px solid #5790e7;
  outline-offset: -1px;
}
.clear {
  position: absolute;
  right: 4px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  color: #74777f;
}
.clear:hover {
  background: #eeeeef;
  color: #18191d;
}

nav {
  flex: none;
  display: grid;
  gap: 2px;
}
nav button svg {
  color: #55585f;
}
nav button[aria-current] {
  background: var(--nav-current);
  color: #18191d;
  font-weight: 600;
}
nav button[aria-current] svg {
  color: #18191d;
}
.status {
  margin: 0;
}
.empty {
  display: block;
  padding: 8px 10px;
  color: #666a72;
  font-size: 13px;
  line-height: 1.5;
}

.identity {
  position: relative;
  flex: none;
  min-height: 52px;
  margin-top: auto;
}
.identity::before {
  content: "";
  position: absolute;
  top: -5px;
  right: 2px;
  left: 2px;
  border-top: 1px solid var(--nav-line);
}
.identity > svg {
  color: #55585f;
}
.identity > span {
  display: grid;
  gap: 1px;
  min-width: 0;
}
.identity strong,
.identity small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.identity strong {
  color: #25262a;
  font-weight: 600;
  line-height: 1.35;
}
.identity small {
  color: #666a72;
  font-size: 12px;
  line-height: 1.35;
}

/* The narrowest full rail (176px) has no room for the long label. */
@container rail (max-width: 208px) {
  .back .long {
    display: none;
  }
  .back .short {
    display: inline;
  }
}
/* Icon rail: names stay as accessible names and tooltips. */
@media (max-width: 600px) {
  .rail {
    padding: 8px 6px;
  }
  .back,
  nav button,
  .identity {
    justify-content: center;
    padding: 0;
  }
  .back .long,
  .back .short,
  nav button span,
  .identity > span,
  .search,
  .status {
    display: none;
  }
  .back {
    margin-bottom: 6px;
  }
  .identity {
    min-height: 40px;
  }
}
</style>

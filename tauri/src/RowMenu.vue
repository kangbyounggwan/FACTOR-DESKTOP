<script setup lang="ts">
// A settings row's other actions behind one button: a native popover menu
// placed under the button, moved through with the arrows and closed by
// Escape or a press outside.
import { nextTick, ref, useId } from "vue";
import { Ellipsis } from "@lucide/vue";

export type RowAction = {
  id: string;
  label: string;
  title?: string;
  testid?: string;
  danger?: boolean;
  disabled?: boolean;
};
const props = defineProps<{
  actions: RowAction[];
  label: string;
  testid?: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ pick: [id: string] }>();
const id = useId();
const button = ref<HTMLButtonElement>();
const menu = ref<HTMLElement>();
const open = ref(false);

function place() {
  const from = button.value?.getBoundingClientRect();
  const box = menu.value;
  if (!from || !box) return;
  const gap = 4;
  const edge = 8;
  const width = Math.min(box.offsetWidth || 220, window.innerWidth - edge * 2);
  const below = window.innerHeight - from.bottom - gap - edge;
  const up = below < Math.min(box.scrollHeight, 180) && from.top > below;
  box.style.left =
    Math.max(
      edge,
      Math.min(from.right - width, window.innerWidth - width - edge),
    ) + "px";
  box.style.top = up ? "auto" : from.bottom + gap + "px";
  box.style.bottom = up ? window.innerHeight - from.top + gap + "px" : "auto";
}
function entries() {
  return Array.from(
    menu.value?.querySelectorAll<HTMLElement>(
      "[role=menuitem]:not(:disabled)",
    ) ?? [],
  );
}
async function toggled(event: Event) {
  open.value = (event as ToggleEvent).newState === "open";
  if (!open.value) {
    const active = document.activeElement;
    if (!active || active === document.body || menu.value?.contains(active))
      button.value?.focus();
    return;
  }
  place();
  await nextTick();
  place();
  entries()[0]?.focus();
}
function move(event: KeyboardEvent) {
  const list = entries();
  const here = list.indexOf(document.activeElement as HTMLElement);
  const index = {
    ArrowDown: (here + 1) % list.length,
    ArrowUp: (here + list.length - 1) % list.length,
    Home: 0,
    End: list.length - 1,
  }[event.key];
  if (event.key === "Tab") return menu.value?.hidePopover();
  if (index === undefined) return;
  event.preventDefault();
  list[index]?.focus();
}
function pick(action: RowAction) {
  menu.value?.hidePopover();
  emit("pick", action.id);
}
</script>
<template>
  <button
    ref="button"
    type="button"
    class="row-more"
    aria-haspopup="menu"
    :aria-expanded="open"
    :aria-controls="id"
    :aria-label="label"
    :title="label"
    :popovertarget="id"
    :disabled="disabled || !props.actions.length"
    :data-testid="testid"
  >
    <Ellipsis :size="18" aria-hidden="true" />
  </button>
  <div
    :id="id"
    ref="menu"
    popover="auto"
    role="menu"
    class="row-menu"
    :aria-label="label"
    @beforetoggle="place"
    @toggle="toggled"
    @keydown="move"
  >
    <template v-for="(action, index) in actions" :key="action.id">
      <!-- What cannot be taken back stands apart from the rest. -->
      <div
        v-if="action.danger && index > 0 && !actions[index - 1].danger"
        role="separator"
        class="divider"
      ></div>
      <button
        type="button"
        role="menuitem"
        :class="{ danger: action.danger }"
        :title="action.title"
        :disabled="action.disabled"
        :data-testid="action.testid"
        @click="pick(action)"
      >
        {{ action.label }}
      </button>
    </template>
  </div>
</template>
<style scoped>
.row-more {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: none;
  color: #55585f;
  cursor: pointer;
}
.row-more:hover:not(:disabled),
.row-more[aria-expanded="true"] {
  background: #eeeef0;
  color: #1b1c20;
}
.row-more:disabled {
  color: #b4b6bc;
  cursor: default;
}
.row-more:focus-visible {
  outline: 3px solid #5790e7;
  outline-offset: 1px;
}
.row-menu {
  position: fixed;
  inset: auto;
  box-sizing: border-box;
  min-width: 200px;
  max-width: calc(100vw - 16px);
  margin: 0;
  padding: 4px;
  border: 1px solid #dedee2;
  border-radius: 10px;
  background: #fff;
  color: #1b1c20;
  box-shadow:
    0 10px 30px rgb(17 17 17 / 12%),
    0 1px 3px rgb(17 17 17 / 8%);
}
.row-menu:popover-open {
  display: grid;
}
.row-menu button {
  display: block;
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border: 0;
  border-radius: 7px;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  outline-offset: -2px;
}
.row-menu button:hover:not(:disabled),
.row-menu button:focus-visible {
  background: #f1f1f3;
}
.row-menu .divider {
  height: 1px;
  margin: 4px 6px;
  background: #ececef;
}
.row-menu .danger {
  color: #a4332b;
}
.row-menu .danger:hover:not(:disabled),
.row-menu .danger:focus-visible {
  background: #fdf1ef;
}
.row-menu button:disabled {
  color: #a3a5ab;
  cursor: default;
}
@media (forced-colors: active) {
  .row-menu {
    border-color: CanvasText;
  }
}
</style>

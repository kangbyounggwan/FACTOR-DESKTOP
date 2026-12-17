<script setup lang="ts">
// 설정 › AI 공급자 계정 › API 공급자: the user's own OpenAI-compatible API,
// MonoGPT's MonoRouter first. The key is typed here once and goes to the
// Rust side, which checks it against the API's model list and seals it for
// this Windows user and FACTOR account; it is never shown again. The page
// lists what is in use above what can be added: `part` "rows" gives the
// registered APIs as rows of the first list, "add" the row that adds one
// to the second. Each part opens its own form under its rows.
import { nextTick, onMounted, reactive, ref } from "vue";
import { Cloud, Plus } from "@lucide/vue";
import { apiIcon } from "./provider-icons";
import RowMenu, { type RowAction } from "./RowMenu.vue";
import {
  apiCopy,
  apiList,
  changeApis,
  loadApis,
  saveRequest,
  type ApiForm,
  type ApiProvider,
} from "./api-providers";
import "./account-design.css";

const props = defineProps<{ generation: number; part: "rows" | "add" }>();
// What is being worked on: a provider's id, "new", or nothing.
const busy = ref("");
const error = ref("");
const removing = ref("");
const form = reactive<ApiForm & { open: boolean }>({
  open: false,
  name: "",
  base: "",
  key: "",
  models: "",
});
const first = ref<HTMLInputElement>();
const keyField = ref<HTMLInputElement>();
const addButton = ref<HTMLButtonElement>();
const keep = ref<HTMLButtonElement[]>([]);
onMounted(() => {
  if (props.part === "rows") void loadApis(props.generation);
});

async function start(provider?: ApiProvider, focusKey = false) {
  error.value = "";
  removing.value = "";
  Object.assign(
    form,
    provider
      ? {
          open: true,
          id: provider.id,
          name: provider.name,
          base: provider.base,
          key: "",
          models: "",
        }
      : {
          open: true,
          id: undefined,
          name: apiCopy.preset.name,
          base: apiCopy.preset.base,
          key: "",
          models: "",
        },
  );
  await nextTick();
  (focusKey || !provider ? keyField.value : first.value)?.focus();
}
async function close() {
  form.open = false;
  form.key = "";
  error.value = "";
  await nextTick();
  addButton.value?.focus();
}
async function submit() {
  if (busy.value) return;
  busy.value = form.id ?? "new";
  error.value = "";
  const done = await changeApis(props.generation, saveRequest(form));
  // The key leaves this screen with the request, whatever came of it.
  form.key = "";
  busy.value = "";
  if (done.ok) await close();
  else error.value = done.error;
}
// A provider's menu: a new key, its models read again, or its removal,
// which the row asks about once more.
function actions(provider: ApiProvider): RowAction[] {
  return [
    {
      id: "rekey",
      label: apiCopy.rekey,
      testid: "api-edit-" + provider.id,
    },
    {
      id: "refresh",
      label: apiCopy.refresh,
      testid: "api-refresh-" + provider.id,
    },
    {
      id: "remove",
      label: apiCopy.remove,
      title: apiCopy.removeTitle,
      testid: "api-remove-" + provider.id,
      danger: true,
    },
  ];
}
function picked(provider: ApiProvider, action: string) {
  if (action === "rekey") void start(provider, true);
  else if (action === "refresh") void act(provider, "refresh");
  else if (action === "remove") void act(provider, "remove");
}
async function act(provider: ApiProvider, kind: "refresh" | "remove") {
  if (busy.value) return;
  if (kind === "remove" && removing.value !== provider.id) {
    removing.value = provider.id;
    // The question takes the focus, its safe answer first.
    await nextTick();
    keep.value[0]?.focus();
    return;
  }
  busy.value = provider.id;
  error.value = "";
  const done = await changeApis(props.generation, { kind, id: provider.id });
  busy.value = "";
  removing.value = "";
  if (!done.ok) error.value = done.error;
}
</script>
<template>
  <template v-if="part === 'rows'">
    <li
      v-for="provider in apiList"
      :key="provider.id"
      class="api"
      :data-testid="'api-row-' + provider.id"
    >
      <span class="mark" aria-hidden="true"
        ><img
          v-if="apiIcon(provider.base)"
          class="brand"
          :src="apiIcon(provider.base)"
          alt="" /><Cloud v-else :size="18"
      /></span>
      <div class="about">
        <h4>{{ provider.name }}</h4>
        <p class="meta">
          <span class="account-status" data-state="connected">{{
            apiCopy.connected
          }}</span>
          <span class="summary" :data-testid="'api-summary-' + provider.id"
            >{{ apiCopy.models(provider.models.length) }} ·
            {{ provider.base }}</span
          >
        </p>
      </div>
      <div class="actions">
        <RowMenu
          :actions="actions(provider)"
          :label="apiCopy.more(provider.name)"
          :testid="'api-menu-' + provider.id"
          :disabled="!!busy"
          @pick="picked(provider, $event)"
        />
      </div>
      <div
        v-if="removing === provider.id"
        class="confirm"
        role="group"
        :aria-label="apiCopy.removeAsk(provider.name)"
        :data-testid="'api-confirm-' + provider.id"
        @keydown.esc.prevent="removing = ''"
      >
        <p>{{ apiCopy.removeAsk(provider.name) }}</p>
        <button
          ref="keep"
          type="button"
          class="account-tonal"
          :data-testid="'api-remove-cancel-' + provider.id"
          @click="removing = ''"
        >
          {{ apiCopy.cancel }}
        </button>
        <button
          type="button"
          class="remove"
          :data-testid="'api-remove-confirm-' + provider.id"
          :disabled="!!busy"
          @click="act(provider, 'remove')"
        >
          {{ apiCopy.remove }}
        </button>
      </div>
    </li>
  </template>
  <li v-else class="api" data-testid="api-add-row">
    <span class="mark add" aria-hidden="true"><Plus :size="18" /></span>
    <div class="about">
      <h4>{{ apiCopy.addTitle }}</h4>
      <p class="meta">
        <span class="summary">{{ apiCopy.addDetail }}</span>
      </p>
    </div>
    <div class="actions">
      <button
        ref="addButton"
        type="button"
        class="account-tonal"
        data-testid="api-add"
        :title="apiList.length >= 4 ? apiCopy.full : undefined"
        :disabled="!!busy || form.open || apiList.length >= 4"
        @click="start()"
      >
        {{ apiCopy.add }}
      </button>
    </div>
  </li>
  <li v-if="form.open" class="sheet">
    <form
      class="form"
      data-testid="api-form"
      :aria-label="form.id ? apiCopy.edit : apiCopy.addTitle"
      @submit.prevent="submit"
      @keydown.esc.prevent="close"
    >
      <label>
        <span>{{ apiCopy.label.name }}</span>
        <input
          ref="first"
          v-model="form.name"
          maxlength="40"
          spellcheck="false"
          data-testid="api-name"
          required
        />
      </label>
      <label>
        <span>{{ apiCopy.label.base }}</span>
        <input
          v-model="form.base"
          type="url"
          maxlength="300"
          spellcheck="false"
          data-testid="api-base"
          required
        />
      </label>
      <label>
        <span>{{ apiCopy.label.key }}</span>
        <input
          ref="keyField"
          v-model="form.key"
          type="password"
          autocomplete="off"
          maxlength="512"
          spellcheck="false"
          :placeholder="form.id ? apiCopy.label.keep : ''"
          :required="!form.id"
          data-testid="api-key"
        />
      </label>
      <label>
        <span>{{ apiCopy.label.models }}</span>
        <input
          v-model="form.models"
          spellcheck="false"
          :placeholder="apiCopy.label.modelsHint"
          data-testid="api-models"
        />
      </label>
      <p v-if="error" class="error" role="alert" data-testid="api-error">
        {{ error }}
      </p>
      <div class="form-buttons">
        <button
          type="button"
          class="account-tonal"
          data-testid="api-cancel"
          :disabled="!!busy"
          @click="close"
        >
          {{ apiCopy.cancel }}
        </button>
        <button
          type="submit"
          class="account-primary"
          data-testid="api-save"
          :disabled="!!busy"
        >
          {{ busy ? apiCopy.saving : apiCopy.save }}
        </button>
      </div>
    </form>
  </li>
  <li v-else-if="error" class="sheet">
    <p class="error" role="alert" data-testid="api-error">{{ error }}</p>
  </li>
</template>
<style scoped>
/* One row, as the page's other rows: the mark, the name over its state and
   what it holds, the menu. */
.api {
  --account-line: var(--line, #e8e9ec);
  --account-muted: var(--muted, #666a72);
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px 14px;
  min-height: 68px;
  padding: 12px 16px 12px 20px;
  border-top: 1px solid var(--account-line);
  color: #25262a;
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
/* Adding is a place still empty: its mark is drawn, not filled. */
.mark.add {
  border-style: dashed;
  border-color: #c9cbd1;
  color: #55585f;
}
.mark .brand {
  width: 20px;
  height: 20px;
  object-fit: contain;
}
.about {
  min-width: 0;
}
h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.45;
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
/* Removing asks in the row itself, its safe answer first. */
.confirm {
  grid-column: 2 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 9px 10px 9px 12px;
  border-radius: 9px;
  background: #fdf4f2;
}
.confirm p {
  flex: 1 1 220px;
  margin: 0;
  color: #7c2d26;
  font-size: 13px;
  line-height: 1.55;
}
.remove {
  min-height: 32px;
  padding: 5px 12px;
  border: 0;
  border-radius: 8px;
  background: #b03a2e;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.remove:hover:not(:disabled) {
  background: #962f25;
}
.remove:disabled {
  opacity: 0.5;
  cursor: default;
}
.remove:focus-visible {
  outline: 3px solid #5790e7;
  outline-offset: 2px;
}
/* The form opens under its part's rows. */
.sheet {
  padding: 0 16px 16px 70px;
}
.form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 14px;
  padding: 14px;
  border: 1px solid #ececef;
  border-radius: 10px;
  background: #fafafb;
}
label {
  display: grid;
  gap: 4px;
  min-width: 0;
}
label span {
  color: #43464d;
  font-size: 12.5px;
  font-weight: 600;
}
input {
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
input:focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: -1px;
}
/* The key is typed once and never shown, not even by the browser's eye. */
input[type="password"]::-ms-reveal,
input[type="password"]::-ms-clear {
  display: none;
}
.error {
  grid-column: 1 / -1;
  margin: 0;
  color: #a3332d;
  font-size: 13px;
  line-height: 1.6;
}
.form-buttons {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.form-buttons .account-primary {
  min-height: 32px;
  padding: 5px 12px;
  border-radius: 8px;
}
@container providers (max-width: 520px) {
  .sheet {
    padding-left: 16px;
  }
  .form {
    grid-template-columns: minmax(0, 1fr);
  }
  .confirm {
    grid-column: 1 / -1;
  }
}
</style>

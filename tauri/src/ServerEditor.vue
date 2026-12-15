<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId } from "vue";
import type { Entry } from "./api";
import { checkServer } from "./mcp-input";
import PluginDialog from "./PluginDialog.vue";
import type { PluginPrompt } from "./plugin-dialog";
const props = defineProps<{
  names: string[];
  initial: { name: string; endpoint: string; service?: string };
}>();
const emit = defineEmits<{ save: [entry: Entry]; dismiss: [] }>();
const draft = reactive({
  name: props.initial.name,
  path: props.initial.endpoint,
  args: "[]",
  type: "http" as "http" | "stdio",
});
const prompt = computed<PluginPrompt>(() => ({
  step: "server-add",
  tone: "info",
  wide: true,
  service:
    draft.type === "http" && draft.path === props.initial.endpoint
      ? props.initial.service
      : undefined,
  title: "MCP 서버 추가",
  description:
    "이 화면에서만 연결 정보를 유지합니다. 저장한 뒤 직접 연결할 수 있습니다.",
  primary: "저장",
  secondary: "취소",
}));
const errorId = useId();
const error = ref<{ field: string; error: string }>();
const nameField = ref<HTMLInputElement>(),
  pathField = ref<HTMLInputElement>(),
  argsField = ref<HTMLTextAreaElement>();
function save() {
  const checked = checkServer(draft, props.names);
  if ("entry" in checked) {
    emit("save", checked.entry);
    return;
  }
  error.value = checked;
  void nextTick(() =>
    ({ name: nameField, path: pathField, args: argsField })[
      checked.field
    ].value?.focus(),
  );
}
function changeTransport() {
  draft.path = "";
  draft.args = "[]";
  error.value = undefined;
}
function submit(event: KeyboardEvent) {
  if (!event.isComposing && !event.repeat) save();
}
</script>
<template>
  <PluginDialog :view="prompt" @dismiss="emit('dismiss')" @primary="save">
    <label class="plugin-dialog-field"
      ><span>이름</span>
      <input
        ref="nameField"
        data-initial-focus
        v-model="draft.name"
        required
        maxlength="48"
        placeholder="서버 이름"
        autocomplete="off"
        :aria-invalid="error?.field === 'name'"
        :aria-describedby="error?.field === 'name' ? errorId : undefined"
        @input="error = undefined"
        @keydown.enter.prevent="submit"
      />
    </label>
    <label class="plugin-dialog-field"
      ><span>연결 방식</span>
      <select v-model="draft.type" @change="changeTransport">
        <option value="http">Streamable HTTP</option>
        <option value="stdio">로컬 프로그램 · STDIO</option>
      </select>
    </label>
    <label class="plugin-dialog-field">
      <span>{{ draft.type === "http" ? "HTTPS 주소" : "실행 파일 경로" }}</span>
      <input
        ref="pathField"
        v-model="draft.path"
        required
        autocomplete="off"
        spellcheck="false"
        :placeholder="
          draft.type === 'http'
            ? 'https://example.com/mcp'
            : 'C:\\MCP\\server.exe'
        "
        :aria-invalid="error?.field === 'path'"
        :aria-describedby="error?.field === 'path' ? errorId : undefined"
        @input="error = undefined"
        @keydown.enter.prevent="submit"
      />
    </label>
    <label v-if="draft.type === 'stdio'" class="plugin-dialog-field">
      <span>실행 인수 (JSON 배열)</span>
      <textarea
        ref="argsField"
        v-model="draft.args"
        autocomplete="off"
        spellcheck="false"
        :aria-invalid="error?.field === 'args'"
        :aria-describedby="error?.field === 'args' ? errorId : undefined"
        @input="error = undefined"
      ></textarea>
    </label>
    <p v-if="error" class="plugin-dialog-error" :id="errorId" role="alert">
      {{ error.error }}
    </p>
    <p class="plugin-dialog-hint">주소와 인수에 비밀번호나 키를 넣지 마세요.</p>
  </PluginDialog>
</template>

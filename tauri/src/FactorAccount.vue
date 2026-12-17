<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  ref,
  useId,
  watch,
} from "vue";
import { CircleUserRound } from "@lucide/vue";
import {
  clearSaveError,
  factorProfile,
  loadProfile,
  openProfile,
  profileChanges,
  profileErrors,
  saveProfile,
  type ProfileFields,
} from "./factor-profile";

const props = defineProps<{
  email: string;
  provider: string;
  busy: boolean;
  generation: number;
}>();
const emit = defineEmits<{ logout: [] }>();
const id = useId();
const asking = ref(false);
// After the answer the question stays put for a moment, so a second press
// cannot land on whatever would slide into its place.
const sent = ref(false);
let settle: ReturnType<typeof setTimeout> | undefined;
async function close() {
  clearTimeout(settle);
  const focused = !!keepBox.value?.contains(document.activeElement);
  asking.value = sent.value = false;
  await nextTick();
  if (focused) trigger.value?.focus();
}
const keepBox = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const keep = ref<HTMLButtonElement>();

async function ask() {
  if (props.busy) return;
  asking.value = true;
  await nextTick();
  keep.value?.focus();
}
async function cancel() {
  asking.value = false;
  await nextTick();
  trigger.value?.focus();
}
function confirm() {
  if (!asking.value || sent.value || props.busy) return;
  sent.value = true;
  emit("logout");
  settle = setTimeout(() => !props.busy && close(), 700);
}
// Work started elsewhere withdraws the question instead of leaving it armed;
// our own request keeps it until that work ends.
watch(
  () => props.busy,
  (busy) => {
    if (busy ? !sent.value : sent.value) void close();
  },
);

const inputs = [
  { key: "name", label: "이름", limit: 40, mode: "text" },
  { key: "phone", label: "연락처", limit: 20, mode: "tel" },
  { key: "jobTitle", label: "직무", limit: 64, mode: "text" },
] as const;
type Key = (typeof inputs)[number]["key"];
// Another login's value is never shown, not even for one frame.
const profile = computed(() =>
  factorProfile.generation === props.generation
    ? factorProfile.profile
    : undefined,
);
const initial = computed(
  () =>
    [...(profile.value?.name || props.email).trim()][0]?.toUpperCase() ?? "",
);
// An account without a FACTOR work profile keeps a name only.
const fields = computed(() =>
  profile.value?.source === "profile" ? inputs : inputs.slice(0, 1),
);
const unlinked = "연락처 · 직무는 소속 연결 후 설정 가능";
const editing = ref(false);
const draft = reactive<ProfileFields>({ name: "", phone: "", jobTitle: "" });
// Only what differs from the stored value is checked and saved.
const changes = computed(() =>
  profile.value ? profileChanges(draft, profile.value) : {},
);
const problems = computed(() =>
  profileErrors(changes.value, profile.value?.source ?? "account"),
);
const problem = (key: Key) => problems.value[key];
const locked = computed(() => props.busy || factorProfile.saving);
const saved = ref(false);
let fade: ReturnType<typeof setTimeout> | undefined;
const form = ref<HTMLFormElement>();
const editButton = ref<HTMLButtonElement>();

async function edit() {
  if (!profile.value || props.busy) return;
  // The form starts from a current value: a read in flight is waited for, and
  // an old value is read again first.
  const from = document.activeElement;
  await openProfile(props.generation);
  const now = profile.value;
  if (!now || props.busy) return;
  // That read can take seconds. The form does not open under someone who has
  // gone on to another control or to the logout question in the meantime.
  const at = document.activeElement;
  if (asking.value || (at !== from && at !== document.body)) return;
  for (const { key } of inputs) draft[key] = now[key];
  clearTimeout(fade);
  saved.value = false;
  clearSaveError();
  editing.value = true;
  await nextTick();
  form.value?.querySelector("input")?.focus();
}
async function leave() {
  const focused = !!form.value?.contains(document.activeElement);
  editing.value = false;
  clearSaveError();
  await nextTick();
  if (focused) editButton.value?.focus();
}
function escape(event: KeyboardEvent) {
  // The first Escape of an IME composition only cancels that composition.
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  event.stopPropagation();
  if (!factorProfile.saving) void leave();
}
async function submit() {
  if (!profile.value || locked.value) return;
  // Enter can arrive while an IME still composes the last syllable.
  for (const input of form.value?.querySelectorAll("input") ?? [])
    draft[input.name as Key] = input.value;
  if (Object.keys(problems.value).length) {
    await nextTick();
    form.value
      ?.querySelector<HTMLInputElement>('[aria-invalid="true"]')
      ?.focus();
    return;
  }
  if (!Object.keys(changes.value).length) return leave();
  if (!(await saveProfile(props.generation, changes.value))) return;
  await leave();
  saved.value = true;
  fade = setTimeout(() => (saved.value = false), 3000);
}
watch(profile, (now, old) => {
  if (!now) editing.value = false;
  // A field the user has not changed follows the value that was read again.
  else if (editing.value && old)
    for (const { key } of inputs)
      if (draft[key].trim() === old[key]) draft[key] = now[key];
});
// Started before the first render, so the card never opens on a failure.
void openProfile(props.generation);
onBeforeUnmount(() => {
  clearTimeout(settle);
  clearTimeout(fade);
  clearSaveError();
});
</script>
<template>
  <section
    class="factor-account"
    data-testid="factor-account"
    :aria-labelledby="id + '-title'"
  >
    <div class="row">
      <span class="avatar" aria-hidden="true">
        <template v-if="initial">{{ initial }}</template>
        <CircleUserRound v-else :size="24" />
      </span>
      <div class="who">
        <h3
          :id="id + '-title'"
          :class="{ unnamed: profile && !profile.name }"
          data-testid="factor-name"
        >
          {{ profile ? profile.name || "이름 미입력" : "FACTOR 계정" }}
        </h3>
        <p class="email" data-testid="factor-email-address">
          {{ email || "이메일 정보 없음" }}
        </p>
        <p v-if="provider" class="method">로그인 방법 · {{ provider }}</p>
      </div>
      <button
        v-if="!asking"
        ref="trigger"
        type="button"
        class="secondary"
        data-testid="factor-logout"
        :disabled="busy"
        @click="ask"
      >
        로그아웃
      </button>
    </div>
    <div
      v-if="asking"
      ref="keepBox"
      class="ask"
      role="group"
      :aria-labelledby="id + '-ask'"
      :aria-describedby="id + '-effect'"
      @keydown.esc.stop.prevent="cancel"
    >
      <div>
        <strong :id="id + '-ask'">로그아웃할까요?</strong>
        <p :id="id + '-effect'">
          이 창의 대화와 초안, 저장하지 않은 할 일이 지워지고 회사 연결이
          종료됩니다.
        </p>
      </div>
      <div class="buttons">
        <button
          ref="keep"
          type="button"
          class="secondary"
          :disabled="sent"
          @click="cancel"
        >
          취소
        </button>
        <button
          type="button"
          class="secondary out"
          data-testid="factor-logout-confirm"
          :aria-disabled="sent"
          @click="confirm"
        >
          로그아웃
        </button>
      </div>
    </div>
    <div
      class="profile"
      role="group"
      data-testid="factor-profile"
      :aria-labelledby="id + '-profile'"
    >
      <div class="head">
        <h4 :id="id + '-profile'">프로필</h4>
        <span
          v-if="saved"
          class="done"
          role="status"
          data-testid="factor-profile-saved"
          >저장됨</span
        >
        <button
          v-if="profile && !editing"
          ref="editButton"
          type="button"
          class="secondary"
          data-testid="factor-profile-edit"
          :disabled="busy || factorProfile.loading"
          @click="edit"
        >
          수정
        </button>
      </div>
      <form
        v-if="profile && editing"
        ref="form"
        novalidate
        data-testid="factor-profile-form"
        @submit.prevent="submit"
        @keydown.esc="escape"
      >
        <div v-for="field in fields" :key="field.key" class="field">
          <label :for="id + '-' + field.key">{{ field.label }}</label>
          <div>
            <input
              :id="id + '-' + field.key"
              v-model="draft[field.key]"
              type="text"
              :name="field.key"
              :inputmode="field.mode"
              :maxlength="field.limit"
              autocomplete="off"
              spellcheck="false"
              :disabled="locked"
              :aria-invalid="problem(field.key) ? 'true' : undefined"
              :aria-describedby="
                problem(field.key)
                  ? id + '-' + field.key + '-problem'
                  : undefined
              "
              :data-testid="'factor-profile-' + field.key"
            />
            <p
              v-if="problem(field.key)"
              :id="id + '-' + field.key + '-problem'"
              class="problem"
              :data-testid="'factor-profile-' + field.key + '-problem'"
            >
              {{ problem(field.key) }}
            </p>
          </div>
        </div>
        <p
          v-if="profile.source === 'account'"
          class="note"
          data-testid="factor-profile-hint"
        >
          {{ unlinked }}
        </p>
        <p
          v-if="factorProfile.saveError"
          class="problem failed"
          role="alert"
          data-testid="factor-profile-save-error"
        >
          {{ factorProfile.saveError }}
        </p>
        <div class="buttons">
          <button
            type="button"
            class="secondary"
            data-testid="factor-profile-cancel"
            :disabled="factorProfile.saving"
            @click="leave"
          >
            취소
          </button>
          <button
            type="submit"
            class="secondary go"
            data-testid="factor-profile-save"
            :disabled="locked"
          >
            {{ factorProfile.saving ? "저장 중" : "저장" }}
          </button>
        </div>
      </form>
      <template v-else-if="profile">
        <dl>
          <div v-for="field in fields" :key="field.key" class="field">
            <dt>{{ field.label }}</dt>
            <dd
              :class="{ empty: !profile[field.key] }"
              :data-testid="'factor-profile-' + field.key + '-value'"
            >
              {{ profile[field.key] || "미입력" }}
            </dd>
          </div>
        </dl>
        <p
          v-if="profile.source === 'account'"
          class="note"
          data-testid="factor-profile-hint"
        >
          {{ unlinked }}
        </p>
      </template>
      <p
        v-else-if="factorProfile.loading"
        class="note"
        role="status"
        data-testid="factor-profile-loading"
      >
        프로필 확인 중
      </p>
      <div v-else class="unread">
        <p role="alert" data-testid="factor-profile-error">
          {{ factorProfile.error || "프로필을 불러오지 못했습니다." }}
        </p>
        <button
          type="button"
          class="secondary"
          data-testid="factor-profile-retry"
          :disabled="busy"
          @click="loadProfile(generation)"
        >
          다시 시도
        </button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.factor-account {
  padding-block: 2px 18px;
  color: #1b1c20;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
}
.avatar {
  flex: none;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: #ececee;
  color: #34363b;
  font-size: 17px;
  font-weight: 650;
  line-height: 1;
  user-select: none;
}
.who {
  flex: 1;
  min-width: 145px;
  overflow-wrap: anywhere;
}
h3 {
  font-size: 17px;
  line-height: 1.5;
  font-weight: 650;
}
.unnamed {
  color: #74777f;
  font-weight: 550;
}
p {
  margin: 0;
  color: #62656e;
  font-size: 14px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.email {
  color: #34363b;
}
.method {
  font-size: 13px;
}
button {
  flex: none;
  min-height: 36px;
  white-space: nowrap;
}
.ask {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px 16px;
  margin-top: 12px;
  padding: 12px 14px;
  border: 1px solid var(--nav-line, #e5e5e5);
  border-radius: 10px;
}
.ask > div:first-child {
  flex: 1 1 240px;
  min-width: 0;
}
.ask strong {
  font-size: 14px;
  font-weight: 650;
}
.ask p {
  font-size: 13px;
  line-height: 1.6;
}
.buttons {
  display: flex;
  gap: 8px;
}
.out,
.out:hover {
  border-color: #e3b3ae;
  color: #a3332d;
}
.out:hover {
  background: #fdf3f2;
}
.out[aria-disabled="true"] {
  opacity: 0.5;
  cursor: default;
}

.profile {
  --label: 76px;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--nav-line, #e5e5e5);
}
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 32px;
  margin-bottom: 4px;
}
h4 {
  flex: 1;
  font-size: 14px;
  line-height: 1.5;
  font-weight: 620;
}
.head button {
  min-height: 32px;
  padding-block: 4px;
}
.done {
  color: #146956;
  font-size: 13px;
  font-weight: 550;
}
dl {
  display: block;
  margin: 0;
}
.field {
  display: grid;
  grid-template-columns: var(--label) minmax(0, 1fr);
  align-items: baseline;
  gap: 4px 12px;
  padding: 6px 0;
}
dt,
label {
  color: #62656e;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.7;
}
dd {
  margin: 0;
  font-size: 14px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.empty {
  color: #8a8d95;
}
form .field {
  align-items: start;
  padding: 5px 0;
}
label {
  padding-top: 7px;
}
input {
  max-width: 340px;
  height: 36px;
  margin: 0;
  padding: 0 10px;
  border: 1px solid #d6d9de;
  border-radius: 8px;
  color: #18191d;
  font-size: 14px;
}
input:focus {
  border-color: #5790e7;
  outline: 2px solid #5790e7;
  outline-offset: -1px;
}
input:disabled {
  background: #f6f6f7;
  color: #62656e;
}
input[aria-invalid="true"]:not(:focus) {
  border-color: #cf6d65;
}
.problem,
.unread p {
  color: #a3332d;
  font-size: 13px;
  line-height: 1.6;
}
.field .problem {
  margin-top: 4px;
}
.failed,
form .buttons {
  margin-left: calc(var(--label) + 12px);
}
.failed {
  margin-top: 4px;
}
form .buttons {
  margin-top: 10px;
}
.go:not(:disabled) {
  border-color: #1c1c1f;
  background: #1c1c1f;
  color: #fff;
}
.go:not(:disabled):hover {
  background: #34353a;
  color: #fff;
}
.note {
  font-size: 13px;
  line-height: 1.6;
}
dl + .note,
.field + .note {
  margin-top: 6px;
}
.unread {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
}
.unread p {
  flex: 1 1 220px;
}
.unread button {
  min-height: 32px;
  padding-block: 4px;
}
/* A narrow pane stacks each label over its value. */
@container settings (max-width: 380px) {
  .field {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
  label {
    padding-top: 0;
  }
  input {
    max-width: none;
  }
  .failed,
  form .buttons {
    margin-left: 0;
  }
}
</style>

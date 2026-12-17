<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  FileKey2,
  LogIn,
  PanelRightClose,
  RefreshCw,
  X,
  Zap,
} from "@lucide/vue";
import { dayOf } from "../today";
import { addressOk, type Skill } from "./model";
import {
  buildAutomation,
  classify,
  dialogNote,
  formOf,
  live,
  loginFor,
  loginsText,
  markNotes,
  marks,
  programsOf,
  repeats,
  scheduleOf,
  tally,
  tallyText,
  targetOf,
  type Logins,
} from "./automation";
import type { Studio } from "./store";

const props = defineProps<{ studio: Studio; skill: Skill; active: boolean }>();
const emit = defineEmits<{ close: []; created: [] }>();
const store = props.studio,
  s = store.state,
  runs = store.runs;
const dialog = ref<HTMLDialogElement>();
const form = reactive(formOf(props.skill, new Date()));
const problem = ref(""),
  note = ref("");
const programs = computed(() => programsOf(props.skill));
const program = computed(() => programs.value[0]);
// Each step's mark by its name, with what a dialog that asks a question
// changes at run time.
const rows = computed(() =>
  props.skill.steps.map((step) => ({
    action: step.action,
    kind: classify(step),
    dialog: dialogNote(step),
  })),
);
const count = computed(() => tally(props.skill.steps));
// The marks the steps carry, each told once beside the list.
const kinds = computed(() =>
  (["auto", "risky", "manual", "note"] as const).filter((kind) =>
    rows.value.some((row) => row.kind === kind),
  ),
);
const target = computed(() => targetOf(props.skill, form));
const running = computed(() => !!runs.state.run || live(runs.state.live));
const today = () => dayOf(new Date());

// How the sign-in information file stands. Only names and places arrive
// here: the id and the password stay in the file and in the native side.
const sign = reactive({
  logins: undefined as Logins | undefined,
  state: "checking" as "checking" | "known" | "failed",
});
const entry = computed(() => loginFor(sign.logins, target.value));
const signText = computed(() =>
  sign.state === "checking"
    ? "로그인 정보 확인 중"
    : loginsText(sign.logins, target.value),
);
const signMark = computed(() =>
  sign.state !== "known"
    ? sign.state
    : sign.logins?.state === "refused"
      ? "refused"
      : entry.value
        ? "ready"
        : "none",
);
let checks = 0;
async function check(open = false) {
  const turn = ++checks;
  const logins = await runs.logins(open);
  if (turn !== checks) return;
  sign.logins = logins;
  sign.state = logins ? "known" : "failed";
}
// The switch holds only while the file has an entry for this place.
watch(entry, (found) => {
  if (!found) form.signIn = false;
});
// Back from Notepad: what was saved there counts at once.
const refocus = () => {
  if (dialog.value?.open) void check();
};

// 미리 로그인 opens the start address in the FACTOR browser docked beside
// this dialog. The pane closes with the dialog, or here.
const preview = computed(() => runs.state.preview);
const opening = computed(
  () => !!preview.value && preview.value.opened === undefined,
);
const failed = "FACTOR 브라우저 열기 실패 · 실행 중인 자동화 종료 후 다시 시도";
function early() {
  if (preview.value?.opened) {
    runs.closePreview();
    note.value = "";
  } else note.value = runs.preview(form.address.trim()) ? "" : failed;
}
watch(
  () => preview.value?.opened,
  (opened) => {
    if (opened !== undefined)
      note.value = opened
        ? "FACTOR 브라우저 열림 · 로그인 후 이 창에서 계속"
        : failed;
  },
);
async function create() {
  if (s.busy) return;
  const { library, error } = buildAutomation(
    store.db,
    props.skill,
    form,
    new Date(),
  );
  if (!library) {
    problem.value = error;
    return;
  }
  if (!(await store.save(library))) {
    problem.value = s.alert || s.error || "자동화 저장 실패";
    return;
  }
  dialog.value?.close();
  emit("created");
}
watch(form, () => {
  problem.value = "";
});
watch(
  () => form.address,
  () => {
    note.value = "";
  },
);
watch(
  () => props.active,
  (on) => {
    if (!on) dialog.value?.close();
  },
);
onMounted(() => {
  dialog.value?.showModal();
  window.addEventListener("focus", refocus);
  void check();
});
onBeforeUnmount(() => {
  window.removeEventListener("focus", refocus);
  runs.closePreview();
});
</script>
<template>
  <dialog
    ref="dialog"
    class="sk-modal sk-wide"
    aria-labelledby="automation-title"
    data-testid="automation-dialog"
    @close="emit('close')"
    @cancel="s.busy && $event.preventDefault()"
  >
    <button
      class="sk-round sk-close"
      aria-label="닫기"
      :disabled="s.busy"
      @click="dialog?.close()"
    >
      <X />
    </button>
    <h2 id="automation-title">자동화 만들기</h2>
    <p class="sk-muted" data-testid="automation-skill">
      ‘{{ skill.name }}’ · {{ skill.dept }} · {{ skill.steps.length }}단계
    </p>
    <form novalidate @submit.prevent="create">
      <fieldset :disabled="s.busy">
        <div class="columns">
          <div class="choices">
            <label class="sk-field"
              >이름<input
                v-model="form.name"
                maxlength="60"
                data-testid="automation-name"
            /></label>
            <div
              class="sk-field"
              role="group"
              aria-labelledby="automation-where"
            >
              <span id="automation-where">실행 위치</span>
              <div class="sk-switch">
                <button
                  type="button"
                  data-testid="automation-browser"
                  :aria-pressed="form.where === 'browser'"
                  :disabled="programs.length > 1"
                  @click="form.where = 'browser'"
                >
                  FACTOR 브라우저</button
                ><button
                  type="button"
                  data-testid="automation-program"
                  :aria-pressed="form.where === 'program'"
                  :disabled="!program"
                  @click="form.where = 'program'"
                >
                  PC 프로그램
                </button>
              </div>
              <p
                v-if="!program"
                class="sk-muted"
                data-testid="automation-no-program"
              >
                프로그램 정보가 없는 녹화 · 다시 녹화하면 선택 가능
              </p>
              <p
                v-else-if="programs.length > 1"
                class="sk-muted"
                data-testid="automation-several"
              >
                여러 프로그램을 오가는 업무 · PC 프로그램에서만 실행
              </p>
            </div>
            <template v-if="form.where === 'browser'">
              <label class="sk-field"
                >시작 주소<input
                  v-model="form.address"
                  type="url"
                  maxlength="300"
                  placeholder="https://"
                  spellcheck="false"
                  data-testid="automation-address"
              /></label>
              <div class="sk-actions early">
                <button
                  type="button"
                  class="sk-ghost"
                  data-testid="automation-open"
                  :disabled="
                    !preview?.opened &&
                    (!addressOk(form.address.trim()) || running || opening)
                  "
                  @click="early"
                >
                  <template v-if="preview?.opened"
                    ><PanelRightClose />브라우저 닫기</template
                  >
                  <template v-else><LogIn />미리 로그인</template>
                </button>
                <span
                  v-if="note"
                  class="sk-muted"
                  role="status"
                  data-testid="automation-open-note"
                  >{{ note }}</span
                >
              </div>
            </template>
            <div v-else-if="program" class="sk-field">
              <span>프로그램</span>
              <p
                v-for="one in programs"
                :key="one.file"
                class="place"
                data-testid="automation-program-name"
              >
                {{ one.name }}<small>{{ one.file }}</small>
              </p>
              <p
                v-if="programs.length > 1"
                class="sk-muted"
                data-testid="automation-programs"
              >
                단계마다 해당 프로그램 창으로 전환 · 실행 전 모두 열어 두기
              </p>
              <p class="sk-muted">실행 전 허용 창 표시 · 허용하면 시작</p>
            </div>
            <div
              class="sk-field"
              role="group"
              aria-labelledby="automation-sign"
              data-testid="automation-logins"
            >
              <div class="sign">
                <span id="automation-sign">자동 로그인</span>
                <div class="sk-actions">
                  <button
                    type="button"
                    class="sk-plain"
                    data-testid="logins-open"
                    @click="check(true)"
                  >
                    <FileKey2 />로그인 정보 파일 열기
                  </button>
                  <button
                    type="button"
                    class="sk-plain"
                    data-testid="logins-check"
                    @click="check()"
                  >
                    <RefreshCw />다시 확인
                  </button>
                </div>
              </div>
              <p
                class="standing"
                role="status"
                :data-state="signMark"
                data-testid="logins-status"
              >
                {{ signText }}
              </p>
              <label class="sk-toggle"
                ><input
                  v-model="form.signIn"
                  type="checkbox"
                  role="switch"
                  :disabled="!entry"
                  data-testid="automation-signin"
                />자동 로그인 사용</label
              >
            </div>
            <div
              class="sk-field"
              role="group"
              aria-labelledby="automation-when"
            >
              <span id="automation-when">일정</span>
              <div class="sk-switch">
                <button
                  v-for="(label, kind) in repeats"
                  :key="kind"
                  type="button"
                  :data-testid="'automation-repeat-' + kind"
                  :aria-pressed="form.repeat === kind"
                  @click="form.repeat = kind"
                >
                  {{ label }}
                </button>
              </div>
            </div>
            <div v-if="form.repeat !== 'manual'" class="when">
              <label class="sk-field"
                >시작일<input
                  v-model="form.start"
                  type="date"
                  :min="today()"
                  data-testid="automation-start"
              /></label>
              <label class="sk-field"
                >시각<input
                  v-model="form.time"
                  type="time"
                  data-testid="automation-time"
              /></label>
            </div>
            <p class="sk-muted" data-testid="automation-schedule">
              {{
                form.repeat === "manual"
                  ? "예약 화면의 ‘지금 실행’으로 시작"
                  : scheduleOf(form) + " · 첫 실행 " + form.start
              }}
            </p>
          </div>
          <div class="stages">
            <h3>단계</h3>
            <p class="counts" data-testid="automation-counts">
              자동 {{ count.auto }} · 확인 요청 {{ count.ask }} · 기록 없음
              {{ count.note }}
            </p>
            <p
              v-if="tallyText(count)"
              class="all-ask"
              data-testid="automation-all-ask"
            >
              {{ tallyText(count) }}
            </p>
            <dl class="legend" data-testid="automation-legend">
              <div v-for="kind in kinds" :key="kind">
                <dt class="sk-mark" :data-kind="kind">{{ marks[kind] }}</dt>
                <dd>{{ markNotes[kind] }}</dd>
              </div>
            </dl>
            <ol data-testid="automation-steps">
              <li v-for="(row, i) in rows" :key="i">
                <span class="order">{{ i + 1 }}</span><span class="action"
                  >{{ row.action
                  }}<small
                    v-if="row.dialog"
                    data-testid="automation-step-dialog"
                    >{{ row.dialog }}</small
                  ></span
                ><span
                  class="sk-mark"
                  :data-kind="row.kind"
                  :title="
                    row.dialog
                      ? markNotes[row.kind] + ' · ' + row.dialog
                      : markNotes[row.kind]
                  "
                  >{{ marks[row.kind]
                  }}<span class="sr-only">
                    · {{ markNotes[row.kind] }}</span
                  ></span
                >
              </li>
            </ol>
          </div>
        </div>
        <p
          v-if="problem"
          class="sk-error"
          role="alert"
          data-testid="automation-error"
        >
          {{ problem }}
        </p>
        <div class="sk-modal-actions">
          <button type="button" class="sk-plain" @click="dialog?.close()">
            취소</button
          ><button
            class="sk-primary"
            data-testid="automation-create"
            :disabled="s.busy || s.loading || !s.loaded"
          >
            <Zap />만들기
          </button>
        </div>
      </fieldset>
    </form>
  </dialog>
</template>
<style scoped>
/* Laid out by its own width: the dialog narrows beside the docked pane. */
form {
  container: automation / inline-size;
}
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr);
  gap: 0 28px;
  margin-top: 8px;
}
.choices > :first-child {
  margin-top: 8px;
}
.sk-field > span:first-child {
  font-weight: 560;
}
.sk-field .sk-switch {
  margin: 0;
}
.sk-field p {
  margin: 0;
  font-weight: 430;
}
.early {
  margin: -4px 0 14px;
}
.early span {
  flex: 1 1 160px;
}
.place {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  padding: 9px 12px;
  border-radius: 9px;
  background: #f6f6f7;
}
.place small {
  font-size: 13px;
  color: var(--sk-faint);
}
.standing {
  display: flex;
  align-items: baseline;
  gap: 8px;
  color: var(--sk-faint);
}
.standing::before {
  content: "";
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #b4b7bd;
  transform: translateY(-1px);
}
.standing[data-state="ready"] {
  color: #176249;
}
.standing[data-state="ready"]::before {
  background: #1f9d6c;
}
.standing:is([data-state="refused"], [data-state="failed"]) {
  color: #9a2f21;
}
.standing:is([data-state="refused"], [data-state="failed"])::before {
  background: #cc342a;
}
/* The file's two actions sit on the heading's row, so the form stays
   within a window of ordinary height. */
.sign {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0 10px;
  margin-bottom: -4px;
}
.sign .sk-actions {
  gap: 2px;
}
.sign .sk-plain {
  font-size: 13px;
  min-height: 30px;
  padding: 4px 8px;
}
.when {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.when .sk-field {
  margin: 0 0 8px;
}
.stages {
  min-width: 0;
  border-left: 1px solid var(--sk-line);
  padding: 8px 0 0 26px;
}
.counts {
  margin-top: 4px;
  font-size: 13px;
  color: var(--sk-faint);
  font-variant-numeric: tabular-nums;
}
.legend {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--sk-faint);
}
.legend div {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.legend dt {
  flex: none;
}
.legend dd {
  margin: 0;
  min-width: 0;
}
/* The actions stay in view on a short window: the form scrolls under them.
   A sticky box keeps clear of the dialog's padding; the footer takes it. */
.sk-modal-actions {
  position: sticky;
  bottom: calc(-1 * var(--pad));
  z-index: 1;
  margin: 20px calc(-1 * var(--pad)) calc(-1 * var(--pad));
  padding: 12px var(--pad) min(20px, var(--pad));
  border-top: 1px solid var(--sk-line);
  background: #fff;
}
.all-ask {
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 9px;
  background: #fff6e4;
  color: #804b0c;
  font-size: 13px;
}
ol {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  max-height: 430px;
  overflow: auto;
  scrollbar-width: thin;
}
li {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 8px 2px;
  font-size: 14px;
}
li + li {
  border-top: 1px solid var(--sk-line);
}
.order {
  flex: none;
  min-width: 18px;
  font-size: 13px;
  color: var(--sk-faint);
  font-variant-numeric: tabular-nums;
}
.action {
  flex: 1;
  min-width: 0;
}
.action small {
  display: block;
  margin-top: 2px;
  font-size: 12.5px;
  color: var(--sk-faint);
}
@container automation (max-width: 680px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .stages {
    border-left: 0;
    border-top: 1px solid var(--sk-line);
    padding: 16px 0 0;
    margin-top: 12px;
  }
  ol {
    max-height: 250px;
  }
}
</style>

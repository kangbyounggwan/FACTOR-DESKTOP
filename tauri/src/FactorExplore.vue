<script setup lang="ts">
// A disposable preview. Keep the login boundary intact. No account, Tauri
// command, schedule store, notifications or network client lives here.
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import {
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  CircleCheck,
  Plug,
  RotateCcw,
  UserRound,
} from "@lucide/vue";
import mark from "../favicon.png";
import { understandTask, type TaskSpec } from "./task-language";
import { dayOf } from "./today";
import TaskAction from "./TaskAction.vue";

const emit = defineEmits<{ exit: [login: boolean] }>();
const example = "오늘 회의 자료 검토를 할 일에 추가해 줘";
const entry = ref<HTMLInputElement>();
const back = ref<HTMLButtonElement>();
const result = ref<HTMLElement>();
const panel = ref<HTMLElement>();
const draft = ref("");
const shown = ref("");
const notice = ref("");
const item = ref<TaskSpec>();
const tasks = ref<(TaskSpec & { done: boolean })[]>([]);
const index = computed(() =>
  tasks.value.findIndex(
    (t) =>
      item.value &&
      t.title === item.value.title &&
      t.date === item.value.date &&
      t.time === item.value.time &&
      t.daily === item.value.daily,
  ),
);
const completed = computed(() => tasks.value.filter((t) => t.done).length);
const existing = ref(false);

function preview(line: string) {
  const intent = understandTask(line, new Date());
  notice.value = "";
  if (intent.kind === "pass" || intent.kind === "clarify") {
    notice.value =
      intent.kind === "clarify"
        ? intent.text
        : "둘러보기에서는 일정 추가를 체험할 수 있어요. 일반 질문은 로그인 후 이용해 주세요.";
    return false;
  }
  shown.value = line;
  item.value = intent.task;
  existing.value = index.value >= 0;
  return true;
}
function ask() {
  if (!draft.value.trim()) return;
  if (preview(draft.value.trim())) {
    draft.value = "";
    void nextTick(() => result.value?.focus());
  } else entry.value?.focus();
}
function suggest() {
  draft.value = example;
  entry.value?.focus();
  entry.value?.select();
}
function showTasks() {
  void nextTick(() => {
    const current = panel.value?.querySelector<HTMLButtonElement>(
      '[data-item="current"]',
    );
    (current ?? panel.value)?.focus();
  });
}
function add() {
  if (!item.value || index.value >= 0) return;
  if (tasks.value.length >= 10) {
    notice.value =
      "둘러보기에서 10개를 추가했어요. 로그인하면 내 일정을 관리할 수 있습니다.";
    return;
  }
  tasks.value.push({ ...item.value, done: !!item.value.record });
  showTasks();
}
function dismiss() {
  item.value = undefined;
  entry.value?.focus();
}
function when(task: TaskSpec) {
  const date =
    task.date === dayOf(new Date())
      ? "오늘"
      : task.date.slice(5).replace("-", "/");
  return [date, task.time, task.daily ? "매일" : ""]
    .filter(Boolean)
    .join(" · ");
}
function escape(e: KeyboardEvent) {
  if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) {
    e.preventDefault();
    emit("exit", false);
  }
}
onMounted(() => {
  preview(example);
  back.value?.focus({ preventScroll: true });
  window.addEventListener("keydown", escape);
});
onUnmounted(() => window.removeEventListener("keydown", escape));
</script>

<template>
  <main
    class="tour"
    aria-label="FACTOR Desktop 둘러보기"
    data-testid="factor-tour"
  >
    <header>
      <button
        ref="back"
        class="back"
        type="button"
        data-testid="tour-back"
        @click="emit('exit', false)"
      >
        <ArrowLeft :size="17" />돌아가기
      </button>
      <h1>둘러보기</h1>
      <button
        type="button"
        class="login"
        data-testid="tour-login"
        @click="emit('exit', true)"
      >
        로그인
      </button>
    </header>
    <div class="workspace-demo">
      <section class="trial" aria-label="업무 대화 예시">
        <div class="content">
          <h2>대화로 할 일을 정리해 보세요</h2>
          <p class="intro">
            예시 일정을 추가하거나 원하는 일정을 입력해 보세요.<br />둘러보기를
            닫으면 입력한 내용은 사라집니다.
          </p>
          <div
            v-if="item"
            ref="result"
            tabindex="-1"
            class="conversation-example"
            data-testid="tour-result"
          >
            <p class="ask">{{ shown }}</p>
            <div class="signature">
              <img :src="mark" alt="" width="20" height="20" />FACTOR
              <span>미리보기</span>
            </div>
            <TaskAction
              :key="shown"
              :task="item"
              :status="
                index < 0 ? 'proposed' : existing ? 'duplicate' : 'added'
              "
              :busy="false"
              error=""
              @add="add"
              @open="showTasks"
              @dismiss="dismiss"
            />
          </div>
        </div>
        <form autocomplete="off" @submit.prevent="ask">
          <p
            v-if="notice"
            class="notice"
            role="status"
            data-testid="tour-notice"
          >
            {{ notice }}
          </p>
          <div class="box">
            <input
              ref="entry"
              v-model="draft"
              autocomplete="off"
              data-testid="tour-input"
              aria-label="체험할 일정 입력"
              :maxlength="180"
              placeholder="예) 오늘 메모 정리를 할 일에 추가해 줘"
              @input="notice = ''"
            />
            <div class="commands">
              <button type="button" class="example" @click="suggest">
                <RotateCcw :size="14" />예시 넣기
              </button>
              <button
                type="submit"
                class="send"
                aria-label="일정 미리보기"
                data-testid="tour-send"
                :disabled="!draft.trim()"
              >
                <ArrowUp :size="18" />
              </button>
            </div>
          </div>
          <p class="fine">이 화면은 AI에 연결하거나 알림을 보내지 않습니다.</p>
        </form>
      </section>
      <aside ref="panel" tabindex="-1" aria-label="할 일 체험">
        <div class="heading">
          <h2>할 일 목록</h2>
          <span role="status" data-testid="tour-count"
            >{{ completed }} / {{ tasks.length }} 완료</span
          >
        </div>
        <p v-if="!tasks.length" class="empty">
          <CircleCheck :size="20" />일정을 추가하면 여기에서 완료 표시를 할 수
          있어요.
        </p>
        <ul v-else>
          <li v-for="(task, i) in tasks" :key="i">
            <button
              type="button"
              role="checkbox"
              :aria-checked="task.done"
              :data-item="index === i ? 'current' : undefined"
              data-testid="tour-task"
              @click="task.done = !task.done"
            >
              <span class="tick"><Check v-if="task.done" :size="13" /></span>
              <span
                ><b>{{ task.title }}</b
                ><small>{{ when(task) }}</small></span
              >
            </button>
          </li>
        </ul>
        <div class="learn">
          <h3>로그인 후 사용할 수 있는 기능</h3>
          <details>
            <summary>
              <UserRound :size="16" />대화 맞춤 설정<ChevronRight :size="14" />
            </summary>
            <p>
              등록된 부서와 직무, 관련 있는 내 질문을 답변에 참고합니다. 사용할
              항목은 계정 설정에서 선택할 수 있습니다.
            </p>
          </details>
          <details>
            <summary>
              <Plug :size="16" />기업 MCP 연결<ChevronRight :size="14" />
            </summary>
            <p>
              환경설정에서 회사가 승인한 서버에 별도로 인증한 뒤, 대화에서
              회사를 선택해 허용된 자료를 조회합니다.
            </p>
          </details>
        </div>
      </aside>
    </div>
  </main>
</template>

<style scoped>
.tour {
  height: calc(100dvh - 44px);
  display: flex;
  flex-direction: column;
  background: #fff;
  color: #1c1c1f;
  overflow: auto;
}
header,
.heading,
.signature,
.commands {
  display: flex;
  align-items: center;
}
header {
  padding: 3px 24px 14px;
  gap: 20px;
  border-bottom: 1px solid var(--line);
}
h1 {
  font-size: 16px;
}
.back,
.login {
  font-size: 14px;
  min-height: 34px;
  border-radius: 9px;
  padding: 0 12px;
}
.back {
  color: #595b61;
  margin-left: -9px;
}
.back:hover,
.example:hover,
li button:hover {
  background: #ededee;
  color: #18191d;
}
.login,
.send {
  color: #fff;
  background: #1c1c1f;
  margin-left: auto;
}
.login {
  padding: 0 18px;
}
.login:hover,
.send:enabled:hover {
  background: #36373b;
}
.workspace-demo {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--panel);
  flex: 1;
  min-height: 0;
}
.trial {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 28px;
  padding: clamp(26px, 6.5vh, 80px) clamp(24px, 4.5vw, 72px) 22px;
  overflow: auto;
}
.content,
form {
  width: 100%;
  max-width: 640px;
}
.content {
  margin-block: auto;
}
h2 {
  font-size: clamp(19px, 2vw, 24px);
  font-weight: 680;
  letter-spacing: -0.7px;
}
.intro {
  font-size: 14px;
  margin-top: 7px;
}
.conversation-example {
  margin-top: clamp(20px, 4vh, 48px);
  outline: none;
}
.ask {
  margin-left: auto;
  width: fit-content;
  max-width: 90%;
  border-radius: 23px;
  background: #1c1c1f;
  color: white;
  padding: 10px 17px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.signature {
  margin-top: 24px;
  gap: 7px;
  font-size: 14px;
  font-weight: 680;
}
.signature span {
  font-size: 12px;
  font-weight: 450;
  color: #686b74;
}
.notice {
  margin-bottom: 10px;
  font-size: 13px;
  color: #995314;
}
.box {
  padding: 12px 12px 10px 16px;
  border-radius: 21px;
  border: 1px solid #dcdde0;
  box-shadow: 0 3px 14px #11111108;
}
.box:focus-within {
  border-color: #8796ad;
}
.box input {
  font-size: 15px;
  padding: 0 2px;
  margin: 0 0 14px;
  min-height: 26px;
  border: none;
  outline: none;
}
.example {
  min-height: 30px;
  padding: 0 7px;
  border-radius: 7px;
  font-size: 13px;
  color: #595b61;
}
.send {
  width: 34px;
  height: 34px;
  border-radius: 50%;
}
.send:disabled {
  background: #dcdde1;
  opacity: 1;
}
.fine {
  margin-top: 9px;
  text-align: center;
  font-size: 12px;
}
aside {
  display: flex;
  flex-direction: column;
  padding: 22px 16px;
  background: var(--panel-bg);
  border-left: 1px solid var(--panel-line);
  overflow: auto;
  outline: none;
}
.heading {
  justify-content: space-between;
  gap: 8px;
}
.heading h2 {
  font-size: 16px;
}
.heading span,
h3 {
  font-size: 12px;
  color: #62656e;
}
.empty {
  font-size: 13px;
  padding: 24px 8px;
  line-height: 1.7;
  display: flex;
  gap: 10px;
}
ul {
  padding: 0;
  list-style: none;
}
li button {
  width: 100%;
  justify-content: flex-start;
  align-items: flex-start;
  padding: 10px 6px;
  border-radius: 8px;
  gap: 10px;
  overflow-wrap: anywhere;
}
li b {
  font-weight: 520;
}
.tick {
  width: 17px;
  height: 17px;
  margin-top: 2px;
  flex: none;
  display: grid;
  place-items: center;
  border: 1px solid #adb0b6;
  border-radius: 5px;
  background: #fff;
}
[aria-checked="true"] .tick {
  background: #1c1c1f;
  border-color: #1c1c1f;
  color: #fff;
}
[aria-checked="true"] b {
  text-decoration: line-through;
  color: #74777f;
}
.learn {
  margin-top: auto;
  padding-top: 16px;
  border-top: 1px solid #dedfe2;
}
h3 {
  font-weight: 520;
  margin: 0 0 8px;
}
summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  color: #28292d;
  font-weight: 520;
  list-style: none;
}
summary svg:last-child {
  margin-left: auto;
}
details[open] svg:last-child {
  transform: rotate(90deg);
}
details p {
  padding: 0 6px 10px 24px;
  font-size: 13px;
}
.tour :is(button, summary):focus-visible {
  outline: 2px solid #2156bd;
  outline-offset: 2px;
}
@media (max-width: 720px) {
  .workspace-demo {
    display: block;
  }
  .trial {
    padding: 24px 18px;
    gap: 18px;
  }
  aside {
    border-left: none;
    border-top: 1px solid var(--line);
    overflow: visible;
  }
  header {
    padding-inline: 16px;
    gap: 12px;
  }
  .ask {
    max-width: 100%;
  }
}
@media (max-height: 640px) and (min-width: 721px) {
  .trial {
    padding-block: 17px 11px;
    gap: 12px;
  }
  .signature {
    margin-top: 12px;
  }
  .intro {
    font-size: 13px;
  }
  .box input {
    margin-bottom: 7px;
  }
  .conversation-example {
    margin-top: 15px;
  }
}
</style>

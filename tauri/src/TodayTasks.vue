<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  CalendarClock,
  CalendarDays,
  Check,
  Plus,
  Pencil,
  Trash2,
  ChevronDown,
  LockKeyhole,
  Repeat,
  X,
} from "@lucide/vue";
import {
  maxTitle,
  pastSlot,
  taskTitle,
  type Todo,
  type TodayState,
} from "./today";
const props = defineProps<{
  state: TodayState;
  suggestions?: string[];
  web?: boolean;
}>();
const {
  items,
  pending,
  completed,
  draft,
  draftTime,
  draftDate,
  draftDaily,
  dateLabel,
  day,
  add,
  rename,
  toggle,
  remove,
  when,
  isDue,
  storageIssue,
  retry,
  saving,
  loading,
  scopeLabel,
} = props.state;
const box = ref<HTMLElement>();
const field = ref<HTMLInputElement>();
const timeField = ref<HTMLInputElement>();
const issue = ref("");
const info = ref("");
const editing = ref("");
const text = ref("");
const editTime = ref("");
const editDaily = ref(false);
const editDate = ref("");
let editFrom = "";
const dateField = ref<HTMLInputElement>();
const editIssue = ref("");
const deleting = ref("");
const expanded = ref(true);
const quickOpen = ref(true);
const flash = ref("");
const needTime = "매일 반복은 시간을 정해 주세요.";
const pastDate = "매일 반복의 시작일은 오늘 이후로 정해 주세요.";
const suggestions = computed(() =>
  (props.suggestions ?? [])
    .filter((title) => !items.value.some((item) => item.title === title))
    .slice(0, 3),
);
// A repeat created after today's time has passed starts tomorrow: it stays in
// state.pending but is not part of today's work or its numbers.
// So does anything dated after today, such as a plan made in the chat.
const startsLater = (item: Todo) => item.firstOn > day.value;
const active = computed(() => pending.value.filter((t) => !startsLater(t)));
const upcoming = computed(() => pending.value.filter(startsLater));
const total = computed(() => active.value.length + completed.value.length);
const groups = computed(() => [
  { key: "pending", title: "할 일", list: active.value },
  { key: "upcoming", title: "예정", list: upcoming.value },
  { key: "done", title: "완료", list: completed.value },
]);
const nextDay = computed(() => {
  const [y, m, d] = day.value.split("-").map(Number);
  const next = new Date(y, m - 1, d + 1);
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    next.getFullYear() +
    "-" +
    two(next.getMonth() + 1) +
    "-" +
    two(next.getDate())
  );
});
function dateText(date: string) {
  if (!date || date === day.value) return "오늘";
  if (date === nextDay.value) return "내일";
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  const text = m + "/" + d;
  return y === Number(day.value.slice(0, 4)) ? text : y + "/" + text;
}
// A dated row always names its day, even when it has no time.
const dayOfItem = (item: Todo) => when(item) || dateText(item.firstOn);
// Dated records keep the original date, including days before today.
const kept = (time: string, daily: boolean, date: string) =>
  daily || !!time || (!!date && date !== day.value);
const recording = computed(
  () =>
    !draftDaily.value &&
    pastSlot(draftDate.value, draftTime.value, props.state.now.value),
);
const recordHint = "지난 일정은 알림 없이 완료로 기록됩니다.";
function pick(input?: HTMLInputElement | null) {
  try {
    input?.showPicker();
  } catch {
    input?.focus();
  }
}
const clock = () => new Date().toTimeString().slice(0, 5);
const scopeHint = computed(() =>
  props.state.shared?.value
    ? "연결된 두 계정에 함께 저장됩니다."
    : props.web
      ? scopeLabel.value + "에 저장됩니다."
      : "이 PC의 " + scopeLabel.value + "에 저장 · 공용 계정이면 함께 보입니다",
);
const lateHint = "지난 시각이라 내일부터 알립니다.";
function clearEdit() {
  editing.value = deleting.value = text.value = editIssue.value = "";
  editTime.value = "";
  editDaily.value = false;
  editDate.value = editFrom = "";
}
watch(day, () => {
  clearEdit();
  info.value = issue.value = "";
  expanded.value = true;
  if (draftDate.value === day.value) draftDate.value = "";
});
watch(
  [draft, draftTime, draftDaily, draftDate],
  () => {
    issue.value = "";
    info.value = "";
  },
  { flush: "sync" },
);
watch(loading, (on) => {
  if (on) return;
  issue.value = "";
});
async function focusRow(id: string, tag = "input") {
  await nextTick();
  const row = Array.from(
    box.value?.querySelectorAll<HTMLElement>("[data-todo]") ?? [],
  ).find((el) => el.dataset.todo === id);
  const target =
    row?.querySelector<HTMLElement>(tag) ??
    row?.querySelector<HTMLElement>(".edit") ??
    field.value;
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "nearest" });
}
async function submit(title?: string) {
  if (draftDaily.value && !draftTime.value) {
    issue.value = needTime;
    timeField.value?.focus();
    return;
  }
  if (draftDaily.value && draftDate.value && draftDate.value < day.value) {
    issue.value = pastDate;
    dateField.value?.focus();
    return;
  }
  if (draftDaily.value && loading.value) {
    issue.value = "저장된 할 일을 불러온 뒤 다시 추가해 주세요.";
    return;
  }
  const record =
    !draftDaily.value && pastSlot(draftDate.value, draftTime.value, new Date());
  const error = add(
    title ?? draft.value,
    draftTime.value,
    draftDaily.value,
    draftDate.value || undefined,
    record,
  );
  if (error) {
    issue.value = error;
    field.value?.focus();
    return;
  }
  if (title === undefined) draft.value = "";
  draftTime.value = "";
  draftDaily.value = false;
  draftDate.value = "";
  issue.value = "";
  info.value = record
    ? "알림 없이 완료로 기록했습니다."
    : "할 일을 추가했습니다.";
  if (record) expanded.value = true;
  await nextTick();
  box.value?.scrollTo({ top: 0 });
  field.value?.focus({ preventScroll: true });
}
async function fromQuestion(value: string) {
  const prompt = taskTitle(value);
  if (draft.value.trim() && draft.value !== prompt) {
    issue.value = "작성 중인 할 일을 먼저 추가하거나 지워 주세요.";
  } else {
    draft.value = prompt;
    info.value =
      prompt.length > maxTitle
        ? "내용을 160자 이내로 줄여 주세요."
        : "제목을 확인한 뒤 Enter로 추가하세요.";
  }
  await nextTick();
  field.value?.focus();
  field.value?.select();
}
let flashTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(flashTimer));
async function focusTask(id: string) {
  const item = items.value.find((t) => t.id === id);
  if (!item) return;
  // Opening an alert shouldn't throw away an edit in another row.
  deleting.value = "";
  if (item.completedOn) expanded.value = true;
  flash.value = id;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (flash.value = ""), 1600);
  await focusRow(id, editing.value === id ? "textarea" : "input");
}
defineExpose({
  fromQuestion,
  focusTask,
  focusInput: () => field.value?.focus(),
});
function begin(item: Todo) {
  clearEdit();
  text.value = item.title;
  editTime.value = item.time;
  editDaily.value = item.daily;
  editDate.value = editFrom =
    startsLater(item) || (!item.daily && item.firstOn < day.value)
      ? item.firstOn
      : "";
  editing.value = item.id;
  void focusRow(item.id, "textarea");
}
function askDelete(item: Todo) {
  clearEdit();
  deleting.value = item.id;
  void focusRow(item.id, ".keep");
}
function cancel(id: string) {
  clearEdit();
  void focusRow(id, ".edit");
}
function commit(id: string) {
  if (editDaily.value && !editTime.value) {
    editIssue.value = needTime;
    void focusRow(id, "input[type=time]");
    return;
  }
  if (editDaily.value && editDate.value && editDate.value < day.value) {
    editIssue.value = pastDate;
    void focusRow(id, "input[type=date]");
    return;
  }
  // An untouched date is not sent; a cleared one is sent as "".
  editIssue.value = rename(
    id,
    text.value,
    editTime.value,
    editDaily.value,
    editDate.value === editFrom ? undefined : editDate.value,
  );
  if (editIssue.value) {
    void focusRow(id, "textarea");
    return;
  }
  info.value = "할 일을 수정했습니다.";
  cancel(id);
}
function erase(id: string) {
  const before = [...active.value, ...upcoming.value, ...completed.value];
  const i = before.findIndex((t) => t.id === id);
  const next = before[i + 1] ?? before[i - 1];
  if (next?.completedOn) expanded.value = true;
  remove(id);
  if (!items.value.length) quickOpen.value = true;
  clearEdit();
  info.value = "할 일을 삭제했습니다.";
  void focusRow(next?.id ?? "");
}
function change(item: Todo) {
  if (item.id === editing.value || item.id === deleting.value) clearEdit();
  const wasDone = !!item.completedOn;
  toggle(item.id);
  expanded.value = true;
  info.value = wasDone
    ? "할 일로 되돌렸습니다."
    : item.daily
      ? "완료로 표시했습니다. 자정에 다시 준비됩니다."
      : "완료로 표시했습니다.";
  void focusRow(item.id);
}
function enter(e: KeyboardEvent, fn: () => void) {
  if (e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  fn();
}
</script>

<template>
  <aside
    ref="box"
    class="today-panel"
    :class="{ browser: web }"
    aria-labelledby="today-title"
    data-testid="today-tasks"
    :aria-busy="loading"
  >
    <header>
      <h2 id="today-title">오늘 할 일</h2>
      <time :datetime="day"
        ><CalendarDays :size="15" aria-hidden="true" />{{ dateLabel }}</time
      >
      <slot name="close" />
    </header>
    <slot name="sync" />
    <div class="storage" v-if="storageIssue" role="alert">
      <span>{{ storageIssue }}</span>
      <button type="button" data-testid="today-retry" @click="retry()">
        다시 시도
      </button>
    </div>
    <div class="progress" v-if="total">
      <div>
        <span>{{
          active.length ? "남은 일 " + active.length + "개" : "모두 완료했어요"
        }}</span>
        <span data-testid="today-count"
          >완료 {{ completed.length }} / {{ total }}</span
        >
      </div>
      <progress
        :value="completed.length"
        :max="total"
        aria-label="오늘 할 일 완료"
      />
    </div>
    <form class="create" novalidate @submit.prevent="submit()">
      <div class="create-main">
        <input
          ref="field"
          aria-label="새 할 일"
          data-testid="new-todo"
          autocomplete="off"
          spellcheck="false"
          placeholder="할 일 입력"
          v-model="draft"
          :aria-invalid="!!issue"
          :aria-describedby="
            issue
              ? 'todo-issue'
              : draft.length >= 140
                ? 'todo-limit'
                : undefined
          "
          @keydown.enter="enter($event, () => submit())"
          @keydown.esc="draft = ''"
        />
        <button
          class="add"
          type="submit"
          aria-label="할 일 추가"
          title="할 일 추가"
          :disabled="!draft.trim() || draft.length > maxTitle"
        >
          <Plus :size="18" aria-hidden="true" />
        </button>
      </div>
      <div class="schedule" :class="{ set: !!draftTime }">
        <label class="schedule-label sr-only" for="todo-time-field">알림</label>
        <span class="date" :class="{ set: !!draftDate }">
          <CalendarDays :size="13" aria-hidden="true" />{{
            dateText(draftDate)
          }}
          <input
            ref="dateField"
            type="date"
            data-testid="todo-date"
            aria-label="날짜"
            :title="'날짜 · ' + dateText(draftDate)"
            :min="draftDaily ? day : undefined"
            v-model="draftDate"
            :aria-invalid="issue === pastDate"
            :aria-describedby="issue === pastDate ? 'todo-issue' : undefined"
            @click="pick(dateField)"
            @keydown.enter="enter($event, () => submit())"
          />
        </span>
        <button
          v-if="draftDate"
          type="button"
          class="clear-time"
          aria-label="날짜 지우기"
          title="날짜 지우기 (오늘)"
          @click="
            draftDate = '';
            dateField?.focus();
          "
        >
          <X :size="13" aria-hidden="true" />
        </button>
        <input
          ref="timeField"
          id="todo-time-field"
          type="time"
          data-testid="todo-time"
          aria-label="알림 시간"
          title="알림 시간"
          v-model="draftTime"
          :aria-required="draftDaily"
          :aria-invalid="issue === needTime"
          :aria-describedby="
            issue === needTime
              ? 'todo-issue'
              : kept(draftTime, draftDaily, draftDate)
                ? 'todo-scope'
                : undefined
          "
          @keydown.enter="enter($event, () => submit())"
        />
        <button
          v-if="draftTime"
          type="button"
          class="clear-time"
          aria-label="시간 지우기"
          title="시간 지우기"
          @click="
            draftTime = '';
            timeField?.focus();
          "
        >
          <X :size="13" aria-hidden="true" />
        </button>
        <label class="daily" :class="{ off: loading }">
          <input
            type="checkbox"
            data-testid="todo-daily"
            aria-label="매일 반복"
            aria-describedby="todo-scope"
            v-model="draftDaily"
            :disabled="loading"
          />
          <Repeat :size="13" aria-hidden="true" />매일
        </label>
      </div>
      <p
        v-if="kept(draftTime, draftDaily, draftDate)"
        id="todo-scope"
        class="scope"
        data-testid="today-scope"
      >
        {{ scopeHint }}
        <span v-if="recording" class="late" data-testid="todo-record-hint">{{
          recordHint
        }}</span>
        <span
          v-if="
            draftDaily && draftDate <= day && draftTime && draftTime < clock()
          "
          class="late"
          >{{ lateHint }}</span
        >
      </p>
    </form>
    <small
      v-if="draft.length >= 140"
      id="todo-limit"
      :class="{ warn: draft.length > maxTitle }"
      >{{ draft.length }} / {{ maxTitle }}자</small
    >
    <p v-if="issue" role="alert" id="todo-issue">{{ issue }}</p>
    <p role="status" :class="{ 'sr-only': !draft }">{{ info }}</p>
    <p v-if="loading" class="loading">저장된 할 일을 불러오는 중…</p>
    <template v-for="group in groups" :key="group.key">
      <section
        v-if="group.list.length"
        :aria-label="group.title"
        :class="group.key"
      >
        <h3 v-if="group.key === 'upcoming'" class="group-title plain">
          예정 {{ group.list.length }}개
        </h3>
        <button
          type="button"
          class="group-title"
          v-if="group.key === 'done'"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          <ChevronDown :size="14" aria-hidden="true" /> 완료
          {{ group.list.length }}개
        </button>
        <ul v-show="group.key !== 'done' || expanded">
          <li
            v-for="item in group.list"
            :key="item.id"
            :data-todo="item.id"
            :data-due="isDue(item) || undefined"
            :data-flash="flash === item.id || undefined"
            data-testid="todo-row"
          >
            <form
              v-if="editing === item.id"
              class="editing"
              novalidate
              @submit.prevent="commit(item.id)"
            >
              <textarea
                rows="2"
                v-model="text"
                aria-label="할 일 제목 수정"
                :maxlength="maxTitle"
                @input="editIssue = ''"
                @keydown.enter="enter($event, () => commit(item.id))"
                @keydown.esc.prevent="cancel(item.id)"
              ></textarea>
              <div class="schedule set" @keydown.esc.prevent="cancel(item.id)">
                <span class="date" :class="{ set: !!editDate }">
                  <CalendarDays :size="13" aria-hidden="true" />{{
                    dateText(editDate)
                  }}
                  <input
                    type="date"
                    data-testid="edit-todo-date"
                    aria-label="날짜 수정"
                    :title="'날짜 · ' + dateText(editDate)"
                    :min="editDaily ? day : undefined"
                    v-model="editDate"
                    :aria-invalid="editIssue === pastDate"
                    @click="pick($event.currentTarget as HTMLInputElement)"
                    @input="editIssue = ''"
                    @keydown.enter="enter($event, () => commit(item.id))"
                  />
                </span>
                <button
                  v-if="editDate"
                  type="button"
                  class="clear-time"
                  aria-label="날짜 지우기"
                  title="날짜 지우기 (오늘)"
                  @click="
                    editDate = '';
                    editIssue = '';
                  "
                >
                  <X :size="13" aria-hidden="true" />
                </button>
                <input
                  type="time"
                  data-testid="edit-todo-time"
                  aria-label="알림 시간 수정"
                  title="알림 시간"
                  v-model="editTime"
                  :aria-required="editDaily"
                  :aria-invalid="editIssue === needTime"
                  @input="editIssue = ''"
                  @keydown.enter="enter($event, () => commit(item.id))"
                />
                <button
                  v-if="editTime"
                  type="button"
                  class="clear-time"
                  aria-label="시간 지우기"
                  title="시간 지우기"
                  @click="
                    editTime = '';
                    editIssue = '';
                  "
                >
                  <X :size="13" aria-hidden="true" />
                </button>
                <label class="daily" :class="{ off: loading }">
                  <input
                    type="checkbox"
                    data-testid="edit-todo-daily"
                    aria-label="매일 반복"
                    v-model="editDaily"
                    :disabled="loading"
                    @change="editIssue = ''"
                  />
                  <Repeat :size="13" aria-hidden="true" />매일
                </label>
              </div>
              <p
                v-if="
                  kept(editTime, editDaily, editDate) &&
                  !kept(item.time, item.daily, item.firstOn)
                "
                class="scope"
              >
                {{ scopeHint }}
              </p>
              <p
                v-if="
                  !editDaily &&
                  (editDate !== editFrom ||
                    editTime !== item.time ||
                    item.daily) &&
                  pastSlot(editDate, editTime, state.now.value)
                "
                class="scope"
              >
                {{ recordHint }}
              </p>
              <p v-if="editIssue" role="alert">{{ editIssue }}</p>
              <div class="actions">
                <button type="button" @click="cancel(item.id)">취소</button
                ><button class="save" type="submit">저장</button>
              </div>
            </form>
            <div
              class="deleting"
              v-else-if="deleting === item.id"
              @keydown.esc="cancel(item.id)"
            >
              <p>‘{{ item.title }}’ 항목을 삭제할까요?</p>
              <p v-if="item.daily" class="daily-warning">
                매일 반복 자체가 삭제되어 내일부터 다시 나타나지 않습니다.
              </p>
              <div class="actions">
                <button type="button" class="keep" @click="cancel(item.id)">
                  취소</button
                ><button type="button" class="delete" @click="erase(item.id)">
                  삭제
                </button>
              </div>
            </div>
            <template v-else>
              <component
                :is="group.key === 'upcoming' ? 'div' : 'label'"
                class="task-check"
                :class="{ planned: group.key === 'upcoming' }"
              >
                <span
                  v-if="group.key === 'upcoming'"
                  class="mark"
                  :title="item.daily ? '시작 전인 반복 일정' : '예정된 일정'"
                  ><CalendarClock :size="16" aria-hidden="true" /><span
                    class="sr-only"
                    >예정</span
                  ></span
                >
                <template v-else>
                  <input
                    type="checkbox"
                    :checked="!!item.completedOn"
                    :aria-labelledby="'todo-title-' + item.id"
                    :aria-describedby="
                      item.time || item.daily || when(item)
                        ? 'todo-meta-' + item.id
                        : undefined
                    "
                    @change="change(item)"
                  />
                  <span class="box" aria-hidden="true"
                    ><Check :size="13"
                  /></span>
                </template>
                <span class="task-body">
                  <span class="task-text" :id="'todo-title-' + item.id">{{
                    item.title
                  }}</span>
                  <span
                    v-if="group.key === 'upcoming'"
                    class="task-meta"
                    :id="'todo-meta-' + item.id"
                  >
                    <span class="when" data-testid="todo-date-label"
                      >{{ dayOfItem(item)
                      }}<template v-if="item.daily">부터</template></span
                    >
                    <time v-if="item.time" :datetime="item.time">{{
                      item.time
                    }}</time>
                    <span v-if="item.daily" class="repeat" title="매일 반복"
                      ><Repeat :size="11" aria-hidden="true" />매일</span
                    >
                  </span>
                  <span
                    v-else-if="item.time || item.daily || when(item)"
                    class="task-meta"
                    :id="'todo-meta-' + item.id"
                  >
                    <time v-if="item.time" :datetime="item.time">{{
                      item.time
                    }}</time>
                    <span
                      v-if="item.daily"
                      class="repeat"
                      :title="
                        item.completedOn
                          ? '완료했습니다. 자정에 다시 준비됩니다.'
                          : '매일 반복'
                      "
                      ><Repeat :size="11" aria-hidden="true" />매일</span
                    >
                    <span v-if="when(item)" class="when">{{ when(item) }}</span>
                  </span>
                </span>
              </component>
              <div class="row-actions">
                <button
                  type="button"
                  title="수정"
                  class="edit"
                  :aria-label="item.title + ' 수정'"
                  @click="begin(item)"
                >
                  <Pencil :size="14" />
                </button>
                <button
                  type="button"
                  title="삭제"
                  class="delete"
                  :aria-label="item.title + ' 삭제'"
                  @click="askDelete(item)"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
            </template>
          </li>
        </ul>
      </section>
    </template>
    <div class="suggestions" v-if="suggestions.length">
      <button
        type="button"
        class="group-title quick-toggle"
        :aria-expanded="quickOpen"
        @click="quickOpen = !quickOpen"
      >
        빠른 추가<ChevronDown :size="14" aria-hidden="true" />
      </button>
      <div v-show="quickOpen">
        <button
          v-for="item in suggestions"
          class="add-suggestion"
          type="button"
          :key="item"
          :disabled="!!draft.trim() || saving || loading"
          @click="submit(item)"
          :aria-label="item + ' 추가'"
        >
          <Plus :size="15" aria-hidden="true" /><span>{{ item }}</span>
        </button>
      </div>
    </div>
    <div class="note">
      <LockKeyhole :size="14" aria-hidden="true" />
      <div v-if="props.state.shared?.value">
        <p>모든 할 일을 연결된 두 계정에서 함께 봅니다.</p>
        <p>알림은 앱이나 웹을 열어 둔 동안에만 표시됩니다.</p>
      </div>
      <div v-else-if="web">
        <p>
          반복 일정과 날짜나 시간을 지정한 일정은 {{ scopeLabel }}에 저장됩니다.
        </p>
        <p>
          그 밖의 오늘 할 일은 새로고침하면 지워집니다. 알림은 이 웹을 열어 둔
          동안만 표시됩니다.
        </p>
      </div>
      <div v-else>
        <p>
          매일 반복, 시간을 정한 일, 내일 이후 일정은 이 PC의
          {{ scopeLabel }}에 저장됩니다.
        </p>
        <p>
          그 밖의 오늘 할 일은 창을 닫으면 지워지고, 알림은 앱이 실행 중일 때만
          표시됩니다.
        </p>
      </div>
      <span v-if="saving" class="saving" data-testid="today-saving"
        >저장 중…</span
      >
    </div>
  </aside>
</template>
<style scoped>
.today-panel {
  min-height: 0;
  min-width: 0;
  overflow: auto;
  border-left: 1px solid #d4d4d8;
  background: #fafafa;
  padding: 24px 19px 20px;
  container: tasks / inline-size;
  scroll-padding: 12px;
}
header,
header time,
.progress > div,
.create-main,
.schedule,
.daily,
.task-check,
.task-meta,
.repeat,
.row-actions,
.actions,
.note,
.storage,
li {
  display: flex;
  align-items: center;
}
header,
.progress > div {
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
header h2 {
  font-size: 16px;
  font-weight: 620;
  color: #26272a;
  letter-spacing: -0.4px;
}
header time {
  color: var(--muted);
  gap: 5px;
  font-size: 12px;
  white-space: nowrap;
}
.storage {
  gap: 10px;
  margin-top: 12px;
  padding: 8px 10px;
  border-radius: 9px;
  background: #fff5e5;
  color: #6b450c;
  font-size: 12px;
  line-height: 1.5;
}
.storage span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.storage button {
  flex: none;
  min-height: 28px;
  padding: 0 9px;
  border: 1px solid #e3c98f;
  border-radius: 7px;
  background: #fff;
  color: #5a3a08;
  font-size: 12px;
  white-space: nowrap;
}
.progress {
  margin: 15px 0 -2px;
  font-size: 12px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.progress > div > span:first-child {
  font-weight: 620;
  color: #34363b;
}
progress {
  appearance: none;
  display: block;
  width: 100%;
  height: 4px;
  margin-top: 7px;
  border: 0;
  border-radius: 4px;
  overflow: hidden;
}
progress::-webkit-progress-bar {
  background: #e3e3e3;
}
progress::-webkit-progress-value {
  border-radius: 4px;
  background: #2a2b2f;
}
.create {
  border: 1px solid #dcdcdf;
  border-radius: 13px;
  background: #fff;
  margin: 17px 0 0;
  padding: 5px 6px 6px 12px;
}
.create:focus-within {
  border-color: #b9bbc2;
  box-shadow: 0 0 0 3px #ebebec;
}
.create-main {
  gap: 6px;
}
.create-main input {
  flex: 1;
  margin: 0;
  padding: 5px 0;
  outline: none;
  box-shadow: none;
  border: 0;
  font-size: 14px;
  border-radius: 0;
}
.create-main input::placeholder {
  color: #797b83;
}
.add {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #2a2b2f;
  color: #fff;
}
.add:hover:not(:disabled) {
  background: #000;
  color: #fff;
}
.add:disabled {
  opacity: 1;
  color: #676a72;
  background: #f2f2f3;
}
.schedule {
  gap: 4px;
  min-height: 28px;
  margin: 2px 0 0 -6px;
  flex-wrap: wrap;
  color: var(--muted);
  font-size: 12px;
}
.schedule input[type="time"] {
  width: auto;
  margin: 0;
  height: 26px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: #797b83;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.schedule.set input[type="time"],
.schedule input[type="time"]:focus {
  color: #25262a;
}
.schedule input[type="time"]:hover {
  background: #f5f5f6;
}
.schedule input[type="time"]:focus {
  outline: 2px solid #5790e7;
  outline-offset: 0;
  background: #fff;
}
.schedule input[type="time"][aria-invalid="true"] {
  border-color: #c9543f;
}
.schedule input[type="time"]::-webkit-calendar-picker-indicator {
  margin-left: 2px;
  padding: 0;
  opacity: 0.55;
  cursor: pointer;
}
.date {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 7px 0 6px;
  border-radius: 7px;
  color: #797b83;
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}
.date.set {
  color: #25262a;
  font-weight: 600;
}
.date:hover {
  background: #f5f5f6;
}
/* The native field covers the chip: click opens the picker, typing works. */
.date input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  opacity: 0;
  cursor: pointer;
}
.date:has(input:focus-visible) {
  outline: 2px solid #5790e7;
  background: #fff;
}
.date:has(input[aria-invalid="true"]) {
  box-shadow: inset 0 0 0 1px #c9543f;
}
.editing .date {
  border: 1px solid #e3e3e6;
}
.upcoming .when {
  color: #34363b;
  font-weight: 620;
}
.schedule-label {
  padding-left: 6px;
  font-size: 12px;
  font-weight: 500;
  color: #797b83;
  white-space: nowrap;
}
.schedule-label + input[type="time"] {
  padding-left: 4px;
}
.scope {
  margin: 4px 0 1px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--muted);
}
.scope .late {
  display: block;
  color: #a5471a;
}
.editing .scope {
  margin: 5px 0 0;
}
.group-title.plain {
  display: flex;
  align-items: center;
}
.planned {
  cursor: default;
}
.mark {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 17px;
  height: 17px;
  margin-top: 2px;
  color: #8a8d95;
}
.upcoming .task-text {
  color: #4d5059;
}
.upcoming .task-meta time {
  color: #5d6068;
}
.clear-time {
  width: 22px;
  height: 22px;
  margin-left: -4px;
  border-radius: 50%;
  color: #797b83;
}
.clear-time:hover {
  background: #f0f0f2;
  color: #25262a;
}
.daily {
  position: relative;
  gap: 4px;
  height: 26px;
  margin-left: auto;
  padding: 0 9px 0 8px;
  border: 1px solid #dcdcdf;
  border-radius: 13px;
  background: #fff;
  color: #5d6068;
  font-size: 12px;
  font-weight: 560;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
}
.daily input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  opacity: 0;
  cursor: inherit;
}
.daily:hover {
  background: #f5f5f6;
  color: #25262a;
}
.daily:has(input:checked) {
  border-color: #2a2b2f;
  background: #2a2b2f;
  color: #fff;
}
.daily:has(input:focus-visible) {
  outline: 3px solid #5790e7;
  outline-offset: 2px;
}
.daily.off {
  opacity: 0.5;
  cursor: default;
}
small {
  display: block;
  font-size: 12px;
  text-align: right;
  color: var(--muted);
}
.warn,
.today-panel p[role="alert"] {
  font-size: 12px;
  color: #a22c1f;
}
.today-panel p[role="alert"],
.today-panel p[role="status"]:not(.sr-only),
.loading {
  font-size: 12px;
  margin-top: 6px;
}
.loading {
  color: var(--muted);
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.pending {
  margin-top: 10px;
}
li {
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  position: relative;
  padding: 4px 0;
  border-bottom: 1px solid #e5e5e5;
}
li[data-flash] {
  box-shadow: inset 2px 0 0 #2a2b2f;
  background: #eeeeee;
}
.task-check {
  position: relative;
  align-items: flex-start;
  min-height: 36px;
  gap: 9px;
  padding: 7px 0 6px;
  min-width: 0;
  flex: 1;
  cursor: pointer;
  font-size: 14px;
  color: #25262a;
  line-height: 1.5;
  font-weight: 540;
}
li[data-flash] .task-check {
  padding-left: 8px;
}
.task-body {
  display: block;
  min-width: 0;
  flex: 1;
}
.task-text {
  display: block;
  overflow-wrap: anywhere;
  min-width: 0;
}
.task-meta {
  flex-wrap: wrap;
  gap: 0 7px;
  margin-top: 1px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.task-meta time {
  color: #34363b;
  font-weight: 620;
}
.repeat {
  gap: 3px;
  white-space: nowrap;
}
.when {
  white-space: nowrap;
}
li[data-due] .when {
  color: #a5471a;
  font-weight: 620;
}
li[data-due] .task-meta time {
  color: #a5471a;
}
.task-check input {
  position: absolute;
  top: 6px;
  left: 0;
  width: 20px;
  height: 20px;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.box {
  display: grid;
  place-items: center;
  border: 1.5px solid #a3a6ae;
  width: 17px;
  height: 17px;
  flex-shrink: 0;
  border-radius: 5px;
  background: #fff;
  color: transparent;
  margin-top: 2px;
}
.task-check:hover .box {
  border-color: #2a2b2f;
}
.task-check input:focus-visible + .box {
  outline: 3px solid #5790e7;
  outline-offset: 3px;
}
.task-check input:checked + .box {
  color: white;
  background: #2a2b2f;
  border-color: #2a2b2f;
}
.done .task-text {
  color: #6d7078;
  text-decoration: line-through;
}
.done .task-meta time {
  color: var(--muted);
  font-weight: 500;
}
.row-actions {
  gap: 0;
  padding-top: 2px;
}
.row-actions button {
  height: 32px;
  width: 27px;
  color: #74777f;
  border-radius: 5px;
}
.row-actions button:hover {
  background: #eae9ea;
  color: #25262a;
}
.row-actions .delete:hover,
.actions .delete {
  color: #ad361d;
}
@media (hover: hover) {
  .row-actions {
    opacity: 0;
  }
  li:hover .row-actions,
  li:focus-within .row-actions {
    opacity: 1;
  }
}
.group-title {
  height: 36px;
  font-size: 12px;
  color: var(--muted);
  gap: 4px;
  font-weight: 620;
  margin-top: 7px;
}
.group-title[aria-expanded="false"] svg {
  transform: rotate(-90deg);
}
.editing,
.deleting {
  width: 100%;
  padding: 4px 0;
  overflow-wrap: anywhere;
}
.editing textarea {
  font-size: 14px;
  margin: 0;
  max-height: 140px;
  min-height: 60px;
  padding: 8px;
  border-color: #dcdce0;
}
.editing .schedule {
  margin: 5px 0 0;
}
.editing .schedule input[type="time"] {
  border-color: #e3e3e6;
}
.actions {
  justify-content: flex-end;
  gap: 8px;
  padding-top: 5px;
}
.actions button {
  min-height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  font-size: 13px;
}
.actions .save {
  background: #2a2b2f;
  color: #fff;
}
.deleting p {
  font-size: 13px;
  color: #34363b;
}
.deleting .daily-warning {
  margin-top: 3px;
  font-size: 12px;
  color: #a5471a;
}
.suggestions {
  margin-top: 14px;
}
.suggestions .quick-toggle {
  height: 32px;
  margin-top: 0;
  width: 100%;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 650;
  margin-bottom: 6px;
}
.suggestions .add-suggestion {
  width: 100%;
  justify-content: flex-start;
  min-height: 36px;
  padding: 6px 2px;
  gap: 8px;
  font-size: 13px;
  font-weight: 510;
  color: var(--muted);
  border-radius: 5px;
}
.suggestions button span {
  overflow-wrap: anywhere;
  text-align: left;
}
.suggestions button:hover {
  color: #151719;
  background: #eae9ea;
}
.note {
  position: relative;
  margin-top: 22px;
  border-top: 1px solid #e5e5e5;
  padding-top: 14px;
  align-items: flex-start;
  color: var(--muted);
  gap: 7px;
}
.note svg {
  margin-top: 3px;
}
.note > div {
  flex: 1;
  min-width: 0;
}
.note p {
  font-size: 12px;
  line-height: 1.6;
  color: var(--muted);
}
.note p + p {
  margin-top: 3px;
}
.saving {
  flex: none;
  font-size: 11px;
  line-height: 1.7;
  color: var(--muted);
  white-space: nowrap;
}
@media (max-width: 1150px) {
  .today-panel {
    padding: 20px 16px;
  }
}
@media (max-width: 900px) {
  .today-panel {
    padding: 18px 12px;
  }
}
@media (max-width: 730px) {
  .today-panel:not(.browser) {
    overflow: visible;
    border-left: 0;
    border-top: 1px solid #d4d4d8;
  }
}
@container tasks (max-width: 215px) {
  header time {
    font-size: 11px;
    gap: 3px;
  }
  header time svg {
    display: none;
  }
  header h2 {
    font-size: 15px;
  }
  .task-check {
    font-size: 13px;
    gap: 6px;
  }
  .row-actions button {
    width: 26px;
  }
  .schedule input[type="time"] {
    padding: 0 3px;
  }
  .schedule-label {
    display: none;
  }
  .daily {
    padding: 0 7px 0 6px;
  }
}
</style>

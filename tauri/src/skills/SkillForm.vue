<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import {
  CalendarClock,
  Check,
  ChevronDown,
  ClipboardCheck,
  FilePlus2,
  History,
  Printer,
  SendHorizontal,
  X,
} from "@lucide/vue";
import CopyText from "../CopyText.vue";
import { dayOf } from "../today";
import type { Studio } from "./store";
import type { Capture } from "./capture";
import {
  copy,
  checkOrder,
  amount,
  won,
  ruleLabels,
  draftText,
  fieldLimit,
  inputError,
  multiline,
  planDraft,
  privateValue,
  repeatNames,
  shift,
  type Plan,
  type Skill,
  type Values,
} from "./model";
import { orderEdits, revised } from "./knowledge";
import SkillSheet from "./SkillSheet.vue";
const props = defineProps<{
  studio: Studio;
  skill: Skill;
  capture: Capture;
  active: boolean;
  shared: boolean;
}>();
const emit = defineEmits<{ check: [name: string] }>();
const store = props.studio,
  s = store.state;
const purchase = props.skill.kind === "purchase";
const findings = computed(() => checkOrder(props.skill, s.values));
const subtotal = computed(() => amount(s.values));
const previewEl = ref<HTMLDivElement>();
const busy = computed(() => s.loading || s.busy);
const blocked = computed(() => busy.value || !s.loaded);
const saved = computed(() => s.openDraft && !s.dirty);
const issue = ref(""),
  hint = ref(""),
  shortcut = ref(""),
  planError = ref("");
const verify = ref<number[]>([]);
const fieldError = ref<HTMLParagraphElement>();
const planDialog = ref<HTMLDialogElement>();
const original = store.db.plans.find((p) => p.id === s.editingPlan);
const currentDay = () => dayOf(new Date());
const setting = reactive<Pick<Plan, "start" | "time" | "repeat">>({
  start:
    original?.start && original.start >= currentDay()
      ? original.start
      : shift(currentDay(), 1),
  time: original?.time || "09:00",
  repeat: original?.repeat || "once",
});
const renderText = computed(() => draftText(props.skill, s.values, s.orderDay));
const validation = computed(() =>
  inputError(props.skill, s.values, s.orderDay),
);
const edits = computed(() => Object.keys(revisions.value).length);
const revisions = computed(() => orderEdits(shortcut.value, new Date()));
const labels = computed(() =>
  props.skill.fields
    .filter((f) => f.key in revisions.value)
    .map((f) => f.label + " " + (revisions.value[f.key] || "비움"))
    .join(" · "),
);
const recent = computed(() =>
  store.db.drafts
    .filter((d) => d.skill.id === props.skill.id && d.id !== s.openDraft)
    .slice(0, 5),
);
const restore = ref<HTMLDialogElement>();
const restoring = ref("");
const showInput = (k: string) => k === "quantity" || k === "price";
function revise(changes: Values) {
  const { next, priceReset } = revised(s.values, changes);
  s.values = next;
  s.dirty = true;
  s.orderDay = currentDay();
  s.notice = "";
  verify.value = [];
  issue.value = "";
  if (priceReset)
    hint.value =
      "업체, 품목 또는 단위가 달라져 기존 단가를 비웠습니다. 새 견적을 확인하세요.";
  else if ("price" in changes) hint.value = "";
}
function input(key: string, e: Event) {
  const value = (e.target as HTMLInputElement).value;
  if (value !== s.values[key]) revise({ [key]: value });
}
function apply() {
  if (!shortcut.value.trim()) return;
  if (privateValue(shortcut.value)) {
    shortcut.value = "";
    void warn("인증 정보를 입력하지 마세요.");
    return;
  }
  if (!edits.value) {
    issue.value =
      "변경할 항목의 이름과 값을 적어 주세요. 예) 업체명 한빛정밀, 수량 350개";
    return;
  }
  revise(revisions.value);
  shortcut.value = "";
  props.capture.add("발주 조건 변경");
}
function showPrevious() {
  restoring.value = recent.value[0]?.id || "";
  restore.value?.showModal();
}
function usePrevious() {
  const d = recent.value.find((x) => x.id === restoring.value);
  if (!d) return;
  const old = copy(d.values);
  if (old.delivery < currentDay()) delete old.delivery;
  s.values = {};
  revise(old);
  hint.value =
    "이전 발주서의 값을 불러왔습니다. 단가와 납기일을 다시 확인하세요.";
  props.capture.add("이전 발주서 불러오기");
  restore.value?.close();
}
async function warn(msg: string) {
  issue.value = msg;
  await nextTick();
  fieldError.value?.focus();
}
async function save() {
  if (blocked.value || saved.value) return;
  if (shortcut.value.trim())
    return warn("작성 중인 변경 요청을 먼저 적용하거나 지우세요.");
  const error = inputError(props.skill, s.values, currentDay());
  if (error) return warn(error);
  stateReset();
  const oldDraft = s.openDraft;
  await store.saveDraft(props.skill, s.values);
  if (s.openDraft !== oldDraft) props.capture.add("초안 저장");
  else await warn(s.alert || s.error || "저장하지 못했습니다.");
}
function stateReset() {
  issue.value = s.alert = "";
}
function schedule() {
  if (shortcut.value.trim())
    return warn("작성 중인 변경 요청을 먼저 적용하거나 지우세요.");
  if (blocked.value) return;
  stateReset();
  planError.value = "";
  planDialog.value?.showModal();
}
async function savePlan() {
  if (blocked.value) return;
  if (
    s.editingPlan &&
    JSON.stringify(original) !==
      JSON.stringify(store.db.plans.find((p) => p.id === s.editingPlan))
  ) {
    planError.value = "예약이 변경됐습니다. 목록에서 다시 열어 주세요.";
    return;
  }
  const { library, error } = planDraft(
    store.db,
    props.skill,
    s.values,
    setting,
    new Date(),
    s.editingPlan,
  );
  if (!library) {
    planError.value = error;
    return;
  }
  if (!(await store.save(library))) {
    planError.value = s.alert || s.error || "예약을 저장하지 못했습니다.";
    return;
  }
  if (s.page !== "run") return;
  props.capture.add("초안 예약 확인");
  s.dirty = false;
  s.editingPlan = "";
  planDialog.value?.close();
  store.show("plans");
  s.notice = "초안을 자동으로 준비하도록 예약했습니다.";
}
function print() {
  if (validation.value) return;
  window.print();
}
function addCheck() {
  emit("check", purchase ? "발주서 초안 검토" : "업무 초안 검토");
}
watch(
  () => props.active,
  (on) => {
    if (!on) {
      planDialog.value?.close();
      restore.value?.close();
    }
  },
);
watch(
  shortcut,
  () => {
    issue.value = "";
  },
  { flush: "sync" },
);
</script>
<template>
  <section data-testid="draft-editor" class="draft-editor">
    <div class="sk-row order-header">
      <div>
        <h2>{{ skill.name }}</h2>
        <p class="sk-muted">
          {{ skill.dept }} ·
          {{
            s.editingPlan
              ? "예약 수정"
              : saved
                ? "저장된 초안"
                : s.openDraft
                  ? "새 초안으로 작성 중"
                  : "초안 작성"
          }}
        </p>
      </div>
      <div class="sk-actions">
        <button
          v-if="purchase && recent.length"
          class="sk-plain"
          data-testid="previous-order"
          :disabled="busy"
          @click="showPrevious"
        >
          <History />이전 발주
        </button>
        <button
          class="sk-ghost"
          data-testid="schedule-draft"
          :disabled="blocked"
          @click="schedule"
        >
          <CalendarClock />{{ s.editingPlan ? "예약 수정" : "예약" }}
        </button>
        <button
          class="sk-primary"
          data-testid="save-draft"
          :disabled="blocked || !!saved"
          @click="save"
        >
          <component :is="saved ? Check : FilePlus2" />{{
            saved ? "저장됨" : s.openDraft ? "새 초안 저장" : "초안 저장"
          }}
        </button>
      </div>
    </div>
    <form v-if="purchase" class="quick-edit" @submit.prevent="apply">
      <input
        data-testid="order-change"
        aria-label="발주 변경 요청"
        placeholder="바꿀 값만 적으세요. 예) 업체명 한빛정밀, 수량 350개"
        v-model="shortcut"
        :disabled="busy"
        maxlength="360"
        autocomplete="off"
        spellcheck="false"
      />
      <button
        class="sk-plain"
        :disabled="!shortcut.trim() || busy"
        data-testid="apply-change"
      >
        <SendHorizontal />적용
      </button>
    </form>
    <p
      class="sk-muted interpreted"
      v-if="purchase && shortcut.trim() && labels && !privateValue(shortcut)"
      data-testid="parsed-change"
    >
      변경할 값 · {{ labels }}
    </p>
    <p class="sk-muted interpreted" v-if="!s.loaded && !s.loading">
      저장소에 연결되지 않았습니다. 이 화면에서 미리보기와 복사를 이용할 수
      있습니다.
    </p>
    <p
      ref="fieldError"
      tabindex="-1"
      data-testid="draft-error"
      class="sk-error"
      role="alert"
      v-if="issue"
    >
      {{ issue }}
    </p>
    <div
      v-if="skill.orderRules"
      class="draft-advice"
      :class="{ flagged: findings.length }"
      aria-live="polite"
      data-testid="draft-advice"
    >
      <div v-if="findings.length">
        <strong>확인할 사항</strong>
        <p v-for="finding in findings" :key="finding">{{ finding }}</p>
      </div>
      <template v-else>{{ ruleLabels(skill).join(" · ") }}</template>
    </div>
    <button
      class="sk-text jump"
      data-testid="jump-sheet"
      @click="previewEl?.focus()"
    >
      <span>{{
        subtotal !== undefined ? "발주 금액 " + won(subtotal) : "초안 미리보기"
      }}</span><ChevronDown />
    </button>
    <div class="form-grid">
      <div>
        <fieldset class="form-inputs" :disabled="busy">
          <label
            v-for="f in skill.fields"
            :key="f.key"
            class="sk-field"
            :class="{
              half: ['quantity', 'price', 'unit', 'delivery'].includes(f.key),
            }"
          >
            <span
              >{{ f.label }}<b v-if="f.required" aria-hidden="true"> *</b></span
            >
            <component
              :is="multiline(f.key) ? 'textarea' : 'input'"
              :type="f.key === 'delivery' ? 'date' : undefined"
              :min="f.key === 'delivery' ? currentDay() : undefined"
              :aria-required="f.required"
              :rows="multiline(f.key) ? (purchase ? 2 : 3) : undefined"
              :maxlength="fieldLimit(f.key)"
              :inputmode="showInput(f.key) ? 'numeric' : undefined"
              :data-testid="'draft-' + f.key + '-input'"
              :value="s.values[f.key] || ''"
              autocomplete="off"
              spellcheck="false"
              :placeholder="
                (
                  {
                    vendor: '업체명 입력',
                    item: '품번 또는 규격 포함',
                    quantity: '1 이상',
                    price: '견적 확인 후 입력',
                    place: '입고 장소',
                    memo: '포장 및 배송 요청',
                  } as Values
                )[f.key] || ''
              "
              @input="input(f.key, $event)"
              @change="
                capture.add(purchase ? f.label + ' 확인' : '문서 항목 작성')
              "
            />
          </label>
          <p v-if="hint" role="status" data-testid="order-hint">{{ hint }}</p>
        </fieldset>
        <details class="checklist" data-testid="draft-steps">
          <summary>
            <ClipboardCheck />검토 항목 {{ verify.length }}/{{
              skill.steps.length
            }}<ChevronDown />
          </summary>
          <label v-for="(step, i) in skill.steps" :key="i" class="sk-check">
            <input type="checkbox" v-model="verify" :value="i" />
            <span
              >{{ step.action }}<small>{{ step.reason }}</small></span
            >
          </label>
          <p class="sk-muted">
            체크 표시는 이 화면에서만 유지됩니다. 값을 바꾸면 다시 검토하세요.
          </p>
        </details>
      </div>
      <div class="preview" tabindex="-1" ref="previewEl">
        <SkillSheet :skill="skill" :values="s.values" :day="s.orderDay" />
        <div class="preview-actions">
          <template v-if="!validation && !shortcut.trim()">
            <CopyText label="초안 복사" :text="renderText" />
            <button
              class="sk-ghost save-inline"
              v-if="!saved"
              :disabled="blocked"
              @click="save"
            >
              <FilePlus2 />{{ s.openDraft ? "새 초안 저장" : "초안 저장" }}
            </button>
            <button class="sk-plain" data-testid="print-draft" @click="print">
              <Printer />인쇄 · PDF
            </button>
          </template>
          <p v-else class="sk-muted">
            {{
              shortcut.trim()
                ? "변경 요청을 적용한 뒤 복사하거나 인쇄할 수 있습니다."
                : validation
            }}
          </p>
        </div>
        <div class="check-today">
          <button class="sk-ghost" data-testid="draft-task" @click="addCheck">
            <ClipboardCheck />검토를 오늘 할 일에 추가
          </button>
          <p class="sk-muted">
            {{ shared ? "연결한 리포트에도 할 일이 표시됩니다. " : "" }}검토할
            일의 제목만 추가합니다. 초안은 거래처에 전송되지 않습니다.
          </p>
        </div>
      </div>
    </div>
    <dialog ref="restore" class="sk-modal" aria-labelledby="previous-title">
      <button
        class="sk-round sk-close"
        aria-label="닫기"
        @click="restore?.close()"
      >
        <X />
      </button>
      <h2 id="previous-title">이전 발주 불러오기</h2>
      <p>
        선택한 초안의 값으로 현재 입력을 교체합니다. 지난 납기일은 비워 둡니다.
      </p>
      <label class="sk-check previous" v-for="d in recent" :key="d.id">
        <input type="radio" v-model="restoring" :value="d.id" />
        <span
          >{{ d.values.vendor }} · {{ d.values.item
          }}<small
            >{{ d.day }} · {{ d.values.quantity }}{{ d.values.unit }}</small
          ></span
        >
      </label>
      <div class="sk-modal-actions">
        <button class="sk-plain" @click="restore?.close()">취소</button
        ><button
          class="sk-primary"
          data-testid="restore-order"
          @click="usePrevious"
        >
          불러오기
        </button>
      </div>
    </dialog>
    <dialog
      ref="planDialog"
      class="sk-modal"
      aria-labelledby="plan-title"
      data-testid="plan-dialog"
      @cancel="s.busy && $event.preventDefault()"
    >
      <button
        class="sk-round sk-close"
        aria-label="닫기"
        :disabled="s.busy"
        @click="planDialog?.close()"
      >
        <X />
      </button>
      <h2 id="plan-title">
        {{ s.editingPlan ? "초안 예약 수정" : "초안 준비 예약" }}
      </h2>
      <p>
        ‘{{ skill.name }}’ 양식과 현재 값을 사용합니다. 이 PC의 시각을 따르며
        앱이 닫혀 있으면 다음 로그인 때 가장 최근 한 건을 준비합니다.
      </p>
      <form @submit.prevent="savePlan" novalidate>
        <fieldset :disabled="s.busy">
          <div class="when">
            <label class="sk-field"
              >시작일<input
                type="date"
                data-testid="plan-start"
                v-model="setting.start"
                :min="currentDay()"
            /></label>
            <label class="sk-field"
              >준비 시각<input
                type="time"
                data-testid="plan-time"
                v-model="setting.time"
            /></label>
          </div>
          <label class="sk-field"
            >반복<select data-testid="plan-repeat" v-model="setting.repeat">
              <option v-for="(label, k) in repeatNames" :key="k" :value="k">
                {{ label }}{{ k === "weekdays" ? " (월~금)" : "" }}
              </option>
            </select></label
          >
          <p
            class="sk-muted"
            v-if="purchase && setting.repeat !== 'once'"
            data-testid="plan-delivery-note"
          >
            반복 초안의 납기일은 비웁니다. 매번 단가와 납기를 확인해 주세요.
          </p>
          <p class="sk-muted">
            초안함에만 저장합니다. 발주 확정이나 거래처 전송은 하지 않습니다.
          </p>
          <p v-if="planError" class="sk-error" role="alert">{{ planError }}</p>
          <div class="sk-modal-actions">
            <button type="button" class="sk-plain" @click="planDialog?.close()">
              취소</button
            ><button
              class="sk-primary"
              data-testid="confirm-plan"
              :disabled="blocked"
            >
              <CalendarClock />{{
                original && !original.enabled ? "저장 후 재개" : "예약 저장"
              }}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  </section>
</template>
<style scoped>
.draft-advice {
  margin-top: 12px;
  font-size: 13px;
  background: #f6f6f7;
  border-radius: 9px;
  padding: 10px 14px;
  color: var(--sk-faint);
}
.draft-advice.flagged {
  background: #fff6e4;
  color: #804b0c;
}
.draft-advice p {
  color: inherit;
}
.jump,
.save-inline {
  display: none;
}
.preview:focus {
  outline: 0;
}
@container studio (max-width:800px) {
  .jump,
  .save-inline {
    display: flex;
  }
  .jump {
    margin-top: 6px;
    width: 100%;
    justify-content: space-between;
  }
}
.order-header {
  margin: 19px 0 24px;
}
.order-header p {
  margin-top: 3px;
}
.quick-edit {
  border: 1px solid #dcdee1;
  background: #fafafa;
  border-radius: 12px;
  padding: 4px 7px 4px 5px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.quick-edit:focus-within {
  border-color: #848992;
  background: white;
}
.quick-edit input {
  border: 0;
  background: none;
  flex: 1;
  outline: 0;
  box-shadow: none;
}
.quick-edit button {
  flex: none;
}
.interpreted {
  margin-top: 9px;
}
.form-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.07fr);
  align-items: start;
  gap: 6%;
  margin-top: 24px;
}
.form-inputs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 15px 14px;
}
.form-inputs .sk-field,
.form-inputs p {
  grid-column: 1/-1;
  margin: 0;
}
.form-inputs .half {
  grid-column: span 1;
}
.form-inputs p {
  font-size: 13px;
  color: #8d5100;
}
.form-inputs b {
  color: var(--sk-faint);
}
.form-inputs input {
  font-variant-numeric: tabular-nums;
}
.checklist,
.check-today {
  padding-top: 17px;
  border-top: 1px solid var(--sk-line);
  margin-top: 18px;
  font-size: 14px;
}
.checklist summary {
  display: flex;
  gap: 9px;
  align-items: center;
  color: inherit;
  font-weight: 550;
  cursor: pointer;
}
.checklist summary svg:last-child {
  margin-left: auto;
}
.checklist[open] summary svg:last-child {
  transform: rotate(180deg);
}
.checklist .sk-check {
  margin: 16px 0;
}
.checklist small,
.previous small {
  font-size: 13px;
  color: var(--sk-faint);
  margin-top: 2px;
}
.preview-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 14px;
  min-height: 38px;
  margin-top: 9px;
}
.preview-actions :deep(.copy-button) {
  color: inherit;
}
.preview-actions button {
  font-size: 13px;
}
.check-today {
  margin-top: 8px;
}
.check-today .sk-muted {
  margin-top: 8px;
}
.when {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 12px;
}
.previous {
  padding: 13px 0;
  border-bottom: 1px solid var(--sk-line);
}
@container studio (max-width:800px) {
  .form-grid {
    grid-template-columns: 1fr;
    gap: 29px;
  }
  .order-header {
    align-items: flex-start;
  }
}
@container studio (max-width:430px) {
  .form-inputs .half {
    grid-column: 1/-1;
  }
}
@media (max-width: 430px) {
  .when {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>

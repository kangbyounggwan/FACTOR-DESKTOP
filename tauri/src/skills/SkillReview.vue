<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Clock3,
  CornerDownRight,
  ListPlus,
  Monitor,
  MonitorCheck,
  Plus,
  Trash2,
  X,
} from "@lucide/vue";
import type { Studio } from "./store";
import {
  markKey,
  screenAt,
  screenNames,
  suggest,
  summaryLine,
  type Summary,
  type Trace,
} from "./clicks";
import { useFrames } from "./frames";
import {
  copy,
  integer,
  normalize,
  privateValue,
  skillSchema,
  splitTags,
  stepLimit,
  templates,
  timestr,
  type Skill,
  type Step,
} from "./model";
const props = defineProps<{
  studio: Studio;
  skill: Skill;
  active: boolean;
  trace?: Trace;
  summary?: Summary;
}>();
defineEmits<{ cancel: [] }>();
const state = props.studio.state;
const form = props.skill;
const thresholds = ref({
  unit: form.orderRules?.unit || "개",
  minimum: String(form.orderRules?.minimum || ""),
  pack: String(form.orderRules?.pack || ""),
  reviewAt: String(form.orderRules?.reviewAt || ""),
});
const player = ref<HTMLVideoElement>();
const broken = ref(false),
  systems = ref(form.systems.join(", ")),
  terms = ref(form.terms.join(", "));
const issue = ref(""),
  errorBox = ref<HTMLParagraphElement>();
const list = ref<HTMLOListElement>();
// A walk through the steps that still have no name. The step is held as the
// object itself: rows are moved, added and deleted while it runs.
const guide = reactive({
  on: false,
  total: 0,
  step: undefined as Step | undefined,
  finished: false,
});
const pointer = ref(false),
  go = ref<HTMLButtonElement>(),
  more = ref<HTMLButtonElement>();
let closing: ReturnType<typeof setTimeout> | undefined;
const sources = {
  manual: "직접 작성",
  scene: "화면 전환",
  factor: "동작 기록",
  template: "기본 양식",
  click: "클릭",
};
const canSubmit = computed(() => state.loaded && !state.busy && !state.loading);
const unnamed = computed(
  () => form.steps.filter((step) => !step.action.trim()).length,
);
const fromVideo = computed(() => state.reviewVideo && !broken.value);
const conflicts = computed(() =>
  form.steps.some((step) => !step.reason.trim()),
);
const blank = computed(
  () =>
    form.steps.filter((step) => !step.action.trim() && !step.reason.trim())
      .length,
);
const tally = computed(() => summaryLine(props.summary));
const named = computed(() => Math.max(0, guide.total - unnamed.value));
const spot = computed(() => (guide.step ? form.steps.indexOf(guide.step) : -1));
const { version, ratio, failed, want, draw } = useFrames(
  () => state.reviewVideo,
);
const pictured = computed(() => !!fromVideo.value && !failed.value);
const shots: (HTMLCanvasElement | null)[] = [];
// Click detail belongs to the moment it was recorded at. A step moved to
// another time keeps its text and loses the marker and the suggestion.
function markOf(step: Step) {
  return step.at === null ? undefined : props.trace?.marks[markKey(step.at)];
}
function pressOf(step: Step) {
  const mark = markOf(step);
  return step.from === "click" && mark?.role ? mark : undefined;
}
function screenOf(step: Step) {
  if (step.at === null || !props.trace) return "";
  return markOf(step)?.screen ?? screenAt(props.trace.screens, step.at);
}
const heads = computed(() => {
  let last = "";
  return form.steps.map((step) => {
    const name = screenOf(step);
    if (!name || name === last) return "";
    return (last = name);
  });
});
function hintOf(step: Step) {
  const mark = pressOf(step);
  if (!mark?.role || step.action.trim()) return "";
  return suggest({ role: mark.role, hint: mark.hint, button: mark.button });
}
const offers = computed(() => {
  const listed = splitTags(systems.value).map(normalize);
  return screenNames(props.trace).filter(
    (name) => !listed.includes(normalize(name)),
  );
});
// A press is logged just before the screen reacts to it. Show the frame a
// moment earlier so the still is the screen that was pressed.
function frameAt(step: Step) {
  const at = step.at ?? 0;
  return pressOf(step) ? Math.max(0, Math.round(at * 1000 - 150) / 1000) : at;
}
function keep(i: number, el: unknown) {
  shots[i] = el instanceof HTMLCanvasElement ? el : null;
}
function paint() {
  if (!pictured.value) return;
  form.steps.forEach((step, i) => {
    const canvas = shots[i];
    if (!canvas || step.at === null) return;
    const mark = pressOf(step);
    const dot =
      mark && mark.x !== null && mark.y !== null
        ? { x: mark.x, y: mark.y }
        : undefined;
    if (draw(canvas, frameAt(step), dot)) return;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    want(frameAt(step));
  });
}
onMounted(paint);
watch(
  [
    () => form.steps.map((step) => step.from + step.at).join(),
    version,
    pictured,
  ],
  paint,
  { flush: "post" },
);
if (!form.steps.length) addStep();
function reasonPrompt(action: string) {
  if (/업체|거래처|공급사/u.test(action))
    return "다른 업체를 선택하는 조건과 새로 확인할 값은 무엇인가요?";
  if (/수량|재고|포장/u.test(action))
    return "재고나 포장 단위가 맞지 않을 때 어떤 기준으로 수량을 정하나요?";
  if (/납기|기한|입고/u.test(action))
    return "요청일에 맞추기 어려우면 언제 누구에게 확인하나요?";
  if (/단가|견적|금액/u.test(action))
    return "어떤 견적을 적용하나요? 추가 결재가 필요한 기준이 있나요?";
  if (/검사|불량/u.test(action))
    return "정상과 불량을 구분하는 기준과 예외는 무엇인가요?";
  return "왜 이 순서로 했나요? 어떤 조건이면 다르게 처리하나요?";
}
function move(i: number, change: number) {
  const old = form.steps.splice(i, 1)[0];
  form.steps.splice(i + change, 0, old);
}
function field(i: number) {
  return list.value?.querySelector<HTMLInputElement>(
    '[data-testid="step-action-' + i + '"]',
  );
}
function addStep(at: number | null = null, i = form.steps.length) {
  if (form.steps.length >= stepLimit) return;
  const step: Step = {
    action: "",
    reason: "",
    from: at === null ? "manual" : "scene",
    at,
  };
  form.steps.splice(i, 0, step);
  if (list.value) void nextTick(() => field(i)?.focus());
}
function shownAt() {
  if (!player.value) return;
  player.value.pause();
  const at = Math.floor(player.value.currentTime * 1000) / 1000;
  if (!Number.isFinite(at) || at > 14400) {
    void bad("4시간 이내의 장면을 선택해 주세요.");
    return;
  }
  return at;
}
function addScene() {
  const at = shownAt();
  if (at !== undefined) addStep(at);
}
// Ties any step, also one written by hand, to the frame now on screen.
function pin(step: Step) {
  let at = shownAt();
  if (at === undefined) return;
  while (props.trace?.marks[markKey(at)]) at = Math.round(at * 1000 + 1) / 1000;
  step.at = at;
}
// A control that goes away by its own action hands the focus on.
async function pass(to: () => HTMLElement | null | undefined) {
  await nextTick();
  to()?.focus({ preventScroll: true });
}
function dropBlank() {
  form.steps = form.steps.filter(
    (step) => step.action.trim() || step.reason.trim(),
  );
  void pass(
    () => (guide.on ? field(spot.value) : go.value) ?? field(0) ?? more.value,
  );
}
// The suggestion goes away once taken. The name gets the focus, so Enter
// still confirms it in the guide.
function accept(step: Step, i: number) {
  step.action = hintOf(step);
  void pass(() => field(i));
}
function offer(name: string) {
  systems.value = [...splitTags(systems.value), name].join(", ");
}
function seek(at: number | null) {
  if (!player.value || at === null) return false;
  player.value.pause();
  player.value.currentTime = at;
  return true;
}
function jump(at: number | null) {
  if (seek(at)) player.value?.scrollIntoView({ block: "nearest" });
}
// The first unnamed step at or after a position, wrapping to the start.
function unnamedFrom(i: number) {
  for (let k = 0; k < form.steps.length; k++) {
    const step = form.steps[(i + k) % form.steps.length];
    if (!step.action.trim()) return step;
  }
}
async function visit(step: Step) {
  guide.step = step;
  await nextTick();
  const input = field(form.steps.indexOf(step));
  const row = input?.closest("li");
  if (!input || !row) return;
  input.focus({ preventScroll: true });
  // The scroll padding of the studio keeps the row below the bar.
  row.scrollIntoView({
    block: "start",
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
  });
  if (step.at !== null) seek(frameAt(step));
}
function endGuide(finished = false) {
  guide.on = false;
  guide.step = undefined;
  guide.finished = finished;
  clearTimeout(closing);
  if (finished) closing = setTimeout(() => (guide.finished = false), 3000);
}
function closeGuide() {
  const i = spot.value;
  endGuide();
  void pass(() => field(i) ?? go.value);
}
function startGuide() {
  const first = unnamedFrom(0);
  if (!first) return;
  endGuide();
  guide.on = true;
  guide.total = unnamed.value;
  void visit(first);
}
// A name still being typed does not close the guide under the cursor.
function settle() {
  if (
    guide.on &&
    !unnamed.value &&
    document.activeElement !== field(spot.value)
  )
    endGuide(true);
}
function confirm() {
  if (!unnamed.value) return endGuide(true);
  const next = unnamedFrom(spot.value + 1);
  if (next) void visit(next);
}
function enter(event: KeyboardEvent) {
  if (!guide.on || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  // A key held down is one confirm.
  if (!event.repeat) confirm();
}
watch(unnamed, (left) => {
  if (!guide.on) return;
  if (left > guide.total) guide.total = left;
  settle();
});
watch(spot, (now, before) => {
  // The current step was deleted: go on from where it was.
  const next = guide.on && now < 0 && before >= 0 && unnamedFrom(before);
  if (next) void visit(next);
});
onBeforeUnmount(() => clearTimeout(closing));
function basic() {
  const base = templates[0];
  if (
    form.steps.length === 1 &&
    !form.steps[0].action &&
    !form.steps[0].reason &&
    form.steps[0].at === null
  )
    form.steps = [];
  for (const step of base.steps)
    if (!form.steps.some((s) => s.action === step.action))
      form.steps.push(copy(step));
  if (!systems.value.trim()) systems.value = base.systems.join(", ");
  if (!terms.value.trim()) terms.value = base.terms.join(", ");
  if (!form.purpose.trim()) form.purpose = base.purpose;
}
function addField() {
  for (let i = 0; i < 16; i++) {
    if (!form.fields.some((f) => f.key === "arg" + i)) {
      form.fields.push({ key: "arg" + i, label: "", required: false });
      return;
    }
  }
}
async function bad(message: string, guided = false) {
  pointer.value = guided;
  issue.value = message;
  await nextTick();
  errorBox.value?.focus();
}
async function submit() {
  if (!canSubmit.value) return;
  issue.value = state.alert = "";
  if (!state.reviewed)
    return bad("영상과 입력 내용을 확인한 뒤 검토 항목에 체크해 주세요.");
  const value = copy(form);
  value.name = value.name.trim();
  value.dept = value.dept.trim();
  value.purpose = value.purpose.trim();
  if (!value.name || !value.dept || !value.purpose)
    return bad("업무 이름, 부서와 사용 목적을 모두 입력하세요.");
  if (value.kind === "purchase") {
    delete value.orderRules;
    for (const key of ["minimum", "pack", "reviewAt"] as const) {
      const raw = thresholds.value[key].trim();
      if (!raw) continue;
      const n = integer(raw);
      if (!n)
        return bad("발주 판단 기준은 1 이상의 정수로 입력하거나 비워 두세요.");
      value.orderRules ??= { unit: thresholds.value.unit.trim() };
      if (!value.orderRules.unit || privateValue(value.orderRules.unit))
        return bad("발주 기준 단위를 확인해 주세요.");
      value.orderRules[key] = n;
    }
  }
  value.systems = splitTags(systems.value);
  value.terms = splitTags(terms.value);
  if (
    value.systems.length > 12 ||
    value.terms.length > 20 ||
    [...value.systems, ...value.terms].some((t) => t.length > 32)
  )
    return bad(
      "도구는 12개, 개념은 20개까지 입력할 수 있습니다. 한 항목은 32자 이내입니다.",
    );
  for (const f of value.fields) f.label = f.label.trim();
  if (
    value.fields.some((f) => !f.label) ||
    new Set(value.fields.map((f) => normalize(f.label))).size !==
      value.fields.length
  )
    return bad("입력 항목마다 서로 다른 이름을 적어 주세요.");
  if (!value.steps.length) return bad("단계를 한 개 이상 남겨 주세요.");
  for (const step of value.steps) {
    step.action = step.action.trim();
    step.reason = step.reason.trim();
  }
  if (unnamed.value)
    return bad(
      "이름이 없는 단계 " +
        unnamed.value +
        "개에 동작을 적거나 불필요한 장면을 삭제하세요.",
      true,
    );
  if (!value.steps.some((v) => v.reason))
    return bad(
      "한 단계 이상에 이유나 판단 기준을 남겨 주세요. 예를 들어 단가를 다시 확인해야 하는 조건을 적을 수 있습니다.",
    );
  if (
    [
      value.name,
      value.dept,
      value.purpose,
      ...value.terms,
      ...value.systems,
      ...value.fields.map((f) => f.label),
      ...value.steps.flatMap((x) => [x.action, x.reason]),
    ].some(privateValue)
  )
    return bad(
      "인증 정보 또는 표시할 수 없는 문자가 포함돼 있습니다. 해당 내용을 지워 주세요.",
    );
  const result = skillSchema.safeParse(value);
  if (!result.success) return bad("단계, 입력 항목과 이름을 확인해 주세요.");
  if (!(await props.studio.register(result.data)))
    return bad(
      state.alert ||
        state.error ||
        "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.",
    );
}
watch([() => props.active, () => state.reviewVideo], ([active]) => {
  if (!active) player.value?.pause();
});
watch(
  [form, terms, systems, thresholds],
  () => {
    state.reviewed = false;
    issue.value = "";
  },
  { deep: true, flush: "sync" },
);
</script>
<template>
  <section data-testid="skill-review">
    <div class="sk-intro">
      <h2>{{ state.editingOriginal ? "스킬 수정" : "업무 절차 검토" }}</h2>
      <p>
        다음 사람이 같은 결정을 내릴 수 있도록 어떤 조건을 보고 왜 그렇게 했는지
        적으세요.
      </p>
    </div>
    <p v-if="state.captureNote" class="sk-notice" role="status">
      {{ state.captureNote }}
    </p>
    <p v-if="tally" class="sk-muted tally" data-testid="review-summary">
      {{ tally }}
    </p>
    <fieldset class="review-grid" :disabled="state.busy">
      <div class="config">
        <div class="config-inner">
          <template v-if="state.reviewVideo">
            <video
              v-if="!broken"
              :src="state.reviewVideo"
              ref="player"
              controls
              playsinline
              muted
              preload="metadata"
              controlslist="nodownload noremoteplayback"
              disablepictureinpicture
              data-testid="review-video"
              aria-label="업무 기록 검토"
              @error="broken = true"
            />
            <p v-if="broken" class="sk-error" role="alert">
              이 영상을 재생할 수 없습니다. 기억나는 단계를 직접 작성하거나 다른
              영상을 선택해 주세요.
            </p>
            <button
              v-else
              class="sk-ghost"
              data-testid="review-add-scene"
              :disabled="form.steps.length >= stepLimit"
              @click="addScene"
            >
              <Plus />현재 장면 추가
            </button>
            <p class="sk-muted keep">
              장면 시각 · 미리보기를 누르면 영상의 해당 위치로 이동 · ‘화면
              지정’ 버튼으로 지금 장면을 그 단계에 연결 · 영상은 저장 안 함
            </p>
          </template>
          <div class="config-name">
            <label class="sk-field"
              >부서<input
                v-model="form.dept"
                data-testid="review-dept"
                maxlength="32"
                placeholder="부서명 입력"
            /></label>
            <label class="sk-field"
              >업무 이름<input
                v-model="form.name"
                data-testid="review-name"
                maxlength="60"
                placeholder="월간 포장재 발주"
            /></label>
          </div>
          <label class="sk-field"
            >사용 목적<input
              v-model="form.purpose"
              data-testid="review-purpose"
              maxlength="180"
              placeholder="어떤 요청을 받을 때 쓰나요?"
          /></label>
          <label class="sk-field"
            >도구와 자료<input
              v-model="systems"
              data-testid="review-tools"
              maxlength="420"
              placeholder="예) ERP, 견적서"
          /></label>
          <div v-if="offers.length" class="offers" data-testid="screen-chips">
            <span>녹화한 화면</span>
            <button
              v-for="name in offers"
              :key="name"
              data-testid="screen-chip"
              :aria-label="name + ' 추가'"
              @click="offer(name)"
            >
              <Plus />{{ name }}
            </button>
          </div>
          <label class="sk-field"
            >관련 개념<input
              v-model="terms"
              data-testid="review-terms"
              maxlength="680"
              placeholder="예) 납기, 안전 재고, 최소 주문량"
          /></label>
          <p class="sk-muted">
            쉼표로 구분하세요. 관련 업무를 찾을 때 사용합니다.
          </p>
          <div class="review-fields">
            <h3>매번 바뀌는 값</h3>
            <template v-if="form.kind === 'purchase'">
              <p class="sk-muted">
                발주서를 작성할 때 입력합니다. 실제 업체명과 가격은 절차에 적지
                마세요.
              </p>
              <div class="badges">
                <span v-for="f in form.fields" :key="f.key"
                  >{{ f.label }}{{ f.required ? " *" : "" }}</span
                >
              </div>
              <details class="rule-options" :open="!!form.orderRules">
                <summary data-testid="review-rules">
                  발주 판단 기준 <span>선택</span>
                </summary>
                <p class="sk-muted">
                  이 절차에 공통으로 쓰는 기준만 적으세요. 작성 중에 확인할
                  사항을 표시하며 수량은 바꾸지 않습니다.
                </p>
                <div class="rule-inputs">
                  <label class="sk-field"
                    >기준 단위<input
                      v-model="thresholds.unit"
                      maxlength="12"
                      data-testid="rule-unit"
                  /></label>
                  <label class="sk-field"
                    >최소 주문량<input
                      inputmode="numeric"
                      v-model="thresholds.minimum"
                      maxlength="15"
                      placeholder="예) 100"
                      data-testid="rule-minimum"
                  /></label>
                  <label class="sk-field"
                    >포장 단위<input
                      inputmode="numeric"
                      v-model="thresholds.pack"
                      maxlength="15"
                      placeholder="예) 50"
                      data-testid="rule-pack"
                  /></label>
                  <label class="sk-field"
                    >별도 검토 금액(원)<input
                      inputmode="numeric"
                      v-model="thresholds.reviewAt"
                      maxlength="15"
                      placeholder="이 금액 이상"
                      data-testid="rule-review"
                  /></label>
                </div>
              </details>
            </template>
            <template v-else>
              <p class="sk-muted">
                문서에 넣을 항목 이름과 필수 여부를 설정하세요.
              </p>
              <div
                v-for="(f, i) in form.fields"
                :key="f.key"
                class="custom-field"
              >
                <input
                  v-model="f.label"
                  :aria-label="i + 1 + '번째 입력 항목 이름'"
                  maxlength="32"
                  :data-testid="'review-field-' + i"
                  placeholder="예) 납품지"
                />
                <label class="sk-check"
                  ><input type="checkbox" v-model="f.required" />필수</label
                >
                <button
                  class="sk-round"
                  :aria-label="i + 1 + '번째 입력 항목 삭제'"
                  :disabled="form.fields.length === 1"
                  @click="form.fields.splice(i, 1)"
                >
                  <Trash2 />
                </button>
              </div>
              <button
                class="sk-text"
                data-testid="review-field-new"
                :disabled="form.fields.length >= 16"
                @click="addField"
              >
                <Plus />항목 추가
              </button>
            </template>
          </div>
        </div>
      </div>
      <div class="actions">
        <div class="sk-row">
          <h3>
            업무 단계 <small>{{ form.steps.length }} / {{ stepLimit }}</small>
          </h3>
          <button
            v-if="
              form.kind === 'purchase' &&
              !form.steps.some((s) => s.from === 'template')
            "
            class="sk-text"
            data-testid="review-basic"
            :disabled="
              form.steps.length > stepLimit - templates[0].steps.length
            "
            @click="basic"
          >
            <ListPlus />발주 기본 절차 추가
          </button>
        </div>
        <div class="guide">
          <div v-if="guide.on" data-testid="review-guide">
            <p aria-live="polite" aria-atomic="true">
              <b>이름 입력</b>
              <span data-testid="review-guide-count"
                >{{ named }} / {{ guide.total }}</span
              >
            </p>
            <button
              class="sk-primary"
              data-testid="review-guide-next"
              @click="confirm"
            >
              다음
            </button>
            <button
              class="sk-round"
              aria-label="안내 종료"
              data-testid="review-guide-close"
              @click="closeGuide"
            >
              <X />
            </button>
          </div>
          <p class="finished" role="status" data-testid="review-guide-done">
            {{ guide.finished ? "이름 없는 단계 정리 완료" : "" }}
          </p>
        </div>
        <div class="sk-muted unnamed" v-if="unnamed && (!guide.on || blank)">
          <template v-if="!guide.on">
            <p>이름 없는 단계 {{ unnamed }}개 · 동작 입력 또는 삭제</p>
            <button
              ref="go"
              class="sk-ghost go"
              aria-label="이름 없는 단계로 이동"
              data-testid="review-guide-go"
              @click="startGuide"
            >
              이동
            </button>
          </template>
          <button
            v-if="blank"
            class="sk-text"
            data-testid="review-drop-blank"
            @click="dropBlank"
          >
            <Trash2 />빈 단계 {{ blank }}개 삭제
          </button>
        </div>
        <ol ref="list" :class="{ guided: guide.on }">
          <li
            v-for="(step, i) in form.steps"
            :key="i"
            data-testid="review-step"
            :class="{ current: guide.step === step }"
            :aria-current="guide.step === step ? 'step' : undefined"
          >
            <p v-if="heads[i]" class="screen-head" data-testid="step-screen">
              <Monitor />{{ heads[i] }}
            </p>
            <div class="sk-row">
              <div class="source">
                <b>{{ i + 1 }}</b><span>{{ sources[step.from] }}</span>
                <button
                  v-if="step.at !== null && fromVideo"
                  class="sk-text"
                  :aria-label="timestr(step.at) + ' 장면 보기'"
                  @click="jump(frameAt(step))"
                >
                  <Clock3 />{{ timestr(step.at) }}
                </button>
                <span v-else-if="step.at !== null">{{ timestr(step.at) }}</span>
              </div>
              <div class="step-move">
                <button
                  class="sk-round"
                  :aria-label="i + 1 + '단계 위로'"
                  :disabled="!i"
                  @click="move(i, -1)"
                >
                  <ArrowUp /></button
                ><button
                  class="sk-round"
                  :aria-label="i + 1 + '단계 아래로'"
                  :disabled="i === form.steps.length - 1"
                  @click="move(i, 1)"
                >
                  <ArrowDown /></button
                ><button
                  class="sk-round"
                  :aria-label="i + 1 + '단계 삭제'"
                  @click="form.steps.splice(i, 1)"
                >
                  <Trash2 />
                </button>
              </div>
            </div>
            <div
              class="step-body"
              :class="{ pictured: pictured && step.at !== null }"
            >
              <button
                v-if="pictured && step.at !== null"
                class="shot"
                :aria-label="i + 1 + '단계 화면 보기'"
                :data-testid="'step-shot-' + i"
                @click="jump(frameAt(step))"
              >
                <canvas
                  :ref="(el) => keep(i, el)"
                  width="320"
                  height="180"
                  :style="{ aspectRatio: String(ratio) }"
                />
              </button>
              <div>
                <input
                  :aria-label="i + 1 + '단계 동작'"
                  v-model="step.action"
                  :data-testid="'step-action-' + i"
                  maxlength="140"
                  placeholder="어떤 작업을 했나요?"
                  @focus="guide.on && (guide.step = step)"
                  @blur="settle"
                  @keydown.enter="enter"
                />
                <div v-if="hintOf(step)" class="step-hint">
                  <span>이름 제안</span>
                  <button
                    class="sk-text"
                    :data-testid="'step-hint-' + i"
                    @click="accept(step, i)"
                  >
                    {{ hintOf(step) }}
                  </button>
                </div>
                <textarea
                  rows="2"
                  :aria-label="i + 1 + '단계 판단 기준'"
                  v-model="step.reason"
                  :data-testid="'step-reason-' + i"
                  maxlength="300"
                  :placeholder="reasonPrompt(step.action)"
                />
              </div>
            </div>
            <div class="step-tools">
              <button
                v-if="fromVideo"
                class="sk-text"
                :aria-label="i + 1 + '단계 화면 지정'"
                :data-testid="'step-pin-' + i"
                @click="pin(step)"
              >
                <MonitorCheck />화면 지정
              </button>
              <button
                class="sk-text"
                :aria-label="i + 1 + '단계 아래에 추가'"
                :data-testid="'step-below-' + i"
                :disabled="form.steps.length >= stepLimit"
                @click="addStep(null, i + 1)"
              >
                <CornerDownRight />아래에 추가
              </button>
            </div>
          </li>
        </ol>
        <button
          ref="more"
          class="sk-ghost"
          data-testid="review-add"
          @click="addStep()"
          :disabled="form.steps.length >= stepLimit"
        >
          <Plus />단계 추가
        </button>
        <p v-if="conflicts" class="sk-muted">
          핵심 단계 한 곳 이상에 판단 기준을 남겨 주세요.
        </p>
        <div class="review-foot">
          <label class="sk-check"
            ><input
              type="checkbox"
              v-model="state.reviewed"
              @change="issue = ''"
              data-testid="skill-reviewed"
            />절차와 판단 기준을 검토했고, 비밀번호와 고객 정보 등 민감한 값을
            지웠습니다.</label
          >
          <p
            ref="errorBox"
            v-if="issue"
            class="sk-error"
            role="alert"
            tabindex="-1"
          >
            {{ issue }}
            <button
              v-if="pointer && unnamed && !guide.on"
              class="sk-ghost go"
              aria-label="이름 없는 단계로 이동"
              data-testid="review-guide-go-error"
              @click="startGuide"
            >
              이동
            </button>
          </p>
          <div class="sk-modal-actions">
            <button class="sk-plain" @click="$emit('cancel')">취소</button
            ><button
              class="sk-primary"
              data-testid="register-skill"
              @click="submit"
              :disabled="!canSubmit"
            >
              <Check />스킬 저장
            </button>
          </div>
        </div>
      </div>
    </fieldset>
  </section>
</template>
<style scoped>
/* Wrapped between words, never inside one. */
.keep {
  word-break: keep-all;
}
.review-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.15fr);
  gap: 5%;
  align-items: start;
}
.config-name {
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 0.7fr) minmax(0, 1.4fr);
}
.config-name .sk-field {
  margin: 0;
}
.config-inner video {
  width: 100%;
  max-height: 340px;
  background: #151515;
  border-radius: 12px;
  display: block;
  margin: 0 0 10px;
}
.config-inner video + .sk-ghost {
  width: 100%;
}
.config-inner .sk-muted,
.actions > .sk-muted {
  margin: 8px 0 16px;
}
.rule-options {
  border-top: 1px solid var(--sk-line);
  padding-top: 14px;
  margin-top: 16px;
}
.rule-options summary {
  font-size: 14px;
  color: var(--sk-ink);
  font-weight: 550;
}
.rule-options summary span {
  font-size: 12px;
  color: var(--sk-faint);
  padding-left: 4px;
  font-weight: 450;
}
.rule-inputs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(135px, 100%), 1fr));
  gap: 12px;
}
.rule-inputs .sk-field {
  margin: 0;
}
.review-fields,
.review-foot {
  padding-top: 20px;
  margin-top: 24px;
  border-top: 1px solid var(--sk-line);
}
.badges,
.custom-field,
.source,
.step-move {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  align-items: center;
}
.badges span {
  padding: 6px 10px;
  background: #f5f5f6;
  border-radius: 7px;
  font-size: 13px;
}
.custom-field {
  flex-wrap: nowrap;
  margin: 8px 0;
}
.custom-field label {
  flex: none;
}
.source {
  font-size: 13px;
  color: var(--sk-faint);
  font-variant-numeric: tabular-nums;
}
.source b {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  background: #f1f2f3;
  color: #191a1d;
  border-radius: 50%;
}
.step-move {
  gap: 1px;
}
.step-move .sk-round {
  height: 30px;
  width: 30px;
}
.source .sk-text {
  min-height: 26px;
}
.actions small {
  display: inline;
  font-size: 13px;
  margin-left: 4px;
  color: var(--sk-faint);
  font-weight: 450;
}
ol {
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}
li {
  padding-bottom: 15px;
  margin-top: 10px;
}
li input,
li textarea {
  margin-top: 7px;
  display: block;
}
li input {
  font-weight: 550;
}
.actions > .sk-ghost {
  width: 100%;
}
.tally {
  margin: -6px 0 18px;
}
.unnamed,
.offers,
.step-hint,
.step-tools,
.screen-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}
.go {
  flex: none;
  min-height: 28px;
  padding: 3px 12px;
  font-size: 13px;
}
/* Stays over the list while it scrolls. The white band is as wide as the
   highlight of the current row, so nothing shows beside or above the bar. */
.guide {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flow-root;
  margin: 0 -9px;
  padding: 0 9px;
  background: #fff;
}
.guide div {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0;
  padding: 6px 6px 6px 14px;
  border: 1px solid #d5d8de;
  border-radius: 11px;
  box-shadow: 0 5px 16px #17171a17;
}
.guide div p {
  display: flex;
  flex-wrap: wrap;
  flex: 1;
  gap: 0 10px;
  min-width: 0;
  font-size: 13px;
}
.guide span {
  color: var(--sk-faint);
  font-variant-numeric: tabular-nums;
}
.guide .sk-primary {
  min-height: 32px;
  padding: 5px 16px;
}
.guide .sk-round {
  width: 30px;
  height: 30px;
}
.finished {
  margin: 6px 0;
  padding: 8px 14px;
  border-radius: 9px;
  background: #eff8f4;
  color: #176249;
  font-size: 13px;
  font-weight: 520;
}
/* Kept in the page while empty so the completion is announced. */
.finished:empty {
  margin: 0;
  padding: 0;
}
/* While the guide runs the studio scrolls nothing under the bar: the row the
   guide moves to, a control reached with Tab, the caret of a text area. */
:global(.skill-desk:has(ol.guided)) {
  scroll-padding-top: 76px;
}
li.current {
  border-radius: 5px;
  background: #f4f7fd;
  box-shadow:
    0 0 0 8px #f4f7fd,
    0 0 0 9px #cbd7f0;
}
.unnamed .sk-text,
.step-hint .sk-text,
.step-tools .sk-text {
  min-height: 26px;
  padding-block: 2px;
  font-size: 13px;
}
.unnamed svg,
.step-tools svg,
.offers svg,
.screen-head svg {
  flex: none;
  width: 14px;
  height: 14px;
}
.offers {
  gap: 6px;
  margin: -6px 0 14px;
  font-size: 12px;
  color: var(--sk-faint);
}
.offers button {
  gap: 4px;
  padding: 4px 9px;
  border: 1px solid #dcdde0;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 480;
  color: var(--sk-ink);
}
.offers button:hover {
  background: var(--sk-hover);
}
.screen-head {
  gap: 6px;
  margin-bottom: 9px;
  padding: 5px 9px;
  border-radius: 7px;
  background: #f5f5f6;
  font-size: 12px;
  font-weight: 560;
  color: #484b53;
}
.step-body.pictured {
  display: grid;
  grid-template-columns: 132px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}
.shot {
  display: block;
  width: 100%;
  margin-top: 7px;
  overflow: hidden;
  border: 1px solid var(--sk-line);
  border-radius: 8px;
  background: #f1f2f3;
}
.shot:hover {
  border-color: #9a9fa8;
}
.shot canvas {
  display: block;
  width: 100%;
  height: auto;
}
.step-hint {
  margin-top: 6px;
  font-size: 12px;
  color: var(--sk-faint);
}
.step-tools {
  gap: 2px 16px;
  margin-top: 5px;
}
.step-tools .sk-text {
  gap: 5px;
  color: #535660;
  font-weight: 480;
}
@container studio (min-width:841px) {
  .config {
    position: sticky;
    top: 22px;
    max-height: calc(100dvh - 175px);
    overflow-y: auto;
    padding: 4px 12px 4px 4px;
    margin: -4px;
    scrollbar-width: thin;
  }
}
@container studio (max-width:840px) {
  .review-grid {
    grid-template-columns: 1fr;
    gap: 25px;
  }
}
@container studio (max-width:450px) {
  .config-name {
    grid-template-columns: 1fr;
  }
  .step-body.pictured {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .shot {
    max-width: 220px;
  }
}
</style>

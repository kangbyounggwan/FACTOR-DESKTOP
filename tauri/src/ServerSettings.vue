<script setup lang="ts">
import {
  computed,
  nextTick,
  onDeactivated,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  Activity,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardPaste,
  PencilLine,
  RotateCcw,
  TriangleAlert,
} from "@lucide/vue";
import { configure, type Profile, type Endpoints } from "./api";
import {
  checksFor,
  explanation,
  supportText,
  type DiagnosticState,
} from "./diagnostics";
import {
  fields,
  names,
  parseAddresses,
  validate,
  type Field,
} from "../scripts/addresses.mjs";
import CopyText from "./CopyText.vue";
import SiteStatus from "./SiteStatus.vue";
import { siteStatus } from "./site-status";

const props = defineProps<{
  profile: Profile;
  authenticated: boolean;
  seohanApproved: boolean;
  hasHistory: boolean;
  diagnostic: DiagnosticState;
  opening: boolean;
}>();
const emit = defineEmits<{
  applied: [Profile];
  open: [route?: "chat" | "history"];
  saving: [boolean];
  plugins: [];
  reloadPolicy: [];
}>();
const siteModel = computed(() =>
  siteStatus(
    props.profile,
    props.diagnostic,
    props.authenticated,
    props.opening,
    props.seohanApproved,
  ),
);
const key = "factor.verify.destinations";
const checks = checksFor(props.profile.site);
const editable = props.profile.verification && !props.profile.site;
const sitePanel = ref<InstanceType<typeof SiteStatus>>();
async function checkSite(manual = false) {
  if (props.diagnostic.busy) return;
  const before = document.activeElement;
  emit("reloadPolicy");
  await props.diagnostic.run();
  await nextTick();
  if (
    manual &&
    (document.activeElement === before ||
      document.activeElement === document.body)
  )
    sitePanel.value?.focusSummary();
}
onMounted(() => {
  if (props.profile.site && !props.diagnostic.report && !props.diagnostic.busy)
    checkSite();
});
function previous(): Endpoints | null {
  try {
    return parseAddresses(localStorage.getItem(key) ?? "");
  } catch {
    return null;
  }
}
const remembered = ref(editable && !props.profile.api ? previous() : null);
const applied = computed(() => !!props.profile.api && !!props.profile.chat);
const editing = ref(editable && !applied.value);
const addresses = reactive({ api: "", chat: "", storage: "" });
function fill(data: Pick<Profile, "api" | "chat" | "storage">) {
  for (const field of fields) addresses[field] = data[field] || "";
}
fill(remembered.value ?? props.profile);
const stored = ref(!!remembered.value);
const saving = ref(false);
const busy = computed(
  () => props.diagnostic.busy || saving.value || props.opening,
);
const error = ref("");
const note = ref("");
const pasteError = ref("");
const pasted = ref("");
const form = ref<HTMLFormElement>();
const pasteBox = ref<HTMLDetailsElement>();
const errorBox = ref<HTMLElement>();
const confirmation = ref<"reset" | "replace" | null>(null);
const prompt = ref<HTMLElement>();
const editButton = ref<HTMLButtonElement>();
const resetButton = ref<HTMLButtonElement>();
const applyButton = ref<HTMLButtonElement>();
const diagnosticButton = ref<HTMLButtonElement>();
const diagnosticHeading = ref<HTMLElement>();
const touched = reactive<Partial<Record<Field, boolean>>>({});
const validation = computed(() => validate(addresses));
const errors = computed(() => validation.value.errors);
const values = computed(() => validation.value.values);
const changed = computed(() =>
  fields.some((field) => values.value?.[field] !== props.profile[field]),
);
const report = computed(() => props.diagnostic.report);
const passedCount = computed(
  () => checks.filter((c) => report.value?.results[c.key].ok).length,
);
const passed = computed(
  () => !!report.value && passedCount.value === checks.length,
);
const diagnosticText = computed(() =>
  report.value ? supportText(report.value, props.profile.verification) : "",
);
const time = computed(() =>
  report.value
    ? new Date(report.value.date).toLocaleTimeString("en-GB", { hour12: false })
    : "",
);
const commonCause = computed(() => {
  const data = report.value?.results;
  if (!data || passedCount.value > 0) return "";
  const reasons = new Set(
    checks.map((item) => explanation(data[item.key], item)),
  );
  return reasons.size === 1 ? explanation(data.methods, checks[0]) : "";
});
const placeholders = {
  api: "https://report-api.example.com",
  chat: "https://gateway.example.com/chat-api",
  storage: "https://storage.example.com",
};
const hints = {
  api: "/api/reports/v1 앞까지 입력합니다.",
  chat: "/api/chat/v2/stream 앞까지 입력합니다. 프록시 경로는 포함하세요.",
  storage: "파일 링크를 제공하는 도메인과 포트만 입력합니다.",
};
function input(field: Field) {
  return form.value?.querySelector<HTMLInputElement>('[name="' + field + '"]');
}
function clearErrors() {
  for (const field of fields) touched[field] = false;
  pasteError.value = "";
  error.value = "";
  note.value = "";
  confirmation.value = null;
}
// Keep the address fields, never a pending reset, replace confirmation
// or raw pasted configuration when callers open another settings page.
onDeactivated(() => {
  pasted.value = "";
  if (pasteBox.value) pasteBox.value.open = false;
  clearErrors();
});
function addressEdited() {
  note.value = "";
  error.value = "";
  pasteError.value = "";
  stored.value = false;
  confirmation.value = null;
}
function fillConfiguration() {
  try {
    const data = parseAddresses(pasted.value);
    clearErrors();
    fill(data);
    stored.value = false;
    note.value =
      "주소를 채웠습니다. 관리자가 안내한 주소와 일치하는지 확인한 뒤 적용하세요.";
    if (pasteBox.value) pasteBox.value.open = false;
    input("api")?.focus();
  } catch (e) {
    pasteError.value =
      e instanceof Error ? e.message : "설정 내용을 확인하세요.";
    pasteBox.value?.querySelector("textarea")?.focus();
  } finally {
    pasted.value = "";
  }
}
async function changeEditing(value: boolean) {
  if (busy.value) return;
  clearErrors();
  fill(props.profile);
  stored.value = false;
  editing.value = value;
  await nextTick();
  if (value) input("api")?.focus();
  else editButton.value?.focus();
}
async function confirm(kind: "replace" | "reset") {
  clearErrors();
  confirmation.value = kind;
  await nextTick();
  prompt.value?.focus();
}
async function cancelConfirm() {
  const trigger = confirmation.value === "replace" ? applyButton : resetButton;
  confirmation.value = null;
  await nextTick();
  trigger.value?.focus();
}
async function apply() {
  if (busy.value || confirmation.value || !editable) return;
  for (const f of fields) touched[f] = true;
  const bad = fields.find((f) => errors.value[f]);
  if (bad) {
    await nextTick();
    input(bad)?.focus();
    return;
  }
  if (applied.value && !changed.value) return changeEditing(false);
  if (applied.value && props.hasHistory) return confirm("replace");
  await save(false);
}
async function save(clear: boolean) {
  const next = clear ? null : values.value;
  if (!editable || busy.value || (!clear && !next)) return;
  clearErrors();
  saving.value = true;
  emit("saving", true);
  try {
    const p = await configure(next);
    emit("applied", p);
    fill(p);
    stored.value = false;
    remembered.value = null;
    editing.value = clear;
    pasted.value = "";
    note.value = clear
      ? "이 PC에 저장한 주소와 현재 연결 설정을 지웠습니다."
      : "";
    try {
      if (clear) localStorage.removeItem(key);
      else
        localStorage.setItem(
          key,
          JSON.stringify({ api: p.api, chat: p.chat, storage: p.storage }),
        );
    } catch {
      note.value = clear
        ? "현재 연결 설정을 지웠습니다. 저장된 주소는 이 PC에서 지우지 못했습니다."
        : "이번 실행에만 적용했습니다. 이 PC에 주소를 저장하지 못했습니다.";
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    saving.value = false;
    emit("saving", false);
    await nextTick();
    if (error.value) errorBox.value?.focus();
    else if (clear) input("api")?.focus();
    else diagnosticButton.value?.focus();
  }
}
async function test() {
  if (busy.value || editing.value) return;
  note.value = "";
  error.value = "";
  await props.diagnostic.run();
  await nextTick();
  if (props.diagnostic.error) errorBox.value?.focus();
  else diagnosticHeading.value?.focus();
}
watch(
  () => props.authenticated,
  (active, was) => {
    if (!active && was) {
      pasted.value = "";
      clearErrors();
    }
  },
);
</script>
<template>
  <section
    class="setup"
    :data-mode="editing ? 'edit' : 'summary'"
    aria-label="사내 연결 설정"
    @keydown.esc="confirmation && cancelConfirm()"
  >
    <SiteStatus
      v-if="profile.site"
      ref="sitePanel"
      :model="siteModel"
      @diagnose="checkSite(true)"
      @open="emit('open', siteModel.route)"
      @plugins="emit('plugins')"
    />
    <template v-else>
      <header class="setup-head">
        <h2>사내 서버</h2>
        <ol class="connection-path" aria-label="연결 설정 단계">
          <li
            :class="{ complete: applied && !editing }"
            :aria-current="editing ? 'step' : undefined"
          >
            <i
              ><Check v-if="applied && !editing" :size="12" /><template v-else
                >1</template
              ></i
            >주소 {{ applied && !editing ? "적용됨" : "입력" }}
          </li>
          <li
            :class="{
              complete: passed && !editing,
              warn: report && !passed && !editing,
            }"
            :aria-current="
              !editing && !passed && !authenticated ? 'step' : undefined
            "
          >
            <ChevronRight :size="13" aria-hidden="true" /><i
              ><Check v-if="passed && !editing" :size="12" /><template v-else
                >2</template
              ></i
            >{{
              editing || !report
                ? "연결 진단"
                : passed
                  ? "진단 통과"
                  : "확인 필요"
            }}
          </li>
          <li
            :class="{ complete: authenticated && !editing }"
            :aria-current="
              !editing && passed && !authenticated ? 'step' : undefined
            "
          >
            <ChevronRight :size="13" aria-hidden="true" /><i
              ><Check v-if="authenticated && !editing" :size="12" /><template
                v-else
                >3</template
              ></i
            >리포트 연결{{ authenticated && !editing ? " 완료" : "" }}
          </li>
        </ol>
      </header>
      <form v-if="editing" ref="form" novalidate @submit.prevent="apply">
        <p class="instructions" v-if="stored">
          이전에 저장한 주소입니다. 현재 사용할 서버가 맞는지 확인한 뒤 다시
          적용하세요.
        </p>
        <p class="instructions" v-else>
          관리자가 안내한 HTTPS 주소를 입력하세요. 주소 적용만으로 서버에
          연결되지는 않습니다.
        </p>
        <details
          class="paste-addresses"
          ref="pasteBox"
          @toggle="!pasteBox?.open && (pasted = '')"
        >
          <summary><ClipboardPaste :size="16" />관리자 설정 붙여넣기</summary>
          <label
            >서버 주소 설정 (JSON)
            <textarea
              v-model="pasted"
              rows="3"
              :disabled="busy"
              maxlength="6400"
              placeholder='{"api":"https://report.example.com","chat":"https://gateway.example.com/chat-api"}'
              autocomplete="off"
              spellcheck="false"
            ></textarea>
            <small
              >주소만 붙여넣으세요. 비밀번호와 토큰은 입력하지 마세요.</small
            >
          </label>
          <p role="alert" v-if="pasteError">{{ pasteError }}</p>
          <button
            class="secondary"
            type="button"
            :disabled="busy || !pasted.trim()"
            @click="fillConfiguration"
          >
            주소 채우기
          </button>
        </details>
        <div class="address-fields">
          <div v-for="field in fields" :key="field" class="address-row">
            <label :for="'address-' + field"
              >{{ names[field] }} 주소
              <span v-if="field === 'storage'">(선택)</span></label
            >
            <div>
              <input
                v-model="addresses[field]"
                :name="field"
                type="url"
                :id="'address-' + field"
                :required="field !== 'storage'"
                :disabled="busy"
                :placeholder="placeholders[field]"
                :aria-invalid="!!touched[field] && !!errors[field]"
                :aria-describedby="'hint-' + field"
                spellcheck="false"
                autocomplete="off"
                @blur="touched[field] = true"
                @input="addressEdited"
              />
              <small
                :id="'hint-' + field"
                :role="touched[field] && errors[field] ? 'alert' : undefined"
              >
                {{ (touched[field] && errors[field]) || hints[field] }}
              </small>
            </div>
          </div>
        </div>
        <div v-if="!confirmation" class="row actions setup-actions">
          <button
            ref="applyButton"
            class="primary"
            data-testid="apply-endpoints"
            type="submit"
            :disabled="busy"
          >
            {{ saving ? "적용 중…" : "주소 적용" }}
          </button>
          <button
            v-if="applied"
            class="secondary"
            type="button"
            @click="changeEditing(false)"
            :disabled="busy"
          >
            변경 취소
          </button>
          <button
            ref="resetButton"
            class="reset-link push"
            type="button"
            data-testid="reset-endpoints"
            :disabled="busy"
            @click="confirm('reset')"
          >
            <RotateCcw :size="15" />초기화
          </button>
        </div>
      </form>
      <template v-else-if="applied">
        <div class="summary-line">
          <dl class="address-summary" aria-label="적용된 주소">
            <div v-for="field in fields" :key="field">
              <dt>{{ names[field] }}</dt>
              <dd :class="{ optional: !profile[field] }">
                {{ profile[field] || "미설정" }}
              </dd>
            </div>
          </dl>
          <div class="server-edit" v-if="editable && !confirmation">
            <button
              type="button"
              class="secondary"
              ref="editButton"
              data-testid="edit-endpoints"
              @click="changeEditing(true)"
              :disabled="busy"
            >
              <PencilLine :size="15" />주소 변경
            </button>
            <button
              ref="resetButton"
              class="reset-link"
              type="button"
              data-testid="reset-endpoints"
              :disabled="busy"
              @click="confirm('reset')"
            >
              <RotateCcw :size="15" />초기화
            </button>
          </div>
        </div>
        <p v-if="!profile.verification" class="instructions">
          주소 변경은 사내 관리자에게 문의하세요.
        </p>
        <template v-if="!confirmation">
          <div class="row actions setup-actions" :aria-busy="diagnostic.busy">
            <button
              ref="diagnosticButton"
              type="button"
              data-testid="diagnose"
              :class="passed ? 'secondary' : 'primary'"
              @click="test"
              :disabled="busy"
            >
              <Activity :size="17" />{{
                diagnostic.busy
                  ? "진단 중…"
                  : report
                    ? "다시 진단"
                    : "연결 진단"
              }}
            </button>
            <button
              data-testid="open-pending"
              type="button"
              :class="passed || authenticated ? 'primary' : 'secondary'"
              @click="emit('open')"
              :disabled="busy"
            >
              {{
                opening
                  ? "불러오는 중…"
                  : authenticated
                    ? "리포트 대화"
                    : "리포트 연결 화면 열기"
              }}<ArrowUpRight :size="16" />
            </button>
          </div>
          <p v-if="!report" role="status" class="instructions">
            {{
              diagnostic.busy
                ? "사내 서버에 연결 중입니다. 최대 8초가 걸립니다."
                : "연결 진단은 비밀번호나 질문을 보내지 않습니다. 사번 인증은 서한 리포트를 연결할 때 진행합니다."
            }}
          </p>
        </template>
      </template>
      <div
        v-if="confirmation"
        class="confirm-inline"
        role="group"
        aria-labelledby="reset-prompt"
      >
        <p id="reset-prompt" ref="prompt" tabindex="-1">
          {{
            confirmation === "reset"
              ? "이 PC에 저장한 주소와 현재 연결 설정을 지울까요?"
              : "현재 연결을 새 서버로 변경할까요?"
          }}
          {{
            applied && hasHistory
              ? "이 서버의 리포트 대화와 관련 초안을 지웁니다. 일반 대화와 할 일은 유지됩니다."
              : ""
          }}
        </p>
        <div class="row actions">
          <button
            type="button"
            class="danger"
            :data-testid="
              confirmation === 'reset'
                ? 'reset-endpoints-confirm'
                : 'replace-endpoints-confirm'
            "
            @click="save(confirmation === 'reset')"
            :disabled="busy"
          >
            {{ confirmation === "reset" ? "설정 지우기" : "주소 변경 적용" }}
          </button>
          <button type="button" class="secondary" @click="cancelConfirm">
            취소
          </button>
        </div>
      </div>
      <p role="status" v-if="note" class="instructions">{{ note }}</p>
      <p
        role="alert"
        v-if="error || (!editing && diagnostic.error)"
        ref="errorBox"
        tabindex="-1"
      >
        {{ error || diagnostic.error }}
      </p>

      <section
        v-if="!editing && !confirmation && report"
        class="diagnostics"
        data-testid="diagnostic-result"
        aria-labelledby="diagnosis-title"
      >
        <div class="diagnostic-heading">
          <h3
            id="diagnosis-title"
            ref="diagnosticHeading"
            tabindex="-1"
            role="status"
            :class="passed ? 'ok' : 'warn'"
          >
            <component
              :is="passed ? CheckCircle2 : TriangleAlert"
              :size="18"
            />{{ passedCount }}/{{ checks.length }} 통과{{
              passed
                ? ""
                : " · " + (checks.length - passedCount) + "개 확인 필요"
            }}
          </h3>
          <span
            >최근 진단 <time :datetime="report.date">{{ time }}</time></span
          >
          <CopyText :text="diagnosticText" label="진단 요약 복사" />
        </div>
        <p v-if="commonCause" class="common-reason">{{ commonCause }}</p>
        <ul :class="{ shared: commonCause }">
          <li
            v-for="item in checks"
            :key="item.key"
            :data-failed="!report.results[item.key].ok"
          >
            <span class="check-name">
              <CheckCircle2
                class="ok"
                :size="17"
                v-if="report.results[item.key].ok"
              />
              <TriangleAlert class="warn" :size="17" v-else />
              <b>{{ item.title }}</b>
            </span>
            <span class="explanation">{{
              commonCause
                ? "확인 필요"
                : explanation(report.results[item.key], item)
            }}</span>
            <span class="timing"
              >{{
                report.results[item.key].status
                  ? "HTTP " + report.results[item.key].status + " · "
                  : ""
              }}{{ report.results[item.key].elapsedMs }} ms</span
            >
          </li>
        </ul>
        <div class="share-result">
          <p>실제 권한, 채팅 응답, 파일 열기는 로그인 후 확인하세요.</p>
        </div>
        <details class="details">
          <summary>관리자용 진단 내역 보기</summary>
          <p>
            복사할 내용에 사내 주소, 사번, 토큰, 서버 응답 본문이 포함되지
            않습니다.
          </p>
          <pre data-testid="diagnostic-text">{{ diagnosticText }}</pre>
        </details>
      </section>
    </template>
    <details
      class="details data-scope"
      :class="{ fixed: profile.site }"
      data-testid="data-scope"
    >
      <summary>
        <ChevronRight v-if="profile.site" :size="15" aria-hidden="true" />서한
        1단계 · 데이터 관리 기준
      </summary>
      <p>
        <strong>서한 사내</strong>에서 MES·EIS·인사 원천을 관리합니다. 원시 행이
        담긴 캐시와 원천 응답 사본도 함께 점검합니다.
      </p>
      <p>
        <strong>FACTOR</strong>는 기존 Supabase에서 보고서 이력과 발행한
        PDF·HTML·PPTX를 관리합니다. 이력은 보고서 메뉴에서 조회하세요.
      </p>
      <p>
        운영 기준에 대한 안내입니다. 연결 진단으로 서버의 실제 저장 위치나 외부
        전송 여부를 확인할 수는 없습니다.
      </p>
    </details>
  </section>
</template>
<style scoped>
.data-scope {
  margin-top: 20px;
  border-top: 1px solid #dae3ef;
  padding-top: 14px;
}
.data-scope.fixed {
  border: 0;
  margin-top: 2px;
  padding: 0;
}
.data-scope.fixed summary {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  font-size: 13px;
  font-weight: 540;
  color: #666a72;
  list-style: none;
}
.data-scope.fixed summary:hover {
  color: #191b21;
}
.data-scope.fixed[open] summary svg {
  transform: rotate(90deg);
}
.data-scope p {
  color: #415977;
  line-height: 1.65;
  font-size: 13px;
  padding-top: 8px;
  overflow-wrap: anywhere;
}
.setup {
  min-width: 0;
  container: setup / inline-size;
}
.setup p {
  margin: 0;
}
.setup-head,
.connection-path,
.connection-path li,
.destination,
.diagnostic-heading,
.share-result,
.check-name,
.diagnostic-heading h3 {
  display: flex;
  align-items: center;
  gap: 8px;
}
.setup-head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.connection-path {
  list-style: none;
  margin: 0;
  padding: 0;
  flex-wrap: wrap;
  color: #52657d;
  font-size: 13px;
}
.connection-path li {
  gap: 6px;
}
.connection-path i {
  display: inline-grid;
  place-items: center;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: #edf2f8;
  color: #4b607a;
  font:
    600 12px/1 Pretendard,
    sans-serif;
}
.connection-path li > svg {
  color: #8ca0ba;
  margin-right: 3px;
}
.connection-path li[aria-current] {
  color: var(--blue);
  font-weight: 600;
}
.connection-path li[aria-current] i {
  background: var(--blue);
  color: white;
}
.connection-path li.complete,
.diagnostics .ok {
  color: #11684f;
}
.connection-path li.complete i {
  background: #dcf3e8;
  color: #106749;
}
.connection-path li.warn,
.diagnostics .warn {
  color: #8a4a0a;
}
.connection-path li.warn i {
  background: #a95a13;
  color: #fff;
}
.setup .destination {
  margin-top: 14px;
  padding: 9px 12px;
  background: #eff5ff;
  color: #244a85;
  font-size: 13px;
  border-radius: 6px;
}
.destination strong {
  font-size: 14px;
}
.setup .instructions,
.setup p[role="alert"] {
  margin-top: 10px;
  font-size: 13px;
}
.paste-addresses {
  font-size: 13px;
  margin: 8px 0 14px;
}
.paste-addresses summary {
  width: fit-content;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
}
.paste-addresses[open] {
  background: #f5f8fc;
  padding: 8px 14px 14px;
  border-radius: 8px;
}
.paste-addresses label {
  margin-top: 6px;
}
.paste-addresses .secondary {
  margin-top: 10px;
}
.address-fields {
  display: grid;
  gap: 15px;
  min-width: 0;
}
.address-row {
  display: grid;
  grid-template-columns: 155px minmax(0, 1fr);
  align-items: start;
  gap: 12px;
}
.address-row label {
  margin-top: 10px;
  font-weight: 600;
}
.address-row label span,
.optional {
  color: var(--muted);
  font-size: 12px;
}
.address-row input {
  margin-top: 0;
  min-height: 39px;
  padding: 8px 12px;
}
.address-row input[aria-invalid="true"] {
  border-color: #b54338;
}
.address-row small[role="alert"] {
  color: #a3332d;
  font-weight: 550;
}
.setup-actions {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.setup .reset-link {
  min-height: 36px;
  color: var(--muted);
  font-size: 13px;
}
.setup .reset-link:hover {
  color: #9c342e;
}
.summary-line {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-top: 16px;
}
.address-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 8px;
  margin: 0;
  flex: 1;
  font-size: 13px;
}
.address-summary div {
  display: grid;
  grid-template-columns: 100px minmax(0, 1fr);
  gap: 8px;
}
.address-summary dt {
  font-weight: 550;
  color: var(--muted);
}
.address-summary dd {
  margin: 0;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.server-edit {
  display: grid;
  gap: 4px;
}
.diagnostics {
  margin-top: 18px;
  font-size: 13px;
}
.diagnostic-heading {
  flex-wrap: wrap;
  gap: 10px;
}
.diagnostic-heading .copy-control {
  margin-left: auto;
}
.setup .common-reason {
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 5px;
  color: #804614;
  background: #fff5e4;
}
.diagnostic-heading h3 {
  font-size: 15px;
  scroll-margin-block: 12px;
}
.diagnostic-heading h3:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 3px;
}
.diagnostic-heading time,
.timing {
  font-variant-numeric: tabular-nums;
}
.diagnostic-heading > span,
.timing {
  color: var(--muted);
  font-size: 12px;
}
.diagnostics ul {
  padding: 0;
  list-style: none;
  margin: 10px 0;
  border-top: 1px solid var(--line);
}
.diagnostics li {
  display: grid;
  grid-template-columns: 118px minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 8px;
  padding: 11px 10px;
  border-bottom: 1px solid var(--line);
  line-height: 1.55;
}
.diagnostics .check-name {
  align-self: start;
}
.check-name b {
  font-weight: 600;
}
.diagnostics li[data-failed="true"] {
  background: #fff8ed;
}
.diagnostics .shared li {
  background: transparent;
  grid-template-columns: minmax(115px, 1fr) auto minmax(116px, auto);
  padding: 8px 4px;
}
.diagnostics .shared .timing {
  text-align: right;
}
.diagnostics .shared .explanation {
  grid-area: auto;
  color: #8a4a0a;
  padding: 0;
}
.explanation {
  overflow-wrap: anywhere;
  align-self: center;
}
.diagnostics .share-result {
  justify-content: space-between;
  flex-wrap: wrap;
}
.details summary {
  padding-block: 7px;
  width: fit-content;
}
.details pre {
  font-size: 12px;
  max-height: none;
}
.confirm-inline p {
  margin-bottom: 10px;
}
@container setup (max-width: 595px) {
  .address-row {
    grid-template-columns: 120px minmax(0, 1fr);
    gap: 10px;
  }
  .address-row label span {
    display: block;
  }
  .address-fields {
    gap: 11px;
  }
  .connection-path {
    font-size: 12px;
  }
  .connection-path li > svg {
    margin-right: 0;
  }
  .diagnostics li {
    grid-template-columns: 1fr auto;
    gap: 4px;
  }
  .diagnostics .explanation {
    grid-area: 2 / 1 / 3 / -1;
    padding-left: 25px;
  }
  .paste-addresses {
    margin: 6px 0 10px;
  }
  .setup-actions {
    margin-top: 14px;
    padding-top: 12px;
  }
}
@container setup (max-width: 415px) {
  .diagnostics .shared li {
    grid-template-columns: 1fr auto;
  }
  .diagnostics .shared .timing {
    grid-column: 1/-1;
    text-align: left;
    padding-left: 25px;
  }
  .address-row,
  .address-summary div {
    grid-template-columns: 1fr;
    gap: 4px;
  }
  .address-row label {
    margin: 0;
  }
  .address-row label span {
    display: inline;
  }
  .summary-line {
    align-items: start;
    flex-direction: column;
  }
  .server-edit {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
  }
}
</style>

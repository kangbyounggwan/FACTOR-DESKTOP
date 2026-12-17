<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Blocks,
  CalendarClock,
  ChevronRight,
  FileKey2,
  FilePenLine,
  FileStack,
  FileUp,
  Folders,
  LogOut,
  MonitorPlay,
  MousePointer2,
  Pause,
  Play,
  Plus,
  Search,
  Trash2,
  X,
  Zap,
} from "@lucide/vue";
import CopyText from "../CopyText.vue";
import type { Capture, Scope } from "./capture";
import { nativeWatcher } from "./clicks";
import type { Studio, Page } from "./store";
import {
  copy,
  checkOrder,
  newSkill,
  nextAt,
  scheduleText,
  uid,
  type Automation,
  type Plan,
  type Skill,
  type Values,
} from "./model";
import {
  headText,
  live,
  nextRun,
  progress,
  scheduleOf,
  stamp,
  toggled,
  whereText,
  type Head,
} from "./automation";
import { findSkills, importSkill } from "./knowledge";
import KnowledgeMap from "./KnowledgeMap.vue";
import SkillDrafts from "./SkillDrafts.vue";
import SkillAutomation from "./SkillAutomation.vue";
import SkillForm from "./SkillForm.vue";
import SkillReview from "./SkillReview.vue";
import "./studio.css";

const props = defineProps<{
  // The journal of automation runs, newest first.
  sessions: Head[];
  // The programs this build may open from a skill page.
  agents?: ("claude" | "codex")[];
  studio: Studio;
  capture: Capture;
  active: boolean;
  shared: boolean;
  department?: () => string | undefined;
}>();
const emit = defineEmits<{
  check: [name: string];
  session: [id: string];
  launch: [automation: Automation];
  settings: [];
}>();
const store = props.studio,
  s = store.state,
  record = props.capture;
const tabs: { id: Page; label: string }[] = [
  { id: "library", label: "스킬 목록" },
  { id: "map", label: "지식 지도" },
  { id: "plans", label: "예약" },
  { id: "drafts", label: "초안함" },
];
const scroll = ref<HTMLElement>();
const recorder = ref<HTMLDialogElement>(),
  confirm = ref<HTMLDialogElement>();
// One window, or every program of the PC.
const scope = ref<Scope>("window");
const chosen = ref<Skill["kind"]>("document"),
  team = ref(""),
  name = ref(""),
  problem = ref("");
const file = ref<HTMLInputElement>();
const paste = ref(false),
  content = ref("");
const remove = ref<{
  type: "drafts" | "plans" | "skills" | "automations";
  id: string;
  title: string;
}>();
const runs = store.runs;
const signout = ref<HTMLDialogElement>(),
  group = ref<HTMLElement>();
const automating = shallowRef<Skill>();
const automations = computed(() => store.db.automations ?? []);
const running = computed(() => !!runs.state.run || live(runs.state.live));
const editing = computed(() => s.page === "run" || s.page === "review");
const departments = computed(() => [...new Set(store.all.map((x) => x.dept))]);
const results = computed(() =>
  findSkills(store.all, store.graph, s.dept, s.filter),
);
const byId = (id: string) => store.all.find((x) => x.id === id);
const focus = computed(
  () => results.value.find((x) => x.id === s.focusId) || results.value[0],
);
const returnTo = ref<Page>("library");
const available = computed(() => s.loaded && !s.busy && !s.loading);
const titleFor = (v: Values) =>
  [v.vendor, v.item, v.quantity ? v.quantity + (v.unit || "") : ""]
    .filter(Boolean)
    .join(" · ") ||
  v.arg0?.slice(0, 70) ||
  "";
const example = "/발주 한빛정밀에 베어링 200개 단가 1,500원";
function page(p: Page) {
  store.show(p);
}
function select(skill: Skill) {
  s.focusId = skill.id;
  page("map");
}
function launch(skill: Skill) {
  record.add(skill.kind === "purchase" ? "발주서 양식 열기" : "업무 양식 열기");
  store.run(skill);
}
function edit(skill: Skill, clone: boolean) {
  if (record.state.phase !== "idle") {
    s.alert = "동작 기록을 마친 뒤 수정하거나 복제해 주세요.";
    return;
  }
  const next = copy(skill);
  if (clone) {
    next.id = uid();
    next.name = skill.name.slice(0, 54) + " 사본";
  }
  store.edit(next, clone ? "" : skill.id);
}
function openRecord() {
  if (record.state.phase !== "idle") return;
  name.value = "";
  problem.value = record.state.error = "";
  // A template filter is not proof of membership. Never infer a workflow
  // from the employee's department (or truncate a name into another team).
  const dept = props.department?.()?.trim() || "";
  team.value = dept.length <= 32 ? dept : "";
  chosen.value = "document";
  paste.value = false;
  content.value = "";
  recorder.value?.showModal();
}
async function start(video: boolean) {
  if (s.pausedRun) {
    problem.value = "이전 초안을 이어서 작성하거나 닫은 뒤 다시 기록해 주세요.";
    return;
  }
  if (!team.value.trim()) {
    problem.value = "부서명을 입력해 주세요.";
    return;
  }
  // Keep getDisplayMedia on the original button's user gesture.
  const started = record.start(
    chosen.value,
    team.value,
    name.value,
    video,
    scope.value,
  );
  recorder.value?.close();
  await started;
  if (!props.active && record.state.phase === "recording") record.pause();
  if (record.state.error && props.active && s.page !== "review") {
    problem.value = record.state.error;
    recorder.value?.showModal();
  }
}
function write() {
  const skill = newSkill(chosen.value);
  skill.name = name.value.trim();
  skill.dept = team.value.trim();
  recorder.value?.close();
  store.edit(skill);
}
function importText(raw: string) {
  try {
    const skill = importSkill(raw);
    content.value = "";
    recorder.value?.close();
    store.edit(
      skill,
      "",
      undefined,
      "",
      "가져온 절차와 판단 기준을 확인해 주세요. 초안과 예약은 가져오지 않습니다.",
    );
  } catch {
    problem.value =
      "FACTOR에서 내보낸 스킬 JSON의 형식과 내용을 확인해 주세요.";
  }
}
let fileRead = 0;
function closePicker() {
  fileRead++;
  content.value = "";
}
async function readFile() {
  const f = file.value?.files?.[0];
  if (!f || !file.value) return;
  file.value.value = "";
  if (f.name.toLowerCase().endsWith(".json")) {
    if (f.size > 256 * 1024) {
      problem.value = "256KB 이하의 스킬 파일을 선택하세요.";
      return;
    }
    const seq = ++fileRead;
    try {
      const raw = await f.text();
      if (seq === fileRead && recorder.value?.open) importText(raw);
    } catch {
      problem.value = "스킬 파일을 열지 못했습니다.";
    }
    return;
  }
  record.importVideo(f, chosen.value, team.value, name.value);
  if (record.state.error) {
    problem.value = record.state.error;
    return;
  }
  recorder.value?.close();
}
function askDelete(
  type: "drafts" | "plans" | "skills" | "automations",
  id: string,
  title: string,
) {
  remove.value = { type, id, title };
  s.alert = "";
  confirm.value?.showModal();
}
function cancel() {
  store.finishEdit();
  s.editingPlan = "";
  s.values = {};
  s.selected = undefined;
  s.openDraft = "";
  page(returnTo.value);
}
function back() {
  if (!s.dirty && s.page !== "review") {
    cancel();
    return;
  }
  remove.value = undefined;
  confirm.value?.showModal();
}
async function accept() {
  if (s.busy) return;
  if (!remove.value) cancel();
  else {
    const { type, id } = remove.value;
    await store.remove(type, id);
  }
  confirm.value?.close();
}
async function togglePlan(plan: Plan) {
  if (plan.repeat === "once" && plan.lastDay) return;
  const next = copy(store.db);
  const target = next.plans.find((p) => p.id === plan.id);
  if (!target) return;
  target.enabled = !target.enabled;
  if (await store.save(next)) {
    s.notice = target.enabled
      ? "예약을 재개했습니다. 지난 회차가 있으면 최근 한 건을 준비합니다."
      : "예약을 일시 중지했습니다.";
    if (target.enabled) await store.tick();
  }
}
async function created() {
  page("plans");
  s.notice = "자동화 저장 완료";
  // After the page has moved to its top.
  await nextTick();
  await nextTick();
  group.value?.scrollIntoView({ block: "nearest" });
}
async function toggleAutomation(a: Automation, input: HTMLInputElement) {
  const next = toggled(store.db, a.id, new Date());
  if (!next || !(await store.save(next.library))) {
    // Nothing was saved: the switch goes back to what is stored.
    input.checked = a.enabled;
    return;
  }
  s.notice = next.enabled
    ? "일정 켜짐 · 오늘 예정 시각이 지났으면 바로 실행"
    : "일정 꺼짐";
  if (next.enabled) await store.tick();
}
function standing(a: Automation) {
  const now = runs.state.live;
  if (live(now) && now.run?.id === a.id)
    return now.state === "approval"
      ? "허용 대기"
      : (now.state === "asking" ? "확인 요청 · " : "실행 중 · ") +
          progress(now);
  if (runs.state.waiting.some((w) => w.id === a.id)) return "허용 대기";
  return runs.pending(a.id) ? "실행 대기" : "";
}
// The last run of the automation that has ended, from the journal.
const lastOf = (a: Automation) =>
  props.sessions.find((s) => s.automationId === a.id && s.reason !== null);
async function openLogins() {
  s.alert = s.notice = "";
  const logins = await runs.logins(true);
  if (!logins) s.alert = "로그인 정보 파일 열기 실패";
  else if (logins.state === "refused")
    s.alert = "로그인 정보 파일 형식 오류 · " + logins.line + "번째 줄";
  else s.notice = "로그인 정보 파일 열림 · 메모장에서 입력 후 저장";
}
async function forget() {
  const done = await runs.forget();
  signout.value?.close();
  if (done) s.notice = "FACTOR 브라우저 로그아웃 완료";
  else
    s.alert =
      "FACTOR 브라우저 로그아웃 실패 · 실행 중인 자동화 종료 후 다시 시도";
}
function editPlan(p: Plan) {
  const skill = byId(p.skillId);
  if (!skill) return;
  store.run(skill, p.values);
  s.editingPlan = p.id;
}
watch(
  () => s.page,
  (next, old) => {
    if (["run", "review"].includes(next) && !["run", "review"].includes(old))
      returnTo.value = old;
    else if (!["run", "review"].includes(next)) returnTo.value = next;
    void nextTick(() => {
      scroll.value?.scrollTo(0, 0);
      scroll.value?.focus({ preventScroll: true });
    });
  },
);
watch(
  () => props.active,
  (active) => {
    if (!active) {
      confirm.value?.close();
      recorder.value?.close();
      signout.value?.close();
    }
  },
);
// Clicks of a recorded window are named by the desktop shell under the same
// login as the skill store. Without it a recording keeps scene changes only.
record.attach(
  nativeWatcher((request) =>
    invoke("skill_watch", { generation: store.generation, request }),
  ),
);
const pressed = computed(() => {
  const detail = record.review.value;
  return detail && detail.id === s.edit?.id ? detail : undefined;
});
</script>

<template>
  <section
    class="skill-desk"
    :data-print-active="active"
    data-testid="skill-studio"
    ref="scroll"
    aria-label="업무 스킬"
    tabindex="-1"
  >
    <div class="sk-wrap" :class="{ wide: editing || s.page === 'map' }">
      <div v-if="!editing" class="sk-nav">
        <nav aria-label="스킬 메뉴">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            :data-testid="'skills-' + tab.id"
            :aria-current="s.page === tab.id ? 'page' : undefined"
            @click="page(tab.id)"
          >
            {{ tab.label
            }}<span v-if="tab.id === 'drafts' && store.db.drafts.length">{{
              store.db.drafts.length
            }}</span>
          </button>
        </nav>
        <div class="sk-actions">
          <SkillDrafts
            v-if="agents?.length && s.page === 'library'"
            :studio="studio"
            :agents="agents"
            :active="active"
            :recording="record.state.phase !== 'idle'"
            cards="#draft-cards"
            @settings="emit('settings')"
          />
          <button
            class="sk-primary"
            data-testid="new-skill"
            :disabled="record.state.phase !== 'idle'"
            @click="openRecord"
          >
            <Plus />스킬 만들기
          </button>
        </div>
      </div>
      <button
        v-else
        class="sk-back"
        data-testid="skill-back"
        :disabled="s.busy"
        @click="back"
      >
        <ArrowLeft />{{
          tabs.find((x) => x.id === returnTo)?.label || "목록"
        }}으로
      </button>
      <div v-if="s.error" class="sk-error" role="alert">
        {{ s.error
        }}<button
          class="sk-ghost"
          :disabled="s.loading || s.busy"
          @click="store.read"
        >
          다시 불러오기
        </button>
      </div>
      <p v-if="s.loading" class="sk-muted" role="status">
        이 계정의 스킬을 불러오고 있습니다.
      </p>
      <div v-if="s.alert" class="sk-error" role="alert">
        {{ s.alert
        }}<button @click="s.alert = ''" aria-label="경고 닫기"><X /></button>
      </div>
      <div v-if="s.notice" class="sk-notice" role="status">
        {{ s.notice
        }}<button @click="s.notice = ''" aria-label="안내 닫기"><X /></button>
      </div>

      <template v-if="s.page === 'library' || s.page === 'map'">
        <div class="sk-intro" v-if="s.page === 'library'">
          <h2>반복하는 업무</h2>
          <p>절차는 그대로 두고 이번에 바뀐 값만 입력하세요.</p>
        </div>
        <div
          v-if="s.page === 'library'"
          id="draft-cards"
          data-testid="draft-cards"
        ></div>
        <div v-if="s.pausedRun" class="sk-notice">
          <span>작성 중이던 초안이 있습니다. 이 창에서만 유지됩니다.</span
          ><button
            class="sk-ghost"
            data-testid="resume-draft"
            @click="store.resume"
          >
            이어서 작성
          </button>
        </div>
        <div class="sk-filters">
          <div class="sk-find">
            <Search /><input
              type="search"
              data-testid="skill-search"
              aria-label="스킬 검색"
              placeholder="스킬, 도구, 판단 기준 검색"
              v-model="s.filter"
              maxlength="120"
              @keydown.esc="s.filter = ''"
            />
          </div>
          <select
            aria-label="부서 선택"
            data-testid="skill-department"
            v-model="s.dept"
          >
            <option value="">모든 부서</option>
            <option v-for="dept in departments" :key="dept">{{ dept }}</option>
          </select>
        </div>
        <div v-if="!results.length" class="sk-empty">
          <Search />
          <h3>일치하는 업무가 없습니다</h3>
          <button
            class="sk-ghost"
            @click="
              s.filter = '';
              s.dept = '';
            "
          >
            전체 스킬 보기
          </button>
        </div>
        <template v-else-if="s.page === 'library'">
          <template v-for="mine in [true, false]" :key="Number(mine)">
            <section
              v-if="results.some((skill) => mine === skill.id.startsWith('s-'))"
              class="sk-group"
            >
              <h3>{{ mine ? "내가 만든 스킬" : "기본 양식" }}</h3>
              <article
                class="sk-line"
                v-for="skill in results.filter(
                  (x) => mine === x.id.startsWith('s-'),
                )"
                :key="skill.id"
                :data-testid="'skill-row-' + skill.id"
              >
                <button
                  class="sk-identity"
                  @click="select(skill)"
                  :title="skill.name + ' 절차 보기'"
                >
                  <span class="sk-icon"
                    ><component
                      :is="
                        mine
                          ? Blocks
                          : skill.kind === 'purchase'
                            ? FilePenLine
                            : skill.id === 'quality'
                              ? FileStack
                              : Folders
                      "
                  /></span>
                  <span class="sk-desc"
                    ><span class="sk-name"
                      >{{ skill.name }}<small>{{ skill.dept }}</small></span
                    ><span>{{ skill.purpose }}</span></span
                  >
                </button>
                <div class="sk-actions">
                  <button
                    class="sk-plain"
                    :data-testid="'inspect-' + skill.id"
                    @click="select(skill)"
                  >
                    {{ skill.steps.length }}단계 <ChevronRight />
                  </button>
                  <button
                    class="sk-ghost"
                    :data-testid="'run-' + skill.id"
                    @click="launch(skill)"
                  >
                    초안 작성
                  </button>
                </div>
              </article>
            </section>
          </template>
          <div class="sk-usage">
            <div class="sk-tips">
              <MonitorPlay />
              <div>
                <h3>내 업무를 스킬로 만들려면</h3>
                <p>
                  창 하나나 PC 전체를 녹화하세요. 엑셀 · ERP · 메일처럼
                  프로그램을 오가는 업무도 순서대로 기록합니다. 단계마다 판단
                  기준을 적으면 부서별로 찾아 쓸 수 있습니다.
                </p>
                <button
                  class="sk-text"
                  @click="openRecord"
                  :disabled="record.state.phase !== 'idle'"
                >
                  기록 시작하기<ChevronRight />
                </button>
              </div>
            </div>
            <div class="sk-tips">
              <FilePenLine />
              <div>
                <h3>대화에서 바로 쓰려면</h3>
                <p>
                  ‘/스킬 납기’로 절차를 찾거나 ‘/발주’ 뒤에 업체와 수량을
                  적으세요.
                </p>
                <CopyText :text="example" label="발주 예문 복사" />
              </div>
            </div>
          </div>
        </template>
        <KnowledgeMap
          v-else-if="focus"
          :studio="studio"
          :skill="focus"
          :results="results"
          :agents="agents"
          :active="active"
          :recording="record.state.phase !== 'idle'"
          @settings="$emit('settings')"
          @select="select"
          @launch="launch"
          @edit="edit"
          @remove="(skill) => askDelete('skills', skill.id, skill.name)"
          @automate="(skill) => (automating = skill)"
          @related="
            (skill) => {
              s.filter = '';
              select(skill);
            }
          "
        />
      </template>

      <template v-else-if="s.page === 'plans'">
        <div class="sk-intro">
          <h2>초안 예약</h2>
          <p>
            이 PC에서 로그인한 동안 초안을 준비합니다. 앱을 다시 열면 지난 회차
            중 가장 최근 한 건을 준비합니다. 거래처 전송은 하지 않습니다.
          </p>
        </div>
        <div
          class="sk-empty"
          v-if="!store.db.plans.length && !automations.length"
        >
          <CalendarClock />
          <h3>예약한 스킬이 없습니다</h3>
          <p>양식에 값을 채우고 ‘예약’을 선택하세요.</p>
          <button class="sk-ghost" @click="page('library')">스킬 선택</button>
        </div>
        <p v-else-if="!store.db.plans.length" class="sk-muted">
          예약한 초안 없음
        </p>
        <article
          class="sk-line"
          v-for="p in store.db.plans"
          :key="p.id"
          data-testid="plan-row"
        >
          <div class="sk-identity">
            <span class="sk-icon"><CalendarClock /></span>
            <div class="sk-desc">
              <span class="sk-name"
                >{{ byId(p.skillId)?.name
                }}<small>{{ scheduleText(p) }} {{ p.time }}</small></span
              >
              <span>{{ titleFor(p.values) }}</span><span
                >{{ p.enabled ? "다음 준비일 " : ""
                }}{{ nextAt(p, new Date()) }}</span
              >
            </div>
          </div>
          <div class="sk-actions">
            <button
              v-if="!(p.repeat === 'once' && p.lastDay)"
              class="sk-plain"
              :disabled="!available"
              data-testid="plan-toggle"
              @click="togglePlan(p)"
            >
              <component :is="p.enabled ? Pause : Play" />{{
                p.enabled ? "중지" : "재개"
              }}
            </button>
            <button
              class="sk-ghost"
              :disabled="!available"
              @click="editPlan(p)"
            >
              수정
            </button>
            <button
              class="sk-round"
              :disabled="!available"
              aria-label="예약 삭제"
              @click="askDelete('plans', p.id, byId(p.skillId)?.name || '예약')"
            >
              <Trash2 />
            </button>
          </div>
        </article>
        <div
          ref="group"
          class="sk-row sk-intro sk-next"
          data-testid="automation-group"
        >
          <div>
            <h2>자동화</h2>
            <p>
              저장한 스킬의 단계를 FACTOR 브라우저 · PC 프로그램에서 실행하고
              읽은 화면 정리
            </p>
          </div>
          <div class="sk-actions">
            <button
              class="sk-plain"
              data-testid="logins-file"
              @click="openLogins"
            >
              <FileKey2 />로그인 정보 파일 열기
            </button>
            <button
              class="sk-plain"
              data-testid="browser-forget"
              :disabled="running"
              @click="signout?.showModal()"
            >
              <LogOut />FACTOR 브라우저 로그아웃
            </button>
          </div>
        </div>
        <p
          v-if="!automations.length"
          class="sk-muted"
          data-testid="automation-empty"
        >
          저장한 스킬의 지식 지도에서 ‘자동화’ 선택
        </p>
        <article
          class="sk-line"
          v-for="a in automations"
          :key="a.id"
          data-testid="automation-row"
        >
          <div class="sk-identity">
            <span class="sk-icon"><Zap /></span>
            <div class="sk-desc">
              <span class="sk-name"
                >{{ a.name }}<small>{{ whereText(a.target) }}</small
                ><small v-if="a.signIn">자동 로그인</small></span
              >
              <span
                >{{ byId(a.skillId)?.name }} · {{ scheduleOf(a)
                }}{{
                  nextRun(a, new Date()) ? " · " + nextRun(a, new Date()) : ""
                }}</span
              >
              <span
                v-if="standing(a)"
                class="sk-review-flag"
                data-testid="automation-standing"
                >{{ standing(a) }}</span
              >
              <span
                v-if="lastOf(a)"
                class="sk-last"
                data-testid="automation-last"
                >{{ headText(lastOf(a)!) }} ·
                {{ stamp(lastOf(a)!.ended ?? lastOf(a)!.started) }}
                <button
                  class="sk-text"
                  data-testid="automation-result"
                  @click="$emit('session', lastOf(a)!.id)"
                >
                  결과 보기
                </button></span
              >
            </div>
          </div>
          <div class="sk-actions">
            <label
              v-if="
                a.repeat !== 'manual' && !(a.repeat === 'once' && a.lastDay)
              "
              class="sk-toggle"
              ><input
                type="checkbox"
                role="switch"
                :checked="a.enabled"
                :disabled="!available"
                data-testid="automation-toggle"
                @change="toggleAutomation(a, $event.target as HTMLInputElement)"
              />일정</label
            >
            <button
              class="sk-ghost"
              data-testid="automation-run"
              :disabled="runs.pending(a.id)"
              @click="$emit('launch', a)"
            >
              <Play />지금 실행
            </button>
            <button
              class="sk-round"
              :disabled="!available"
              aria-label="자동화 삭제"
              data-testid="automation-delete"
              @click="askDelete('automations', a.id, a.name)"
            >
              <Trash2 />
            </button>
          </div>
        </article>
      </template>
      <template v-else-if="s.page === 'drafts'">
        <div class="sk-intro">
          <h2>초안함</h2>
          <p>
            내가 저장했거나 예약이 준비한 문서입니다. 다시 열어 수정해도 원본은
            남습니다.
          </p>
        </div>
        <div v-if="!store.db.drafts.length" class="sk-empty">
          <FileStack />
          <h3>저장한 초안이 없습니다</h3>
          <button class="sk-ghost" @click="page('library')">
            첫 초안 만들기
          </button>
        </div>
        <article
          class="sk-line"
          v-for="d in store.db.drafts"
          :key="d.id"
          data-testid="saved-draft"
        >
          <button class="sk-identity" @click="store.run(d.skill, d.values, d)">
            <span class="sk-icon"
              ><component :is="d.planId ? CalendarClock : FilePenLine"
            /></span>
            <span class="sk-desc"
              ><span class="sk-name"
                >{{ d.skill.name
                }}<small>{{
                  d.planId ? "예약 초안" : "직접 작성"
                }}</small></span
              >
              <span>{{ titleFor(d.values) }}</span><span
                v-if="checkOrder(d.skill, d.values).length"
                class="sk-review-flag"
                >검토할 조건 {{ checkOrder(d.skill, d.values).length }}개</span
              >
              <span>{{
                new Date(d.created).toLocaleString("ko-KR", {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              }}</span>
            </span>
          </button>
          <div class="sk-actions">
            <button
              class="sk-ghost"
              data-testid="reuse-draft"
              @click="store.run(d.skill, d.values)"
            >
              복제해서 작성
            </button>
            <button
              class="sk-round"
              :disabled="!available"
              aria-label="초안 삭제"
              @click="askDelete('drafts', d.id, d.skill.name)"
            >
              <Trash2 />
            </button>
          </div>
        </article>
      </template>
      <SkillReview
        v-else-if="s.page === 'review' && s.edit"
        :key="s.editVersion"
        :studio="studio"
        :skill="s.edit"
        :active="active"
        :trace="pressed?.trace"
        :summary="pressed?.summary"
        @cancel="back"
      />
      <SkillForm
        v-else-if="s.page === 'run' && s.selected"
        :key="s.runVersion"
        :studio="studio"
        :skill="s.selected"
        :capture="capture"
        :shared="shared"
        :active="active"
        @check="(n) => $emit('check', n)"
      />
    </div>

    <dialog
      class="sk-modal"
      ref="recorder"
      aria-labelledby="capture-title"
      data-testid="capture-dialog"
      @close="closePicker"
    >
      <button
        class="sk-round sk-close"
        aria-label="닫기"
        @click="recorder?.close()"
      >
        <X />
      </button>
      <h2 id="capture-title">스킬 만들기</h2>
      <p>반복하는 절차를 기록하고 매번 바뀌는 값을 입력 항목으로 나눕니다.</p>
      <label class="sk-field"
        >부서<input
          v-model="team"
          maxlength="32"
          placeholder="부서명 입력"
          data-testid="capture-dept"
      /></label>
      <label class="sk-field"
        >업무 이름<input
          v-model="name"
          maxlength="60"
          placeholder="기록할 업무의 이름"
          data-testid="capture-name"
      /></label>
      <div class="sk-switch">
        <button
          :aria-pressed="chosen === 'purchase'"
          @click="chosen = 'purchase'"
        >
          발주서 양식</button
        ><button
          :aria-pressed="chosen === 'document'"
          @click="chosen = 'document'"
        >
          직접 정할 양식
        </button>
      </div>
      <div class="sk-field" role="group" aria-labelledby="capture-where">
        <span id="capture-where">기록 범위</span>
        <div class="sk-switch">
          <button
            type="button"
            data-testid="record-scope-window"
            :aria-pressed="scope === 'window'"
            @click="scope = 'window'"
          >
            창 하나</button
          ><button
            type="button"
            data-testid="record-scope-desktop"
            :aria-pressed="scope === 'desktop'"
            @click="scope = 'desktop'"
          >
            PC 전체
          </button>
        </div>
      </div>
      <p v-if="scope === 'window'" class="sk-muted">
        선택한 창에는 민감한 내용이 보일 수 있습니다. 인증 화면을 닫고
        시작하세요. 화면에 표시된 입력값은 영상에 보일 수 있습니다. 영상은 검토
        중에만 사용합니다. 최대 10분 또는 64MB입니다.
      </p>
      <p v-else class="sk-muted" data-testid="capture-desktop-note">
        화면 영상에는 메신저 · 메일 · 개인 창도 보입니다. 인증 화면과 개인 창을
        닫고 시작하거나 영상 없이 클릭만 기록하세요. 영상은 검토 중에만 쓰고
        저장하지 않습니다. 최대 10분 또는 64MB입니다.
      </p>
      <div class="sk-error" role="alert" v-if="problem">{{ problem }}</div>
      <div class="sk-modal-actions">
        <button
          class="sk-primary"
          data-testid="record-window"
          @click="start(true)"
        >
          <MonitorPlay />{{
            scope === "window" ? "창 선택 후 녹화" : "화면 선택 후 녹화"
          }}
        </button>
        <button
          class="sk-ghost"
          data-testid="record-actions"
          @click="start(false)"
        >
          <MousePointer2 />{{
            scope === "window" ? "동작만 기록" : "영상 없이 클릭만 기록"
          }}
        </button>
      </div>
      <dl class="sk-scope" data-testid="capture-scope">
        <dt>클릭 기록</dt>
        <dd v-if="scope === 'window'">
          선택한 창에서 누른 항목의 이름(버튼 · 메뉴 · 링크 · 목록 행) · ID · 웹
          페이지 주소 · 누른 위치 · 창 제목
        </dd>
        <dd v-else>
          모든 프로그램에서 누른 항목의 이름(버튼 · 메뉴 · 링크 · 목록 행) ·
          프로그램 이름 · ID · 웹 페이지 주소 · 누른 위치 · 창 제목
        </dd>
        <dt>기록 제외</dt>
        <dd>
          {{
            scope === "window"
              ? "입력한 값 · 키 입력 · 소리 · 다른 창"
              : "입력한 값 · 키 입력 · 소리 · FACTOR · 작업 표시줄 · 시작 메뉴"
          }}
        </dd>
      </dl>
      <p class="sk-muted">
        {{
          scope === "window"
            ? "동작 기록은 FACTOR 안에서 지원하는 작업과 직접 남긴 표식에 한합니다."
            : "누른 순서대로 단계를 만들고 프로그램이 바뀐 단계에 이름을 붙입니다. 자동화는 단계마다 그 프로그램 창으로 옮겨 가며 실행합니다."
        }}
      </p>
      <div class="sk-modal-actions sk-secondary-actions">
        <button class="sk-plain" @click="write" data-testid="write-skill">
          <FilePenLine />직접 작성
        </button>
        <button class="sk-plain" @click="file?.click()">
          <FileUp />영상·스킬 열기
        </button>
        <button class="sk-plain" @click="paste = !paste">JSON 붙여넣기</button>
        <input
          ref="file"
          type="file"
          hidden
          accept="video/mp4,video/webm,.json"
          data-testid="import-work"
          @change="readFile"
        />
      </div>
      <template v-if="paste"
        ><label class="sk-field"
          >스킬 JSON<textarea
            v-model="content"
            rows="3"
            maxlength="64000"
          /></label
        ><button class="sk-ghost" @click="importText(content)">
          검토하기
        </button></template
      >
    </dialog>
    <dialog ref="confirm" class="sk-modal sk-short" aria-label="변경 확인">
      <h2>{{ remove ? "삭제할까요?" : "작성을 그만할까요?" }}</h2>
      <p>
        {{
          remove
            ? remove.title + " 항목을 이 PC에서 삭제합니다."
            : s.page === "review"
              ? "검토 중인 영상과 작성 내용이 사라집니다."
              : "저장하지 않은 내용이 사라집니다."
        }}
      </p>
      <div class="sk-modal-actions">
        <button class="sk-ghost" autofocus @click="confirm?.close()">
          취소</button
        ><button
          class="sk-danger"
          :disabled="s.busy"
          data-testid="discard-yes"
          @click="accept"
        >
          {{ remove ? "삭제" : "그만하기" }}
        </button>
      </div>
    </dialog>
    <dialog
      ref="signout"
      class="sk-modal sk-short"
      aria-labelledby="forget-title"
      data-testid="forget-dialog"
    >
      <h2 id="forget-title">FACTOR 브라우저 로그아웃</h2>
      <p>FACTOR 브라우저에 남은 로그인 상태 · 쿠키 · 방문 기록 삭제</p>
      <div class="sk-modal-actions">
        <button class="sk-ghost" autofocus @click="signout?.close()">
          취소</button
        ><button class="sk-danger" data-testid="forget-yes" @click="forget">
          로그아웃
        </button>
      </div>
    </dialog>
    <SkillAutomation
      v-if="automating"
      :key="automating.id"
      :studio="studio"
      :skill="automating"
      :active="active"
      @close="automating = undefined"
      @created="created"
    />
  </section>
</template>

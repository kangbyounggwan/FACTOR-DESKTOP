import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  shallowRef,
  watch,
  type Ref,
} from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  copy,
  emptyLibrary,
  librarySchema,
  templates,
  runDue,
  due,
  normalize,
  uid,
  blankValues,
  plainSkill,
  type Automation,
  type Skill,
  type Library,
  type Values,
  type Draft,
  type Step,
} from "./model";
import {
  automationLimit,
  dueRuns,
  runOf,
  useRuns,
  type RunRequest,
} from "./automation";
import { knowledge, understandSkill, type SkillResult } from "./knowledge";
import { dayOf } from "../today";
type Snapshot = { revision: string; data: Library };
export type SkillIO = (
  generation: number,
  update?: Snapshot,
) => Promise<Snapshot>;
export const storage: SkillIO = (generation, update) =>
  invoke<Snapshot>("skill_store", { generation, update: update ?? null });
export const runner = (generation: number, request: RunRequest) =>
  invoke<unknown>("skill_run", { generation, request });
export type Page = "library" | "map" | "plans" | "drafts" | "run" | "review";
export const message = (err: unknown) => {
  if (String(err) === "SKILLS_CONFLICT")
    return "다른 창에서 저장한 변경이 있습니다. 다시 불러온 뒤 확인해 주세요.";
  if (String(err) === "SKILLS_LIMIT")
    return "저장 공간이 부족합니다. 이전 초안을 정리해 주세요.";
  return "업무 스킬을 저장하거나 불러오지 못했습니다. 다른 창과 이 PC의 저장 상태를 확인해 주세요.";
};
/** How a step proposal lands: saved in place, or, for a skill that plans
 * use, as a copy opened in review. */
export type ProposalRule = "place" | "copy" | "gone";
export type Adopted = "saved" | "copy" | "changed" | "gone" | "failed";
/** A copy's name beside the original in its department: ‘ 수정안’, then
 * ‘ 수정안 2’ and on, the original cut so the whole stays within 60. */
export function copyName(
  name: string,
  dept: string,
  skills: readonly Pick<Skill, "name" | "dept">[],
) {
  const taken = new Set(
    skills
      .filter((s) => normalize(s.dept) === normalize(dept))
      .map((s) => normalize(s.name)),
  );
  for (let n = 1; ; n++) {
    const tail = n === 1 ? " 수정안" : " 수정안 " + n;
    let head = name.trim();
    while (head && head.length + tail.length > 60)
      head = Array.from(head).slice(0, -1).join("").trimEnd();
    const next = head + tail;
    if (!taken.has(normalize(next))) return next;
  }
}
export function useSkills(
  generation: number,
  now: Ref<Date>,
  onReady: () => void,
  io = storage,
  drive = runner,
) {
  const db = shallowRef<Library>(emptyLibrary());
  let reading = false,
    editingBaseline = "";
  let revision = "",
    alive = true,
    queued = false;
  const state = reactive({
    loading: true,
    busy: false,
    loaded: false,
    error: "",
    notice: "",
    newCount: 0,
    started: false,
    page: "library" as Page,
    dept: "",
    filter: "",
    focusId: "purchase",
    selected: undefined as Skill | undefined,
    pausedRun: undefined as
      | { skill: Skill; values: Values; openDraft: string; editingPlan: string }
      | undefined,
    values: {} as Values,
    edit: undefined as Skill | undefined,
    openDraft: "",
    editingPlan: "",
    reviewed: false,
    dirty: false,
    editingOriginal: "",
    alert: "",
    editVersion: 0,
    runVersion: 0,
    reviewVideo: "",
    captureNote: "",
    orderDay: dayOf(new Date()),
    // Scheduled automation runs of an earlier day that were not carried out.
    passed: 0,
  });
  // Lives with the login, not with a page: a run goes on, and asks, while
  // the user works elsewhere in the app.
  const runs = useRuns((request) => drive(generation, request), onReady);
  const all = computed(() => [...db.value.skills, ...templates]);
  const graph = computed(() => knowledge(all.value));
  function setSnapshot(server: Snapshot) {
    const next = librarySchema.safeParse(server.data);
    if (!next.success || typeof server.revision !== "string")
      throw Error("invalid skill collection");
    db.value = next.data;
    revision = server.revision;
  }
  async function read() {
    if (!alive || state.busy || reading) return;
    reading = true;
    state.loading = true;
    try {
      const s = await io(generation);
      if (!alive) return;
      setSnapshot(s);
      state.loaded = true;
      state.error = "";
    } catch (e) {
      if (alive) {
        state.error = message(e);
        state.loaded = false;
      }
    } finally {
      reading = false;
      if (alive) state.loading = false;
    }
    if (alive && state.loaded) await tick();
  }
  async function save(data: Library) {
    if (!alive || !state.loaded || state.busy || state.loading) return false;
    if (
      data.drafts.length > 100 ||
      data.plans.length > 40 ||
      data.skills.length > 80 ||
      (data.automations?.length ?? 0) > automationLimit
    ) {
      state.alert =
        "이 PC 저장 한도 도달 · 사용하지 않는 스킬 · 초안 · 예약 · 자동화 정리";
      return false;
    }
    // An unused key is not written, so such a library stays as it was.
    if (!data.automations?.length) delete data.automations;
    const parsed = librarySchema.safeParse(data);
    if (!parsed.success) {
      state.alert =
        "이름, 입력 항목과 예약값을 확인해 주세요. 인증 정보는 저장할 수 없습니다.";
      return false;
    }
    state.busy = true;
    try {
      const result = await io(generation, { revision, data: parsed.data });
      if (!alive) return false;
      setSnapshot(result);
      state.error = "";
      return true;
    } catch (e) {
      if (alive) {
        state.error = message(e);
        if (String(e) === "SKILLS_CONFLICT") state.loaded = false;
      }
      return false;
    } finally {
      state.busy = false;
      if (queued && alive) {
        queued = false;
        queueMicrotask(() => void tick());
      }
    }
  }
  async function tick() {
    if (
      !alive ||
      state.loading ||
      !state.loaded ||
      !(
        db.value.plans.some((p) => p.enabled) ||
        db.value.automations?.some((a) => a.enabled && a.repeat !== "manual")
      )
    )
      return;
    if (state.busy) {
      queued = true;
      return;
    }
    const at = new Date();
    if (db.value.plans.some((p) => due(p, at))) {
      const r = runDue(db.value, at);
      if (r.full)
        state.alert =
          "초안이 100건이라 예약이 대기 중입니다. 이전 초안을 먼저 정리하세요.";
      if (r.ready.length && (await save(r.library))) {
        state.newCount += r.ready.length;
        onReady();
      }
    }
    // The occurrence is marked and saved first. A second window then finds
    // it taken, or loses the save, and starts nothing.
    const r = dueRuns(db.value, at);
    if ((r.ready.length || r.passed) && (await save(r.library))) {
      state.passed += r.passed;
      for (const a of r.ready) launch(a, true);
    }
  }
  function launch(a: Automation, scheduled = false) {
    const skill = db.value.skills.find((s) => s.id === a.skillId);
    return !!skill && runs.start(runOf(a, skill, scheduled));
  }
  watch(now, () => void tick());
  onMounted(() => void read());
  onBeforeUnmount(() => {
    alive = false;
    runs.dispose();
    release();
    db.value = emptyLibrary();
  });
  function release() {
    if (state.reviewVideo) URL.revokeObjectURL(state.reviewVideo);
    state.reviewVideo = "";
    state.captureNote = "";
  }
  function show(page: Page) {
    state.started = true;
    state.page = page;
    state.alert = "";
    state.notice = "";
    if (page === "drafts") state.newCount = 0;
  }
  function run(skill: Skill, values = blankValues(skill), draft?: Draft) {
    state.selected = copy(skill);
    state.values = copy(values);
    state.orderDay = draft?.day || dayOf(new Date());
    state.openDraft = draft?.id || "";
    state.editingPlan = "";
    state.runVersion++;
    state.dirty = false;
    show("run");
  }
  function resume() {
    const paused = state.pausedRun;
    if (!paused) return;
    run(paused.skill, paused.values);
    state.pausedRun = undefined;
    state.openDraft = paused.openDraft;
    state.editingPlan = paused.editingPlan;
    state.dirty = true;
  }
  function edit(
    skill: Skill,
    original = "",
    steps?: Step[],
    media = "",
    note = "",
  ) {
    if (state.page === "run" && state.selected && state.dirty) {
      state.pausedRun = {
        skill: copy(state.selected),
        values: copy(state.values),
        openDraft: state.openDraft,
        editingPlan: state.editingPlan,
      };
    }
    release();
    state.edit = copy(skill);
    if (steps) state.edit.steps = copy(steps);
    state.reviewVideo = media;
    state.captureNote = note;
    state.editingOriginal = original;
    editingBaseline = original
      ? JSON.stringify(db.value.skills.find((s) => s.id === original))
      : "";
    state.reviewed = false;
    state.editVersion++;
    state.dirty = false;
    show("review");
  }
  function finishEdit() {
    release();
    state.edit = undefined;
    state.dirty = false;
    state.reviewed = false;
    state.editingOriginal = "";
    editingBaseline = "";
  }
  async function register(s: Skill) {
    if (
      !state.reviewed ||
      state.page !== "review" ||
      s.id !== state.edit?.id ||
      !s.steps.some((t) => t.reason.trim())
    ) {
      state.alert = "판단 기준과 절차를 검토한 뒤 저장해 주세요.";
      return false;
    }
    const lib = copy(db.value);
    if (
      lib.skills.some(
        (o) =>
          o.id !== s.id &&
          normalize(o.name) === normalize(s.name) &&
          normalize(o.dept) === normalize(s.dept),
      )
    ) {
      state.alert =
        "이 부서에 같은 이름의 스킬이 있습니다. 이름을 구분해 주세요.";
      return false;
    }
    if (state.editingOriginal) {
      const at = lib.skills.findIndex((v) => v.id === state.editingOriginal);
      if (at < 0) {
        state.alert = "이 스킬이 삭제됐습니다. 새 스킬로 등록해 주세요.";
        return false;
      }
      if (JSON.stringify(lib.skills[at]) !== editingBaseline) {
        state.alert =
          "다른 창에서 이 스킬을 수정했습니다. 최신 버전을 열어 변경 사항을 확인하세요.";
        return false;
      }
      if (lib.plans.some((p) => p.skillId === s.id)) {
        state.alert =
          "예약에서 사용 중입니다. 예약을 삭제한 뒤 수정하거나 새 스킬로 복제하세요.";
        return false;
      }
      if (lib.automations?.some((a) => a.skillId === s.id)) {
        state.alert =
          "자동화에서 사용 중 · 자동화 삭제 뒤 수정하거나 새 스킬로 복제";
        return false;
      }
      lib.skills[at] = s;
    } else lib.skills.unshift(s);
    if (!(await save(lib))) return false;
    finishEdit();
    state.focusId = s.id;
    state.filter = "";
    state.dept = s.dept;
    show("map");
    state.notice = "검토한 절차를 이 PC에 저장했습니다.";
    return true;
  }
  // A step proposal from Claude Code or Codex that the user applied on its
  // card. Only the steps change, and only on the skill as the card showed
  // it. An automation keeps pointing at the same skill id, so it runs the
  // new steps from its next run. A skill that plans use keeps its steps: its
  // copy opens in review, as an edit of it would, and so does a built-in
  // template, which never changes. Normal edits keep the checks of
  // register().
  function proposalRule(id: string): ProposalRule {
    if (templates.some((t) => t.id === id)) return "copy";
    if (!db.value.skills.some((s) => s.id === id)) return "gone";
    return db.value.plans.some((p) => p.skillId === id) ? "copy" : "place";
  }
  async function applyProposal(base: Skill, next: Skill): Promise<Adopted> {
    const rule = proposalRule(base.id);
    if (rule !== "place") return rule;
    const lib = copy(db.value);
    const at = lib.skills.findIndex((s) => s.id === base.id);
    if (JSON.stringify(lib.skills[at]) !== JSON.stringify(base))
      return "changed";
    if (next.id !== base.id) return "failed";
    lib.skills[at] = { ...lib.skills[at], steps: copy(next.steps) };
    return (await save(lib)) ? "saved" : "failed";
  }
  function proposalCopy(base: Skill, next: Skill, note = "") {
    const twin: Skill = {
      ...copy(base),
      id: uid(),
      name: copyName(base.name, base.dept, db.value.skills),
      steps: copy(next.steps),
    };
    edit(twin, "", undefined, "", note);
    return twin;
  }
  // A skill a session drafted from nothing opens in review as a new one:
  // its name, department and purpose are the user's to give there.
  function proposalDraft(next: Skill, name = "", note = "") {
    const fresh: Skill = {
      ...copy(next),
      id: uid(),
      name,
      dept: "",
      purpose: "",
    };
    edit(fresh, "", undefined, "", note);
    return fresh;
  }
  /** A review is on show, or kept behind another page: opening another one
   * would replace it. */
  const reviewOpen = () => state.page === "review" && !!state.edit;
  async function saveDraft(skill: Skill, values: Values) {
    const lib = copy(db.value);
    const d: Draft = {
      id: uid(),
      skill: plainSkill(skill),
      values: copy(values),
      created: Date.now(),
      day: dayOf(new Date()),
      planId: "",
    };
    lib.drafts.unshift(d);
    const runVersion = state.runVersion;
    if (!(await save(lib))) return;
    if (state.page !== "run" || state.runVersion !== runVersion) return;
    state.openDraft = d.id;
    state.orderDay = d.day;
    state.dirty = false;
    state.notice = "초안을 이 PC에 저장했습니다.";
  }
  async function remove(
    type: "skills" | "plans" | "drafts" | "automations",
    id: string,
  ) {
    const lib = copy(db.value);
    if (type === "skills" && lib.plans.some((p) => p.skillId === id)) {
      state.alert = "이 스킬을 사용하는 예약을 먼저 삭제하세요.";
      return false;
    }
    if (type === "skills" && lib.automations?.some((a) => a.skillId === id)) {
      state.alert = "이 스킬을 쓰는 자동화 먼저 삭제";
      return false;
    }
    if (type === "automations" && runs.active(id)) {
      state.alert = "실행 중인 자동화 · 중지 뒤 삭제";
      return false;
    }
    const rows: { id: string }[] = lib[type] ?? [];
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return false;
    rows.splice(i, 1);
    if (!(await save(lib))) return false;
    if (type === "automations") runs.drop(id);
    if (type === "skills") {
      state.focusId = "purchase";
      state.dept = "";
      state.filter = "";
      show("library");
    }
    state.notice = "삭제했습니다.";
    return true;
  }
  function ask(q: string, previous?: SkillResult) {
    return understandSkill(
      all.value,
      graph.value,
      q,
      new Date(),
      previous,
      db.value.drafts,
    );
  }
  return reactive({
    generation,
    state,
    db,
    all,
    graph,
    runs,
    read,
    save,
    tick,
    launch,
    show,
    run,
    resume,
    edit,
    finishEdit,
    register,
    proposalRule,
    applyProposal,
    proposalCopy,
    proposalDraft,
    reviewOpen,
    saveDraft,
    remove,
    ask,
  });
}
export type Studio = ReturnType<typeof useSkills>;

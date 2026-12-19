import {
  onBeforeUnmount,
  onMounted,
  computed,
  reactive,
  shallowRef,
} from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  profileSchema,
  ruleSchema,
  snapshotSchema,
  sameCondition,
  sameQuestion,
  shareable,
  usesSkills,
  asksForProfile,
  asksForLastQuestion,
  type Profile,
  type Snapshot,
  type Setting,
  type Rule,
  type Fields,
  type Suggestion,
} from "./work-context";
import { illustrative } from "./example-context";

export function useWorkContext(generation: number) {
  const saved = shallowRef<Snapshot>();
  const profile = shallowRef<Profile>();
  const saving = shallowRef(false);
  const loading = shallowRef(false);
  const error = shallowRef("");
  const unavailable = shallowRef(false);
  let pending: Promise<void> | undefined;
  let closed = false;
  let checked = 0;
  const data = computed(() => saved.value?.data);
  const scope = computed(() => profile.value?.scope);
  const skillsEnabled = computed(() => usesSkills(data.value, profile.value));
  const bookmarks = computed(
    () => data.value?.bookmarks.filter((b) => b.scope === scope.value) ?? [],
  );
  const otherBookmarks = computed(
    () => (data.value?.bookmarks.length ?? 0) - bookmarks.value.length,
  );
  function remembered(question: string) {
    return bookmarks.value.some((b) => sameQuestion(b.question, question));
  }
  const rules = computed(
    () =>
      data.value?.rules
        .filter((r) => r.scope === scope.value)
        .sort((a, b) => b.updated - a.updated) ?? [],
  );
  const otherCount = computed(
    () => (data.value?.rules.length ?? 0) - rules.value.length,
  );
  function refresh(): Promise<void> {
    if (pending) return pending;
    if (closed || saving.value) return Promise.resolve();
    pending = loadContext().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  async function loadContext() {
    const previous = scope.value;
    loading.value = true;
    error.value = "";
    profile.value = undefined;
    const [store, identity] = await Promise.allSettled([
      invoke("context_store", { generation, update: null }).then((x) =>
        snapshotSchema.parse(x),
      ),
      invoke("work_profile", { generation }).then((x) =>
        profileSchema.parse(x),
      ),
    ]);
    if (closed) return;
    saved.value = store.status === "fulfilled" ? store.value : undefined;
    profile.value =
      identity.status === "fulfilled" ? identity.value : undefined;
    if (previous !== scope.value) unavailable.value = false;
    if (!saved.value)
      error.value =
        "기억을 읽지 못했습니다. 저장한 내용을 사용하지 않고 대화합니다.";
    else if (profile.value === undefined)
      error.value = "소속을 확인할 수 없어 업무 맥락을 잠시 사용하지 않습니다.";
    checked = Date.now();
    loading.value = false;
  }
  // Expired affiliation is never used while a refresh is in progress.
  function currentScope() {
    if (closed || loading.value) return;
    // Refresh just before the native 15 minute expiry. A transient outage
    // doesn't turn every new question into a fresh profile request.
    const age = Date.now() - checked;
    if (
      age < 0 ||
      age >= (profile.value && data.value ? 14 * 60_000 : 60_000)
    ) {
      void refresh();
      return;
    }
    return scope.value;
  }
  function ready() {
    return !!currentScope() && !saving.value && !!data.value?.enabled;
  }
  function prepare(q: string) {
    currentScope();
    // Give a direct request for personal data a chance to use the single
    // in-flight login lookup. Never stall greetings or ordinary questions.
    if (!pending || (!asksForProfile(q) && !asksForLastQuestion(q))) return;
    const lookup = pending;
    return new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 1500);
      const finish = () => {
        clearTimeout(timeout);
        resolve();
      };
      void lookup.then(finish, finish);
    });
  }
  function reportSupport(key: string, available: boolean) {
    if (!closed && key === scope.value) unavailable.value = !available;
  }
  async function persist(patch: Partial<Snapshot["data"]>) {
    const base = saved.value;
    if (closed || !base || saving.value || loading.value) return false;
    const update = snapshotSchema.safeParse({
      revision: base.revision,
      data: { ...base.data, ...patch },
    });
    if (!update.success) {
      error.value =
        "내용과 길이를 확인해 주세요. 개인정보나 인증 정보는 저장할 수 없습니다.";
      return false;
    }
    error.value = "";
    saving.value = true;
    try {
      const result = snapshotSchema.parse(
        await invoke("context_store", { generation, update: update.data }),
      );
      if (closed) return false;
      saved.value = result;
      return true;
    } catch (e) {
      if (closed) return false;
      if (e === "SKILLS_CONFLICT") {
        // Never apply stale user input over another window's later change.
        saved.value = undefined;
        error.value =
          "다른 창에서 기억이 변경됐습니다. 다시 불러온 뒤 확인해 주세요.";
      } else
        error.value =
          "이 PC에 변경 사항을 저장하지 못했습니다. 다시 시도해 주세요.";
      return false;
    } finally {
      saving.value = false;
    }
  }
  async function toggle(key: Setting) {
    if (key !== "skills") return persist({ [key]: !data.value?.[key] });
    if (skillsEnabled.value)
      return persist({ skills: false, skillScope: undefined });
    if (!ready() || !profile.value?.department) return false;
    // A matching department label alone cannot carry a previous opt-in
    // across a transfer to another company, factory or department.
    return persist({ skills: true, skillScope: scope.value });
  }
  async function toggleQuestion(question: string, expected: string) {
    const base = data.value;
    if (!base || !expected || expected !== currentScope()) {
      error.value = "현재 소속을 다시 확인해 주세요.";
      return false;
    }
    if (remembered(question)) {
      return persist({
        bookmarks: base.bookmarks.filter(
          (b) => b.scope !== expected || !sameQuestion(b.question, question),
        ),
      });
    }
    if (
      !base.enabled ||
      !base.history ||
      !shareable(question, 200) ||
      illustrative(question) ||
      question.length < 4
    ) {
      error.value = "이 질문은 보관할 수 없습니다.";
      return false;
    }
    if (base.bookmarks.length >= 20) {
      error.value =
        "질문은 20개까지 보관할 수 있습니다. 설정에서 사용하지 않는 질문을 지워 주세요.";
      return false;
    }
    return persist({
      bookmarks: [{ scope: expected, question }, ...base.bookmarks],
    });
  }
  function clearQuestions() {
    return persist({ bookmarks: [] });
  }
  async function save(fields: Fields, previous?: Rule, expected = scope.value) {
    const base = data.value;
    if (!ready() || !base || !expected || expected !== scope.value) {
      error.value = "소속과 기억 설정을 다시 확인한 뒤 저장해 주세요.";
      return false;
    }
    if (previous && !rules.value.some((r) => r.id === previous.id)) {
      error.value =
        "이전 기준이 변경되거나 삭제됐습니다. 최신 기준을 확인해 주세요.";
      return false;
    }
    if (!previous && base.rules.length >= 80) {
      error.value =
        "기준을 80개까지 저장할 수 있습니다. 사용하지 않는 기준을 먼저 삭제해 주세요.";
      return false;
    }
    const draft = ruleSchema.safeParse({
      id: crypto.randomUUID(),
      scope: expected,
      updated: Date.now(),
      topic: fields.topic.trim(),
      condition: fields.condition.trim(),
      rule: fields.rule.trim(),
    });
    if (!draft.success) {
      error.value =
        "업무와 조건을 입력하고 판단 기준을 4자 이상 작성해 주세요. 링크와 개인정보는 제외해 주세요.";
      return false;
    }
    if (
      rules.value.some(
        (r) => r.id !== previous?.id && sameCondition(r, draft.data),
      )
    ) {
      error.value = "같은 업무와 조건이 있습니다. 기존 기준을 수정해 주세요.";
      return false;
    }
    return persist({
      rules: [draft.data, ...base.rules.filter((r) => r.id !== previous?.id)],
    });
  }
  async function remember(candidate: Suggestion) {
    if (candidate.status !== "review" || saving.value || loading.value) return;
    if (await save(candidate, candidate.previous, candidate.scope))
      candidate.status = "saved";
  }
  function remove(id: string) {
    return persist({
      rules: data.value?.rules.filter((r) => r.id !== id) ?? [],
    });
  }
  function clear() {
    return persist({ rules: [] });
  }
  const onReturn = () => {
    if (document.visibilityState !== "hidden") currentScope();
  };
  onMounted(() => {
    void refresh();
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onReturn);
      document.addEventListener("visibilitychange", onReturn);
    }
  });
  onBeforeUnmount(() => {
    closed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    }
    saved.value = undefined;
    profile.value = undefined;
  });
  return reactive({
    profile,
    scope,
    skillsEnabled,
    data,
    rules,
    otherCount,
    bookmarks,
    otherBookmarks,
    remembered,
    toggleQuestion,
    clearQuestions,
    saving,
    loading,
    error,
    refresh,
    currentScope,
    prepare,
    reportSupport,
    unavailable,
    ready,
    toggle,
    save,
    remember,
    remove,
    clear,
  });
}
export type WorkContext = ReturnType<typeof useWorkContext>;

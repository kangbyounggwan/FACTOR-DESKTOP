import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const code = buildSync({
  stdin: {
    contents: [
      "work-context",
      "clarification",
      "skills/knowledge",
      "use-work-context",
    ]
      .map((name) => 'export * from "./src/' + name + '";')
      .join("\n"),
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
const mod = { exports: {} };
const vue = require("vue");
let invoke, mounted, unmount;
Function(
  "module",
  "exports",
  "require",
  code,
)(mod, mod.exports, (id) =>
  id === "vue"
    ? {
        ...vue,
        onMounted: (fn) => {
          mounted = fn;
        },
        onBeforeUnmount: (fn) => {
          unmount = fn;
        },
      }
    : id === "@tauri-apps/api/core"
      ? { invoke: (...a) => invoke(...a) }
      : require(id),
);
const {
  recall,
  profileSchema,
  snapshotSchema,
  shareable,
  readQuestion,
  pendingQuestion,
  asReply,
  knowledge,
  authoredSkills,
  recentPrompts,
  rememberableTurns,
  useWorkContext,
} = mod.exports;
const company = "a".repeat(64);
const profile = {
  scope: company,
  department: "구매운영팀",
  jobTitle: "조달 담당",
};
const rule = {
  id: crypto.randomUUID(),
  scope: company,
  updated: 1,
  topic: "원자재 조달",
  condition: "긴급 발주",
  rule: "납기 이후에 단가를 확인한다",
};
const data = {
  v: 1,
  enabled: true,
  profile: true,
  skills: false,
  history: true,
  rules: [rule],
};
const example = {
  name: "검수",
  purpose: "입고품 확인",
  kind: "document",
  dept: profile.department,
  id: "sample",
  systems: [],
  terms: ["샘플"],
  fields: [],
  steps: [{ from: "template", action: "입고", reason: "예시 사유" }],
};
const saved = {
  ...example,
  id: "mine",
  name: "소재 조달",
  terms: ["알루미늄", "원자재"],
  steps: [
    { from: "factor", action: "견적 검토", reason: "납기부터 검토" },
    ...example.steps,
  ],
};
const other = {
  ...saved,
  id: "outside",
  dept: "기술팀",
  name: "타 부서용 조달",
  terms: ["다른 부서"],
};
const query = (question, opts = {}) =>
  recall({
    question,
    profile,
    history: [],
    resuming: false,
    data,
    others: [],
    skills: [],
    graph: knowledge([]),
    ...opts,
  });
const ask = (question, extra = {}) => ({
  contextScope: company,
  question,
  source: "factor",
  phase: "done",
  answer: "assistant-only",
  ...extra,
});
const allowed = (v) => v.references.filter((r) => r.source !== "profile");
const ptext = (v) => JSON.stringify(v.references);
const canRemember = (thread, t, scope) =>
  rememberableTurns(thread, scope).has(t);

test("the last example blocks earlier drafts but an independent personal question can be saved", () => {
  const before = ask("먼저 볼 서류 알려줘");
  const example = ask("앞의 이야기는 전부 예시야");
  const resume = ask("내 소속이 어디야?", { clarifiedBy: "test" });
  const profile = ask("내 부서와 직무를 알려 줘");
  const thread = { turns: [before, example, resume, profile] };
  assert.deepEqual([...rememberableTurns(thread, company)], [profile]);
  assert.deepEqual(recentPrompts([thread], company), [profile.question]);
  assert.deepEqual(allowed(query("서류 알려줘", { others: [thread] })), []);
  assert.equal(
    rememberableTurns({ ...thread, target: "server" }, company).size,
    0,
  );
  assert.equal(rememberableTurns(thread, "other").size, 0);
  thread.turns.push(ask("이것도 예시야"));
  assert.equal(rememberableTurns(thread, company).size, 0);
});

test("a fresh first-person lookup after an example uses only the permitted profile", () => {
  const history = [ask("가상의 회의 순서를 정해 줘")];
  const opts = { history, others: [{ turns: [ask("내 부서 기록")] }] };
  const fresh = query("내 부서 알려줘", opts);
  assert.deepEqual(
    fresh.references.map((r) => r.source),
    ["profile"],
  );
  assert.match(ptext(fresh), /구매운영팀/);
  assert.equal(query("그 회의에 내 부서를 넣어줘", opts), undefined);
  assert.equal(query("내 부서 알려줘", { ...opts, resuming: true }), undefined);
  assert.deepEqual(
    query("내 부서 알려줘", { ...opts, data: { ...data, profile: false } })
      .references,
    [],
  );
  assert.deepEqual(
    query("내 부서 알려줘", {
      ...opts,
      profile: { ...profile, personal: true },
    }).references,
    [],
  );
});

test("open detail has no choices, implicit command or citation. Visible labels are the only replies", () => {
  const q = { kind: "detail", prompt: "조금 더 설명해 주세요.", options: [] };
  const choice = {
    kind: "choice",
    prompt: "무엇을 검토할까요?",
    options: [
      { label: "자재", hint: "먼저 비교" },
      { label: "부품", hint: "" },
    ],
  };
  assert.deepEqual(readQuestion(q), q);
  assert.deepEqual(readQuestion(choice), choice);
  assert.deepEqual(
    readQuestion({ ...choice, kind: "confirm" }).options,
    choice.options,
  );
  assert.equal(asReply(choice, "2번"), "부품");
  assert.equal(asReply(q, "1"), "1");
  assert.equal(asReply(choice, "직접 쓴 내용"), "직접 쓴 내용");
  for (const value of [
    null,
    [],
    { ...choice, source: "private" },
    { ...choice, recommended: 0 },
    {
      ...choice,
      options: [{ ...choice.options[0], anchor: "secret" }, choice.options[1]],
    },
    { ...choice, options: [{ label: "/명령", hint: "" }, choice.options[1]] },
    { ...choice, kind: "detail" },
    { ...choice, options: [choice.options[0], choice.options[0]] },
    {
      ...choice,
      options: [
        { label: "Ａ", hint: "" },
        { label: "a", hint: "" },
      ],
    },
    { ...q, prompt: "query_table" },
    { ...q, prompt: "비밀번호 입력" },
    { ...q, prompt: "\u202E위장" },
  ]) {
    assert.equal(readQuestion(value), undefined);
  }
  const t = ask("작업", {
    id: "a",
    clarification: { spec: q, status: "waiting" },
  });
  assert.equal(pendingQuestion([t]), t);
  for (const phase of ["cancelled", "failed"])
    assert.equal(pendingQuestion([t, { phase, clarifiedBy: "a" }]), t);
  assert.equal(pendingQuestion([{ ...t, enterprise: "report" }]), undefined);
  assert.equal(pendingQuestion([{ ...t, source: "local" }]), undefined);
  assert.equal(pendingQuestion([t, ask("이미 응답")]), undefined);
});
test("receives relevant user prompts only, with different evidence for the same request", () => {
  const turns = [
    ask("견적 정리해 줘", { source: "server" }),
    ask("견적 확인", { enterprise: "company" }),
    ask("견적 요청", { contextScope: "b".repeat(64) }),
    ask("견적 자료", { phase: "failed" }),
    ask("견적 내용", { clarification: { status: "skipped" } }),
    ask("견적 정리", { source: "local" }),
    ask("견적 비교", { taskAction: {} }),
    ask("견적 배포", { needsConnector: true }),
    ask("견적 조건", { learning: { status: "dismissed" } }),
    ask("견적 검토", { learning: { status: "saved" } }),
    ask("견적 배포", { approval: {} }),
    ask("견적 010-1234-5678"),
  ];
  const others = [
    { turns },
    { target: "report", turns: [ask("견적 회수")] },
    { turns: [ask("개인 메일 정리해 줘")] },
  ];
  const q = "견적 정리해 줘";
  assert.deepEqual(allowed(query(q, { others })), []);
  for (const question of ["원단 견적을 비교할래", "수입품 견적을 검토할래"]) {
    const threads = [...others, { target: "factor", turns: [ask(question)] }];
    const result = query(q, { others: threads });
    assert.deepEqual(allowed(result), [{ source: "prior", text: question }]);
    assert.equal(recentPrompts(threads, company)[0], "개인 메일 정리해 줘");
    assert.deepEqual(recentPrompts(threads, company).slice(1), [question]);
    assert.doesNotMatch(ptext(result), /assistant-only|010-|@|a{64}|scope/);
    assert.deepEqual(
      allowed(query(q, { others: threads, data: { ...data, history: false } })),
      [],
    );
  }
});
test("no examples, other departments, templates, or raw recording material in work knowledge", () => {
  const skills = [saved, other];
  const graph = knowledge([example, ...skills]);
  const q = "원자재 견적 검토";
  const dataWithSkills = { ...data, skills: true, skillScope: company };
  assert.deepEqual(
    query(q, {
      skills,
      graph,
      data: dataWithSkills,
      profile: { ...profile, scope: "b".repeat(64) },
    }).references,
    [],
  );
  assert.deepEqual(authoredSkills([example, ...skills], profile.department), [
    saved,
  ]);
  assert.equal(
    query(q, { skills, graph }).references.some((r) => r.source === "skill"),
    false,
  );
  const text = ptext(query(q, { skills, graph, data: dataWithSkills }));
  assert.match(text, /납기부터 검토/);
  assert.match(text, /알루미늄/);
  assert.doesNotMatch(
    text,
    /샘플|예시 사유|다른 부서|타 부서|mine|\.mp4|기술팀/,
  );
  assert.equal(
    query(q, { skills, graph, data: dataWithSkills, profile: null }),
    undefined,
  );
  assert.deepEqual(
    allowed(query("음악 추천", { skills, graph, data: dataWithSkills })),
    [],
  );
});
test("same subject, explicit correction and stale or forged suggestions", () => {
  const raw = {
    topic: "원자재 조달",
    condition: "긴급 발주",
    rule: "앞으로 견적 검토는 품질 승인이 우선",
    replaces: 2,
  };
  const req = query(raw.rule, {
    history: [{ question: "원자재 긴급 발주 기준을 변경할래" }],
    resuming: true,
  });
  assert.deepEqual(
    req.references.map((r) => r.source),
    ["profile", "rule"],
  );
  assert.equal(req.suggest(raw).previous.id, rule.id);
  assert.equal(req.suggest({ ...raw, replaces: 0 }).previous.id, rule.id);
  assert.equal(req.suggest(raw).status, "review");
  assert.doesNotMatch(ptext(req), /scope|updated|[a-f0-9]{8}-/);
  for (const patch of [
    { rule: "추정한 내용입니다" },
    { condition: "비밀번호 1234" },
    { id: "no" },
    { replaces: 1 },
    { replaces: 3 },
    { replaces: -1 },
    { replaces: 1.2 },
    { replaces: true },
  ]) {
    assert.equal(req.suggest({ ...raw, ...patch }), undefined);
  }
  const q = "긴급 발주";
  assert.equal(query(q, { data: { ...data, enabled: false } }), undefined);
  assert.deepEqual(
    allowed(query(q, { profile: { ...profile, scope: "b".repeat(64) } })),
    [],
  );
  assert.deepEqual(
    query(q, { data: { ...data, profile: false } }).references.map(
      (r) => r.source,
    ),
    ["rule"],
  );
});
test("bounded context omits identifiers, contact details, links and authentication information", () => {
  for (const s of [
    "test@example.com",
    "010-1234-5678",
    "API_KEY=abc",
    "C:\\folder\\temp.txt",
    "secret_column",
    "인증번호 123456",
    "001122334455",
    "<b>title</b>",
    "javascript:alert(1)",
    "http://example.invalid",
    "x".repeat(381),
  ]) {
    assert.equal(shareable(s), false, s);
  }
  const rules = Array.from({ length: 12 }, (_, i) => ({
    ...rule,
    id: crypto.randomUUID(),
    topic: "긴급 발주 " + i,
  }));
  const others = Array.from({ length: 8 }, (_, i) => ({
    turns: [ask("긴급 발주용 " + i)],
  }));
  const refs = query("긴급 발주", {
    data: { ...data, rules, skills: true },
    others,
  }).references;
  assert.ok(refs.length <= 8);
  assert.equal(refs.filter((r) => r.source === "rule").length, 4);
  assert.equal(refs.filter((r) => r.source === "prior").length, 2);
  assert.ok(
    !snapshotSchema.safeParse({
      revision: "",
      data: { ...data, rules: [rule, rule] },
    }).success,
  );
});
test("optimistic write, changed scope, no silent overwrite or repeated confirmation", async () => {
  let writes = 0,
    conflict = false;
  let snapshot = { revision: "", data: structuredClone(data) },
    active = profile;
  invoke = async (command, args) => {
    assert.equal(args.generation, 9);
    if (command === "work_profile") return active;
    assert.equal(command, "context_store");
    if (!args.update) return snapshot;
    if (conflict) throw "SKILLS_CONFLICT";
    assert.equal(args.update.revision, snapshot.revision);
    writes++;
    snapshot = { ...args.update, revision: String(writes) };
    return snapshot;
  };
  const memory = useWorkContext(9);
  mounted();
  await new Promise((r) => setImmediate(r));
  assert.ok(memory.ready());
  const replacement = {
    ...rule,
    previous: rule,
    status: "review",
    rule: "품질을 가장 먼저 확인한다",
  };
  await Promise.all([
    memory.remember(replacement),
    memory.remember(replacement),
  ]);
  assert.equal(writes, 1);
  assert.equal(replacement.status, "saved");
  assert.notEqual(memory.rules[0].id, rule.id);
  const stale = { ...replacement, status: "review" };
  await memory.remember(stale);
  assert.equal(writes, 1);
  assert.equal(stale.status, "review");
  active = { ...profile, scope: "c".repeat(64) };
  await memory.refresh();
  assert.equal(memory.rules.length, 0);
  assert.equal(memory.otherCount, 1);
  await memory.remember({ ...stale, previous: undefined });
  assert.equal(writes, 1);
  conflict = true;
  assert.equal(await memory.toggle("enabled"), false);
  assert.equal(memory.data, undefined);
  assert.equal(memory.ready(), false);
  await memory.refresh();
  conflict = false;
  assert.equal(await memory.clear(), true);
  assert.equal(memory.otherCount, 0);
  unmount();
  assert.equal(memory.ready(), false);
  assert.equal(memory.data, undefined);
});

test("an action word alone cannot retrieve an unrelated personal rule", () => {
  const custom = {
    ...rule,
    topic: "제목 표기",
    condition: "긴 문서",
    rule: "작성자와 범위를 확인한다",
  };
  const opts = { data: { ...data, rules: [custom] } };
  assert.deepEqual(allowed(query("출발 시각을 확인해", opts)), []);
  assert.equal(
    allowed(query("제목 표기 기준을 알려줘", opts))[0].source,
    "rule",
  );
});
test("an explicit request for the previous question can recall it without keyword overlap", () => {
  const recent = ask("교육을 위한 도입 문구를 검토해 줘");
  const others = [{ turns: [ask("작업 범위를 문서로 정리해 줘"), recent] }];
  for (const q of [
    "지난 대화에서 뭘 물어봤지?",
    "내가 마지막으로 한 질문이 뭐였지?",
    "What was my last question?",
  ]) {
    assert.deepEqual(
      query(q, { others }).references,
      [{ source: "prior", text: recent.question }],
      q,
    );
    assert.deepEqual(
      query(q, { others, data: { ...data, history: false } }).references,
      [],
    );
  }
  for (const q of [
    "작업",
    "지난번처럼",
    "최근 질문지 양식 알려줘",
    "이전 공지사항 보여 줘",
  ])
    assert.deepEqual(query(q, { others }).references, [], q);
  assert.deepEqual(
    query("지난 대화에서 뭘 물어봤지?", {
      others,
      history: [{ question: "안녕" }],
    }).references,
    [],
  );
});
test("illustrations and retrospective corrections stay out of later suggestions and work memory", () => {
  const q = "정리할 때 제목부터 확인해";
  for (const prefix of [
    "예를 들어 ",
    "예시로 ",
    "가상의 사례 ",
    "아직 테스트 중이고 ",
    "For example, ",
  ]) {
    assert.equal(query(prefix + q), undefined);
  }
  const corrected = { turns: [ask(q), ask("앞의 이야기는 전부 예시야")] };
  assert.deepEqual(recentPrompts([corrected], company), []);
  assert.deepEqual(
    allowed(query("제목을 확인해 줘", { others: [corrected] })),
    [],
  );
  assert.equal(
    query(q, { history: corrected.turns, resuming: true }),
    undefined,
  );
  assert.ok(query("내일은 장비 테스트 결과를 정리해"));
});
test("ordinary sign-in looks up only the active account and survives a missing, slow or failed profile", async () => {
  const calls = [];
  let active = profile;
  let finish;
  const first = new Promise((resolve) => {
    finish = resolve;
  });
  invoke = async (name, args) => {
    calls.push(name);
    assert.equal(args.generation, 12);
    if (name === "context_store") {
      assert.equal(args.update, null);
      return { revision: "", data };
    }
    assert.equal(name, "work_profile");
    assert.deepEqual(Object.keys(args), ["generation"]);
    if (calls.length === 2) await first;
    if (active === undefined) throw Error("network");
    return active;
  };
  const work = useWorkContext(12);
  mounted();
  assert.equal(work.ready(), false);
  assert.equal(work.scope, undefined);
  assert.deepEqual(calls, ["context_store", "work_profile"]);
  assert.equal(work.prepare("문장을 간결하게 고쳐 줘"), undefined);
  const early = work.prepare("내 부서가 어디야?");
  const prior = work.prepare("이전 질문을 알려줘");
  assert.ok(early && prior);
  assert.deepEqual(calls, ["context_store", "work_profile"]);
  finish();
  await Promise.all([early, prior]);
  assert.equal(work.scope, profile.scope);
  assert.ok(work.ready());
  assert.equal(work.rules.length, 1);
  work.reportSupport(work.scope, false);
  assert.equal(work.unavailable, true);
  active = null;
  await work.refresh();
  assert.equal(work.ready(), false);
  assert.equal(work.rules.length, 0);
  assert.equal(work.unavailable, false);
  active = {
    personal: true,
    scope: "b".repeat(64),
    department: "",
    jobTitle: "",
  };
  await work.refresh();
  assert.ok(work.ready());
  assert.equal(work.rules.length, 0);
  assert.equal(work.skillsEnabled, false);
  assert.equal(
    profileSchema.safeParse({ ...active, department: "다른 팀" }).success,
    false,
  );
  active = undefined;
  await work.refresh();
  assert.equal(work.ready(), false);
  assert.equal(work.scope, undefined);
  assert.match(work.error, /소속/);
  active = profile;
  await work.refresh();
  assert.ok(work.ready());
  unmount();
  assert.equal(work.profile, undefined);
  assert.equal(work.data, undefined);
});
test("verified personal accounts reuse only relevant questions from their own partition", () => {
  const personal = {
    scope: "b".repeat(64),
    personal: true,
    department: "",
    jobTitle: "",
  };
  const q = "문맥 점검용 별칭을 이전 대화에서 어떻게 정했는지 별칭만 답해줘.";
  const marker = "문맥 점검용 별칭은 잔물결파랑-754 입니다.";
  const others = [
    { turns: [ask("문맥 점검용 별칭은 다른 계정입니다.")] },
    { turns: [ask(marker, { contextScope: personal.scope })] },
  ];
  const opts = {
    profile: personal,
    others,
    data: { ...data, skills: true, skillScope: company },
    skills: [saved],
    graph: knowledge([saved]),
  };
  assert.deepEqual(query(q, opts).references, [
    { source: "prior", text: marker },
  ]);
  assert.deepEqual(query("내 부서와 직무는?", opts).references, []);
  assert.deepEqual(
    query(q, { ...opts, data: { ...opts.data, history: false } }).references,
    [],
  );
  assert.deepEqual(
    query(q, { ...opts, profile: { ...personal, scope: "c".repeat(64) } })
      .references,
    [],
  );
  assert.equal(query(q, { ...opts, profile: null }), undefined);
});
test("later matching terms are searched before applying the disclosure limit", () => {
  const term = {
    ...saved,
    terms: ["결재", "운송", "환급", "증빙", "비용전표"],
  };
  const opts = {
    skills: [term],
    graph: knowledge([term]),
    data: { ...data, skills: true, skillScope: company },
  };
  const answer = query("비용전표를 어떻게 준비해?", opts);
  assert.ok(
    answer.references.some(
      (r) => r.source === "skill" && r.text.includes("비용전표"),
    ),
  );
  assert.ok(
    answer.references
      .filter((r) => r.source === "skill")
      .every((r) => r.text.split(" · ").length <= 5),
  );
});
test("only a relevant question uses a verified department. No default job or unrelated history", () => {
  const threads = [{ turns: [ask("사진을 정리해 줘")] }];
  for (const q of [
    "작업",
    "안녕",
    "정리해 줘",
    "회의 내용을 정리해 줘",
    "글을 짧게 써줘",
  ]) {
    assert.deepEqual(query(q, { others: threads }).references, [], q);
  }
  for (const q of [
    "내 부서가 어디야?",
    "내부서뭐야",
    "나는 어느 부서야?",
    "우리 팀에 맞게 표현해 줘",
    "내 직무가 뭐야?",
    "What is my department?",
  ]) {
    const req = query(q);
    assert.equal(req.key, company);
    assert.deepEqual(req.references, [
      { source: "profile", text: "부서 구매운영팀 · 직무 조달 담당" },
    ]);
    assert.deepEqual(
      query(q, { data: { ...data, profile: false } }).references,
      [],
    );
  }
  assert.deepEqual(
    query("내 부서는?", {
      profile: { ...profile, department: "", jobTitle: "" },
    }).references,
    [],
  );
});
test("one explicitly saved question survives re-login, filtered by scope and settings, without its answer", async () => {
  const question = "방문 일정의 발표 순서를 다듬어 줘";
  const t = ask(question);
  assert.ok(canRemember({ turns: [t] }, t, company));
  assert.ok(!canRemember({ turns: [t, ask("이건 예시야")] }, t, company));
  assert.ok(!canRemember({ turns: [t] }, t, "b".repeat(64)));
  assert.ok(
    !canRemember({ turns: [t] }, { ...t, enterprise: "report" }, company),
  );
  let current = profile;
  let snap = { revision: "", data: { ...data, rules: [] } };
  invoke = async (name, args) => {
    if (name === "work_profile") return current;
    if (args.update) snap = { ...args.update, revision: "a" };
    return snap;
  };
  const start = async (g) => {
    const w = useWorkContext(g);
    mounted();
    await new Promise((r) => setImmediate(r));
    return w;
  };
  let w = await start(1);
  assert.deepEqual(w.bookmarks, []);
  assert.ok(!(await w.toggleQuestion("예시로 " + question, company)));
  assert.ok(!(await w.toggleQuestion("test@example.invalid", company)));
  assert.ok(await w.toggleQuestion(question, company));
  assert.deepEqual(snap.data.bookmarks, [{ scope: company, question }]);
  unmount();
  w = await start(2);
  assert.equal(w.remembered(question), true);
  assert.deepEqual(recentPrompts([], company, w.data.bookmarks), [question]);
  const q = "발표 순서를 다시 검토해 줘";
  const refs = () =>
    query(q, { profile: current, data: w.data, others: [{ turns: [t] }] })
      .references;
  assert.deepEqual(refs(), [{ source: "prior", text: question }]);
  assert.deepEqual(query(q, { data: w.data }).references, refs());
  assert.deepEqual(
    query(q, { data: w.data, history: [{ question }] }).references,
    [],
  );
  await w.toggle("history");
  assert.deepEqual(refs(), []);
  await w.toggle("history");
  assert.equal(w.skillsEnabled, false);
  assert.ok(await w.toggle("skills"));
  assert.equal(w.skillsEnabled, true);
  current = { ...profile, scope: "b".repeat(64) };
  await w.refresh();
  assert.equal(w.skillsEnabled, false);
  assert.equal(w.otherBookmarks, 1);
  assert.equal(w.bookmarks.length, 0);
  assert.deepEqual(refs(), []);
  assert.deepEqual(recentPrompts([], current.scope, w.data.bookmarks), []);
  assert.ok(!(await w.toggleQuestion(question, company)));
  assert.ok(await w.clearQuestions());
  assert.deepEqual(snap.data.bookmarks, []);
  unmount();
});

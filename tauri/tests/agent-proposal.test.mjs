// Step proposals from Claude Code or Codex: the shared skill item, the
// revision check, applying a proposal to a copy of the skill, the store rule
// that saves it and the share composable of a run session and a skill page.
// The skill store and the agent_link command are simulated in memory.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const compiled = buildSync({
  stdin: {
    contents: [
      'export * from "./src/skills/proposal";',
      'export { templates, skillSchema } from "./src/skills/model";',
      'export { eventOf } from "./src/skills/clicks";',
      'export { runOf } from "./src/skills/automation";',
      'export { useSkills, copyName } from "./src/skills/store";',
      'export { runItem, placeOf, agentError, fieldName, itemBudget, useAgentShare } from "./src/agent-link";',
    ].join("\n"),
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
// Mount and unmount run by hand; the command answers from the test.
const hooks = { mounted: [], unmounted: [] };
const vue = {
  ...require("vue"),
  onMounted: (fn) => hooks.mounted.push(fn),
  onBeforeUnmount: (fn) => hooks.unmounted.push(fn),
};
const ipc = { calls: [], answer: async () => null };
const tauri = {
  invoke: (cmd, args) => {
    ipc.calls.push([cmd, structuredClone(args)]);
    return ipc.answer(cmd, args);
  },
};
const module = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  compiled,
)(module, module.exports, (id) =>
  id === "vue" ? vue : id === "@tauri-apps/api/core" ? tauri : require(id),
);
const {
  revisionOf,
  skillItem,
  merge,
  applyProposal,
  draftId,
  draftSkill,
  isDraft,
  noteName,
  controlText,
  staleText,
  eventOf,
  templates,
  skillSchema,
  runOf,
  useSkills,
  copyName,
  runItem,
  placeOf,
  agentError,
  fieldName,
  itemBudget,
  useAgentShare,
} = module.exports;
const mount = () => hooks.mounted.splice(0).forEach((fn) => fn());
const unmount = () => hooks.unmounted.splice(0).forEach((fn) => fn());
async function until(ok, what) {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.fail("timed out: " + what);
}

const recorded = {
  id: "s-0d3f",
  name: "설비 조회",
  dept: "생산팀",
  purpose: "설비 상태 확인",
  kind: "document",
  systems: [],
  terms: [],
  fields: [{ key: "arg0", label: "설비", required: true }],
  steps: [
    { action: "MES 열기", reason: "조회 화면 이동", from: "manual", at: null },
    {
      action: "‘조회’ 버튼 클릭",
      reason: "상태 확인",
      from: "click",
      at: 1.5,
      event: {
        role: "button",
        name: "조회",
        id: "btn-query",
        address: "https://mes.example.invalid/equipment",
      },
    },
    { action: "결과 확인", reason: "", from: "scene", at: 3 },
  ],
  target: { kind: "browser", address: "https://mes.example.invalid/equipment" },
};
const proposal = (revision, change = {}) => ({
  id: "p-1",
  session: "s-1",
  tool: "claude",
  skillId: recorded.id,
  revision,
  source: { kind: "skill" },
  title: recorded.name,
  after: 2,
  add: [
    {
      action: "‘저장’ 버튼 클릭",
      role: "button",
      name: "저장",
      reason: "결과 보관",
    },
    { action: "‘닫기’ 탭 선택", role: "tab", name: "닫기", reason: "" },
  ],
  edits: [{ n: 3, action: "가동 상태 확인", reason: "정지 설비 표시" }],
  note: "저장 단계 추가",
  receivedAt: 1,
  ...change,
});

test("The shared skill item keeps the procedure and the kind and name of a control only", async () => {
  assert.ok(skillSchema.safeParse(recorded).success);
  const revision = await revisionOf(recorded);
  assert.match(revision, /^[0-9a-f]{64}$/);
  assert.equal(await revisionOf(structuredClone(recorded)), revision);
  // The same skill built in another key order has the same revision.
  const reordered = Object.fromEntries(Object.entries(recorded).reverse());
  reordered.steps = recorded.steps.map((step) =>
    Object.fromEntries(Object.entries(step).reverse()),
  );
  assert.equal(await revisionOf(reordered), revision);
  assert.notEqual(
    await revisionOf({ ...recorded, purpose: "설비 상태 확인 " }),
    revision,
  );
  const item = skillItem(recorded, revision);
  assert.deepEqual(item, {
    kind: "skill",
    skillId: "s-0d3f",
    revision,
    title: "설비 조회",
    purpose: "설비 상태 확인",
    steps: [
      { n: 1, action: "MES 열기", reason: "조회 화면 이동" },
      {
        n: 2,
        action: "‘조회’ 버튼 클릭",
        reason: "상태 확인",
        role: "button",
        name: "조회",
      },
      { n: 3, action: "결과 확인", reason: "" },
    ],
  });
  const text = JSON.stringify(item);
  for (const kept of [
    "btn-query",
    "mes.example.invalid",
    "at",
    "from",
    "target",
  ])
    assert.ok(!text.includes('"' + kept) && !text.includes(kept + '"'), kept);
  // A control without a name is shared as a plain step.
  const nameless = structuredClone(recorded);
  nameless.steps[1].event.name = " ";
  assert.equal(skillItem(nameless, revision).steps[1].role, undefined);
  // Templates are skills too.
  assert.equal(
    skillItem(templates[0], revision).steps.length,
    templates[0].steps.length,
  );
});

test("Edits use the numbers the proposal saw and new steps go after the step it named", async () => {
  const revision = await revisionOf(recorded);
  const result = await applyProposal(recorded, proposal(revision));
  assert.equal(result.ok, true);
  const steps = result.skill.steps;
  assert.deepEqual(
    steps.map((s) => s.action),
    [
      "MES 열기",
      "‘조회’ 버튼 클릭",
      "‘저장’ 버튼 클릭",
      "‘닫기’ 탭 선택",
      "가동 상태 확인",
    ],
  );
  assert.deepEqual(result.added, [2, 3]);
  assert.deepEqual(result.edited, [4]);
  assert.deepEqual(steps[2], {
    action: "‘저장’ 버튼 클릭",
    reason: "결과 보관",
    from: "manual",
    at: null,
    event: { role: "button", name: "저장" },
  });
  // The recorded click and the other steps are untouched.
  assert.deepEqual(steps[1], recorded.steps[1]);
  assert.equal(steps[4].from, "scene");
  assert.equal(steps[4].reason, "정지 설비 표시");
  assert.deepEqual(result.skill.target, recorded.target);
  assert.ok(skillSchema.safeParse(result.skill).success);
  // The skill given is not changed.
  assert.equal(recorded.steps.length, 3);
  // null puts them at the end, 0 at the start.
  assert.deepEqual(
    merge(recorded, proposal(revision, { after: null, edits: [] })).added,
    [3, 4],
  );
  const first = merge(
    recorded,
    proposal(revision, { after: 0, edits: [{ n: 1, action: "MES 로그인" }] }),
  );
  assert.deepEqual([first.added, first.edited], [[0, 1], [2]]);
  assert.equal(first.skill.steps[2].action, "MES 로그인");
});

test("A proposal against another version, another skill or an invalid result is refused", async () => {
  const revision = await revisionOf(recorded);
  const changed = structuredClone(recorded);
  changed.steps[0].reason = "바뀜";
  assert.deepEqual(await applyProposal(changed, proposal(revision)), {
    ok: false,
    reason: "changed",
  });
  assert.deepEqual(
    await applyProposal({ ...recorded, id: "s-other" }, proposal(revision)),
    {
      ok: false,
      reason: "other",
    },
  );
  for (const change of [
    { after: 4 },
    { after: -1 },
    { edits: [{ n: 4, action: "x" }] },
    {
      edits: [
        { n: 1, action: "a" },
        { n: 1, action: "b" },
      ],
    },
    { add: [{ action: "", role: "button", name: "x", reason: "" }] },
    { add: [{ action: "두 줄\n동작", role: "button", name: "x", reason: "" }] },
    { add: [{ action: "a", role: "password", name: "x", reason: "" }] },
    {
      add: [
        {
          action: "토큰 넣기",
          role: "button",
          name: "Bearer abcdef",
          reason: "",
        },
      ],
    },
    {
      add: Array.from({ length: 48 }, () => ({
        action: "a",
        role: "menu",
        name: "m",
        reason: "",
      })),
    },
  ])
    assert.deepEqual(
      merge(recorded, proposal(revision, change)),
      { ok: false, reason: "invalid" },
      JSON.stringify(change).slice(0, 60),
    );
});

test("A click step saved before presses were kept keeps its control; an edit naming another is refused", async () => {
  // Saved before a press kept its control: the wording names it.
  const older = structuredClone(recorded);
  delete older.steps[1].event;
  assert.deepEqual(eventOf(older.steps[1]), { role: "button", name: "조회" });
  const revision = await revisionOf(older);
  // Its wording edited: the step keeps pressing 조회.
  const kept = merge(
    older,
    proposal(revision, {
      add: [],
      edits: [{ n: 2, action: "조회 버튼을 눌러 목록 표시" }],
    }),
  );
  assert.equal(kept.ok, true);
  assert.deepEqual(kept.skill.steps[1].event, { role: "button", name: "조회" });
  assert.equal(kept.skill.steps[1].action, "조회 버튼을 눌러 목록 표시");
  // Steps no edit touches are pinned as well, and so stay as they press.
  const added = merge(older, proposal(revision, { edits: [] }));
  assert.deepEqual(added.skill.steps[1].event, {
    role: "button",
    name: "조회",
  });
  // A wording that names another control than the step presses is refused,
  // for a step pinned now and one recorded with its control alike.
  for (const [skill, n] of [
    [older, 2],
    [recorded, 2],
  ]) {
    const moved = merge(
      skill,
      proposal(await revisionOf(skill), {
        add: [],
        edits: [{ n, action: "‘삭제’ 버튼 클릭" }],
      }),
    );
    assert.deepEqual(moved, { ok: false, reason: "control" });
  }
  // A step a proposal added names its control the same way.
  const inserted = merge(
    recorded,
    proposal(await revisionOf(recorded), { edits: [] }),
  );
  const again = merge(
    inserted.skill,
    proposal(await revisionOf(inserted.skill), {
      add: [],
      edits: [{ n: 3, action: "‘삭제’ 메뉴 선택" }],
    }),
  );
  assert.deepEqual(again, { ok: false, reason: "control" });
  // The same control in other words, and a reason alone, go through.
  const same = merge(
    recorded,
    proposal(await revisionOf(recorded), {
      add: [],
      edits: [{ n: 2, action: "‘조회’ 버튼 클릭", reason: "다시 조회" }],
    }),
  );
  assert.equal(same.ok, true);
  assert.equal(controlText, "클릭 대상을 바꾸는 수정 · 적용 안 함");
  // The shared item names the control of such a step too.
  assert.deepEqual(skillItem(older, revision).steps[1], {
    n: 2,
    action: "‘조회’ 버튼 클릭",
    reason: "상태 확인",
    role: "button",
    name: "조회",
  });
});

test("A new skill drafted from nothing takes added steps only and opens in review as a new skill", async () => {
  const id = draftId();
  assert.ok(isDraft(id));
  assert.ok(!isDraft(recorded.id) && !isDraft("purchase"));
  assert.match(id, /^[a-z][a-z0-9-]{0,47}$/);
  // The same empty skill for the same id: its revision holds after a reload.
  const blank = draftSkill(id);
  assert.deepEqual(draftSkill(id), blank);
  assert.equal(await revisionOf(draftSkill(id)), await revisionOf(blank));
  const item = skillItem(blank, await revisionOf(blank));
  assert.deepEqual(item, {
    kind: "skill",
    skillId: id,
    revision: await revisionOf(blank),
    title: "새 스킬",
    purpose: "",
    steps: [],
  });
  const asked = proposal(await revisionOf(blank), {
    skillId: id,
    after: null,
    edits: [],
  });
  const result = await applyProposal(blank, asked);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.skill.steps.map((s) => [s.action, s.from, s.event]),
    [
      ["‘저장’ 버튼 클릭", "manual", { role: "button", name: "저장" }],
      ["‘닫기’ 탭 선택", "manual", { role: "tab", name: "닫기" }],
    ],
  );
  // Its name, department and purpose are the user's to give in review.
  assert.equal(skillSchema.safeParse(result.skill).success, false);
  // Edits have nothing to edit; a step out of its rule is refused.
  assert.deepEqual(merge(blank, { ...asked, edits: [{ n: 1, action: "x" }] }), {
    ok: false,
    reason: "invalid",
  });
  assert.deepEqual(
    merge(blank, {
      ...asked,
      add: [{ action: "두 줄\n동작", role: "button", name: "x", reason: "" }],
    }),
    { ok: false, reason: "invalid" },
  );
  // A note that is plainly a name names the new skill; a sentence does not.
  assert.equal(noteName("주간 실적 점검"), "주간 실적 점검");
  assert.equal(noteName("  출하 현황 조회 "), "출하 현황 조회");
  for (const note of [
    "",
    "저장 단계를 추가했습니다",
    "확인해 주세요",
    "두 줄\n메모",
    "단계 추가. 확인 필요",
    "가".repeat(31),
  ])
    assert.equal(noteName(note), "", JSON.stringify(note));
});

test("A run's record fits FACTOR's limits before it is shared", () => {
  const big = "가".repeat(80);
  const page = (i) => ({
    title: "화면 " + i,
    address: "https://mes.example.invalid/p" + i,
    headings: ["표"],
    tables: [
      {
        caption: "설비",
        head: ["설비", "상태"],
        rows: Array.from({ length: 100 }, () => Array(12).fill(big)),
        more: 0,
      },
    ],
    text: "글".repeat(4000),
  });
  const run = {
    sessionId: "run-17",
    title: "설비 조회",
    labels: Array.from({ length: 60 }, (_, i) => "단계 " + i),
    log: Array.from({ length: 250 }, (_, i) => i + 1 + ". 완료"),
    pages: Array.from({ length: 12 }, (_, i) => page(i)),
  };
  const item = runItem(run, "s-0d3f", "a".repeat(64));
  const size = new TextEncoder().encode(JSON.stringify(item)).length;
  assert.ok(size <= itemBudget, String(size));
  assert.equal(item.kind, "run");
  assert.equal(item.labels.length, 50);
  assert.ok(item.log.length <= 200);
  assert.equal(item.log.at(-1), "250. 완료");
  assert.ok(item.pages.length <= 10 && item.pages.length > 0);
  // Rows left out are counted, not lost silently.
  const kept = item.pages[0].tables[0];
  assert.equal(kept.rows.length + kept.more, 100);
  // The input stays as it was.
  assert.equal(run.pages[0].tables[0].rows.length, 100);
  // A small record is shared whole.
  const small = runItem(
    { ...run, labels: ["a"], log: ["1. 완료"], pages: [] },
    "s-0d3f",
    "b".repeat(64),
  );
  assert.deepEqual(small.pages, []);
  assert.deepEqual(small.log, ["1. 완료"]);
  // Text is never cut inside a surrogate pair.
  const emoji = runItem(
    { ...run, pages: [{ ...page(0), tables: [], text: "😀".repeat(40000) }] },
    "s",
    "c".repeat(64),
    20000,
  );
  assert.ok(!/[\ud800-\udbff]$/.test(emoji.pages[0]?.text ?? ""));
  // A screen as the run engine keeps it: only the shared fields leave, and
  // the address keeps its origin and path.
  const [read] = runItem(
    {
      ...run,
      pages: [
        {
          ...page(0),
          step: 2,
          changing: true,
          address:
            "https://kim:pw@mes.example.invalid:8443/eq/list?token=1#top",
        },
      ],
    },
    "s",
    "d".repeat(64),
  ).pages;
  assert.deepEqual(Object.keys(read), [
    "title",
    "address",
    "headings",
    "tables",
    "text",
  ]);
  assert.equal(read.address, "https://mes.example.invalid:8443/eq/list");
  // FACTOR blacks out a login value in what a screen showed, which the
  // renderer never knows: screen text is cut at a line break only, so that
  // it never ends inside such a value.
  const lines = Array.from({ length: 400 }, (_, i) => "행 " + i + " 값 abc123");
  const cut = runItem(
    {
      ...run,
      log: [],
      pages: [{ ...page(0), tables: [], text: lines.join("\n") }],
    },
    "s",
    "e".repeat(64),
    6000,
  ).pages[0].text;
  assert.ok(cut.length > 0 && cut.length < lines.join("\n").length);
  assert.ok(
    lines.join("\n").startsWith(cut + "\n"),
    JSON.stringify(cut.slice(-20)),
  );
  assert.ok(cut.split("\n").every((line) => lines.includes(line)));
  // One long line with no break goes whole rather than in part.
  const single = runItem(
    {
      ...run,
      log: [],
      pages: [{ ...page(0), tables: [], text: "x".repeat(9000) }],
    },
    "s",
    "f".repeat(64),
    6000,
  ).pages[0];
  assert.equal(single?.text ?? "", "");
});

test("Screen addresses keep origin and path only, and only for the web", () => {
  assert.equal(
    placeOf("https://mes.example.invalid/a/b?x=1#y"),
    "https://mes.example.invalid/a/b",
  );
  assert.equal(placeOf("http://10.0.0.5:8080/"), "http://10.0.0.5:8080/");
  assert.equal(
    placeOf("https://u:p@mes.example.invalid"),
    "https://mes.example.invalid/",
  );
  assert.equal(
    placeOf("https://mes.example.invalid/한글"),
    "https://mes.example.invalid/%ED%95%9C%EA%B8%80",
  );
  for (const address of [
    "",
    "about:blank",
    "file:///C:/x.html",
    "chrome-error://x",
    "javascript:alert(1)",
    "not a url",
  ])
    assert.equal(placeOf(address), "", address);
  const long = "https://mes.example.invalid/" + "a".repeat(400);
  assert.equal(placeOf(long), "https://mes.example.invalid");
});

test("A refused item names the field in the user's words, never a value", () => {
  assert.equal(fieldName("steps.3.action"), "단계 3 동작");
  assert.equal(fieldName("labels.2"), "단계 2 이름");
  assert.equal(fieldName("log.12"), "실행 기록 12번째 줄");
  assert.equal(fieldName("pages.1.address"), "읽은 화면 1 주소");
  assert.equal(fieldName("purpose"), "목적");
  assert.equal(
    agentError("AGENT_SECRET:steps.2.action"),
    "단계 2 동작에 로그인 정보 · 공유 안 함",
  );
  assert.equal(
    agentError("AGENT_ITEM:pages.1.address"),
    "읽은 화면 1 주소 형식 확인 · 공유 안 함",
  );
  assert.equal(
    agentError("AGENT_ITEM_SIZE"),
    "공유 항목이 너무 큼 · 읽은 화면 줄이기",
  );
  assert.equal(agentError("AGENT_DECLINED"), "공유 허용 안 함 · 창 열지 않음");
  // Anything unexpected after the code is not shown.
  assert.equal(
    agentError("AGENT_SECRET:kim.factory pw=1"),
    "AI 공급자 계정 확인 실패 · 다시 확인",
  );
});

// One storage for the login, as the native store is.
function storage(data) {
  let saved = { revision: "1", data: structuredClone(data) };
  return {
    saved: () => structuredClone(saved.data),
    io: async (generation, update) => {
      assert.equal(generation, 7);
      if (update) {
        if (update.revision !== saved.revision) throw "SKILLS_CONFLICT";
        saved = {
          revision: String(Number(saved.revision) + 1),
          data: structuredClone(update.data),
        };
      }
      return structuredClone(saved);
    },
  };
}
const idle = {
  state: "idle",
  index: 0,
  total: 0,
  log: [],
  shown: false,
  docked: false,
  page: null,
};
async function studioOn(t, data) {
  const disk = storage(data);
  const studio = useSkills(
    7,
    vue.ref(new Date(2026, 11, 17, 9)),
    () => {},
    disk.io,
    async () => idle,
  );
  t.after(unmount);
  mount();
  await until(
    () => studio.state.loaded && !studio.state.loading && !studio.state.busy,
    "읽기",
  );
  return { studio, disk };
}
const automation = {
  id: "s-auto",
  skillId: recorded.id,
  name: "설비 조회 자동화",
  target: { kind: "browser", address: "https://mes.example.invalid/equipment" },
  start: "2026-12-01",
  time: "09:00",
  repeat: "manual",
  lastDay: "",
  enabled: true,
};
const plan = {
  id: "s-plan",
  skillId: recorded.id,
  values: { arg0: "A-01" },
  start: "2027-01-05",
  time: "09:00",
  repeat: "once",
  lastDay: "",
  enabled: false,
};
const shelf = (more) => ({
  v: 1,
  skills: [structuredClone(recorded)],
  plans: [],
  drafts: [],
  ...more,
});

test("적용 saves the steps of a skill an automation uses in place, for its next run", async (t) => {
  const { studio, disk } = await studioOn(
    t,
    shelf({ automations: [automation] }),
  );
  const revision = await revisionOf(recorded);
  const merged = await applyProposal(studio.db.skills[0], proposal(revision));
  assert.equal(merged.ok, true);
  assert.equal(studio.proposalRule(recorded.id), "place");
  // An edit in review of the same skill is still refused.
  studio.edit(studio.db.skills[0], recorded.id);
  studio.state.reviewed = true;
  assert.equal(
    await studio.register({ ...studio.state.edit, purpose: "바뀐 목적" }),
    false,
  );
  assert.match(studio.state.alert, /자동화에서 사용 중/u);
  studio.finishEdit();
  assert.equal(
    await studio.applyProposal(studio.db.skills[0], merged.skill),
    "saved",
  );
  const saved = disk.saved();
  assert.equal(saved.skills.length, 1);
  assert.deepEqual(saved.skills[0].steps, merged.skill.steps);
  // Only the steps changed, and the automation still points at the skill.
  assert.deepEqual(
    { ...saved.skills[0], steps: [] },
    { ...recorded, steps: [] },
  );
  assert.deepEqual(saved.automations, [automation]);
  assert.deepEqual(
    runOf(saved.automations[0], saved.skills[0], false).steps.map(
      (s) => s.label,
    ),
    merged.skill.steps.map((s) => s.action),
  );
  // The same proposal again was made against a version that is gone.
  assert.deepEqual(
    await applyProposal(studio.db.skills[0], proposal(revision)),
    { ok: false, reason: "changed" },
  );
});

test("A skill that plans use keeps its steps: the proposal opens as a numbered copy in review", async (t) => {
  const { studio, disk } = await studioOn(t, shelf({ plans: [plan] }));
  const base = studio.db.skills[0];
  const merged = await applyProposal(base, proposal(await revisionOf(base)));
  const before = disk.saved();
  assert.equal(studio.proposalRule(base.id), "copy");
  assert.equal(await studio.applyProposal(base, merged.skill), "copy");
  assert.deepEqual(disk.saved(), before);
  assert.equal(studio.reviewOpen(), false);
  const note = "Claude Code 제안 반영 사본 · 예약은 원래 스킬 사용";
  const twin = studio.proposalCopy(base, merged.skill, note);
  assert.equal(studio.state.page, "review");
  assert.equal(studio.reviewOpen(), true);
  assert.equal(studio.state.edit.id, twin.id);
  assert.notEqual(twin.id, base.id);
  assert.equal(twin.name, "설비 조회 수정안");
  assert.equal(studio.state.editingOriginal, "");
  assert.equal(studio.state.captureNote, note);
  assert.deepEqual(studio.state.edit.steps, merged.skill.steps);
  assert.deepEqual(disk.saved(), before);
  // Saved beside the original after review; the plan keeps the original.
  studio.state.reviewed = true;
  assert.equal(await studio.register(studio.state.edit), true);
  const after = disk.saved();
  assert.deepEqual(
    after.skills.map((s) => s.name),
    ["설비 조회 수정안", "설비 조회"],
  );
  assert.deepEqual(after.skills[1], before.skills[0]);
  assert.deepEqual(after.plans, [plan]);
  // A second copy is numbered, and a long name is cut to fit.
  assert.equal(
    copyName(base.name, base.dept, after.skills),
    "설비 조회 수정안 2",
  );
  assert.equal(copyName(base.name, "품질팀", after.skills), "설비 조회 수정안");
  const long = "가".repeat(60);
  assert.equal(copyName(long, "생산팀", []), "가".repeat(56) + " 수정안");
  assert.equal(
    copyName(long, "생산팀", [
      { name: "가".repeat(56) + " 수정안", dept: "생산팀" },
    ]),
    "가".repeat(54) + " 수정안 2",
  );
});

test("A built-in template is never changed: its proposal opens as a copy in review", async (t) => {
  const { studio, disk } = await studioOn(t, shelf());
  const template = templates[0];
  const merged = await applyProposal(
    template,
    proposal(await revisionOf(template), {
      skillId: template.id,
      after: null,
      edits: [],
    }),
  );
  assert.equal(merged.ok, true);
  for (const t of templates) assert.equal(studio.proposalRule(t.id), "copy");
  const before = disk.saved();
  assert.equal(await studio.applyProposal(template, merged.skill), "copy");
  const twin = studio.proposalCopy(template, merged.skill, "사본");
  assert.equal(studio.state.page, "review");
  assert.equal(twin.name, template.name + " 수정안");
  assert.notEqual(twin.id, template.id);
  assert.deepEqual(disk.saved(), before);
});

test("A new skill drafted in a session opens in review with its name, department and purpose to give", async (t) => {
  const { studio, disk } = await studioOn(t, shelf());
  const blank = draftSkill(draftId());
  const merged = await applyProposal(
    blank,
    proposal(await revisionOf(blank), {
      skillId: blank.id,
      after: null,
      edits: [],
    }),
  );
  const before = disk.saved();
  const fresh = studio.proposalDraft(merged.skill, "주간 실적 점검", "새 스킬");
  assert.equal(studio.state.page, "review");
  assert.equal(studio.state.edit.id, fresh.id);
  assert.match(fresh.id, /^s-/);
  assert.deepEqual(
    [fresh.name, fresh.dept, fresh.purpose],
    ["주간 실적 점검", "", ""],
  );
  assert.equal(studio.state.editingOriginal, "");
  assert.equal(studio.state.captureNote, "새 스킬");
  assert.deepEqual(studio.state.edit.steps, merged.skill.steps);
  assert.deepEqual(disk.saved(), before);
  // Not a skill to save as it is: review asks for the rest first.
  studio.state.reviewed = true;
  assert.equal(skillSchema.safeParse(studio.state.edit).success, false);
});

test("A proposal is not saved over a skill that changed or is gone", async (t) => {
  const { studio, disk } = await studioOn(
    t,
    shelf({ automations: [automation] }),
  );
  const base = studio.db.skills[0];
  const revision = await revisionOf(base);
  const merged = await applyProposal(base, proposal(revision));
  const before = disk.saved();
  // Another window changed the skill after the card was shown.
  assert.equal(
    await studio.applyProposal(
      { ...base, purpose: "다른 창에서 바꾼 목적" },
      merged.skill,
    ),
    "changed",
  );
  assert.equal(
    await studio.applyProposal(
      { ...base, id: "s-gone" },
      { ...merged.skill, id: "s-gone" },
    ),
    "gone",
  );
  // A merged skill of another id is never written over this one.
  assert.equal(
    await studio.applyProposal(base, { ...merged.skill, id: "s-other" }),
    "failed",
  );
  assert.deepEqual(disk.saved(), before);
  // The card's own refusal: the skill moved on from the shared revision.
  const changed = structuredClone(base);
  changed.steps[0].reason = "바뀜";
  assert.deepEqual(await applyProposal(changed, proposal(revision)), {
    ok: false,
    reason: "changed",
  });
});

test("The share composable asks only when on show with a program, reads this skill's proposals and opens with the item", async (t) => {
  globalThis.window ??= new EventTarget();
  globalThis.document ??= Object.assign(new EventTarget(), {
    visibilityState: "visible",
  });
  t.after(unmount);
  const info = (state) => ({
    state,
    version: null,
    tested: "2.1.346",
    outdated: false,
    install: null,
    account: null,
    reason: null,
    folder: null,
    publisher: null,
    signingIn: false,
    checkedAt: 1,
  });
  const summary = (id, skillId) => ({
    id,
    session: "s-1",
    tool: "claude",
    skillId,
    source: { kind: "skill" },
    title: recorded.name,
    added: 2,
    edited: 1,
    receivedAt: 5,
  });
  const native = {
    acknowledged: true,
    sessions: [],
    inbox: [summary("p-mine", recorded.id), summary("p-other", "s-other")],
  };
  const revision = await revisionOf(recorded);
  const status = () =>
    structuredClone({
      tools: { claude: info("ready"), codex: info("signed_out") },
      ...native,
    });
  const at = (id) => native.inbox.findIndex((p) => p.id === id);
  ipc.calls.length = 0;
  ipc.answer = async (cmd, { generation, request }) => {
    assert.equal(cmd, "agent_link");
    assert.ok(generation === 3 || generation === 4, String(generation));
    // A read leaves the proposal in the inbox; a take takes it out.
    if (request.kind === "peek" || request.kind === "take") {
      if (at(request.proposal) < 0) throw "AGENT_GONE";
      if (request.kind === "take") native.inbox.splice(at(request.proposal), 1);
      return { ...proposal(revision), id: request.proposal };
    }
    if (request.kind === "discard") {
      if (at(request.proposal) >= 0)
        native.inbox.splice(at(request.proposal), 1);
      return null;
    }
    if (request.kind === "open")
      native.sessions.push({
        id: "s-9",
        tool: request.tool,
        title: recorded.name,
        tools: true,
        connected: false,
        startedAt: Date.now() - 25000,
      });
    return status();
  };
  const kinds = () =>
    ipc.calls.map(
      ([, a]) =>
        a.request.kind + (a.request.proposal ? ":" + a.request.proposal : ""),
    );
  // A build without the programs asks nothing; nor does a page not on show.
  useAgentShare({
    generation: () => 3,
    tools: () => [],
    skillId: () => recorded.id,
    active: () => true,
    place: () => "skill:none",
    item: async () => null,
  });
  const shown = vue.ref(false);
  const share = useAgentShare({
    generation: () => 3,
    tools: () => ["claude", "codex"],
    skillId: () => recorded.id,
    active: () => shown.value,
    place: () => "skill:" + recorded.id,
    item: async () => skillItem(recorded, revision),
  });
  mount();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(ipc.calls, []);
  shown.value = true;
  await until(() => share.proposals.length === 1, "this skill's proposal");
  // Read whole for its card, and still waiting in FACTOR's inbox.
  assert.deepEqual(kinds(), ["status", "peek:p-mine"]);
  assert.deepEqual(share.proposals[0], { ...proposal(revision), id: "p-mine" });
  assert.deepEqual(
    native.inbox.map((p) => p.id),
    ["p-mine", "p-other"],
  );
  // A status read again reads nothing again.
  share.state.status = status();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(kinds().filter((k) => k.startsWith("peek")).length, 1);
  assert.deepEqual(
    share.buttons.map((b) => [b.label, b.act]),
    [
      ["Claude Code로 열기", "open"],
      ["Codex 로그인 필요", "settings"],
    ],
  );
  assert.equal(share.line("다음 안내"), "다음 안내");
  // 적용 takes it out of the inbox first; then the card gives way to a line.
  assert.equal(await share.claim(share.proposals[0]), true);
  assert.equal(kinds().at(-1), "take:p-mine");
  assert.deepEqual(
    native.inbox.map((p) => p.id),
    ["p-other"],
  );
  // A save that failed may be tried again: taken once, it stays taken.
  assert.equal(await share.claim(share.proposals[0]), true);
  assert.equal(kinds().filter((k) => k === "take:p-mine").length, 1);
  share.state.status = status();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(share.proposals.length, 1);
  share.done(share.proposals[0]);
  assert.deepEqual(
    share.cards.map((c) => c.type),
    ["applied"],
  );
  // Opening shares the item the page built, after FACTOR's own prompt.
  await share.open("claude");
  const opened = ipc.calls.find(([, a]) => a.request.kind === "open")[1];
  assert.deepEqual(opened.request, {
    kind: "open",
    tool: "claude",
    item: skillItem(recorded, revision),
  });
  assert.equal(share.state.opened, "claude");
  assert.equal(share.line("다음 안내"), "Claude Code 창 열림 · 다음 안내");
  assert.equal(
    share.line("다음 안내", staleText),
    "Claude Code 창 열림 · 다음 안내",
  );
  // Its tools did not connect within 20 s; once they did, never again.
  assert.equal(share.stalled, true);
  native.sessions[0].connected = true;
  share.state.status = status();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(share.stalled, false);
  native.sessions[0].connected = false;
  share.state.status = status();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(share.stalled, false);
  // A proposal applied after it opened changed the skill that session
  // shares: more is asked in a session opened again.
  native.inbox.push(summary("p-late", recorded.id));
  share.state.status = status();
  await until(() => share.proposals.length === 1, "a later proposal");
  assert.equal(await share.claim(share.proposals[0]), true);
  share.done(share.proposals[0]);
  assert.equal(share.changed, true);
  assert.equal(share.line("다음 안내", staleText), staleText);
  assert.equal(staleText, "스킬 변경됨 · 추가 요청은 다시 열기");
  // 취소: the card goes, and FACTOR drops the proposal.
  native.inbox.push(summary("p-next", recorded.id));
  share.state.status = status();
  await until(() => share.proposals.length === 1, "the next proposal");
  share.drop("p-next");
  assert.equal(share.proposals.length, 0);
  assert.deepEqual(kinds().slice(-2), ["peek:p-next", "discard:p-next"]);
  // Another skill's proposal stays in FACTOR's inbox.
  assert.deepEqual(
    native.inbox.map((p) => p.id),
    ["p-other"],
  );
  // Taken by another window meanwhile: 적용 says so and the card goes.
  native.inbox.push(summary("p-gone", recorded.id));
  share.state.status = status();
  await until(() => share.proposals.length === 1, "a proposal");
  native.inbox.splice(at("p-gone"), 1);
  assert.equal(await share.claim(share.proposals[0]), false);
  assert.equal(share.state.error, "제안 없음 · 이미 처리됨");
  assert.equal(share.proposals.length, 0);
  // One that left the inbox on its own goes from the page too.
  native.inbox.push(summary("p-away", recorded.id));
  share.state.status = status();
  await until(() => share.proposals.length === 1, "another proposal");
  native.inbox.splice(at("p-away"), 1);
  share.state.status = status();
  await until(() => share.proposals.length === 0, "gone from the page");

  // The page reloaded: what waits in FACTOR's inbox shows again.
  native.inbox.push(summary("p-kept", recorded.id));
  const reloaded = useAgentShare({
    generation: () => 4,
    tools: () => ["claude"],
    skillId: () => recorded.id,
    active: () => true,
    place: () => "skill:" + recorded.id,
    item: async () => null,
  });
  mount();
  await until(() => reloaded.proposals.length === 1, "the kept proposal");
  assert.equal(reloaded.proposals[0].id, "p-kept");
  assert.deepEqual(
    reloaded.cards.map((c) => c.type),
    ["proposal"],
  );
});

test("단계 추가는 AI 계정 상태를 읽지 못하면 다시 확인을 보이고 안내 줄을 비운다", async (t) => {
  globalThis.window ??= new EventTarget();
  globalThis.document ??= Object.assign(new EventTarget(), {
    visibilityState: "visible",
  });
  t.after(unmount);
  let fail = true;
  ipc.calls.length = 0;
  ipc.answer = async (cmd, { request }) => {
    if (fail) throw "AGENT_STATE";
    return {
      tools: {
        claude: {
          state: "ready",
          version: null,
          tested: "2.1.346",
          outdated: false,
          install: null,
          account: null,
          reason: null,
          folder: null,
          publisher: null,
          signingIn: false,
          checkedAt: 1,
        },
      },
      acknowledged: true,
      sessions: [],
      inbox: [],
      asked: request.refresh,
    };
  };
  const share = useAgentShare({
    generation: () => 5,
    tools: () => ["claude"],
    skillId: () => recorded.id,
    active: () => true,
    place: () => "run:x",
    item: async () => null,
  });
  mount();
  await until(() => share.failed, "the failure");
  assert.equal(share.state.error, "상태 확인 실패 · 다시 시도");
  assert.equal(share.line("다음 안내"), "");
  // 다시 확인 asks FACTOR to look at the programs again.
  fail = false;
  await share.retry();
  const last = ipc.calls.at(-1)[1].request;
  assert.deepEqual(last, { kind: "status", refresh: true });
  assert.equal(share.failed, false);
  assert.equal(share.line("다음 안내"), "다음 안내");
});

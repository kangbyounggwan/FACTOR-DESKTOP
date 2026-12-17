import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const compiled = buildSync({
  stdin: {
    contents: ["model", "clicks", "knowledge"]
      .map((n) => 'export * from "./src/skills/' + n + '";')
      .join("\n"),
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
const module = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  compiled,
)(module, module.exports, createRequire(import.meta.url));
const {
  templates,
  emptyLibrary,
  skillSchema,
  librarySchema,
  stepEventSchema,
  targetSchema,
  automationSchema,
  addressOk,
  plainSkill,
  runDue,
  roles,
  describe,
  suggest,
  eventOf,
  exportSkill,
  importSkill,
} = module.exports;

const page = "https://mes.example.invalid/equipment/list";
const chrome = { file: "chrome.exe", name: "Google Chrome" };
const values = {
  vendor: "한빛정밀",
  item: "베어링",
  quantity: "200",
  unit: "개",
  price: "1,500",
};
const click = (action, at, event) => ({
  action,
  reason: "",
  from: "click",
  at,
  ...(event && { event }),
});
const check = {
  action: "검수 기준 확인",
  reason: "불량 방지",
  from: "manual",
  at: 5,
};
// A skill as the build before automations stored it, with its keys in the
// order of the store, and the same work recorded with this one.
const old = skillSchema.parse({
  ...templates[0],
  id: "s-old",
  name: "주간 포장재 발주",
  steps: [click("‘조회’ 버튼 클릭", 3), check],
});
const pressed = {
  role: "button",
  name: "조회",
  id: "btn-query",
  address: page,
};
const recorded = {
  ...old,
  id: "s-new",
  name: "설비 조회",
  steps: [click("‘조회’ 버튼 클릭", 3, pressed), check],
  target: { kind: "browser", program: chrome, address: page },
};
const plan = {
  id: "s-plan",
  skillId: "s-old",
  values,
  start: "2026-12-17",
  time: "08:30",
  repeat: "daily",
  lastDay: "",
  enabled: true,
};
const draft = {
  id: "s-draft",
  skill: old,
  values,
  created: 1797376800000,
  day: "2026-12-16",
  planId: "",
};
const before = { v: 1, skills: [old], plans: [plan], drafts: [draft] };
const run = {
  id: "s-run",
  skillId: "s-new",
  name: "설비 조회 자동화",
  target: { kind: "browser", program: chrome, address: page },
  start: "2026-12-17",
  time: "08:30",
  repeat: "weekdays",
  lastDay: "",
  enabled: true,
};
const after = {
  ...before,
  skills: [old, recorded],
  automations: [
    run,
    {
      ...run,
      id: "s-run-2",
      target: { kind: "program", program: chrome },
      repeat: "manual",
      lastDay: "2026-12-16",
      enabled: false,
      signIn: true,
    },
  ],
};
const ok = (schema, value) => schema.safeParse(value).success;

test("새 키가 없는 라이브러리는 전과 같은 글자로 남는다", () => {
  // A library of the build before automations, to the letter, as the
  // renderer and the store hand it to each other.
  const stored =
    '{"v":1,"skills":[{"id":"s-doc","name":"인계","dept":"관리","purpose":"작성","kind":"document","systems":["ERP"],"terms":[],"fields":[{"key":"arg0","label":"대상","required":true}],"steps":[{"action":"‘조회’ 버튼 클릭","reason":"","from":"click","at":3},{"action":"검수 기준 확인","reason":"불량 방지","from":"manual","at":null}]}],"plans":[],"drafts":[]}';
  assert.equal(JSON.stringify(librarySchema.parse(JSON.parse(stored))), stored);
  const text = JSON.stringify(before);
  assert.equal(JSON.stringify(librarySchema.parse(JSON.parse(text))), text);
  assert.doesNotMatch(text, /"(?:event|target|automations|signIn)"/);
  assert.deepEqual(emptyLibrary(), { v: 1, skills: [], plans: [], drafts: [] });
  assert.deepEqual(skillSchema.parse(old), old);
  for (const skill of templates) {
    assert.equal("target" in skill, false);
    assert.equal(
      skill.steps.some((step) => "event" in step),
      false,
    );
  }
});

test("누른 컨트롤 · 기록 위치 · 자동화가 든 라이브러리를 그대로 읽는다", () => {
  assert.deepEqual(skillSchema.parse(recorded), recorded);
  assert.deepEqual(librarySchema.parse(after), after);
  const text = JSON.stringify(after);
  assert.equal(JSON.stringify(librarySchema.parse(JSON.parse(text))), text);
  // An empty list is read. The native store leaves it out of the file.
  assert.equal(ok(librarySchema, { ...before, automations: [] }), true);
  // The smallest and the largest of each.
  for (const event of [
    { role: "other", name: "" },
    { role: "password", name: "" },
    { role: "item", name: "가".repeat(40), id: "a" },
    { role: "link", name: "조회", id: "A" + "b".repeat(63) },
    { role: "tab", name: "조회", id: "ctl00.Main:Grid_1-23" },
    { role: "menu", name: "조회", address: page + "?line=2#top" },
  ])
    assert.deepEqual(stepEventSchema.parse(event), event);
  assert.deepEqual([...roles].sort(), [
    "button",
    "check",
    "combo",
    "edit",
    "header",
    "item",
    "link",
    "menu",
    "other",
    "password",
    "radio",
    "tab",
    "text",
    "tree",
  ]);
  for (const target of [
    { kind: "browser" },
    { kind: "program" },
    { kind: "browser", address: page },
    {
      kind: "program",
      program: { file: "a".repeat(64), name: "가".repeat(60) },
    },
  ])
    assert.deepEqual(targetSchema.parse(target), target);
  assert.equal(ok(automationSchema, { ...run, signIn: false }), true);
});

test("새 값은 정해진 범위 안에서만 받는다", () => {
  for (const event of [
    { role: "window", name: "조회" },
    { name: "조회" },
    { role: "button" },
    { role: "button", name: "가".repeat(41) },
    { role: "button", name: "조회\n등록" },
    { role: "button", name: "조\u200b회" },
    { role: "button", name: "password: hunter2" },
    { role: "button", name: "조회", id: "" },
    { role: "button", name: "조회", id: "9row" },
    { role: "button", name: "조회", id: "_row" },
    { role: "button", name: "조회", id: "row 1" },
    { role: "button", name: "조회", id: "행1" },
    { role: "button", name: "조회", id: "row1234" },
    { role: "button", name: "조회", id: "a".repeat(65) },
    { role: "button", name: "조회", address: "" },
    { role: "button", name: "조회", address: "mes.example.invalid/po" },
    { role: "button", name: "조회", value: "200" },
    { role: "button", name: "조회", hint: "한빛정밀" },
    { role: "button", name: "조회", x: 0.5, y: 0.25 },
    { role: "button", name: "조회", title: "발주 관리 - ERP" },
  ]) {
    assert.equal(ok(stepEventSchema, event), false, JSON.stringify(event));
    const skill = { ...recorded, steps: [{ ...recorded.steps[0], event }] };
    assert.equal(ok(skillSchema, skill), false, JSON.stringify(event));
  }
  for (const target of [
    {},
    { kind: "web", address: page },
    { kind: "browser", address: "ftp://mes.example.invalid/po" },
    { kind: "browser", address: page, title: "설비 조회" },
    { kind: "program", program: { file: "chrome.exe" } },
    { kind: "program", program: { name: "Google Chrome" } },
    { kind: "program", program: { ...chrome, file: "C:\\chrome.exe" } },
    { kind: "program", program: { ...chrome, file: "bin/chrome.exe" } },
    { kind: "program", program: { ...chrome, file: "chrome.exe:1" } },
    { kind: "program", program: { ...chrome, file: "a".repeat(65) } },
    { kind: "program", program: { ...chrome, file: " " } },
    { kind: "program", program: { ...chrome, name: "가".repeat(61) } },
    { kind: "program", program: { ...chrome, name: "" } },
    { kind: "program", program: { ...chrome, name: "Google\tChrome" } },
    { kind: "program", program: { ...chrome, path: "C:\\Program Files" } },
  ]) {
    assert.equal(ok(targetSchema, target), false, JSON.stringify(target));
    assert.equal(ok(skillSchema, { ...recorded, target }), false);
    assert.equal(ok(automationSchema, { ...run, target }), false);
  }
  for (const [change, why] of [
    [{ target: { kind: "browser", program: chrome } }, "시작 주소 없음"],
    [{ target: { kind: "program", address: page } }, "프로그램 없음"],
    [{ id: "Run 1" }, "id"],
    [{ skillId: "" }, "skillId"],
    [{ name: "" }, "이름 없음"],
    [{ name: "가".repeat(61) }, "긴 이름"],
    [{ name: "password: hunter2" }, "이름"],
    [{ start: "2026-02-31" }, "없는 날짜"],
    [{ time: "24:00" }, "시각"],
    [{ time: "8:30" }, "시각"],
    [{ repeat: "hourly" }, "반복"],
    [{ lastDay: "어제" }, "마지막 실행일"],
    [{ enabled: "yes" }, "enabled"],
    [{ signIn: "yes" }, "signIn"],
    [{ signIn: null }, "signIn"],
    [{ values }, "입력값"],
    [{ password: "made-up" }, "비밀번호"],
    [{ steps: recorded.steps }, "단계"],
  ])
    assert.equal(ok(automationSchema, { ...run, ...change }), false, why);
  for (const key of Object.keys(run)) {
    const { [key]: gone, ...rest } = run;
    assert.equal(ok(automationSchema, rest), false, key);
  }
  for (const repeat of ["manual", "once", "daily", "weekdays", "weekly"])
    assert.equal(ok(automationSchema, { ...run, repeat }), true, repeat);
  const many = (n) =>
    Array.from({ length: n }, (_, i) => ({ ...run, id: "s-run-" + i }));
  for (const [automations, fits] of [
    [many(20), true],
    [many(21), false],
    [[run, run], false],
    // A run belongs to a skill of this library, not to a built-in one.
    [[{ ...run, skillId: "purchase" }], false],
    [[{ ...run, skillId: "s-gone" }], false],
    [[{ ...run, skillId: "s-old" }], true],
  ])
    assert.equal(ok(librarySchema, { ...after, automations }), fits);
  // Without its skill a run is refused, so none exists without a skill.
  assert.equal(
    ok(librarySchema, { ...emptyLibrary(), automations: [run] }),
    false,
  );
});

test("주소는 사용자 정보 없는 http · https 주소만 받는다", () => {
  for (const address of [
    page,
    "http://127.0.0.1:54396/p1",
    "https://mes.example.invalid",
    "https://mes.example.invalid/po?line=2#top",
    "https://mes.example.invalid/%EB%B0%9C%EC%A3%BC",
    "https://mes.example.invalid/" + "a".repeat(272),
  ])
    assert.equal(addressOk(address), true, address);
  for (const address of [
    "",
    "https://mes.example.invalid/" + "a".repeat(273),
    "https://kim:made-up@mes.example.invalid/po",
    "https://kim@mes.example.invalid/po",
    "ftp://mes.example.invalid/po",
    "file:///C:/Users/kim/po.html",
    "chrome://settings/",
    "about:blank",
    "data:text/html,<p>po</p>",
    "javascript:void(0)",
    "blob:https://mes.example.invalid/1b9d",
    "mes.example.invalid/po",
    "//mes.example.invalid/po",
    "HTTPS://mes.example.invalid/po",
    "https:///po",
    "https://mes.example.invalid/발주 목록",
    "https://mes.example.invalid\\po",
    " https://mes.example.invalid/po",
    "https://mes.example.invalid/po\n",
    "https://mes.example.invalid/po\u200b",
    "https://mes.example.invalid/po?token=made-up",
  ])
    assert.equal(addressOk(address), false, address);
});

test("문서와 초안으로 나가는 스킬에는 기록 위치와 누른 컨트롤이 없다", () => {
  const plain = plainSkill(recorded);
  assert.deepEqual(plain, { ...old, id: "s-new", name: "설비 조회" });
  assert.equal("target" in plain, false);
  for (const step of plain.steps) assert.equal("event" in step, false);
  // A copy: the skill it was made from keeps what it had.
  assert.deepEqual(recorded.target, after.automations[0].target);
  assert.deepEqual(recorded.steps[0].event, pressed);
  assert.deepEqual(plainSkill(old), old);
  assert.notEqual(plainSkill(old), old);
  assert.notEqual(plainSkill(old).steps, old.steps);

  // A draft keeps a plain copy only.
  const carrying = { ...draft, skill: recorded };
  assert.equal(ok(librarySchema, { ...after, drafts: [carrying] }), false);
  for (const skill of [
    { ...old, target: { kind: "program", program: chrome } },
    { ...old, steps: [recorded.steps[0], check] },
  ])
    assert.equal(
      ok(librarySchema, { ...after, drafts: [{ ...draft, skill }] }),
      false,
    );
  assert.equal(
    ok(librarySchema, { ...after, drafts: [{ ...draft, skill: plain }] }),
    true,
  );
  const due = {
    ...after,
    plans: [{ ...plan, skillId: "s-new", start: "2026-12-16", repeat: "once" }],
    drafts: [],
  };
  const sent = runDue(librarySchema.parse(due), new Date(2026, 11, 16, 8, 30));
  assert.equal(sent.ready.length, 1);
  assert.deepEqual(sent.ready[0].skill, plain);
  assert.deepEqual(sent.library.skills[1], recorded);
  assert.equal(ok(librarySchema, sent.library), true);
});

test("내보내고 가져오는 스킬 파일에는 기록 위치와 누른 컨트롤이 없다", () => {
  // A click step goes out as a written one: no build reads a control back
  // out of its wording, as eventOf does for a step saved before presses
  // were kept.
  const written = (skill) => ({
    ...plainSkill(skill),
    steps: plainSkill(skill).steps.map((step) =>
      step.from === "click" ? { ...step, from: "manual" } : step,
    ),
  });
  const { id, ...definition } = written(old);
  assert.equal(
    exportSkill(old),
    JSON.stringify({ format: "factor.skill.v1", definition }, null, 2),
  );
  assert.equal(definition.steps[0].from, "manual");
  const file = exportSkill(recorded);
  assert.equal(file, exportSkill(plainSkill(recorded)));
  assert.deepEqual(JSON.parse(file).definition, {
    ...definition,
    name: "설비 조회",
  });
  assert.doesNotMatch(
    file,
    /event|target|btn-query|mes\.example|chrome|"role"|s-new|"click"/,
  );
  const back = importSkill(file);
  assert.notEqual(back.id, recorded.id);
  assert.deepEqual({ ...back, id: recorded.id }, written(recorded));
  assert.equal(eventOf(back.steps[0]), undefined);

  // A file written by hand, or by an earlier build, may name a place, a
  // control and click steps. They are not taken in, and one outside its
  // rule is still refused.
  const { id: own, ...carried } = recorded;
  const made = (definition) =>
    JSON.stringify({ format: "factor.skill.v1", definition });
  const taken = importSkill(made(carried));
  assert.deepEqual({ ...taken, id: recorded.id }, written(recorded));
  assert.equal("target" in taken, false);
  for (const step of taken.steps) assert.equal("event" in step, false);
  assert.ok(taken.steps.every((step) => step.from !== "click"));
  const { id: before, ...earlier } = old;
  assert.equal(eventOf(importSkill(made(earlier)).steps[0]), undefined);
  assert.equal(skillSchema.safeParse(taken).success, true);
  for (const bad of [
    { target: { kind: "browser", address: "ftp://mes.example.invalid/" } },
    { steps: [{ ...carried.steps[0], event: { role: "window", name: "" } }] },
    { steps: [{ ...carried.steps[0], event: { ...pressed, value: "200" } }] },
    { automations: [run] },
  ])
    assert.throws(() => importSkill(made({ ...carried, ...bad })));
});

test("저장한 컨트롤은 그대로, 전에 저장한 단계는 이름에서 읽는다", () => {
  // What a step stores is given as it is, whatever the step is named now.
  for (const event of [
    pressed,
    { role: "edit", name: "품번", address: page },
    { role: "item", name: "", id: "row-a" },
    { role: "password", name: "" },
    { role: "other", name: "" },
  ]) {
    assert.equal(eventOf(click("‘조회’ 버튼 클릭", 3, event)), event);
    assert.equal(eventOf(click("설비 목록 조회", 3, event)), event);
  }
  // A step stored before presses were kept, as each control was worded.
  for (const [action, role] of [
    ["‘조회’ 버튼 클릭", "button"],
    ["‘조회’ 링크 클릭", "link"],
    ["‘조회’ 메뉴 선택", "menu"],
    ["‘조회’ 탭 선택", "tab"],
    ["‘조회’ 체크", "check"],
    ["‘조회’ 선택", "radio"],
  ]) {
    assert.deepEqual(eventOf(click(action, 3)), { role, name: "조회" }, action);
    assert.equal(describe({ role, name: "조회", button: "left" }), action);
  }
  // The table that words a press is the one that reads it back.
  for (const role of roles) {
    const name = "거래처 조회";
    const left = describe({ role, name, button: "left" });
    const right = describe({ role, name, button: "right" });
    const read = ["button", "link", "menu", "tab", "check", "radio"];
    assert.deepEqual(
      eventOf(click(left || "이름 없는 단계", 3)),
      read.includes(role) ? { role, name } : undefined,
      role,
    );
    assert.equal(eventOf(click(right || "이름 없는 단계", 3)), undefined, role);
  }
  for (const action of [
    // Not pressed by an automation, a right click, or a reviewer's own words.
    "‘조회’ 목록 선택",
    "‘조회’ 입력",
    "‘조회’ 항목 선택",
    "‘조회’ 열 제목 클릭",
    "‘조회’ 버튼 우클릭",
    "‘조회’ 우클릭",
    "비밀번호 입력",
    suggest({ role: "item", hint: "한빛정밀", button: "left" }),
    suggest({ role: "text", hint: "한빛정밀", button: "left" }),
    "조회 버튼 클릭",
    "‘조회’ 버튼 클릭 후 대기",
    "‘조회’ 버튼  클릭",
    "조회’ 버튼 클릭",
    "‘조회 버튼 클릭",
    "설비 목록 조회",
    // No caption, an icon alone, or more than a caption holds.
    "‘’ 버튼 클릭",
    "‘ ’ 버튼 클릭",
    "‘▶’ 버튼 클릭",
    "‘" + "가".repeat(41) + "’ 버튼 클릭",
    "‘password: hunter2’ 버튼 클릭",
  ])
    assert.equal(eventOf(click(action, 3)), undefined, action);
  // Only a recorded click is read that way.
  for (const from of ["manual", "scene", "factor", "template"])
    assert.equal(
      eventOf({ action: "‘조회’ 버튼 클릭", reason: "", from, at: null }),
      undefined,
      from,
    );
  // Nothing but the role and the caption comes out of a name.
  assert.deepEqual(Object.keys(eventOf(click("‘조회’ 버튼 클릭", 3))), [
    "role",
    "name",
  ]);
});

test("전에 저장한 이름은 지금 기록기가 읽는 모양으로 읽는다", () => {
  for (const [action, role, name] of [
    ["‘≡ 메뉴’ 메뉴 선택", "menu", "메뉴"],
    ["‘저장 \ue74e’ 버튼 클릭", "button", "저장"],
    ["‘\u{f0193} 저장’ 버튼 클릭", "button", "저장"],
    ["‘🔍 검색’ 버튼 클릭", "button", "검색"],
    ["‘⚙️ 설정’ 탭 선택", "tab", "설정"],
    ["‘← 이전 →’ 링크 클릭", "link", "이전"],
    ["‘설비   조회’ 탭 선택", "tab", "설비 조회"],
    ["‘ 조회 ’ 선택", "radio", "조회"],
    // An icon inside a caption is part of it.
    ["‘입고 → 출고’ 버튼 클릭", "button", "입고 → 출고"],
    // So is a letter drawn as a mark.
    ["‘ⓘ 안내’ 버튼 클릭", "button", "ⓘ 안내"],
    ["‘‘긴급’ 건 보기’ 링크 클릭", "link", "‘긴급’ 건 보기"],
    ["‘품목’ 체크’ 체크", "check", "품목’ 체크"],
  ])
    assert.deepEqual(eventOf(click(action, 3)), { role, name }, action);

  // The icon ranges are those of the native watcher. A change on one side
  // alone would make a run look for a caption the watcher never reports.
  const native = readFileSync("src-tauri/src/click_watch.rs", "utf8");
  const body =
    /fn icon\(c: char\) -> bool \{\s*matches!\(c, ([^\n]+)\)\s*\}/u.exec(
      native,
    );
  assert.ok(body);
  const ranges = [
    ...body[1].matchAll(/'\\u\{([0-9a-f]+)\}'(?:\.\.='\\u\{([0-9a-f]+)\}')?/gu),
  ].map(([, from, to]) => [parseInt(from, 16), parseInt(to ?? from, 16)]);
  assert.equal(ranges.length, 14);
  const icon = (c) => ranges.some(([from, to]) => from <= c && c <= to);
  const trimmed = (c) => {
    const mark = String.fromCodePoint(c);
    const front = eventOf(click("‘" + mark + "가’ 버튼 클릭", 3)),
      back = eventOf(click("‘가" + mark + "’ 버튼 클릭", 3));
    assert.equal(front?.name === "가", back?.name === "가");
    assert.equal(front?.name ?? "", front?.name === "가" ? "가" : mark + "가");
    return front?.name === "가";
  };
  for (const [from, to] of ranges)
    for (const c of [from - 1, from, to, to + 1]) {
      // Not a character on its own, or none at all.
      if ((c >= 0xd800 && c <= 0xdfff) || c > 0x10ffff) continue;
      assert.equal(trimmed(c), icon(c), "U+" + c.toString(16));
    }
  for (const c of [0x41, 0xac00, 0x24d8, 0x2776, 0x3251, 0x1f170])
    assert.equal(trimmed(c), false, "U+" + c.toString(16));
});

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const compiled = buildSync({
  stdin: {
    contents: ["model", "knowledge", "capture", "store"]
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
let mount, unmount;
const vue = {
  ...require("vue"),
  onMounted(fn) {
    mount = fn;
  },
  onBeforeUnmount(fn) {
    unmount = fn;
  },
};
const module = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  compiled,
)(module, module.exports, (id) => (id === "vue" ? vue : require(id)));
const {
  templates,
  newSkill,
  skillSchema,
  librarySchema,
  emptyLibrary,
  privateValue,
  blankValues,
  inputError,
  amount,
  integer,
  draftText,
  ruleLabels,
  checkOrder,
  shift,
  runDue,
  planDraft,
  plainSkill,
  due,
  nextAt,
  changedScene,
  knowledge,
  neighbors,
  findSkills,
  ontologyJSON,
  exportSkill,
  importSkill,
  skillMarkdown,
  orderEdits,
  revised,
  understandSkill,
  useSkills,
} = module.exports;
const [order, quality] = templates;
const morning = new Date(2026, 11, 16, 8, 20);
const today = "2026-12-16";
const current = {
  vendor: "한빛정밀",
  item: "베어링",
  quantity: "200",
  unit: "개",
  price: "1,500",
};
const job = {
  ...order,
  id: "s-one",
  name: "주간 포장재 발주",
  terms: ["재고", "포장재"],
  orderRules: { unit: "개", minimum: 100, pack: 50, reviewAt: 500000 },
};
const all = [job, ...templates],
  graph = knowledge(all);
const ask = (q, prior, drafts = []) =>
  understandSkill(all, graph, q, morning, prior, drafts);
const change = (text) => orderEdits(text, morning);
const prior = {
  id: "s-old",
  skill: order,
  created: morning.getTime() - 24 * 3600000,
  day: "2026-12-15",
  planId: "",
  values: { ...current, delivery: "2026-12-15" },
};
const date = (d, t = "08:30") => new Date(d + "T" + t + ":00");
const when = { start: today, time: "08:30", repeat: "once" };
const seed = (w = {}, v = current) =>
  planDraft(emptyLibrary(), order, v, { ...when, ...w }, morning).library;
test("reviewed definitions, document variables, draft amounts and money stay bounded", () => {
  for (const s of all) assert.deepEqual(skillSchema.parse(s), s);
  assert.equal(inputError(order, current, today), "");
  assert.equal(amount(current), 300000);
  assert.match(
    draftText(order, current, today),
    /200개[\s\S]+1,500원[\s\S]+300,000원/,
  );
  assert.match(draftText(quality, { arg0: "치수 검사" }, today), /치수 검사/);
  assert.equal(integer("1,234,567"), 1234567);
  for (const raw of [
    "-5",
    "50개",
    "2.3",
    "1e3",
    "10,00",
    "0001",
    "999999999999999",
    " \n ",
  ])
    assert.equal(integer(raw), undefined, raw);
  assert.equal(
    amount({ ...current, price: "999999999999", quantity: "999999999999" }),
    undefined,
  );
  assert.equal(amount({ ...current, price: "" }), undefined);
  assert.equal(amount({ ...current, price: "0" }), 0);
  for (const values of [
    { quantity: "0" },
    { vendor: " " },
    { item: "가\n나" },
    { price: "-1" },
    { quantity: "2.5" },
    { delivery: "2026-12-15" },
    { delivery: "2026-02-30" },
    { extra: "secret" },
  ])
    assert.ok(inputError(order, { ...current, ...values }, today));
  assert.ok(inputError(quality, {}, today));
  assert.equal(
    inputError(quality, { arg0: "제품", arg1: "1차\n2차" }, today),
    "",
  );
});
test("only the new value survives explicit replacement, and a fresh request starts blank", () => {
  const a = ask("/발주 한빛정밀에 베어링 200개 단가 1,500원");
  assert.deepEqual(ask("수량을 200개에서 350개로 바꿔줘", a).values, {
    ...current,
    quantity: "350",
  });
  assert.deepEqual(ask("수량 350개 단가 그대로", a).values, {
    ...current,
    quantity: "350",
  });
  assert.deepEqual(ask("업체명 한빛정밀에서 서린산업으로 변경해줘", a).values, {
    quantity: "200",
    item: "베어링",
    unit: "개",
    vendor: "서린산업",
  });
  assert.deepEqual(ask("업체명 B사로, 수량 480개로 바꿔줘", a).values, {
    vendor: "B사",
    item: "베어링",
    quantity: "480",
    unit: "개",
  });
  assert.deepEqual(ask("새 발주서 수량 450개로 만들어줘", a).values, {
    quantity: "450",
    unit: "개",
  });
  assert.equal(
    ask("발주서에서 업체와 수량을 바꾸는 방법 알려줘", a),
    undefined,
  );
  assert.equal(ask("/발주업체 가온").kind, "find");
  assert.equal(ask("/스킬검색").kind, "find");
});
test("order intent supports Korean labeled/compact inputs, quantities and successive changing fields", () => {
  const a = ask("/발주 한빛정밀에 베어링 200개 단가 1,500원");
  assert.deepEqual(a.values, current);
  assert.equal(a.kind, "draft");
  assert.match(a.message, /300,000원/);
  const b = ask("수량만 350개로 바꿔줘", a);
  assert.deepEqual(b.values, { ...current, quantity: "350" });
  assert.match(b.message, /525,000원/);
  const c = ask("업체명만 동광산업으로 바꿔줘", b);
  assert.deepEqual(c.values, {
    vendor: "동광산업",
    item: "베어링",
    quantity: "350",
    unit: "개",
  });
  assert.match(c.message, /단가를 비웠/);
  assert.equal(b.values.vendor, "한빛정밀");
  assert.deepEqual(
    ask("업체를 가온으로 바꾸고 수량은 500개로 변경해줘", a).values,
    { vendor: "가온", item: "베어링", quantity: "500", unit: "개" },
  );
  assert.deepEqual(
    change(
      "업체명: 한빛 정밀, 품목: 볼트 M8, 수량: 200개, 단가: 1,500원, 납기: 내일, 납품 장소: 1공장, 요청 사항: 개별 포장",
    ),
    {
      ...current,
      vendor: "한빛 정밀",
      item: "볼트 M8",
      delivery: "2026-12-17",
      place: "1공장",
      memo: "개별 포장",
    },
  );
  assert.deepEqual(
    change(
      "업체명 한빛정밀 품목 베어링 수량 200 단가 1,500 납기 2026년 12월 20일 발주서 초안 만들어줘",
    ),
    {
      vendor: "한빛정밀",
      item: "베어링",
      quantity: "200",
      price: "1,500",
      delivery: "2026-12-20",
    },
  );
  assert.deepEqual(change("업체명 한빛정밀, 수량 25박스"), {
    vendor: current.vendor,
    quantity: "25",
    unit: "박스",
  });
  assert.deepEqual(change("수량 12세트"), { quantity: "12", unit: "세트" });
  assert.deepEqual(change("수량 4,500 EA"), { quantity: "4,500", unit: "EA" });
  assert.equal(
    ask("한빛정밀에 베어링 200개 단가 1,500원 발주해줘").message.includes(
      "전송하지",
    ),
    true,
  );
  assert.equal(ask("/발주").values.unit, "개");
});
test("saved forms, aliases and negative instructions are resolved from the library", () => {
  const saved = {
    ...quality,
    id: "s-meet",
    name: "행사 정산",
    dept: "운영지원",
    terms: ["영수증", "행사비"],
  };
  const order = { ...job, terms: ["볼트", ...job.terms] };
  const list = [saved, order, ...templates];
  const interpret = (text, earlier) =>
    understandSkill(list, knowledge(list), text, morning, earlier);
  for (const q of [
    "행사 정산 스킬로 초안 작성해줘",
    "행사 정산 스킬을 찾아 줘",
    "/스킬 행사 정산을 찾아줘",
  ]) {
    const answer = interpret(q);
    assert.equal(answer.kind, "find", q);
    assert.deepEqual(answer.options, [saved.id], q);
  }
  const alias = interpret("볼트 발주서 초안 작성해줘");
  assert.equal(alias.kind, "find");
  assert.deepEqual(alias.options, [job.id]);
  const draft = interpret("/발주 주간 포장재 발주 품목 볼트 수량 12개");
  for (const q of [
    "발주서 초안 작성하지 마",
    "수량은 20개로 바꾸지 마",
    "스킬 실행 보류",
  ]) {
    assert.equal(interpret(q, draft).kind, "skip", q);
  }
  assert.equal(interpret("비가 오지 않는 이유가 뭐야?", draft), undefined);
  assert.equal(
    interpret("내일 10시 행사 정산 스킬 검토 일정 추가해줘"),
    undefined,
  );
  assert.equal(
    interpret("예를 들어 행사 정산 스킬로 초안 작성해줘"),
    undefined,
  );
  const ambiguous = interpret("/스킬 포장 단위");
  assert.ok(ambiguous.options.length > 1);
  assert.match(ambiguous.message, /선택/);
});
test("giving an example does not create or revise a local draft", () => {
  const existing = ask("/발주");
  assert.equal(
    ask("예를 들어 업체명이 달라지면 발주 초안을 만들어줘"),
    undefined,
  );
  assert.equal(ask("예를 들면 수량을 10개로 변경해", existing), undefined);
  assert.equal(
    ask("지금은 테스트 중이고 발주서는 예시야", existing),
    undefined,
  );
});
test("explicit re-use selects the most recent saved purchase and never mutates it", () => {
  const earlier = structuredClone(prior);
  const response = ask("지난 발주서 수량만 350개로 바꿔줘", undefined, [
    { ...prior, skill: quality },
    earlier,
  ]);
  assert.equal(response.values.vendor, "한빛정밀");
  assert.equal(response.values.delivery, undefined);
  assert.equal(amount(response.values), 525000);
  assert.match(response.message, /지난 납기일/);
  assert.deepEqual(earlier, prior);
  const swapped = ask("/발주 직전 업체명 새빛, 수량 230개", undefined, [prior]);
  assert.equal(swapped.values.price, undefined);
  assert.equal(swapped.values.item, current.item);
  assert.equal(swapped.values.vendor, "새빛");
  assert.equal(ask("지난 발주서 수량만 350개로 바꿔줘").kind, "find");
  assert.equal(ask("/발주", undefined, [prior]).values.vendor, undefined);
  assert.equal(ask("발주서 초안 만드는 방법 알려줘"), undefined);
  assert.equal(ask("내일 9시 발주서 작성 할 일 추가"), undefined);
  assert.equal(ask("일반적인 구매 절차 정리해줘"), undefined);
  assert.equal(ask("안녕하세요"), undefined);
});
test("never infer a price from totals, unsupported money, decimals, or another supplier", () => {
  for (const t of [
    "수량 100개 총액 15,000원",
    "수량 200개 30만원",
    "단가 12만 원",
    "수량 200개 2,000원",
    "단가 1USD",
    "수량 50개 및 35개 단가 100원",
  ])
    assert.equal(amount(change(t)), undefined, t);
  assert.equal(change("품목 필터 수량 20개, 비고 30개 아님").quantity, "20");
  assert.equal(change("단가 3만원").price, "");
  assert.equal(change("수량 -2개").quantity, "-2");
  assert.equal(change("수량 2.5kg").quantity, "2.5");
  assert.equal(change("수량 2만개").quantity, "");
  assert.match(ask("/발주 업체명 하나 품목 핀 수량 -2개").message, /정수/);
  for (const changes of [
    { vendor: "업체2" },
    { item: "규격2" },
    { unit: "박스" },
  ])
    assert.equal(revised(current, changes).next.price, undefined);
  assert.equal(
    revised(current, { vendor: "다른 업체", price: "300" }).next.price,
    "300",
  );
  assert.deepEqual(revised(current, { vendor: "한빛 정밀" }), {
    next: { ...current, vendor: "한빛 정밀" },
    priceReset: false,
  });
});
test("review criteria are explicit, deterministic and never change order values", () => {
  assert.deepEqual(checkOrder(order, current), []);
  assert.equal(ruleLabels(job).length, 3);
  const odd = { ...current, quantity: "47" };
  assert.equal(checkOrder(job, odd).length, 2);
  assert.equal(odd.quantity, "47");
  assert.match(checkOrder(job, { ...current, unit: "팩" })[0], /단위/);
  assert.match(checkOrder(job, { ...current, price: "2500" })[0], /별도 검토/);
  assert.equal(checkOrder(job, { ...current, price: "2499" }).length, 0);
  assert.equal(
    blankValues({ ...job, orderRules: { unit: "통", pack: 10 } }).unit,
    "통",
  );
  for (const bad of [
    { unit: "개", pack: 0 },
    { unit: "", minimum: 5 },
    { unit: "개", minimum: -2 },
    { unit: "개", reviewAt: "90" },
    { unit: "개", pack: 2, send: true },
  ])
    assert.equal(
      skillSchema.safeParse({ ...job, orderRules: bad }).success,
      false,
    );
  assert.equal(
    skillSchema.safeParse({ ...quality, orderRules: job.orderRules }).success,
    false,
  );
  const named = ask("/발주 주간 포장재 발주 업체명 한빛 품목 상자 수량 70개");
  assert.equal(named.skillId, job.id);
  assert.match(named.message, /최소 주문량/);
  assert.equal(named.values.quantity, "70");
});
test("department-scoped ontology joins tools, typed fields and terms, includes steps, reasons, business rules and outputs", () => {
  const other = { ...job, id: "s-else", dept: "개발팀" };
  const combined = [job, other, ...templates],
    g = knowledge(combined);
  assert.deepEqual(
    neighbors(job, g, combined).map((x) => x.skill.id),
    ["purchase"],
  );
  assert.deepEqual(
    findSkills(combined, g, "구매팀", "포장재 ERP").map((x) => x.id),
    [job.id],
  );
  assert.equal(findSkills(combined, g, "품질팀", "포장재").length, 0);
  assert.equal(findSkills(combined, g, "", "최소 주문량 100개").length, 2);
  assert.deepEqual(ask("/스킬 검사 근거").options, ["quality"]);
  assert.match(ask("/스킬 포장 단위").message, /판단 기준/);
  assert.deepEqual(ask("/스킬 없는자료").options, []);
  const exported = JSON.parse(ontologyJSON([job]));
  assert.equal(exported.format, "factor.ontology.v1");
  const ids = new Set(exported.nodes.map((n) => n.id));
  assert.equal(ids.size, exported.nodes.length);
  assert.ok(exported.edges.every((e) => ids.has(e.from) && ids.has(e.to)));
  for (const rel of [
    "다음",
    "작성",
    "판단",
    "담당",
    "사용",
    "필수 입력",
    "선택 입력",
    "검토 조건",
  ])
    assert.ok(exported.edges.some((e) => e.relation === rel));
  assert.ok(!JSON.stringify(exported).includes(job.id));
});
test("portable skills have fresh identities, no media, remote code, orders, plans or storage metadata", () => {
  const data = exportSkill(job);
  const skill = importSkill(data);
  assert.notEqual(skill.id, job.id);
  assert.deepEqual({ ...skill, id: job.id }, job);
  assert.doesNotMatch(data, /s-one|planId|values|한빛정밀|revision/);
  const md = skillMarkdown(job);
  assert.match(md, /^---\nname: purchase-draft-[a-z0-9-]+\ndescription:/);
  assert.match(md, /최소 주문량 100개/);
  assert.match(md, /외부 전송/);
  for (const extra of [
    { script: "run" },
    { url: "x" },
    { id: "purchase" },
    { video: "blob:x" },
    { account: "x" },
    { values: current },
    { fields: order.fields.slice(1) },
    { steps: [{ ...job.steps[0], command: "open" }] },
  ]) {
    assert.throws(() =>
      importSkill(
        JSON.stringify({
          format: "factor.skill.v1",
          definition: { ...JSON.parse(data).definition, ...extra },
        }),
      ),
    );
  }
  for (const t of [
    "Bearer abc123",
    "비밀번호=Example",
    "access_token: secret",
    "data:video/webm",
    "a\u0000b",
    "https://example.invalid/?token=123",
    "api_key:secret",
    "github_pat_000000000",
  ]) {
    assert.equal(privateValue(t), true);
    assert.ok(inputError(order, { ...current, memo: t }, today));
    assert.equal(skillSchema.safeParse({ ...job, purpose: t }).success, false);
  }
  assert.equal(
    librarySchema.safeParse({ ...emptyLibrary(), media: [] }).success,
    false,
  );
  const custom = newSkill("document");
  const ready = {
    ...custom,
    purpose: "작성",
    name: "인계",
    dept: "관리",
    steps: job.steps,
  };
  assert.equal(skillSchema.safeParse(ready).success, true);
  assert.equal(
    skillSchema.safeParse({
      ...ready,
      fields: [...ready.fields, ...ready.fields],
    }).success,
    false,
  );
  assert.equal(
    librarySchema.safeParse({
      ...emptyLibrary(),
      skills: [job, { ...job, id: "s-two" }],
    }).success,
    false,
  );
});
test("once, daily, weekly, weekdays, missed starts and backward wall-clock movement are idempotent", () => {
  assert.equal(shift("2028-02-28", 1), "2028-02-29");
  assert.equal(shift("2026-12-31", 1), "2027-01-01");
  const db = seed();
  const once = db.plans[0];
  assert.equal(due(once, morning), "");
  assert.equal(nextAt(once, morning), today + " 08:30");
  const sent = runDue(db, date(today));
  assert.equal(sent.ready.length, 1);
  assert.equal(sent.library.plans[0].enabled, false);
  assert.equal(sent.library.plans[0].lastDay, today);
  assert.equal(db.plans[0].enabled, true);
  assert.equal(db.drafts.length, 0);
  assert.equal(runDue(sent.library, date("2026-12-18")).ready.length, 0);
  assert.equal(nextAt(sent.library.plans[0], date(today)), "완료");
  const weekdays = seed({ repeat: "weekdays" }).plans[0];
  assert.equal(due(weekdays, date("2026-12-20")), "2026-12-18");
  assert.equal(nextAt(weekdays, date("2026-12-20")), "2026-12-21 08:30");
  assert.equal(due({ ...weekdays, enabled: false }, date("2026-12-30")), "");
  const weekly = seed({ repeat: "weekly" }).plans[0];
  assert.equal(due(weekly, date("2026-12-31")), "2026-12-30");
  assert.equal(due(weekly, date("2026-12-30", "08:29")), "2026-12-23");
  const many = seed({ repeat: "daily" });
  const latest = runDue(many, date("2027-01-10"));
  assert.equal(latest.ready.length, 1);
  for (const t of [
    date("2027-01-09"),
    date("2027-01-10"),
    date("2027-01-10", "10:00"),
  ])
    assert.equal(runDue(latest.library, t).ready.length, 0);
  assert.equal(runDue(latest.library, date("2027-01-11")).ready.length, 1);
});
test("reservation validation rejects stale fields, scheduling in the past and duplicate runs, leaves outdated delivery empty", () => {
  for (const w of [
    { start: "2025-01-01" },
    { time: "08:20" },
    { time: "25:01" },
    { start: "2026-02-31" },
  ])
    assert.ok(
      planDraft(emptyLibrary(), order, current, { ...when, ...w }, morning)
        .error,
    );
  assert.ok(planDraft(emptyLibrary(), job, current, when, morning).error);
  assert.ok(planDraft(seed(), order, current, when, morning).error);
  assert.ok(
    planDraft(
      emptyLibrary(),
      order,
      { ...current, delivery: today },
      { ...when, start: "2026-12-20" },
      morning,
    ).error,
  );
  // A saved draft of a recorded skill keeps its procedure only: it is
  // scheduled as the skill it came from, which still holds its presses.
  const recorded = {
    ...order,
    id: "s-recorded",
    name: "녹화한 발주",
    steps: order.steps.map((step, i) =>
      i ? step : { ...step, event: { role: "button", name: "발주 등록" } },
    ),
    target: { kind: "browser", address: "https://erp.example.com/order" },
  };
  const shelf = { ...emptyLibrary(), skills: [recorded] };
  const kept = planDraft(shelf, plainSkill(recorded), current, when, morning);
  assert.equal(kept.error, "");
  assert.equal(kept.library.plans[0].skillId, "s-recorded");
  // A procedure that changed since is still refused.
  const changed = plainSkill(recorded);
  changed.steps[0].reason = "바뀐 판단 기준";
  assert.match(
    planDraft(shelf, changed, current, when, morning).error,
    /이전 버전/u,
  );
  const newer = seed(
    { repeat: "daily" },
    { ...current, delivery: "2026-12-30" },
  );
  assert.equal(newer.plans[0].values.delivery, undefined);
  assert.equal(
    runDue(seed({}, { ...current, delivery: "2026-12-17" }), date("2026-12-18"))
      .ready[0].values.delivery,
    undefined,
  );
  const full = seed();
  full.drafts = Array.from({ length: 100 }, (_, i) => ({
    ...prior,
    id: "s-" + i,
  }));
  const blocked = runDue(full, date(today));
  assert.equal(blocked.full, true);
  assert.equal(blocked.library.plans[0].lastDay, "");
  assert.equal(blocked.library.drafts.length, 100);
});
test("transient scene detection distinguishes small movement from a visible change", () => {
  const white = new Uint8ClampedArray(48 * 27 * 4).fill(255);
  const black = new Uint8ClampedArray(white.length);
  assert.equal(changedScene(black, white), true);
  assert.equal(changedScene(white, white), false);
  assert.equal(changedScene(white, white.slice(0, 12)), false);
  black.fill(255, 0, 40);
  assert.equal(changedScene(new Uint8ClampedArray(white.length), black), false);
});
test("conflicts and failed saves do not update the local library or claim success", async () => {
  let blocked = true;
  const io = async (generation, update) => {
    assert.equal(generation, 5);
    if (update && blocked) throw "SKILLS_CONFLICT";
    return update || { data: emptyLibrary(), revision: "abc" };
  };
  const studio = useSkills(5, vue.ref(morning), () => {}, io);
  mount();
  await new Promise((r) => setImmediate(r));
  studio.run(order, current);
  await studio.saveDraft(order, current);
  assert.equal(studio.db.drafts.length, 0);
  assert.match(studio.state.error, /다른 창/);
  assert.equal(studio.state.openDraft, "");
  blocked = false;
  await studio.read();
  await studio.saveDraft(order, current);
  assert.equal(studio.db.drafts.length, 1);
  studio.edit(job);
  studio.state.reviewed = true;
  assert.equal(await studio.register(job), true);
  assert.equal(studio.db.skills.length, 1);
  unmount();
  assert.equal(studio.db.skills.length, 0);
});

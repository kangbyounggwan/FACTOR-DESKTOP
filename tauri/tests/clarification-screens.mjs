import { expect } from "@playwright/test";
import { strict as assert } from "node:assert";
import { projectClarification } from "../src/legacy-schema.mjs";
export async function checkConversationTitles({ page, id, shot, send }) {
  const header = page.locator(".top h1");
  const list = page.locator(".recent-list button");
  const question =
    "가상의 회의 준비 목록을 별나무라고 부를게. 의자 7개와 예비 2개를 준비해야 해. 모두 몇 개야?";
  const followup = "방금 정한 목록의 이름과 준비 수량만 다시 알려줘.";
  const expected = "별나무 회의 준비 목록";
  const ask = async (text, answer, clarification) => {
    await page.evaluate(
      (reply) => {
        qa.nextReply = reply;
      },
      { text: answer, clarification },
    );
    await send(text);
    await expect(page.locator("[data-turn] .answer").last()).toContainText(
      answer,
    );
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  const prompt = "어떤 작업을 도와드릴까요?";
  await ask("작업", prompt, { kind: "detail", prompt, options: [] });
  await expect(header).toHaveText("작업");
  await ask(
    question,
    "별나무 회의에 필요한 의자는 기본 7개와 예비 2개를 합쳐 총 9개입니다.",
  );
  await expect(header).toHaveText(expected);
  await ask(followup, "별나무 · 의자 9개");
  await expect(header).toHaveText(expected);
  await expect(list).toHaveText(expected);
  await expect(list).toHaveAttribute("title", expected);
  await expect(header).toHaveAttribute("title", expected);
  assert.deepEqual(
    await page.evaluate(() => qa.common.map((c) => c.question)),
    ["작업", question, followup],
  );
  await expect(page.locator('[data-typing="true"]')).toHaveCount(0);
  await shot("title-01-topic");
  await id("new-chat").click();
  await expect(header).toHaveText("업무 대화");
  await page.getByRole("button", { name: "대화 검색", exact: true }).click();
  await page.getByLabel("최근 대화 검색").fill("예비 2개");
  await expect(list).toHaveCount(1);
  await list.click();
  await expect(header).toHaveText(expected);
  await expect(page.locator("[data-turn]").nth(1)).toContainText(question);
  await page.setViewportSize({ width: 480, height: 680 });
  await expect(header).toBeVisible();
  await expect(header).toHaveText(expected);
  await expect(header).toHaveAttribute("title", expected);
  await id("toggle-nav").click();
  await expect
    .poll(() => header.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    .toBe(true);
  await shot("title-02-narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  await id("new-chat").click();
  await send("P92C 코일 사용률 70.5% 미만 보여줘. 기간도 적어줘.");
  await expect(header).toHaveText("P92C 코일 사용률 70.5% 미만");
  await expect(page.locator("[data-turn] .answer").last()).toContainText(
    "기업 MCP",
  );
  await expect(id("todo-row")).toHaveCount(0);
  await id("new-chat").click();
  await send("오늘 P92C 생산 실적을 보여줘. 기간도 적어줘.");
  await expect(header).toHaveText("오늘 P92C 생산 실적");
  await expect(page.locator("[data-turn] .answer").last()).toContainText(
    "기업 MCP",
  );
  await expect(id("task-action")).toHaveCount(0);
  await expect(id("todo-row")).toHaveCount(0);
  await id("new-chat").click();
  const task = "내일 9시에 LMS 불량 이상 상황 확인 일정 추가해";
  await send(task);
  await expect(id("task-action")).toHaveAttribute("data-status", "added");
  await expect(header).toHaveText("LMS 불량 이상 상황 확인");
  await page
    .getByRole("button", { name: "왼쪽 메뉴 열기", exact: true })
    .click();
  const search = page.getByLabel("최근 대화 검색");
  if (await search.isVisible()) await search.clear();
  await expect(list.first()).toHaveAttribute(
    "title",
    "LMS 불량 이상 상황 확인",
  );
  await expect(page.locator("[data-turn] .question")).toContainText(task);
  await shot("title-03-task");
  await send("오늘 할 일 목록 보여줘");
  await expect(header).toHaveText("LMS 불량 이상 상황 확인");
  await expect(id("todo-row")).toHaveCount(1);
  assert.equal(await page.evaluate(() => qa.common.length), 3);
  console.log(
    "PASS compact heading and sidebar, clarification, stable follow-up, full-text search, three unmodified sends",
  );
}

export async function checkReportScreens({ page, id, shot, send }) {
  const composer = id("composer");
  await id("chat-source").click();
  await id("chat-source-manage").click();
  await id("register-report").click();
  await expect(id("report-viewport")).toBeVisible();
  await page.waitForFunction(() => qa.routes.length === 1);
  await page.evaluate(() => qa.register());
  await expect(id("connected-report")).toBeVisible();
  await id("settings-close").click();
  await id("chat-source").click();
  await id("chat-source-report").click();
  const reply = (message, body) =>
    page.evaluate(
      (data) => {
        qa.preview = data;
      },
      {
        message,
        view: {
          choices: [],
          tables: [],
          cards: [],
          omitted: false,
          noData: false,
          ...body,
        },
      },
    );
  await reply("어느 작업일과 대상을 확인할까요?", {
    clarification: projectClarification({
      ui_hints: {
        reason: "entity_ambiguous",
        user_value: "조립",
        date_picker: true,
        unparsed_phrase: "지난번",
        render_mode: "option_cards",
        option_cards: [
          {
            label: "조립 1라인",
            name: "1라인",
            subtitle: "전공정",
            plant_uid: "never-cross",
          },
          { label: "조립 2라인", name: "2라인", subtitle: "후공정" },
        ],
      },
    }),
    choices: ["오늘 전체 실적을 볼게요"],
  });
  await send("지난번 조립 실적을 알려줘");
  await expect(id("report-clarification")).toBeVisible();
  await expect(id("clarify-apply")).toBeDisabled();
  await composer.fill("내 초안");
  await id("clarify-option-1").click();
  await id("clarify-date").fill("2026-01-12");
  await expect(id("clarify-preview")).toHaveText(
    "2026-01-12 2라인 실적을 알려줘",
  );
  await expect(id("clarify-apply")).toBeDisabled();
  await expect(composer).toHaveValue("내 초안");
  await composer.clear();
  await shot("clarify-conditions");
  await id("clarify-apply").click();
  await expect(composer).toHaveValue("2026-01-12 2라인 실적을 알려줘");
  await expect(composer).toBeFocused();
  await id("clarify-undo").click();
  await expect(composer).toHaveValue("");
  await id("graph-option-0").click();
  await expect(id("graph-option-0")).toHaveAttribute("aria-pressed", "true");
  await id("graph-undo").click();
  await expect(composer).toHaveValue("");
  assert.equal(await page.evaluate(() => qa.questions), 1);
  await reply("작업일의 뜻을 확인해 주세요.", {
    checks: ["작업일", "완료 수량"].map((subject, i) => ({
      kind: "term",
      subject,
      question: "'" + subject + "' 정의를 이렇게 보고 답했습니다. 맞나요?",
      detail: i ? "검사를 마친 수량입니다." : "근무가 시작된 날짜입니다.",
    })),
  });
  await send("다른 용어는 어떻게 계산했어?");
  await expect(id("glossary-step")).toContainText("1 / 2");
  await id("glossary-unsure-0").click();
  await id("glossary-next").click();
  await expect(id("glossary-step")).toContainText("보류 1");
  await id("glossary-other-1").click();
  await id("glossary-text-1").fill("포장이 완료된 수량");
  await id("glossary-page-0").click();
  await id("glossary-undo-0").click();
  await id("glossary-yes-0").click();
  await expect(composer).toHaveValue("용어 사전 · '작업일' 정의 맞음");
  await id("glossary-next").click();
  await expect(id("glossary-text-1")).toHaveValue("포장이 완료된 수량");
  await id("glossary-apply-1").click();
  await expect(composer).toHaveValue("용어 사전 · '작업일' 정의 맞음");
  await id("glossary-prev").click();
  await id("glossary-undo-0").click();
  await expect(composer).toHaveValue("");
  await id("glossary-next").click();
  await id("glossary-apply-1").click();
  await expect(composer).toHaveValue(
    "용어 사전 · '완료 수량' 정의: 포장이 완료된 수량",
  );
  await shot("clarify-glossary");
  await composer.fill("직접 편집한 내용");
  await expect(id("glossary-undo-1")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("never-cross");
  console.log(
    "PASS legacy disambiguation, KST date, safe re-selection, multi-page glossary, no automatic submits",
  );
}

export async function checkClarificationScreens({ page, id, shot, send }) {
  const composer = id("composer");
  const last = page.locator("[data-turn]").last();
  const lastAnswer = last.locator(".answer");
  const ask = last.getByTestId("clarification");
  const opt = (i) => ask.getByTestId("clarify-option-" + i);
  const calls = () => page.evaluate(() => qa.common);
  const next = (reply) =>
    page.evaluate((reply) => {
      qa.nextReply = reply;
    }, reply);
  const transcript = () => page.locator(".turn .answer-text").allTextContents();
  const newChat = async () => {
    await id("new-chat").click();
    await expect(composer).toHaveValue("");
  };
  const tell = async (q, answer, extra = {}) => {
    await next({ text: answer, ...extra });
    await send(q);
    await expect(lastAnswer).toContainText(answer);
  };
  const profile = {
    source: "profile",
    text: "부서 구매운영팀 · 직무 조달 담당",
  };
  const work = {
    kind: "detail",
    prompt: "어떤 작업인지 조금 더 알려 주세요.",
    options: [],
  };
  const q1 = "포장재 단가 협의와 금형 납기 확인을 검토해 줘";
  const choice = {
    kind: "choice",
    prompt: "어느 건부터 정리할까요?",
    options: [
      { label: "포장재 단가 협의", hint: "가격 조건부터 검토" },
      { label: "금형 납기 확인", hint: "요청일과 회신일 비교" },
    ],
  };
  const confirmed = {
    kind: "confirm",
    prompt: "납기를 먼저 검토할까요?",
    options: [
      { label: "납기부터 검토", hint: "" },
      { label: "검토 순서 변경", hint: "" },
    ],
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(id("starter-0")).toHaveCount(0);
  await expect(page.locator(".add-suggestion")).toHaveCount(0);
  await tell("작업", work.prompt, { clarification: work });
  await expect(ask).toHaveAttribute("data-kind", "detail");
  await expect(ask.getByRole("button")).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(lastAnswer.getByText(work.prompt, { exact: true })).toHaveCount(
    1,
  );
  await shot("context-01-typing");
  assert.equal((await calls()).at(-1).references, undefined);
  await tell(q1, "두 건의 검토 항목을 정리했습니다.");
  let res = (await calls()).at(-1);
  assert.equal(res.resuming, true);
  assert.deepEqual(res.history, [{ question: "작업", answer: work.prompt }]);
  await tell("그중 하나부터 정리해 줘", choice.prompt, {
    clarification: choice,
  });
  await expect(opt(0)).toHaveText(/포장재 단가 협의/);
  await expect(ask).not.toContainText(/추천|구매운영팀|근거|출처/);
  for (const [width, height] of [
    [1280, 800],
    [800, 600],
    [480, 650],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    assert.deepEqual(
      await ask.evaluate((node) =>
        [node, ...node.querySelectorAll("button")]
          .filter((n) => n.scrollWidth > n.clientWidth + 2)
          .map((n) => n.className),
      ),
      [],
    );
    await shot("context-02-choice-" + width);
    if (width >= 800) {
      await expect(id("clarify-write")).toBeInViewport({ ratio: 0.95 });
      await expect(id("clarify-skip")).toBeInViewport({ ratio: 0.95 });
      await expect(opt(0)).toBeInViewport({ ratio: 0.95 });
    }
  }
  await opt(0).focus();
  await page.keyboard.press("ArrowDown");
  await expect(opt(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(choice.options[1].label);
  await opt(0).click();
  await expect(composer).toHaveValue(choice.options[0].label);
  await expect(opt(0)).toHaveAttribute("aria-pressed", "true");
  await id("clarify-write").click();
  await expect(composer).toHaveValue("");
  await composer.fill("저장 중인 초안");
  await opt(1).click();
  await expect(composer).toHaveValue("저장 중인 초안");
  await id("clarify-skip").click();
  await expect(composer).toHaveValue("저장 중인 초안");
  await expect(opt(1)).toHaveCount(0);
  await composer.clear();
  await id("clarify-resume").click();
  await opt(0).click();
  assert.equal((await calls()).length, 3);
  await next({
    text: "포장재 가격 조건을 검토하겠습니다.",
    memory: {
      topic: "포장재",
      condition: "협의",
      rule: choice.options[0].label,
      replaces: 0,
    },
  });
  await composer.press("Enter");
  await expect(lastAnswer).toContainText("포장재 가격 조건을 검토하겠습니다.");
  await expect(id("rule-suggestion")).toHaveCount(0);
  assert.match((await calls()).at(-1).history.at(-1).answer, /금형 납기 확인/);
  await tell("납기와 단가 중 순서부터 맞춰 줘", confirmed.prompt, {
    clarification: confirmed,
  });
  await expect(opt(1)).toContainText("검토 순서 변경");
  await shot("context-03-confirm");
  await opt(0).click();
  await id("clarify-skip").click();
  await expect(composer).toHaveValue("");
  const memory = {
    topic: "발주",
    condition: "긴급 발주",
    rule: "긴급 발주면 납기를 먼저 보고 같은 날이면 단가를 비교해",
    replaces: 0,
  };
  const answer =
    "긴급 건은 납기를 먼저 확인하고, 같은 날이면 단가를 비교하겠습니다.";
  await tell(memory.rule, answer, { memory });
  await expect(id("rule-content")).toHaveText(memory.rule);
  res = (await calls()).at(-1);
  assert.equal(res.resuming, undefined);
  assert.ok(!res.history.some((h) => h.answer.includes(confirmed.prompt)));
  assert.equal(await page.evaluate(() => qa.memoryWrites), 0);
  await id("rule-dismiss").click();
  await expect(id("rule-suggestion")).toHaveCount(0);
  assert.equal(await page.evaluate(() => qa.memoryWrites), 0);
  await newChat();
  await tell("포장재 견적을 검토할게", "포장재 공급 기준을 살펴봅니다.");
  await newChat();
  await expect(id("starter-0")).toHaveText("포장재 견적을 검토할게");
  const countBefore = (await calls()).length;
  await id("starter-0").click();
  await expect(composer).toHaveValue("포장재 견적을 검토할게");
  assert.equal((await calls()).length, countBefore);
  await composer.clear();
  await tell("포장재 조건은 어떻게 할까", "협의할 조건을 먼저 확인합니다.");
  res = (await calls()).at(-1);
  assert.deepEqual(res.history, []);
  assert.ok(
    res.references.some(
      (r) => r.source === "prior" && r.text === "포장재 견적을 검토할게",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(res.references),
    /공급 기준|구매운영팀.{50}납기|@|scope/,
  );
  await tell(memory.rule, answer, { memory });
  await shot("context-04-proposal");
  await id("rule-save").click();
  await expect(id("rule-manage")).toBeVisible();
  assert.equal(await page.evaluate(() => qa.memoryWrites), 1);
  await newChat();
  const query = "긴급 발주 기준으로 견적을 검토해 줘";
  await tell(query, "납기를 먼저 확인합니다.");
  res = (await calls()).at(-1);
  const index = res.references.findIndex((r) => r.source === "rule");
  assert.notEqual(index, -1);
  assert.ok(res.references[index].text.includes(memory.rule));
  assert.ok(
    res.references.every(
      (r) => Object.keys(r).sort().join(",") === "source,text",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(res.references),
    /desktop@example|aaaaaa|[0-9a-f]{8}-[0-9a-f]{4}/,
  );
  const changed = {
    ...memory,
    rule: "긴급 발주면 품질 승인 여부부터 확인해",
    replaces: "current-rule",
  };
  await tell(changed.rule, "품질 승인부터 확인하겠습니다.", {
    memory: changed,
  });
  await expect(id("rule-suggestion")).toContainText(memory.rule);
  await shot("context-05-correction");
  await id("rule-save").click();
  await id("rule-manage").click();
  await expect(id("context-affiliation")).toContainText("구매운영팀");
  await expect(id("context-rule")).toHaveCount(1);
  await expect(id("context-rule")).toContainText(changed.rule);
  await expect(id("context-rule")).not.toContainText(memory.rule);
  for (const [width, height] of [
    [1280, 840],
    [800, 600],
    [480, 680],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(id("context-settings")).toBeVisible();
    await shot("context-06-controls-" + width);
    assert.ok(
      await id("context-settings").evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1,
      ),
    );
  }
  await page.setViewportSize({ width: 1280, height: 840 });
  await id("context-edit").click();
  await id("rule-text").fill("긴급 발주는 승인일과 운송 기간을 먼저 확인해");
  await id("rule-submit").click();
  await expect(id("context-rule")).toContainText("승인일과 운송 기간");
  await id("context-history").click();
  await expect(id("context-history")).toHaveAttribute("aria-checked", "false");
  await id("context-affiliation").first().waitFor();
  await page.getByRole("switch", { name: "로그인한 부서와 직무" }).click();
  await id("settings-close").click();
  await newChat();
  await tell(query, "운송 기간을 확인합니다.");
  res = (await calls()).at(-1);
  assert.deepEqual(
    res.references.map((r) => r.source),
    ["rule"],
  );
  assert.match(res.references[0].text, /운송 기간/);
  await id("open-factor-account").click();
  await page.evaluate(
    () =>
      (qa.profile = {
        scope: "b".repeat(64),
        department: "물류",
        jobTitle: "배송",
      }),
  );
  await id("context-refresh").click();
  await expect(id("context-rule")).toHaveCount(0);
  await id("settings-close").click();
  await newChat();
  await tell(query, "어떤 기준을 적용할까요?");
  assert.equal((await calls()).at(-1).references, undefined);
  await id("open-factor-account").click();
  await page.evaluate(() => {
    qa.profile.scope = "a".repeat(64);
    qa.profile.department = "구매운영팀";
    qa.profile.jobTitle = "조달 담당";
  });
  await id("context-refresh").click();
  await expect(id("context-rule")).toHaveCount(1);
  await id("context-delete").click();
  await id("context-delete-confirm").click();
  await expect(id("context-rule")).toHaveCount(0);
  await id("context-add").click();
  await id("rule-topic").fill("조달");
  await id("rule-condition").fill("구매 단가");
  await id("rule-text").fill("단가 비교는 운송 비용 포함");
  await id("rule-submit").click();
  await expect(id("context-rule")).toHaveCount(1);
  await id("context-enabled").click();
  await id("settings-close").click();
  await newChat();
  await tell("조달 단가 알려줘", "검토를 시작합니다.");
  assert.equal((await calls()).at(-1).references, undefined);
  await next({
    text: "잘못된 제안",
    clarification: { ...choice, action: "publish" },
  });
  await send("형식 확인");
  await expect(last).toContainText("답변을 받지 못했습니다");
  await expect(last.getByTestId("clarification")).toHaveCount(0);
  await newChat();
  await tell("작업", work.prompt, { clarification: work });
  const n = (await calls()).length;
  await send("이번 달 공장별 생산 실적을 보여줘");
  await expect(lastAnswer).toContainText("기업 MCP");
  assert.equal((await calls()).length, n);
  await expect(id("task-action")).toHaveCount(0);
  await id("open-factor-account").click();
  await id("factor-logout").click();
  await id("factor-logout-confirm").click();
  await expect(id("factor-signin")).toBeVisible();
  await id("factor-social-apple").click();
  await expect(composer).toBeVisible();
  await expect(id("clarification")).toHaveCount(0);
  assert.deepEqual(await transcript(), []);
  await id("open-factor-account").click();
  await expect(id("context-rule")).toHaveCount(0);
  await expect(id("context-enabled")).toHaveAttribute("aria-checked", "true");
  await id("settings-close").click();
  await newChat();
  const beforeExamples = await page.evaluate(() => qa.memoryWrites);
  const abandoned = {
    topic: "문서",
    condition: "긴 자료",
    rule: "긴 자료는 제목부터 정리해",
    replaces: 0,
  };
  await tell(abandoned.rule, "제목을 정리했습니다.", { memory: abandoned });
  await expect(id("rule-suggestion")).toHaveCount(1);
  await tell(
    "앞에서 말한 건 예시야. 아직 테스트 중이고 정리만 할 거야.",
    "예시로만 다룰게요.",
  );
  await expect(id("rule-suggestion")).toHaveCount(0);
  assert.equal((await calls()).at(-1).references, undefined);
  await newChat();
  await expect(id("starter-0")).toHaveCount(0);
  const synthetic = "자료가 길 때는 제목부터 정리해";
  await tell("예를 들어 " + synthetic, "가정한 상황을 살펴볼게요.", {
    memory: {
      topic: "문서",
      condition: "긴 자료",
      rule: synthetic,
      replaces: 0,
    },
  });
  await expect(id("rule-suggestion")).toHaveCount(0);
  await tell(
    "예를 들어 내일 10시 회의 일정에 추가해 줘",
    "예시를 설명하겠습니다.",
    {
      task: { title: "회의", date: "2099-01-01", time: "10:00", daily: false },
    },
  );
  await expect(id("task-action")).toHaveCount(0);
  assert.equal((await calls()).at(-1).references, undefined);
  assert.equal(await page.evaluate(() => qa.memoryWrites), beforeExamples);
  // The ordinary social login has the same profile boundary as a password
  // login. Only a question the user pins should survive two new sessions.
  const savedQuestion = "안내서 서두에 쓸 문구를 다듬어 줘";
  const savedAnswer = "이 답변 자체는 보관하지 않습니다.";
  await newChat();
  await tell("내 부서와 직무를 알려 줘", "구매운영팀에서 조달을 담당합니다.");
  assert.deepEqual((await calls()).at(-1).references, [profile]);
  await newChat();
  await tell(savedQuestion, savedAnswer);
  const remember = id("remember-question");
  await expect(remember).toHaveAttribute("aria-pressed", "false");
  await remember.click();
  await expect(remember).toHaveAttribute("aria-pressed", "true");
  await shot("context-07-question");
  const logout = async () => {
    await id("open-factor-account").click();
    await id("factor-logout").click();
    await id("factor-logout-confirm").click();
    await expect(id("factor-signin")).toBeVisible();
  };
  await logout();
  await id("factor-email").fill("desktop@example.invalid");
  await id("factor-password").fill("test-password");
  await id("factor-submit").click();
  await expect(composer).toBeVisible();
  await expect(id("starter-0")).toHaveCount(0);
  await id("open-factor-account").click();
  await expect(id("context-questions")).toHaveCount(0);
  await expect(id("context-enabled")).toHaveAttribute("aria-checked", "false");
  await id("settings-close").click();
  await logout();
  await id("factor-social-apple").click();
  await expect(id("starter-0")).toHaveText(savedQuestion);
  await expect(id("starter-1")).toHaveCount(0);
  await tell("안내서 구성을 어떻게 잡을까", "안내서 구성을 정리합니다.");
  const recalled = (await calls()).at(-1);
  assert.deepEqual(recalled.history, []);
  assert.deepEqual(recalled.references, [
    { source: "prior", text: savedQuestion },
  ]);
  assert.ok(!JSON.stringify(recalled).includes(savedAnswer));
  await id("open-factor-account").click();
  await id("context-questions").locator("summary").click();
  await expect(id("context-question")).toContainText(savedQuestion);
  await shot("context-08-bookmarks");
  await page.setViewportSize({ width: 480, height: 680 });
  assert.ok(
    await id("context-settings").evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1,
    ),
  );
  await page.setViewportSize({ width: 1280, height: 840 });
  await id("context-forget").click();
  await expect(id("context-questions")).toHaveCount(0);
  await id("settings-close").click();
  await remember.click();
  await expect(remember).toHaveAttribute("aria-pressed", "true");
  await id("open-factor-account").click();
  await id("context-questions").locator("summary").click();
  await id("context-clear-questions").click();
  await id("context-clear-questions-confirm").click();
  await expect(id("context-questions")).toHaveCount(0);
  await id("context-skills").click();
  await expect(id("context-skills")).toHaveAttribute("aria-checked", "true");
  await page.evaluate(() => {
    qa.profile = { scope: "b".repeat(64), department: "지원팀", jobTitle: "" };
  });
  await id("context-refresh").click();
  await expect(id("context-affiliation")).toContainText("지원팀");
  await expect(id("context-skills")).toHaveAttribute("aria-checked", "false");
  await id("settings-close").click();
  await tell("안내서 다음 문장을 써 줘", "새 소속에서 시작합니다.");
  assert.deepEqual((await calls()).at(-1).history, []);
  assert.equal((await calls()).at(-1).references, undefined);
  await tell("내 소속을 확인해 줘", "지금은 확인할 수 없어요.", {
    contextAvailable: false,
  });
  await id("open-factor-account").click();
  await expect(id("context-unavailable")).toBeVisible();
  await id("settings-close").click();
  await tell("내 소속을 다시 확인해 줘", "지원팀입니다.", {
    contextAvailable: true,
  });
  await id("open-factor-account").click();
  await expect(id("context-unavailable")).toHaveCount(0);
  await page.evaluate(() => {
    qa.profile = {
      scope: "c".repeat(64),
      personal: true,
      department: "",
      jobTitle: "",
    };
  });
  await id("context-refresh").click();
  await expect(id("context-affiliation")).toContainText("개인 계정");
  await expect(id("context-skills")).toBeDisabled();
  await expect(id("context-history")).toHaveAttribute("aria-checked", "true");
  await shot("context-09-personal");
  await id("settings-close").click();
  const sample = "자료함 별칭은 솔바람-832로 정할게. 한 줄로 반복해 줘.";
  await tell(sample, "솔바람-832");
  assert.deepEqual((await calls()).at(-1).history, []);
  assert.equal((await calls()).at(-1).references, undefined);
  await newChat();
  await tell("이전에 정한 자료함 별칭을 알려 줘", "솔바람-832");
  assert.deepEqual((await calls()).at(-1).history, []);
  assert.deepEqual((await calls()).at(-1).references, [
    { source: "prior", text: sample },
  ]);
  await shot("context-10-personal-recall");
  await id("open-factor-account").click();
  await id("context-history").click();
  await expect(id("context-history")).toHaveAttribute("aria-checked", "false");
  await id("settings-close").click();
  await newChat();
  await tell("자료함 별칭을 알려 줘", "확인할 수 없어요.");
  assert.equal((await calls()).at(-1).references, undefined);
  await id("open-factor-account").click();
  await id("context-history").click();
  await expect(id("context-history")).toHaveAttribute("aria-checked", "true");
  await id("settings-close").click();
  console.log(
    "PASS normal account profile, saved personal question across sign-in, scoped history, deletion",
  );
  await newChat();
  await id("open-factor-account").click();
  await page.evaluate(() => (qa.profileFailed = true));
  await id("context-refresh").click();
  await expect(id("context-settings")).toContainText("소속을 확인할 수 없어");
  await id("settings-close").click();
  await tell("안녕", "안녕하세요.");
  assert.equal((await calls()).at(-1).references, undefined);
  await newChat();
  console.log(
    "PASS detail, grounded alternatives, keyboard, draft, confirmation, no implicit saving, contextual recall, replace, manual edit, off, delete, department and account separation, profile offline",
  );
}

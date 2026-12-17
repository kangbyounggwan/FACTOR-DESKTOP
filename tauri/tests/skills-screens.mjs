import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { join } from "node:path";

export async function checkSkillsScreens({ page, id, shot, out, send }) {
  const click = (name) => id(name).click();
  const field = (name) => id("draft-" + name + "-input");
  const sizes = [
    [800, 600],
    [1024, 667],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ];
  const fit = async (name, keep = false) => {
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
      const problems = await page.evaluate(() => {
        const elements = [
          document.documentElement,
          ...document.querySelectorAll(
            ".skill-desk,.sk-wrap,.sk-modal[open],.sk-sheet,.sk-line,.sk-identity,.sk-actions,.quick-edit,.map-pane,.draft-editor,.workspace-body,.matched,.matched button,.track",
          ),
        ];
        return elements
          .filter((e) => e.offsetWidth && e.scrollWidth > e.clientWidth + 2)
          .map((e) => [e.className, e.scrollWidth, e.clientWidth]);
      });
      assert.deepEqual(problems, [], name + " width " + width);
      if (keep && [800, 1440].includes(width))
        await shot("work-" + name + "-" + width);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const top = () => id("skill-studio").evaluate((e) => (e.scrollTop = 0));
  await click("nav-skills");
  await expect(id("run-purchase")).toBeEnabled();
  await fit("library", true);
  await click("new-skill");
  await expect(id("capture-dept")).toHaveValue("");
  await expect(id("capture-dialog").getByRole("button",{name:"직접 정할 양식"})).toHaveAttribute("aria-pressed","true");
  await fit("create", true);
  await id("import-work").setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      '{"format":"factor.skill.v1","definition":{"script":"unsafe"}}',
    ),
  });
  await expect(id("capture-dialog").getByRole("alert")).toBeVisible();
  await expect(id("skill-review")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await click("inspect-purchase");
  await fit("map", true);
  await click("skill-export");
  const text = await id("export-content").inputValue();
  await fit("export");
  await page.keyboard.press("Escape");
  await click("new-skill");
  await id("import-work").setInputFiles({
    name: "sample.json",
    mimeType: "application/json",
    buffer: Buffer.from(text),
  });
  await id("review-name").fill("주간 포장재 발주");
  await id("step-reason-1").fill(
    "포장 단위를 넘길 수 없으면 구매 담당자에게 수량 조정을 요청합니다.",
  );
  await id("skill-reviewed").check();
  await id("review-terms").fill("포장재, 구매, 납기");
  await expect(id("skill-reviewed")).not.toBeChecked();
  await click("review-rules");
  await id("rule-pack").fill("50");
  await id("rule-minimum").fill("100");
  await id("rule-review").fill("500000");
  await top();
  await fit("review", true);
  await id("skill-reviewed").check();
  await click("register-skill");
  await expect(id("map-name")).toHaveText("주간 포장재 발주");
  await expect(id("map-related")).toHaveCount(1);
  await expect(id("map-rules")).toContainText("500,000원");
  await fit("rules", true);
  await click("map-launch");
  await field("vendor").fill("한빛정밀");
  await field("item").fill("완충 패드 P-130");
  await field("quantity").fill("0");
  await field("price").fill("1,500");
  await click("save-draft");
  await expect(id("draft-error")).toContainText("1 이상의 정수");
  await field("quantity").fill("71");
  await expect(id("draft-advice")).toContainText("29개 적습니다");
  await expect(id("draft-advice")).toContainText("포장 단위 50개");
  await expect(field("quantity")).toHaveValue("71");
  await field("quantity").fill("350");
  await expect(id("draft-advice")).toContainText("별도 검토");
  await field("place").fill("제1공장 자재 창고");
  await field("memo").fill("납품 전 담당자와 도착 시각 협의");
  await expect(id("draft-total")).toHaveText("525,000원");
  await expect(id("draft-error")).toHaveCount(0);
  await top();
  await fit("order", true);
  await page.emulateMedia({ media: "print" });
  await expect(id("draft-paper")).toBeVisible();
  for (const x of [
    "nav-skills",
    "save-draft",
    "draft-task",
    "draft-item-input",
    "order-change",
  ])
    await expect(id(x)).not.toBeVisible();
  await page.pdf({
    path: join(out, "sample-order.pdf"),
    format: "A4",
    printBackground: true,
    margin: { top: "16mm", right: "17mm", bottom: "16mm", left: "17mm" },
  });
  await page.emulateMedia({ media: "screen" });
  await click("schedule-draft");
  const start = await id("plan-start").inputValue();
  await id("plan-time").fill("08:10");
  await id("plan-repeat").selectOption("daily");
  await fit("schedule", true);
  await click("confirm-plan");
  await expect(id("plan-row")).toContainText("매일");
  await fit("plans", true);
  // Simulate a restart after a missed day without creating a real schedule.
  await page.evaluate((start) => {
    const Original = Date;
    const now = new Original(start + "T09:00:00");
    now.setDate(now.getDate() + 2);
    window.savedDate = Original;
    window.Date = class extends Original {
      constructor(...parts) {
        super(...(parts.length ? parts : [now.getTime()]));
      }
      static now() {
        return now.getTime();
      }
    };
    window.dispatchEvent(new Event("focus"));
  }, start);
  await expect(id("ready-draft")).toContainText("1건");
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("focus"));
  });
  await id("ready-draft").getByRole("button", { name: "초안함 열기" }).click();
  await expect(id("saved-draft")).toHaveCount(1);
  await expect(id("saved-draft")).toContainText("예약 초안");
  await fit("archive", true);
  await page.evaluate(() => {
    window.Date = window.savedDate;
    delete window.savedDate;
    window.dispatchEvent(new Event("focus"));
  });
  await click("skills-library");
  await id("skill-department").selectOption("");
  await click("run-quality");
  await field("arg0").fill("베어링 6302");
  await field("arg1").fill("외관 검사 중 포장 파손 2건 확인");
  await click("save-draft");
  await expect(id("save-draft")).toHaveText("저장됨");
  await fit("quality", true);
  await click("skill-back");
  await click("new-skill");
  await id("capture-dialog")
    .getByRole("button", { name: "직접 정할 양식" })
    .click();
  await click("write-skill");
  await id("review-name").fill("물류 입고 예정 안내");
  await id("review-dept").fill("물류팀");
  await id("review-purpose").fill("창고에서 입고 예정일을 확인합니다.");
  await id("review-field-0").fill("품번");
  await click("review-field-new");
  await id("review-field-1").fill("입고 예정일");
  await id("step-action-0").fill("입고 일정 확인");
  await id("step-reason-0").fill(
    "하역장 예약과 실제 도착 시각을 함께 확인합니다.",
  );
  await id("skill-reviewed").check();
  await click("register-skill");
  await expect(id("map-name")).toHaveText("물류 입고 예정 안내");
  await page.getByTitle("업무 대화", { exact: true }).first().click();
  await send("/스킬 하역장");
  await expect(id("skill-response")).toContainText("물류 입고 예정 안내");
  await send("/발주 한빛정밀에 베어링 200개 단가 1,500원");
  await send("수량만 350개로 바꿔줘");
  await expect(page.locator("[data-turn]").last()).toContainText("525,000원");
  await fit("chat", true);
  await send("지난 발주서 수량만 70개로 바꿔줘");
  await expect(page.locator("[data-turn]").last()).toContainText("105,000원");
  await expect(page.locator("[data-turn]").last()).toContainText("포장 단위");
  await expect(page.locator("[data-turn]").last()).toContainText(
    "주간 포장재 발주",
  );
  await expect(page.locator("[data-turn]").last()).toContainText(
    "완충 패드 P-130",
  );
  await fit("reuse", true);
  await click("nav-skills");
  await click("skills-library");
  await click("new-skill");
  await id("import-work").setInputFiles(
    "skills/purchase-order/references/packaging.factor-skill.json",
  );
  await expect(id("review-name")).toHaveValue("포장재 발주 연습");
  await id("skill-reviewed").check();
  await click("register-skill");
  await expect(id("map-name")).toHaveText("포장재 발주 연습");
  await click("skill-export");
  await click("skill-graph");
  await expect(id("include-department")).not.toBeChecked();
  await id("include-department").check();
  const graph = await id("export-content").inputValue();
  assert.deepEqual(
    JSON.parse(graph)
      .nodes.filter((n) => n.kind === "work")
      .map((n) => n.label)
      .sort(),
    ["주간 포장재 발주", "포장재 발주 연습"].sort(),
  );
  assert.doesNotMatch(graph, /한빛정밀|물류 입고|완충 패드 P-130|alpha/);
  await fit("department", true);
  await page.keyboard.press("Escape");
  // A recording of the whole PC: presses of two programs, without a video.
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const before = ipc.invoke;
    const press = (name, file, program) => ({
      kind: "click",
      ageMs: 0,
      role: "button",
      name,
      hint: "",
      x: 0.5,
      y: 0.5,
      button: "left",
      program: { file, name: program },
    });
    let queue = [];
    window.qaWatch = [];
    ipc.invoke = async (cmd, args, options) => {
      if (cmd !== "skill_watch") return before(cmd, args, options);
      const { kind, source } = args.request;
      window.qaWatch.push(source ? kind + " " + source : kind);
      if (kind === "start")
        queue = [
          press("저장", "EXCEL.EXE", "Microsoft Excel"),
          press("발주 등록", "erp.exe", "사내 ERP"),
        ];
      const events = kind === "drain" ? queue.splice(0) : [];
      return { watching: kind !== "stop", events };
    };
  });
  await click("skills-library");
  await click("new-skill");
  await id("capture-dialog")
    .getByRole("button", { name: "직접 정할 양식" })
    .click();
  await id("capture-dept").fill("구매팀");
  await click("record-scope-desktop");
  await expect(id("capture-scope")).toContainText(
    "모든 프로그램에서 누른 항목",
  );
  await expect(id("capture-desktop-note")).toContainText("저장하지 않습니다");
  await expect(id("record-window")).toHaveText("화면 선택 후 녹화");
  await fit("create-desktop", true);
  await id("record-actions").click();
  await expect(id("capture-bar")).toContainText("PC 전체 클릭 기록 중");
  await expect(id("capture-clicks")).toHaveText("클릭 2건");
  await id("capture-stop").click();
  await expect(id("skill-review")).toBeVisible();
  await expect(id("step-action-0")).toHaveValue(
    "‘Microsoft Excel’에서 ‘저장’ 버튼 클릭",
  );
  await expect(id("step-action-1")).toHaveValue(
    "‘사내 ERP’에서 ‘발주 등록’ 버튼 클릭",
  );
  assert.equal((await page.evaluate(() => window.qaWatch))[0], "start desktop");
  await fit("review-desktop", true);
  // Its automation goes through both programs, so it runs on the PC alone.
  await id("review-name").fill("재고 저장 후 발주 등록");
  await id("review-purpose").fill("재고를 저장한 뒤 ERP에 발주를 등록합니다.");
  await id("review-field-0").fill("품번");
  await id("step-reason-0").fill("재고 수량이 맞는지 먼저 확인합니다.");
  await id("skill-reviewed").check();
  await click("register-skill");
  await expect(id("map-name")).toHaveText("재고 저장 후 발주 등록");
  await click("skill-automate");
  await expect(id("automation-program-name")).toHaveText([
    "Microsoft ExcelEXCEL.EXE",
    "사내 ERPerp.exe",
  ]);
  await expect(id("automation-program")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(id("automation-browser")).toBeDisabled();
  await expect(id("automation-several")).toContainText("여러 프로그램");
  await fit("automation-desktop", true);
  await page.keyboard.press("Escape");
}

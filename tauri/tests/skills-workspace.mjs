// Runs against a fresh identity issuer and a disposable Windows profile.
// Video tests supply only generated pixels. Never open a real window picker.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";

async function videoStream(page, kind = "window") {
  await page.evaluate((kind) => {
    const c = document.createElement("canvas");
    c.width = 560;
    c.height = 315;
    const ctx = c.getContext("2d");
    const paint = (dark) => {
      ctx.fillStyle = dark ? "#21242c" : "#f3f5fa";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = dark ? "#fff" : "#17181c";
      ctx.font = "bold 26px sans-serif";
      ctx.fillText(dark ? "02   견적 검토" : "01   구매 요청 확인", 40, 80);
      ctx.font = "20px sans-serif";
      ctx.fillText("가상 구매 업무  ·  녹화 검증용", 40, 145);
      ctx.fillRect(40, 210, 380, 2);
    };
    paint(false);
    const stream = c.captureStream(8);
    const track = stream.getVideoTracks()[0];
    const get = track.getSettings.bind(track);
    track.getSettings = () => ({ ...get(), displaySurface: kind });
    const media = navigator.mediaDevices;
    window.synthetic = {
      paint,
      track,
      events: [],
      hasPicker: typeof media.getDisplayMedia === "function",
    };
    Object.defineProperty(media, "getDisplayMedia", {
      configurable: true,
      value: async (opts) => {
        window.synthetic.events.push(opts);
        return stream;
      },
    });
    const pump = setInterval(() => {
      if (track.readyState === "ended") clearInterval(pump);
      else track.requestFrame?.();
    }, 180);
  }, kind);
}
async function assertFits(page, name) {
  const errors = await page.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        ".skill-desk,.sk-sheet,.sk-modal[open],.sk-wrap,.workspace-body",
      ),
    ].flatMap((el) =>
      el.offsetWidth && el.scrollWidth > el.clientWidth + 2
        ? [[el.className, el.scrollWidth, el.clientWidth]]
        : [],
    ),
  );
  assert.deepEqual(errors, [], name);
}
export async function runSkills({
  page,
  signIn,
  signOut,
  submit,
  shot,
  id,
  denied,
  dir,
}) {
  const snap = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await assertFits(page, name);
    await shot("skills-" + name);
  };
  const chat = () =>
    page.getByTitle("업무 대화", { exact: true }).first().click();
  const msg = () => page.locator("[data-turn]").last();
  const data = (key) => id("draft-" + key + "-input");
  await signIn("alpha");
  const profile = await page.evaluate(
    async () =>
      (await window.__TAURI_INTERNALS__.invoke("workspace")).identifier,
  );
  const storage = join(dir, profile, "skills-v1");
  assert.match(
    await denied("skill_store", { generation: 999999, update: null }),
    /^TODAY_IDENTITY$/,
  );
  await id("nav-skills").click();
  await expect(id("skill-row-purchase")).toBeVisible();
  await expect(id("skill-studio").getByRole("alert")).toHaveCount(0);
  await snap("01-library");
  await chat();
  await submit("/발주 한빛정밀에 베어링 200개 단가 1,500원");
  await expect(msg().getByTestId("skill-response")).toBeVisible();
  await expect(msg()).toContainText("300,000원");
  await submit("수량만 350개로 바꿔줘");
  await expect(msg()).toContainText("525,000원");
  await snap("02-chat");
  await msg().getByTestId("open-result-purchase").click();
  await expect(id("draft-total")).toHaveText("525,000원");
  await expect(data("vendor")).toHaveValue("한빛정밀");
  await data("place").fill("제1공장 자재 창고");
  await data("memo").fill("납품 전 담당자와 도착 시각 협의");
  await id("save-draft").click();
  await expect(id("save-draft")).toHaveText("저장됨");
  await snap("03-order");
  await id("order-change").fill("업체명 동광산업, 수량 500개");
  await id("apply-change").click();
  await expect(data("price")).toHaveValue("");
  await expect(id("draft-vendor")).toContainText("동광산업");
  await expect(id("draft-total")).toContainText("확인 필요");
  await expect(id("order-hint")).toContainText("단가");
  await data("price").fill("1200");
  await expect(id("draft-total")).toHaveText("600,000원");
  await id("save-draft").click();
  await expect(id("save-draft")).toHaveText("저장됨");
  await id("schedule-draft").click();
  await id("plan-repeat").selectOption("weekly");
  await expect(id("plan-delivery-note")).toBeVisible();
  await snap("04-plan");
  await id("confirm-plan").click();
  await expect(id("plan-row")).toContainText("동광산업");
  await id("plan-toggle").click();
  await expect(id("plan-toggle")).toHaveText("재개");
  await id("plan-toggle").click();
  await expect(id("plan-toggle")).toHaveText("중지");
  await id("skills-drafts").click();
  await expect(id("saved-draft")).toHaveCount(2);
  await expect(id("saved-draft").nth(1)).toContainText("한빛정밀");
  await snap("05-drafts");
  await id("reuse-draft").first().click();
  await id("previous-order").click();
  await page.getByRole("radio").last().check();
  await id("restore-order").click();
  await expect(data("vendor")).toHaveValue("한빛정밀");
  await id("draft-task").click();
  await expect(
    id("todo-row").filter({ hasText: "발주서 초안 검토" }),
  ).toHaveCount(1);
  await expect(id("todo-row").first()).not.toContainText("한빛정밀");
  await id("toggle-right").click();
  await id("skill-back").click();
  await id("discard-yes").click();
  console.log(
    "PASS local skill intent, two price calculations, supplier change, immutable drafts, plan controls and neutral review task",
  );

  await id("skills-library").click();
  await id("new-skill").click();
  await expect(id("capture-dialog").getByRole("button",{name:"직접 정할 양식"})).toHaveAttribute("aria-pressed","true");
  await id("capture-dept").fill("구매팀");
  await id("capture-dialog").getByRole("button",{name:"발주서 양식"}).click();
  await id("capture-name").fill("월간 포장재 발주");
  await snap("06-capture");
  await id("record-actions").click();
  await id("capture-mark").click();
  await id("capture-pause").click();
  await expect(id("capture-bar")).toContainText("일시 정지");
  await id("capture-pause").click();
  await id("run-purchase").click();
  await data("vendor").fill("비공개업체A");
  await data("item").fill("자재비공개B");
  await data("quantity").fill("17");
  await id("capture-stop").click();
  await expect(id("skill-review")).toBeVisible();
  await expect(id("review-step")).not.toHaveCount(0);
  await id("step-action-0").fill("최소 발주량 확인");
  await id("step-reason-0").fill(
    "소량 주문은 포장 배수를 먼저 맞추고 구매 담당자와 협의합니다.",
  );
  await id("review-purpose").fill(
    "포장재 추가 구매 시 기존 견적의 단가와 포장 배수를 확인합니다.",
  );
  await id("review-terms").fill("납기, 포장재, 최소 주문량");
  await id("review-tools").fill("ERP, 견적서");
  await id("review-rules").click();
  await id("rule-pack").fill("50");
  await id("rule-minimum").fill("100");
  await id("rule-review").fill("500000");
  await expect(id("skill-review")).not.toContainText("비공개업체A");
  await id("register-skill").click();
  await expect(id("skill-review").getByRole("alert")).toBeVisible();
  await id("skill-reviewed").check();
  await expect(id("skill-review").getByRole("alert")).toHaveCount(0);
  await id("skill-studio").evaluate((e) => (e.scrollTop = 0));
  await snap("07-review");
  await id("register-skill").click();
  await expect(id("map-name")).toHaveText("월간 포장재 발주");
  await expect(id("map-related").first()).toContainText("자재 발주서");
  await expect(id("map-rules")).toContainText("500,000원");
  await snap("08-map");
  await id("skill-export").click();
  const exported = await id("export-content").inputValue();
  assert.doesNotMatch(
    exported,
    /비공개업체|자재비공개|한빛정밀|\.webm|blob:|동광산업|@example\.invalid/,
  );
  assert.equal(JSON.parse(exported).definition.dept, "구매팀");
  await id("skill-md").click();
  await expect(id("export-content")).toHaveValue(/description: .*구매팀/);
  await id("skill-graph").click();
  await expect(id("export-content")).toHaveValue(/factor\.ontology\.v1/);
  await page.keyboard.press("Escape");
  await id("resume-draft").click();
  await expect(data("vendor")).toHaveValue("비공개업체A");
  await id("skill-back").click();
  await id("discard-yes").click();
  await id("skills-library").click();
  await id("skill-search").fill("포장 배수");
  await expect(page.locator("[data-testid^=skill-row-]")).toHaveCount(1);
  await id("skill-search").fill("");
  const files = readdirSync(storage).filter((x) => x.endsWith(".dat"));
  assert.equal(files.length, 1);
  const bytes = readFileSync(join(storage, files[0]));
  for (const text of [
    "월간 포장재 발주",
    "한빛정밀",
    "동광산업",
    "alpha@example.invalid",
    "포장 배수",
    "비공개업체A",
  ])
    assert.ok(!bytes.includes(text));
  assert.equal(
    await page.evaluate(() =>
      /한빛정밀|동광산업|비공개업체A|월간 포장재 발주/.test(
        JSON.stringify([sessionStorage, localStorage]),
      ),
    ),
    false,
  );
  console.log(
    "PASS action recording with no raw field values, explicit review, knowledge edges, export, retained unsaved form, DPAPI file",
  );

  await videoStream(page, "monitor");
  await id("new-skill").click();
  await id("capture-dept").fill("운영팀");
  await id("record-window").click();
  await expect(id("capture-dialog")).toContainText("창 하나만");
  assert.equal(
    await page.evaluate(() => window.synthetic.track.readyState),
    "ended",
  );
  await page.keyboard.press("Escape");
  await videoStream(page);
  await id("new-skill").click();
  await id("capture-dept").fill("운영팀");
  await id("record-window").click();
  await expect(id("capture-bar")).toContainText("창 녹화 중");
  const options = await page.evaluate(() => window.synthetic.events[0]);
  assert.equal(options.audio, false);
  await id("capture-pause").click();
  assert.equal(
    await page.evaluate(() => window.synthetic.track.enabled),
    false,
  );
  await id("capture-pause").click();
  assert.equal(await page.evaluate(() => window.synthetic.track.enabled), true);
  await expect(id("capture-bar")).toContainText(/00:0[4-9]/, { timeout: 9500 });
  await page.evaluate(() => window.synthetic.paint(true));
  await expect(id("capture-bar")).toContainText(/1단계/);
  await expect(id("capture-bar")).toContainText(/00:0[6-9]/, { timeout: 4300 });
  await id("capture-stop").click();
  await expect(id("review-video")).toBeVisible();
  await expect
    .poll(() => id("review-video").evaluate((v) => v.readyState))
    .toBeGreaterThanOrEqual(1);
  assert.equal(
    await page.evaluate(() => window.synthetic.track.readyState),
    "ended",
  );
  await expect(id("step-action-0")).toHaveValue("");
  await page
    .getByRole("button", { name: /00:0\d 장면 보기/ })
    .first()
    .click();
  await expect
    .poll(() => id("review-video").evaluate((v) => v.currentTime))
    .toBeGreaterThan(1);
  await expect
    .poll(() => id("review-video").evaluate((v) => v.readyState))
    .toBeGreaterThanOrEqual(2);
  await expect
    .poll(() =>
      id("review-video").evaluate((v) => {
        if (v.seeking || v.readyState < 2) return false;
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.drawImage(v, 0, 0);
        return ctx.getImageData(4, 4, 1, 1).data[0] < 80;
      }),
    )
    .toBe(true);
  await id("step-action-0").fill("두 번째 견적 확인");
  await id("step-reason-0").fill("단가가 다르면 전체 금액을 다시 확인합니다.");
  await snap("09-video");
  await id("review-add-scene").click();
  await expect(id("review-step")).toHaveCount(2);
  const url = await id("review-video").getAttribute("src");
  await id("skill-back").click();
  await id("discard-yes").click();
  await expect(id("review-video")).toHaveCount(0);
  assert.equal(
    await page.evaluate(async (url) => {
      const v = document.createElement("video");
      return await new Promise((r) => {
        v.onloadedmetadata = () => r(true);
        v.onerror = () => r(false);
        v.src = url;
      });
    }, url),
    false,
  );
  console.log(
    "PASS generated video in WebView2, monitor rejection, local scene markers, scrubber, cleanup. Runtime reports picker API:",
    await page.evaluate(() => window.synthetic.hasPicker),
  );
  await signOut();
  await signIn("beta");
  await id("nav-skills").click();
  await expect(id("skills-drafts")).toBeVisible();
  await expect(page.locator("[data-testid^=skill-row-]")).toHaveCount(3);
  await id("skills-drafts").click();
  await expect(id("saved-draft")).toHaveCount(0);
  await signOut();
  await signIn("alpha");
  await id("nav-skills").click();
  await expect(page.locator("[data-testid^=skill-row-]")).toHaveCount(4);
  await chat();
  await submit("지난 발주서 수량만 350개로 바꿔줘");
  await expect(msg()).toContainText("420,000원");
  await expect(msg()).toContainText("동광산업");
  await submit("업체명만 이음정공으로 바꿔줘");
  await expect(msg()).toContainText("단가를 비웠습니다");
  await submit(
    "/발주 월간 포장재 발주 업체명 한빛정밀 품목 포장지 수량 73개 단가 1000원",
  );
  await expect(msg()).toContainText("최소 주문량");
  await expect(msg()).toContainText("73,000원");
  await msg().getByTestId("skill-response").getByRole("button").click();
  await expect(id("draft-advice")).toContainText("27개 적습니다");
  await expect(data("quantity")).toHaveValue("73");
  await snap("10-conditions");
  await id("skill-back").click();
  await id("skills-drafts").click();
  await expect(id("saved-draft")).toHaveCount(2);
  await id("skills-plans").click();
  await expect(id("plan-row")).toHaveCount(1);
  await signOut();
  console.log(
    "PASS different signed-in users isolated, reload restored first account only.",
  );
}

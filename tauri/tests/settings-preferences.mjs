// Both callers use an isolated, unsigned-in test workspace. Use the plugin
// shortcut to keep the native fixed-site diagnosis offline.
import assert from "node:assert/strict";
import { expect } from "@playwright/test";

export async function checkPreferences(page, shot, identifier) {
  const id = (name) => page.getByTestId(name);
  const key = identifier + ".display.v1";
  const stored = () =>
    page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);
  const clock = (hour) =>
    page.evaluate((h) => {
      const original = (window.initialDateClass ??= Date);
      const when = new original().setHours(h, 0, 0, 0);
      window.Date = class extends original {
        constructor(...args) {
          super(...(args.length ? args : [when]));
        }
        static now() {
          return when;
        }
      };
      window.dispatchEvent(new Event("focus"));
    }, hour);
  const title = "비공개 교대 일정";
  await expect(id("composer")).toBeVisible();
  if (!(await id("today-tasks").count())) await id("toggle-right").click();
  await expect(id("today-tasks")).toHaveAttribute("aria-busy", "false");
  await clock(7);
  await id("new-todo").fill(title);
  await id("todo-time").fill("08:00");
  await id("new-todo").press("Enter");
  await expect(id("todo-row").filter({ hasText: title })).toHaveCount(1);
  await id("composer").fill("지우지 않을 초안");
  await id("chat-source").click();
  await id("chat-source-manage").click();
  await id("settings-search").fill("글자크기");
  await id("settings-search").press("Enter");
  await expect(id("settings-appearance")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(id("reset-preferences")).toBeDisabled();
  await id("chat-size-normal").press("End");
  await expect(id("chat-size-larger")).toBeFocused();
  await expect(id("chat-size-larger")).toHaveAttribute("aria-checked", "true");
  await id("chat-accent-ink").press("ArrowRight");
  await expect(id("chat-accent-blue")).toHaveAttribute("aria-checked", "true");
  await id("chat-typing").press("Space");
  await id("reminder-title").click();
  await expect(id("appearance-preview").locator(".reply")).toHaveCSS(
    "font-size",
    "19px",
  );
  await expect(id("appearance-preview").locator(".ask span")).toHaveCSS(
    "background-color",
    "rgb(33, 86, 189)",
  );
  await expect(id("chat-typing")).toHaveAttribute("aria-checked", "false");
  assert.deepEqual(await stored(), {
    size: "larger",
    accent: "blue",
    typing: false,
    showTitle: false,
  });
  await shot("display-preferences");
  await clock(8);
  const alert = id("todo-reminder");
  await expect(alert).toContainText("08:00");
  await expect(alert).toContainText("예정된 할 일");
  assert.ok(
    !(await alert.evaluate((el) => el.outerHTML)).includes(title),
    "Hidden reminder must also be absent from accessible names",
  );
  await shot("private-reminder");
  await id("reminder-open").click();
  await expect(id("settings-rail")).toHaveCount(0);
  await expect(
    id("today-tasks").getByRole("checkbox", { name: title, exact: true }),
  ).toBeFocused();
  await expect(alert).toHaveCount(0);
  await expect(id("composer")).toHaveValue("지우지 않을 초안");
  await expect(id("composer")).toHaveCSS("font-size", "19px");
  await page.reload();
  await expect(id("composer")).toHaveCSS("font-size", "19px");
  await expect(id("composer")).toHaveValue("");
  await id("chat-source").click();
  await id("chat-source-manage").click();
  await id("settings-appearance").click();
  await expect(id("reminder-title")).toHaveAttribute("aria-checked", "false");
  await expect(id("chat-accent-blue")).toHaveAttribute("aria-checked", "true");
  await id("reset-preferences").click();
  await expect(id("reset-preferences")).toBeDisabled();
  await expect(id("chat-size-normal")).toHaveAttribute("aria-checked", "true");
  await expect(id("chat-typing")).toHaveAttribute("aria-checked", "true");
  await expect(id("reminder-title")).toHaveAttribute("aria-checked", "true");
  assert.equal(await stored(), null);
  await id("settings-close").click();
  await expect(id("composer")).toHaveCSS("font-size", "15.5px");
  console.log(
    "PASS settings appearance, preferences restored after reload, reset, private reminder and return focus",
  );
}

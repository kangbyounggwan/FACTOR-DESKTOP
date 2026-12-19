import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { tracePacket } from "../src/tool-activity.mjs";

// Artificial activity only. No files, commands, extensions or MCP sessions are opened.
export async function runActivityPreview(shell, shot) {
  const id = (name) => shell.getByTestId(name);
  const panel = id("tool-activity");
  await shell.evaluate(() => {
    window.q.preview = true;
  });
  await id("composer").fill("도구 호출 표시 예시 · 모의 이벤트");
  await id("composer").press("Enter");
  await shell.waitForFunction(() => typeof window.q.preview === "string");
  const ids = new Map();
  let seq = 0;
  const signal = (type, text, extra = {}) => ({
    type,
    text,
    generation: 1,
    from: ++seq,
    through: seq,
    ...extra,
  });
  const push = (events) =>
    shell.evaluate((events) => {
      for (const e of events)
        window.q.sink.onmessage({ ...e, id: window.q.preview });
    }, events);
  const activity = (i, kind, name, status = "running") =>
    signal(
      "activity",
      tracePacket(
        {
          stage: "tool_activity",
          kind,
          call_id: "demo-" + i,
          status,
          name,
          arguments: {
            skill: "claw-hwp:hwp",
            token: "private-token",
            path: "private-file",
            command: "private-command",
          },
        },
        ids,
      ),
    );
  const plan = [
    ...["drive", "calendar", "sheets", "docs", "gmail", "figma", "github"].map(
      (name) => ["integration", name],
    ),
    ["command", "Command"],
    ...Array.from({ length: 6 }, () => ["read", "Read"]),
    ["write", "Edit"],
    ["tool", "Skill"],
  ];
  await push([
    signal("progress", "lookup"),
    ...plan.map(([kind, name], i) => activity(i, kind, name)),
  ]);
  const progress = id("progress-toggle");
  await expect(progress).toHaveAttribute("aria-expanded", "false");
  await expect(id("live-summary")).toHaveText("도구 16건");
  const metrics = /응답 시간|경과 시간|소요 시간|[0-9]\s*(?:초|ms)/u;
  await expect(progress).not.toContainText(metrics);
  await expect(panel).toHaveCount(0);
  await shell.setViewportSize({ width: 1440, height: 900 });
  await shot("activity-running");
  await progress.press("Enter");
  await expect(id("tool-summary")).toHaveText(
    "연동 7개 사용 중, 명령 1개 실행 중, 파일 6개 읽는 중, 파일 1개 수정 중 및 도구 1개 사용 중",
  );
  await expect(panel).not.toContainText("private-");
  await expect(progress).toHaveAttribute("aria-expanded", "true");
  await expect(id("tool-call")).toHaveCount(16);
  await expect(id("tool-call").first().locator("strong")).toHaveText("도구");
  await expect(panel.locator(".ordinal").first()).toContainText("#16");
  await expect(panel.locator('[data-kind="read"]').first()).toContainText(
    "파일 읽기",
  );
  await expect(panel.locator('[data-kind="read"]').last()).toContainText("#9");
  await expect(panel).not.toContainText(/Skill|claw-hwp|private-/u);
  await expect(panel).not.toContainText(metrics);
  await expect(panel.locator(".call-list")).toBeVisible();
  for (const width of [1440, 1024, 800, 640]) {
    await shell.setViewportSize({ width, height: width === 1440 ? 900 : 600 });
    await expect(panel).toBeVisible();
    await panel.scrollIntoViewIfNeeded();
    assert.equal(
      await shell.evaluate(() => {
        const button = document.querySelector(".jump-latest");
        const scroll = document.querySelector(".transcript");
        return (
          !button ||
          button.getBoundingClientRect().top >=
            scroll.getBoundingClientRect().bottom - 1
        );
      }),
      true,
      "Jump to latest cannot cover activity details",
    );
    await shot("activity-open-" + width);
  }
  await shell.setViewportSize({ width: 1280, height: 820 });
  await progress.focus();
  await shell.keyboard.press("Space");
  await expect(panel.locator(".call-list")).toBeHidden();
  await push(
    plan
      .slice(0, -1)
      .map(([k, n], i) => activity(i, k, n, i === 7 ? "failed" : "completed")),
  );
  // The compact row counts all calls. Only expanded details list running ones.
  await expect(id("live-summary")).toHaveText("도구 16건");
  await progress.press("Enter");
  await expect(id("tool-summary")).toHaveText("도구 1개 사용 중");
  await expect(panel.locator('[data-state="running"]')).toHaveCount(1);
  await progress.press("Enter");
  const text = "표시 예시입니다. 실제 파일 접근과 명령 실행은 없었습니다.";
  await push([
    activity(15, "tool", "Skill", "completed"),
    signal("delta", text),
    signal("done", text, {
      verified: true,
      conversation: "local-fixture",
      proposal: "",
    }),
  ]);
  await expect(id("tool-summary")).toHaveText(
    "처리 과정 · 도구 16건 · 확인 필요",
  );
  await expect(id("tool-current")).toHaveCount(0);
  await expect(progress).toHaveCount(0);
  await panel.locator("summary").click();
  await expect(panel.locator('[data-state="completed"]')).toHaveCount(15);
  await expect(panel).not.toContainText(/Skill|claw-hwp|private-/u);
  await expect(panel).not.toContainText(metrics);
  await expect(panel.locator('[data-state="failed"]')).toHaveCount(1);
  await expect(id("tool-call").first()).toHaveAttribute("data-state", "failed");
  await expect(id("tool-call").first()).toContainText("#8");
  await expect(panel).not.toContainText("실행 중");
  await expect(shell.locator(".turn").last()).toContainText(text);
  await expect(id("approval")).toHaveCount(0);
  assert.deepEqual(
    await shell.evaluate(() =>
      window.q.calls.filter((c) => c === "mcp_request"),
    ),
    [],
  );
  await shot("activity-finished");
  console.log(
    "PASS display-only activity, 16 overlapping calls, detail, keyboard, 4 window sizes, no tool invocation",
  );
}

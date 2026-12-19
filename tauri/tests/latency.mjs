import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// Only mock the last hop in the already isolated WebView. Authentication,
// SSE decoding, Tauri IPC, Vue rendering and the user's cancel action are real.
export async function exerciseLatency({
  page,
  report,
  ask,
  phase,
  answer,
  snapshot,
  newChat,
}) {
  const longWait = process.env.FACTOR_TEST_WAIT_FOR_SLOW_CHAT === "1";
  const test = (id) => page.getByTestId(id);
  const frame = (e) => "data: " + JSON.stringify(e) + "\n\n";
  const trace = (stage) => frame({ type: "trace", payload: { stage } });
  const delta = (text) => frame({ type: "text", payload: { text } });
  const done =
    frame({ type: "done", payload: { status: "ok" } }) + "data: [DONE]\n\n";
  const send = (chunk, finish = false) =>
    report.evaluate(
      ([chunk, finish]) => window.__latencyTest.push(chunk, finish),
      [chunk, finish],
    );
  await newChat();
  await report.evaluate(() => {
    const original = window.fetch;
    const encoder = new TextEncoder();
    let controller,
      beat,
      current = 0,
      aborted = 0;
    window.fetch = async function (input, init) {
      const url =
        typeof input === "string" ? input : input.url || String(input);
      if (url !== "https://chat.invalid/chat-api/api/chat/v2/stream")
        return original.call(this, input, init);
      if (
        !new Headers(init?.headers).has("authorization") ||
        init.method !== "POST" ||
        !JSON.parse(init.body).message.includes("테스트")
      )
        throw new Error("Unexpected chat request");
      const id = ++current;
      const stream = new ReadableStream({
        start(c) {
          controller = c;
          c.enqueue(encoder.encode(": connected\n\n"));
          beat = setInterval(
            () => c.enqueue(encoder.encode(": keep-alive\n\n")),
            3000,
          );
          init.signal.addEventListener(
            "abort",
            () => {
              if (current !== id || controller !== c) return;
              aborted = id;
              clearInterval(beat);
              controller = null;
              c.error(new DOMException("Cancelled", "AbortError"));
            },
            { once: true },
          );
        },
        cancel() {
          if (id === current) {
            clearInterval(beat);
            aborted = id;
            controller = null;
          }
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    };
    window.__latencyTest = {
      push(chunk, finish) {
        if (!controller) throw new Error("No open synthetic stream");
        const at = performance.timeOrigin + performance.now();
        controller.enqueue(encoder.encode(chunk));
        if (finish) {
          clearInterval(beat);
          controller.close();
          controller = null;
        }
        return at;
      },
      wasAborted: () => aborted === current && current > 0,
      restore() {
        window.fetch = original;
        clearInterval(beat);
        if (controller) controller.close();
        delete window.__latencyTest;
      },
    };
  });
  try {
    await page.evaluate(() => {
      const observed = {};
      const clock = () => performance.timeOrigin + performance.now();
      const onEnter = (e) => {
        if (e.target.id === "question" && e.key === "Enter")
          observed.sent ??= clock();
      };
      document.addEventListener("keydown", onEnter, true);
      const observer = new MutationObserver(() => {
        if (!observed.sent) return;
        if (document.querySelector('[data-testid="waiting-for-answer"]'))
          observed.feedback ??= clock();
        const scope = document.querySelector('[data-testid="reply-opening"]');
        if (scope?.querySelector("[aria-hidden]")?.textContent?.trim()) {
          observed.opening ??= clock();
          observed.animating ||= scope.dataset.typing === "true";
        }
        const body = document.querySelector(".live-body");
        if (body?.querySelector(".answer-text")?.textContent?.trim()) {
          observed.first ??= clock();
          if (body.dataset.typing === "true") observed.partial = true;
        }
        if (document.querySelector('.turn [data-phase="done"]'))
          observed.done ??= clock();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["data-phase", "data-typing"],
      });
      window.__feedback = () => {
        observer.disconnect();
        document.removeEventListener("keydown", onEnter, true);
        delete window.__feedback;
        return observed;
      };
    });
    await ask("테스트 1라인 생산 실적과 목표 달성률을 알려줘");
    await phase("streaming");
    await expect(test("live-stage")).toContainText("서버에 연결");
    await send(trace("nlu"));
    await expect(test("live-stage")).toContainText("범위");
    await send(
      trace("metric_route") + trace("metric_route") + trace("heartbeat"),
    );
    await expect(test("live-stage")).toContainText("조회");
    await delay(longWait ? 30200 : 1100);
    await expect(test("slow-hint")).toHaveCount(0);
    await expect(test("live-elapsed")).toHaveCount(0);
    await expect(test("live-stage")).toContainText("조회");
    await expect(test("first-text")).toHaveCount(0);
    await expect(test("reply-opening").locator("[aria-hidden]")).toHaveText(
      "생산 실적과 집계 기준을 확인하겠습니다.",
    );
    await expect(page.locator(".answer-text")).toHaveCount(0);
    await expect(page.locator(".composer .stop-button")).toBeVisible();
    await snapshot(page, "chat-wait");
    const block =
      "1라인은 목표 1,000개 중 783개를 생산해 달성률은 78.3%입니다. 목표까지 217개가 남았습니다.";
    const last = "\n\n이 수치는 검증용 예시입니다.";
    const wire = await send(trace("resolvers") + delta(block));
    await expect(test("receiving-answer")).toBeVisible();
    await expect(test("reply-opening")).toHaveCount(0);
    await expect(test("live-stage")).toHaveText("답변 수신 중");
    await expect(test("turn-details")).toHaveCount(0);
    await expect(test("timing")).toHaveCount(0);
    await expect(test("progress-toggle")).toHaveCount(1);
    await expect(answer()).toHaveText(block);
    await phase("streaming");
    await expect(test("waiting-for-answer")).toHaveCount(0);
    await snapshot(page, "chat-live");
    await send(Array.from(last).map(delta).join("") + done, true);
    await phase("done");
    await expect(answer()).toHaveText(block + last);
    await expect(test("timing")).toHaveCount(0);
    await expect(test("turn-details")).not.toContainText("응답 시간");
    await snapshot(page, "chat-complete");
    const t = await page.evaluate(() => window.__feedback());
    const stats = {
      wait: longWait ? 30200 : 1100,
      feedback: Math.round(t.feedback - t.sent),
      opening: Math.round(t.opening - t.sent),
      first: Math.round(t.first - t.sent),
      delivery: Math.round(t.first - wire),
      done: Math.round(t.done - t.sent),
      partial: !!t.partial,
    };
    console.log("PASS latency WebView2 DOM ms " + JSON.stringify(stats));
    assert(stats.feedback >= 0 && stats.feedback < 1500);
    assert(
      stats.opening >= 0 && stats.opening < 1500 && stats.opening < stats.first,
    );
    assert.ok(t.animating);
    assert(stats.delivery >= -3 && stats.delivery < 1500);
    assert(stats.first >= stats.wait && stats.done >= stats.first);
    if (
      await page.evaluate(
        () =>
          !document.hidden &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches,
      )
    )
      assert(stats.partial);
    await expect(page.getByText("응답 시간만 복사")).toHaveCount(0);
    await newChat();
    await ask("테스트 답변을 받는 도중에 중단");
    await expect(test("live-stage")).toContainText("서버에 연결");
    await send(delta("중단할 응답입니다. ".repeat(44)));
    await expect(answer()).toContainText("중단할");
    await page.locator(".composer .stop-button").click();
    await phase("cancelled");
    await expect
      .poll(() => report.evaluate(() => window.__latencyTest.wasAborted()))
      .toBe(true);
    await expect(answer()).not.toContainText("중단할");
    await expect(page.locator(".live-body")).toHaveCount(0);
    await newChat();
    console.log(
      "PASS real time progress, heartbeat exclusion, first visible text before completion and interrupted partial stream",
    );
  } finally {
    await report.evaluate(() => window.__latencyTest?.restore());
    await page.evaluate(() => window.__feedback?.());
  }
}

// Only runs in the isolated Tauri test build. The native socket is loopback,
// and the capture sources below are a moving canvas and synthetic silence.
import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";
export async function checkLive({
  page,
  ctx,
  wait,
  problems,
  shot,
  id,
  out,
  openAdvice,
  leaveAdvice,
  long,
}) {
  const waitID = async (name, selector) => {
    await expect(id(name)).toBeVisible();
    await id(name).click();
    if (selector) await expect(id(selector)).toBeVisible();
  };
  await openAdvice("alpha");
  const capable = await page.evaluate(() => ({
    display: typeof navigator.mediaDevices?.getDisplayMedia,
    mic: typeof navigator.mediaDevices?.getUserMedia,
    worklet: typeof AudioWorkletNode,
  }));
  console.log("WebView capabilities", JSON.stringify(capable));
  assert.equal(capable.display, "function");
  await expect(id("gemini-key")).toBeVisible();
  await shot("live-01-connect");
  await page.evaluate(() => {
    const lab = (window.synth = {
      videos: [],
      audio: [],
      soundCount: 0,
      source: "window",
      pics: 0,
    });
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: async (opts) => {
        if (
          opts.audio ||
          opts.monitorTypeSurfaces !== "exclude" ||
          opts.video.displaySurface !== "window"
        )
          throw Error("Unexpected request");
        const canvas = document.createElement("canvas");
        canvas.width = 720;
        canvas.height = 420;
        const context = canvas.getContext("2d");
        const stream = canvas.captureStream(2);
        const track = stream.getVideoTracks()[0];
        const settings = track.getSettings.bind(track);
        const surface = lab.source;
        track.getSettings = () => ({ ...settings(), displaySurface: surface });
        lab.videos.push(track);
        const paint = () => {
          context.fillStyle = "#fafafa";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.fillStyle = "#313841";
          context.font = "40px sans-serif";
          context.fillText("합성 화면 테스트 " + ++lab.pics, 48, 75);
        };
        paint();
        const t = setInterval(() => {
          if (track.readyState === "ended") clearInterval(t);
          else paint();
        }, 450);
        return stream;
      },
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async (opts) => {
        if (opts.video || !opts.audio) throw Error("Unexpected mic");
        const ctx = new AudioContext({ sampleRate: 16000 });
        const audio = ctx.createMediaStreamDestination();
        const silence = ctx.createConstantSource();
        silence.offset.value = 0;
        silence.connect(audio);
        silence.start();
        await ctx.resume();
        lab.audio.push(audio.stream.getAudioTracks()[0]);
        lab.sourceContext = ctx;
        return audio.stream;
      },
    });
    const orig = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      lab.soundCount++;
      return orig.apply(this, args);
    };
  });
  const counts = () =>
    page.evaluate(() => ({
      videos: window.synth.videos.filter((t) => t.readyState === "live").length,
      audio: window.synth.audio.filter((t) => t.readyState === "live").length,
    }));
  await id("gemini-key").fill("gemini-fixture-invalid-local");
  await waitID("gemini-connect", "gemini-error");
  await expect(id("gemini-error")).toContainText("키를 확인");
  await expect(id("gemini-key")).toHaveValue("");
  await expect(id("gemini-error")).not.toContainText("gemini-fixture");
  await id("gemini-key").fill("gemini-fixture-accepted-local");
  await waitID("gemini-connect", "gemini-start");
  await expect(id("gemini-state")).toHaveText("연결 확인됨");
  await waitID("gemini-sample", "gemini-message");
  await expect(id("gemini-message")).toContainText(
    "모의 응답 · 화면 0 · 음성 0",
  );
  await waitID("gemini-verify", "gemini-message");
  await expect(id("gemini-state")).toHaveText("연결 확인됨");
  assert.deepEqual(await counts(), { videos: 0, audio: 0 });
  await expect(id("gemini-mic")).not.toBeChecked();
  await expect(id("gemini-sound")).not.toBeChecked();
  assert(
    !(await page.evaluate(() =>
      JSON.stringify([
        localStorage,
        sessionStorage,
        document.body.innerText,
      ]).includes("gemini-fixture"),
    )),
  );
  await shot("live-02-ready");
  console.log("PASS native key setup, bad key, no echo and no media");
  const start = async () => {
    await id("gemini-start").click();
    await expect(id("gemini-caption")).toContainText(/테스트 화면|영상 세 장/, {
      timeout: 13000,
    });
    await expect
      .poll(() => ctx.pages().some((p) => p.url().includes("live-ticket.html")))
      .toBe(true);
    const pop = ctx.pages().find((p) => p.url().includes("live-ticket.html"));
    pop.on("pageerror", (e) => problems.push(e.name));
    await pop.screenshot({ path: join(out, "live-03-initial.png") });
    await expect(pop.getByTestId("ticket-caption")).toContainText(
      /테스트 화면|영상 세 장/,
      { timeout: 5000 },
    );
    return pop;
  };
  await page.evaluate(() => (window.synth.source = "monitor"));
  await waitID("gemini-start", "gemini-error");
  await expect(id("gemini-error")).toContainText("전체 화면");
  assert.deepEqual(await counts(), { videos: 0, audio: 0 });
  await page.evaluate(() => (window.synth.source = "window"));
  const sessionStart = Date.now();
  const ticket = await start();
  const k = (name) => ticket.getByTestId(name);
  assert.deepEqual(await counts(), { videos: 1, audio: 0 });
  assert.notEqual(
    await ticket.evaluate(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke("gemini_account", {
          generation: 1,
          request: { kind: "status" },
        });
        return "allowed";
      } catch {
        return "denied";
      }
    }),
    "allowed",
  );
  await ticket.screenshot({ path: join(out, "live-03-ticket.png") });
  await shot("live-03-active");
  await expect(id("gemini-caption")).toContainText("영상 세 장", {
    timeout: 8000,
  });
  await id("gemini-question").fill("확인해 줘");
  await id("gemini-send").click();
  await expect(id("gemini-caption")).toContainText("모의 응답");
  await expect(id("gemini-caption")).toContainText("음성 0");
  assert.equal(await page.evaluate(() => window.synth.soundCount), 0);
  await id("settings-close").click();
  await expect(id("live-review-bar")).toBeVisible();
  console.log(
    "PASS native monitor refusal, streaming, active card, webview privilege separation, captions and question. Long =",
    long,
  );
  if (long) {
    await ticket.evaluate(() => {
      document.querySelector("header b").textContent = "검증용 가상 창";
    });
    await expect(k("ticket-renewal")).toBeVisible({ timeout: 855000 });
    const shown = Math.round((Date.now() - sessionStart) / 1000);
    console.log("Ticket visible at", shown, "seconds");
    assert(shown >= 839 && shown < 850);
  } else await expect(k("ticket-renewal")).toBeVisible({ timeout: 10000 });
  await ticket.screenshot({ path: join(out, "live-04-renew.png") });
  const layout = await k("ticket-renewal").evaluate((e) => [
    e.scrollHeight,
    e.clientHeight,
    e.scrollWidth,
    e.clientWidth,
  ]);
  assert(
    layout[0] <= layout[1] + 1 && layout[2] <= layout[3] + 1,
    JSON.stringify(layout),
  );
  await k("ticket-extend").press("Enter");
  await expect(k("ticket-extend")).toHaveText("연장 취소");
  await k("ticket-extend").press("Enter");
  await expect(k("ticket-extend")).toHaveText("15분 연장");
  await k("ticket-extend").press("Enter");
  await expect(k("ticket-extend")).toHaveText("연장 취소");
  await expect(k("ticket-renewal")).toHaveCount(0, {
    timeout: long ? 68000 : 9500,
  });
  await expect(k("ticket-caption")).toContainText(/테스트 화면|영상 세 장/, {
    timeout: 9000,
  });
  assert.equal(await page.evaluate(() => window.synth.videos.length), 2);
  if (long) {
    const renewed = Math.round((Date.now() - sessionStart) / 1000);
    console.log("New session at", renewed, "seconds");
    assert(renewed >= 899 && renewed < 911);
  }
  console.log(
    "PASS explicit 15-minute authorization rollover uses new transcript and same track, no replay.",
  );
  await k("ticket-stop").press("Enter");
  await expect(id("live-review-bar")).toHaveCount(0);
  await expect.poll(counts).toEqual({ videos: 0, audio: 0 });
  await expect.poll(() => ctx.pages().length).toBe(1);
  if (!long) {
    await id("open-factor-account").click();
    await id("settings-advice").click();
    await id("gemini-mic").check();
    await id("gemini-sound").check();
    const ticket2 = await start();
    await expect.poll(counts).toEqual({ videos: 1, audio: 1 });
    await expect
      .poll(() => page.evaluate(() => window.synth.soundCount))
      .toBeGreaterThan(0);
    await wait(1300);
    await id("gemini-question").fill("다시 확인");
    await id("gemini-send").click();
    await expect(id("gemini-caption")).toContainText(/음성 [1-9]/);
    await expect(ticket2.getByTestId("ticket-renewal")).toBeVisible({
      timeout: 13000,
    });
    await expect(id("gemini-start")).toBeVisible({ timeout: 14500 });
    await expect.poll(counts).toEqual({ videos: 0, audio: 0 });
    console.log(
      "PASS synthetic 16kHz microphone, 24kHz output playback, no automatic renewal, closing tracks",
    );
    await expect(id("gemini-mic")).not.toBeChecked();
    await start();
    await leaveAdvice();
    await expect.poll(() => ctx.pages().length).toBe(1);
    await expect.poll(counts).toEqual({ videos: 0, audio: 0 });
    await openAdvice("beta");
    await expect(id("gemini-key")).toBeVisible();
    await leaveAdvice();
    await openAdvice("alpha");
    await expect(id("gemini-state")).toHaveText("키 등록됨");
    await waitID("gemini-remove", "gemini-remove-confirm");
    await waitID("gemini-remove-confirm", "gemini-key");
    await leaveAdvice();
    console.log("PASS native logout, account/key isolation, key removal");
  }
}

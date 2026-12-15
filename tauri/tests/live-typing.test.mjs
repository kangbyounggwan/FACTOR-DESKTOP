import test from "node:test";
import assert from "node:assert/strict";
import { createReveal, MAX_REVEAL_MS } from "../scripts/live-typing.mjs";

function fixture() {
  let now = 0;
  const frames = [];
  const queue = new Map();
  function step(duration) {
    const until = now + duration;
    while (queue.size) {
      const [fn, time] = Array.from(queue).sort((a, b) => a[1] - b[1])[0];
      if (time > until) break;
      queue.delete(fn);
      now = time;
      fn();
    }
    now = until;
  }
  const r = createReveal((text, typing) => frames.push({ text, typing, now }), {
    now: () => now,
    schedule: (fn, ms) => {
      queue.set(fn, now + ms);
      return fn;
    },
    cancel: (fn) => queue.delete(fn),
  });
  return { ...r, frames, queue, step, latest: () => frames.at(-1) };
}
test("a real first token paints synchronously, short deltas add zero scheduled delay", () => {
  const r = fixture();
  for (const word of ["가", "가동률", "가동률 85.4%"]) {
    r.set(word);
    assert.deepEqual(r.latest(), { text: word, typing: false, now: 0 });
  }
  assert.equal(r.queue.size, 0);
});
test("a growing answer catches up by the original deadline and uses at most one timer", () => {
  const r = fixture();
  let text = "오늘은 총 1,050개를 생산했습니다. ".repeat(4);
  r.set(text);
  assert(r.latest().typing && r.latest().text.length > 0);
  for (let i = 0; i < 34; i++) {
    r.step(10);
    text += "추가 자료를 확인했습니다. ";
    r.set(text);
    assert.equal(r.queue.size, 1);
  }
  r.step(MAX_REVEAL_MS - 340);
  assert.equal(r.queue.size, 0);
  assert.deepEqual(r.latest(), { text, typing: false, now: MAX_REVEAL_MS });
  for (let i = 1; i < r.frames.length; i++)
    assert(r.frames[i].text.startsWith(r.frames[i - 1].text));
});
test("no sliced Hangul, ZWJ graphemes, decimal rates, grouped numbers or units within received text", () => {
  const r = fixture();
  const groups = ["78.34%", "1,245,426개", "2.50kg", "42시간", "서한", "👩🏽‍🔧"];
  const text = groups
    .map((s) => "수량은 " + s)
    .join(" / ")
    .repeat(6);
  const edges = new Set(
    Array.from(new Intl.Segmenter("ko").segment(text), (x) => x.index),
  );
  edges.add(text.length);
  r.set(text);
  r.step(MAX_REVEAL_MS);
  for (const frame of r.frames) {
    const n = frame.text.length;
    assert(edges.has(n));
    for (const token of groups.slice(0, 4)) {
      for (
        let start = text.indexOf(token);
        start !== -1;
        start = text.indexOf(token, start + 1)
      )
        assert(!(n > start && n < start + token.length), frame.text);
    }
  }
  assert.equal(r.latest().text, text);
});
test("rollback, hidden or reduced-motion UI, history and large messages never replay stale text", () => {
  const r = fixture();
  r.set("폐기할 내용".repeat(20));
  assert(r.latest().typing);
  r.set("");
  r.step(700);
  assert.equal(r.latest().text, "");
  r.set("응답".repeat(160));
  r.set("취소");
  r.step(500);
  assert.equal(r.latest().text, "취소");
  r.set("취소".repeat(120), true);
  assert.equal(r.latest().typing, false);
  r.set("취소".repeat(5000));
  assert.equal(r.latest().text.length, 10000);
  assert.equal(r.queue.size, 0);
  r.set("");
  r.set("창을 닫을 때 다음 글자가 표시되지 않습니다.");
  const last = r.latest();
  r.stop();
  r.step(800);
  assert.equal(r.latest(), last);
  assert.equal(r.queue.size, 0);
});

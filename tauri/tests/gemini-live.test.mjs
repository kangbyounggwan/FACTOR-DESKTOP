import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { ref, reactive, watch } from "vue";
import { randomUUID } from "node:crypto";

function moduleUnderTest(name, dependencies = {}, globals = {}) {
  const source = readFileSync(
    new URL("../src/gemini/" + name + ".ts", import.meta.url),
    "utf8",
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  const exports = {};
  Function(
    "exports",
    "require",
    ...Object.keys(globals),
    compiled,
  )(
    exports,
    (dep) => {
      assert.ok(Object.hasOwn(dependencies, dep), "unexpected import " + dep);
      return dependencies[dep];
    },
    ...Object.values(globals),
  );
  return exports;
}
const state = moduleUnderTest("state");
const { pixels, pcmSamples, windowOnly } = moduleUnderTest("media", {
  "./microphone.js?url&no-inline": { default: "local-worklet.js" },
});

test("live expiry stays within one 15-minute session and warning is opt-in only", () => {
  const { clockLabel, warning, initial } = state;
  assert.equal(clockLabel(905), "15:00");
  assert.equal(clockLabel(899), "14:59");
  assert.equal(clockLabel(60), "01:00");
  assert.equal(clockLabel(-1), "00:00");
  for (const n of [900, 61, 60, 1, 0]) {
    assert.equal(warning({ ...initial, remaining: n }), false);
    assert.equal(
      warning({ ...initial, connecting: false, remaining: n }),
      n >= 1 && n <= 60,
    );
  }
  for (const bad of [
    "toString",
    "__proto__",
    "raw-test-issue",
    new Error("raw-test-issue"),
  ]) {
    assert.doesNotMatch(
      state.problem(bad),
      /raw-test-issue|__proto__|toString/,
    );
  }
});
test("only a single live window track and bounded 4:3 or widescreen frames", () => {
  function stream(displaySurface, readyState = "live", num = 1) {
    const t = { getSettings: () => ({ displaySurface }), readyState };
    return { getVideoTracks: () => [t], getTracks: () => Array(num).fill(t) };
  }
  assert(windowOnly(stream("window")));
  for (const s of [
    stream("monitor"),
    stream("browser"),
    stream(undefined),
    stream("window", "ended"),
    stream("window", "live", 2),
  ]) {
    assert(!windowOnly(s));
  }
  assert.deepEqual(pixels(400, 300), [400, 300]);
  assert.deepEqual(pixels(3840, 2160), [1440, 810]);
  assert.deepEqual(pixels(2160, 3840), [607, 1080]);
  assert(!pixels(0, 30));
  assert(!pixels(300, Infinity));
});
test("worklet sends 100ms mono PCM only for active cycle, zero carry-over", () => {
  const source = readFileSync(
    new URL("../src/gemini/microphone.js", import.meta.url),
    "utf8",
  );
  let node;
  const packets = [];
  class Worklet {
    port = {
      postMessage: ({ cycle, pcm }) =>
        packets.push({ cycle, pcm: Buffer.from(pcm) }),
    };
  }
  Function(
    "AudioWorkletProcessor",
    "registerProcessor",
    source,
  )(Worklet, (id, C) => {
    assert.equal(id, "metis-microphone");
    node = new C();
  });
  const process = (len, sample) =>
    node.process([[new Float32Array(len).fill(sample)]]);
  process(1800, 1);
  node.port.onmessage({ data: 1 });
  process(1599, 1);
  node.port.onmessage({ data: 0 });
  process(1600, -1);
  assert.equal(packets.length, 0);
  node.port.onmessage({ data: 2 });
  process(800, -1);
  process(800, 1);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].cycle, 2);
  assert.equal(packets[0].pcm.length, 3200);
  const samples = pcmSamples(packets[0].pcm.toString("base64"));
  assert.equal(samples[0], -1);
  assert.equal(samples[799], -1);
  assert.equal(samples[800], 32767 / 32768);
  assert.equal(samples.length, 1600);
  assert(!pcmSamples("AA=="));
  assert(!pcmSamples(""));
});

function harness() {
  const generation = ref(11);
  const listeners = {},
    requests = [],
    media = [],
    pending = [],
    timers = new Set();
  class LiveMedia {
    constructor(end, forward) {
      this.end = end;
      this.forward = forward;
      media.push(this);
    }
    async start() {
      this.open = true;
    }
    tick(cycle) {
      this.cycle = cycle;
    }
    stop() {
      this.open = false;
    }
    silence() {
      this.cleared = true;
    }
  }
  let unmount;
  const window = {
    addEventListener: (name, fn) => {
      listeners[name] = fn;
    },
    removeEventListener: (name) => {
      delete listeners[name];
    },
    setTimeout: (fn) => {
      timers.add(fn);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
  };
  const core = {
    Channel: class {},
    invoke: async (name, params) => {
      requests.push({ name, ...params });
      if (name === "gemini_account") {
        if (params.request.kind === "verify") throw Error("do not echo");
        return { saved: true, verified: false };
      }
      if (name === "gemini_input") return true;
      assert.equal(name, "gemini_stream");
      return new Promise((resolve) =>
        pending.push({ resolve, sink: params.sink }),
      );
    },
  };
  const { useLiveReview } = moduleUnderTest(
    "review",
    {
      vue: {
        onBeforeUnmount: (f) => {
          unmount = f;
        },
        reactive,
        watch,
      },
      "@tauri-apps/api/core": core,
      "./media": { LiveMedia },
      "./state": state,
    },
    { window, crypto: { randomUUID } },
  );
  const review = useLiveReview(() => generation.value);
  const next = () => new Promise((resolve) => setImmediate(resolve));
  const time = (cycle, remaining) => ({
    kind: "time",
    snapshot: { ...state.initial, cycle, remaining, connecting: cycle === 0 },
  });
  return {
    generation,
    requests,
    media,
    pending,
    timers,
    review,
    next,
    time,
    unmount,
  };
}
test("session ownership, silent reset, duplicate calls and late events cannot reconnect", async () => {
  const {
    generation,
    requests,
    media,
    pending,
    timers,
    review,
    next,
    time,
    unmount,
  } = harness();
  const s = review.state;
  await review.start();
  assert.equal(media.length, 0);
  await review.account({ kind: "status" });
  assert(s.saved && !s.verified);
  await review.account({ kind: "verify" });
  assert.doesNotMatch(s.error, /do not echo/);
  const session = review.start();
  await next();
  await review.start();
  assert.equal(media.length, 1);
  assert.equal(pending.length, 1);
  assert.equal(requests[2].microphone, false);
  const feed = (e) => pending[0].sink.onmessage(e);
  feed(time(1, 900));
  feed({ kind: "caption", text: "first" });
  assert.equal(s.snapshot.caption, "first");
  await review.renew();
  assert(!s.snapshot.extend);
  feed(time(1, 60));
  await review.renew();
  assert(s.snapshot.extend);
  s.question = "previous";
  feed(time(0, 0));
  assert.equal(media[0].cycle, 0);
  feed(time(2, 900));
  assert.equal(s.question, "");
  assert(!s.snapshot.extend);
  assert.equal(s.snapshot.caption, "");
  const before = requests.length;
  media[0].forward(1, { kind: "audio", data: "AAE=" });
  assert.equal(requests.length, before);
  generation.value = 0;
  feed({ kind: "caption", text: "leak" });
  assert.equal(s.snapshot.caption, "");
  assert(!s.saved && !media[0].open && !s.verified);
  assert.equal(requests.at(-1).request.kind, "stop");
  assert.equal(timers.size, 0);
  pending[0].resolve();
  await session;
  assert.equal(s.message, "");
  unmount();
});
test("silent socket, interrupted turn, and no reactivation on account change", async () => {
  const { requests, media, pending, timers, review, next, time, unmount } =
    harness();
  await review.account({ kind: "status" });
  const session = review.start();
  await next();
  const feed = (e) => pending[0].sink.onmessage(e);
  feed(time(1, 899));
  feed({ kind: "caption", text: "partial" });
  feed({ kind: "interrupted" });
  assert.equal(review.state.snapshot.caption, "");
  assert(media[0].cleared);
  assert.equal(timers.size, 1);
  [...timers][0]();
  assert(!media[0].open);
  assert.match(review.state.error, /초과/);
  assert.equal(requests.at(-1).request.kind, "stop");
  pending[0].resolve();
  await session;
  assert.match(review.state.error, /초과/);
  unmount();
});

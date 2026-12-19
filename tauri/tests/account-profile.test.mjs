import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const compiled = buildSync({
  entryPoints: ["src/factor-profile.ts"],
  bundle: true,
  write: false,
  packages: "external",
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
// The only simulated boundary is Tauri IPC.
const calls = [];
let reply = async () => undefined;
const core = {
  invoke(command, args) {
    calls.push([command, structuredClone(args)]);
    return reply(command, args);
  },
};
const module = { exports: {} };
Function(
  "module",
  "exports",
  "require",
  compiled,
)(module, module.exports, (id) =>
  id === "@tauri-apps/api/core" ? core : require(id),
);
const {
  factorProfile: state,
  displayName,
  loadProfile,
  openProfile,
  saveProfile,
  resetProfile,
  clearSaveError,
  profileChanges,
  profileErrors,
} = module.exports;

const tick = () => new Promise((done) => setImmediate(done));
const pending = () => {
  let settle;
  const promise = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
};
const member = {
  name: "홍길동",
  phone: "010-1234-5678",
  jobTitle: "생산관리",
  source: "profile",
};
const guest = { name: "", phone: "", jobTitle: "", source: "account" };
const account = (generation, email = "member@example.invalid") => ({
  email,
  provider: "email",
  generation,
});
function fresh(next = async () => undefined) {
  resetProfile();
  calls.length = 0;
  reply = next;
}
const changed = "프로필 항목 변경됨 · 확인 후 다시 저장";
const hidden = String.fromCharCode(0x200b);
const override = String.fromCharCode(0x202e);
const mark = String.fromCharCode(0xfeff);

test("the form repeats the native name, phone and job title rules", () => {
  const check = (name, phone = "", jobTitle = "", source = "profile") =>
    profileErrors({ name, phone, jobTitle }, source);
  assert.deepEqual(check("  홍길동  ", " 010-1234-5678 ", " 생산관리 "), {});
  assert.deepEqual(check("가".repeat(40)), {});
  assert.deepEqual(check("😀".repeat(40)), {});
  for (const name of ["", "   ", "가".repeat(41)])
    assert.deepEqual(check(name), { name: "이름 1~40자 입력" });
  for (const name of [
    "홍<b>",
    "a>b",
    "홍" + hidden + "길동",
    "홍\n길동",
    "홍" + override + "길동",
  ])
    assert.deepEqual(check(name), {
      name: "이름에 쓸 수 없는 문자(< > 등) 포함",
    });
  for (const phone of ["+82 (10) 1234-5678", "0212345", "010 1234 5678"])
    assert.deepEqual(check("홍길동", phone), {}, phone);
  for (const phone of [
    "123456",
    "010-12-3",
    "010.1234.5678",
    "010-1234-5678x",
    "０１０１２３４５６７８",
    "010-1234-5678-9012-34",
  ])
    assert.deepEqual(
      check("홍길동", phone),
      {
        phone: "연락처 숫자 7자리 이상 입력 · 기호는 + - ( )만 사용",
      },
      phone,
    );
  assert.deepEqual(check("홍길동", "", "가".repeat(64)), {});
  for (const job of [
    "가".repeat(65),
    "😀".repeat(33),
    "생산/품질",
    "a@b",
    "<b>",
    "a\\b",
    "생산" + mark + "관리",
    "생산\t관리",
  ])
    assert.deepEqual(
      check("홍길동", "", job),
      { jobTitle: "직무 64자 이내 입력 · @ < > / \\ 사용 불가" },
      job,
    );
  // Without a work profile only the name can be kept.
  const unlinked = "연락처 · 직무는 소속이 연결된 계정에서만 저장 가능";
  assert.deepEqual(profileErrors({ name: "김하나" }, "account"), {});
  assert.deepEqual(check("김하나", "", "생산관리", "account"), {
    phone: unlinked,
    jobTitle: unlinked,
  });
});

test("only the fields that changed are checked and written", () => {
  const draft = (fields) => ({ ...member, ...fields });
  assert.deepEqual(profileChanges(draft({}), member), {});
  assert.deepEqual(
    profileChanges(
      { name: " 홍길동 ", phone: "010-1234-5678 ", jobTitle: " 생산관리" },
      member,
    ),
    {},
  );
  assert.deepEqual(profileChanges(draft({ phone: "  " }), member), {
    phone: "",
  });
  assert.deepEqual(
    profileChanges(draft({ name: " 홍길순 ", jobTitle: "품질관리" }), member),
    { name: "홍길순", jobTitle: "품질관리" },
  );
  // A name-only account never writes the other two.
  assert.deepEqual(
    profileChanges(
      { name: "김하나", phone: "010-1234-5678", jobTitle: "생산관리" },
      guest,
    ),
    { name: "김하나" },
  );
  // A field that is not written is not checked either.
  assert.deepEqual(profileErrors({}, "profile"), {});
  assert.deepEqual(profileErrors({ phone: "010-1234-5678" }, "profile"), {});
  assert.deepEqual(profileErrors({ name: " " }, "profile"), {
    name: "이름 1~40자 입력",
  });
  // A stored value an older rule let in does not stop a save of the others.
  const legacy = { ...member, name: "", jobTitle: "생산/품질" };
  const next = profileChanges({ ...legacy, phone: "02-123-4567" }, legacy);
  assert.deepEqual(next, { phone: "02-123-4567" });
  assert.deepEqual(profileErrors(next, "profile"), {});
  assert.deepEqual(
    profileErrors(
      profileChanges({ ...legacy, jobTitle: "생산/품질관리" }, legacy),
      "profile",
    ),
    { jobTitle: "직무 64자 이내 입력 · @ < > / \\ 사용 불가" },
  );
});

test("the sidebar shows the email until a verified name is loaded once", async () => {
  fresh(async () => ({ ...member }));
  const me = account(3);
  assert.equal(displayName(me), "member@example.invalid");
  assert.equal(displayName(me), "member@example.invalid");
  // The read starts after the caller's render, and only once.
  assert.deepEqual(calls, []);
  await tick();
  assert.deepEqual(calls, [["factor_profile", { generation: 3 }]]);
  assert.equal(displayName(me), "홍길동");
  assert.equal(state.generation, 3);
  assert.deepEqual({ ...state.profile }, member);
  await tick();
  assert.equal(calls.length, 1);

  fresh(async () => ({ ...guest }));
  assert.equal(displayName(me), "member@example.invalid");
  await tick();
  assert.equal(state.profile.source, "account");
  assert.equal(displayName(me), "member@example.invalid");
});

test("only a well-formed native reply is used", async () => {
  for (const bad of [
    undefined,
    null,
    "홍길동",
    [],
    {},
    { ...member, source: "admin" },
    { ...member, name: 7 },
    { ...member, phone: null },
    { name: "홍길동", phone: "", source: "profile" },
    { ...member, name: "가".repeat(201) },
  ]) {
    fresh(async () => bad);
    await loadProfile(1);
    assert.equal(state.profile, undefined);
    assert.equal(state.error, "프로필 불러오기 실패 · 잠시 후 다시 시도");
    assert.equal(state.loading, false);
    assert.equal(displayName(account(1)), "member@example.invalid");
  }
  // A failed read is not repeated by the sidebar on every render.
  await tick();
  assert.equal(calls.length, 1);
});

test("a browser without Tauri fails soft and stays read-only", async () => {
  fresh(() => {
    throw new TypeError("Cannot read properties of undefined");
  });
  await loadProfile(1);
  assert.equal(state.profile, undefined);
  assert.equal(state.error, "프로필 불러오기 실패 · 잠시 후 다시 시도");
  assert.equal(await saveProfile(1, member), false);
  assert.equal(calls.length, 1);
});

test("only short native messages are shown, never raw diagnostics", async () => {
  const shown = async (error) => {
    fresh(async () => {
      throw error;
    });
    await loadProfile(1);
    return state.error;
  };
  const fallback = "프로필 불러오기 실패 · 잠시 후 다시 시도";
  assert.equal(
    await shown("FACTOR_SESSION_EXPIRED"),
    "FACTOR 세션 만료 · 다시 로그인",
  );
  for (const native of [
    "FACTOR 계정 서버에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도해 주세요.",
    "프로필 비활성 상태 · 관리자에게 계정 상태 확인",
    "요청 많음 · 잠시 후 다시 시도",
  ])
    assert.equal(await shown(native), native);
  for (const raw of [
    "invalid args `update` for command `factor_profile_save`",
    "프로필 Bearer eyJhbGciOi",
    "프로필\n다음 줄",
    "프로필" + "가".repeat(160),
    new Error("프로필"),
    { message: "프로필" },
    "허용되지 않은 화면입니다.",
  ])
    assert.equal(await shown(raw), fallback);
});

test("another login never sees the previous profile or its late reply", async () => {
  const first = pending();
  fresh(() => first.promise);
  const reading = loadProfile(1);
  assert.equal(state.loading, true);
  // Signing in again starts over under the new generation.
  reply = async () => ({ ...guest, name: "김하나" });
  await loadProfile(2);
  assert.equal(state.generation, 2);
  assert.equal(displayName(account(2, "hana@example.invalid")), "김하나");
  first.resolve({ ...member });
  await reading;
  assert.equal(state.profile.name, "김하나");
  assert.equal(displayName(account(2, "hana@example.invalid")), "김하나");
  // A screen still bound to the old login gets its email, never the new name.
  reply = async () => {
    throw "FACTOR_SESSION_EXPIRED";
  };
  assert.equal(displayName(account(1)), "member@example.invalid");
  await tick();
  assert.equal(state.profile, undefined);
  assert.equal(displayName(account(1)), "member@example.invalid");
});

test("logout clears the profile and drops what was still in flight", async () => {
  fresh(async () => ({ ...member }));
  await loadProfile(1);
  const late = pending();
  reply = () => late.promise;
  const saving = saveProfile(1, { ...member, name: "홍길순" });
  assert.equal(state.saving, true);
  resetProfile();
  assert.deepEqual(
    { ...state },
    {
      generation: 0,
      profile: undefined,
      loading: false,
      saving: false,
      error: "",
      saveError: "",
    },
  );
  late.resolve({ ...member, name: "홍길순" });
  assert.equal(await saving, false);
  assert.equal(state.profile, undefined);
  assert.equal(state.saving, false);

  const slow = pending();
  fresh(() => slow.promise);
  const reading = loadProfile(4);
  resetProfile();
  slow.reject("프로필 불러오기 실패 · 잠시 후 다시 시도");
  await reading;
  assert.equal(state.error, "");
  assert.equal(state.generation, 0);
});

test("saving sends the shown kind and only the given fields", async () => {
  fresh(async () => ({ ...member }));
  await loadProfile(5);
  calls.length = 0;
  const stored = pending();
  reply = () => stored.promise;
  const saving = saveProfile(5, { name: "  홍길순 ", phone: "  " });
  assert.equal(state.saving, true);
  // One save at a time, and no read in between.
  assert.equal(await saveProfile(5, { jobTitle: "품질관리" }), false);
  await loadProfile(5);
  assert.deepEqual(calls, [
    [
      "factor_profile_save",
      {
        generation: 5,
        update: { expect: "profile", name: "홍길순", phone: "" },
      },
    ],
  ]);
  stored.resolve({ ...member, name: "홍길순", phone: "" });
  assert.equal(await saving, true);
  assert.equal(state.saving, false);
  assert.equal(state.saveError, "");
  assert.equal(displayName(account(5)), "홍길순");
  assert.equal(state.profile.jobTitle, "생산관리");

  // The wrong login, no change, invalid input and an unread profile never
  // reach IPC.
  calls.length = 0;
  assert.equal(await saveProfile(6, { name: "홍길순" }), false);
  assert.equal(await saveProfile(5, {}), false);
  assert.equal(state.saveError, "");
  assert.equal(await saveProfile(5, { name: " " }), false);
  assert.equal(state.saveError, "이름 1~40자 입력");
  clearSaveError();
  assert.equal(state.saveError, "");
  fresh();
  assert.equal(await saveProfile(5, { name: "홍길순" }), false);
  assert.deepEqual(calls, []);

  // An account without a work profile says so and sends its name.
  fresh(async () => ({ ...guest }));
  await loadProfile(7);
  calls.length = 0;
  reply = async () => ({ ...guest, name: "김하나" });
  assert.equal(await saveProfile(7, { name: " 김하나 " }), true);
  assert.deepEqual(calls, [
    [
      "factor_profile_save",
      { generation: 7, update: { expect: "account", name: "김하나" } },
    ],
  ]);
  assert.equal(await saveProfile(7, { name: "김하나", phone: "" }), false);
  assert.match(state.saveError, /^연락처 · 직무는/);
  assert.equal(calls.length, 1);
});

test("a save for a changed account kind reads the profile again", async () => {
  // The account gained a work profile after the name-only form was shown.
  const linked = { ...member, name: "Hana Kim" };
  const refuse = (again) => (command) => {
    if (command === "factor_profile_save") throw changed;
    return again();
  };
  fresh(async () => ({ ...guest }));
  await loadProfile(1);
  calls.length = 0;
  const again = pending();
  reply = refuse(() => again.promise);
  const saving = saveProfile(1, { name: "김하나" });
  await tick();
  assert.deepEqual(calls, [
    [
      "factor_profile_save",
      { generation: 1, update: { expect: "account", name: "김하나" } },
    ],
    ["factor_profile", { generation: 1 }],
  ]);
  // The form stays locked until what is stored now is known.
  assert.equal(state.saving, true);
  assert.equal(state.profile.source, "account");
  again.resolve({ ...linked });
  assert.equal(await saving, false);
  assert.equal(state.saving, false);
  assert.equal(state.saveError, changed);
  assert.deepEqual({ ...state.profile }, linked);
  // The next save names the kind that was read.
  reply = async () => ({ ...linked, name: "김하나" });
  assert.equal(await saveProfile(1, { name: "김하나" }), true);
  assert.deepEqual(calls.at(-1), [
    "factor_profile_save",
    { generation: 1, update: { expect: "profile", name: "김하나" } },
  ]);
  assert.equal(state.saveError, "");

  // A second read that fails says so and keeps what was shown.
  fresh(async () => ({ ...guest }));
  await loadProfile(2);
  reply = refuse(() => {
    throw "FACTOR 계정 서버에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도해 주세요.";
  });
  assert.equal(await saveProfile(2, { name: "김하나" }), false);
  assert.match(state.saveError, /^FACTOR 계정 서버에 연결할 수 없습니다/);
  assert.deepEqual({ ...state.profile }, guest);
  assert.equal(state.saving, false);

  // A logout during that read drops its reply.
  fresh(async () => ({ ...guest }));
  await loadProfile(3);
  const late = pending();
  reply = refuse(() => late.promise);
  const dropped = saveProfile(3, { name: "김하나" });
  await tick();
  resetProfile();
  late.resolve({ ...linked });
  assert.equal(await dropped, false);
  assert.equal(state.profile, undefined);
  assert.equal(state.saveError, "");
  assert.equal(state.saving, false);
});

test("a refused save keeps the profile and reports a safe message", async () => {
  const refused = async (error) => {
    fresh(async () => ({ ...member }));
    await loadProfile(1);
    reply = async () => {
      throw error;
    };
    assert.equal(await saveProfile(1, { ...member, name: "홍길순" }), false);
    assert.deepEqual({ ...state.profile }, member);
    assert.equal(state.saving, false);
    return state.saveError;
  };
  const fallback = "프로필 저장 실패 · 잠시 후 다시 시도";
  assert.equal(await refused(fallback), fallback);
  assert.equal(
    await refused("직무 64자 이내 입력 · @ < > / \\ 사용 불가"),
    "직무 64자 이내 입력 · @ < > / \\ 사용 불가",
  );
  assert.equal(
    await refused("FACTOR_SESSION_EXPIRED"),
    "FACTOR 세션 만료 · 다시 로그인",
  );
  assert.equal(await refused("sb_secret_abc"), fallback);
  // A reply of the wrong shape is not adopted either.
  fresh(async () => ({ ...member }));
  await loadProfile(1);
  reply = async () => ({ ...member, source: "other" });
  assert.equal(await saveProfile(1, { ...member, name: "홍길순" }), false);
  assert.equal(state.saveError, fallback);
  assert.equal(state.profile.name, "홍길동");
});

test("a read that started before a save cannot undo it", async () => {
  fresh(async () => ({ ...member }));
  await loadProfile(1);
  const stale = pending();
  reply = () => stale.promise;
  const reading = loadProfile(1);
  assert.equal(state.loading, true);
  reply = async () => ({ ...member, name: "홍길순" });
  assert.equal(await saveProfile(1, { ...member, name: "홍길순" }), true);
  assert.equal(state.loading, false);
  stale.resolve({ ...member });
  await reading;
  assert.equal(state.profile.name, "홍길순");
});

test("the account screen reads again only when the value is missing, failed or old", async (t) => {
  const clock = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  t.after(() => (Date.now = clock));
  fresh(async () => ({ ...member }));
  await openProfile(1);
  await openProfile(1);
  assert.equal(calls.length, 1);
  now += 5 * 60_000 - 1;
  await openProfile(1);
  assert.equal(calls.length, 1);
  now += 1;
  reply = async () => ({ ...member, phone: "" });
  await openProfile(1);
  assert.equal(calls.length, 2);
  assert.equal(state.profile.phone, "");
  // A failed refresh keeps the value that is already shown.
  now += 5 * 60_000;
  reply = async () => {
    throw "FACTOR 계정 서버에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도해 주세요.";
  };
  await openProfile(1);
  assert.equal(calls.length, 3);
  assert.equal(state.profile.name, "홍길동");
  assert.match(state.error, /^FACTOR 계정 서버/);

  fresh(async () => undefined);
  await openProfile(2);
  await openProfile(2);
  assert.equal(calls.length, 2);
  // Two screens asking at once share one request.
  const shared = pending();
  fresh(() => shared.promise);
  const both = [openProfile(3), openProfile(3), loadProfile(3)];
  shared.resolve({ ...guest });
  await Promise.all(both);
  assert.equal(calls.length, 1);
  // Whoever asks while an old value is read again gets the new one.
  now += 5 * 60_000;
  const renewed = pending();
  reply = () => renewed.promise;
  void openProfile(3);
  assert.equal(state.loading, true);
  let seen;
  const waiting = openProfile(3).then(() => (seen = state.profile.name));
  await tick();
  assert.equal(seen, undefined);
  renewed.resolve({ ...guest, name: "김하나" });
  await waiting;
  assert.equal(seen, "김하나");
  assert.equal(calls.length, 2);
});

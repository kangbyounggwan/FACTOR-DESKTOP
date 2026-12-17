import { reactive } from "vue";
import { invoke } from "@tauri-apps/api/core";
import type { FactorAccount } from "./factor-auth";

export interface FactorProfile {
  name: string;
  phone: string;
  jobTitle: string;
  // "profile" is the FACTOR work profile. "account" has a name only.
  source: "profile" | "account";
}
export type ProfileFields = Pick<FactorProfile, "name" | "phone" | "jobTitle">;
// Only the fields a save writes. A field that is left out is not touched.
export type ProfileChanges = Partial<ProfileFields>;
export type ProfileErrors = Partial<Record<keyof ProfileFields, string>>;

const EXPIRED = "FACTOR 세션 만료 · 다시 로그인";
const LOAD = "프로필 불러오기 실패 · 잠시 후 다시 시도";
const SAVE = "프로필 저장 실패 · 잠시 후 다시 시도";
const UNLINKED = "연락처 · 직무는 소속이 연결된 계정에서만 저장 가능";
// The native reply to a save for an account kind that is no longer the stored
// one. The text is the same as CHANGED in factor_auth/profile.rs.
const CHANGED = "프로필 항목 변경됨 · 확인 후 다시 저장";
// The account screen and its form read a value older than this again.
const FRESH = 5 * 60_000;

// One store for the account screen and the sidebar. It belongs to a single
// login generation and never carries a value over to the next one.
const state = reactive({
  generation: 0,
  profile: undefined as FactorProfile | undefined,
  loading: false,
  saving: false,
  error: "",
  saveError: "",
});
export const factorProfile: Readonly<typeof state> = state;

// Replies that started before a logout, a switch or a save are dropped.
let stamp = 0;
let reading: Promise<void> | undefined;
let loadedAt = 0;
let queued = 0;

function settle() {
  ++stamp;
  reading = undefined;
  state.loading = false;
}
export function resetProfile() {
  settle();
  loadedAt = queued = 0;
  state.generation = 0;
  state.profile = undefined;
  state.saving = false;
  state.error = state.saveError = "";
}

const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit;
function valid(value: unknown): value is FactorProfile {
  const p = value as FactorProfile | null;
  return (
    !!p &&
    typeof p === "object" &&
    text(p.name, 200) &&
    text(p.phone, 200) &&
    text(p.jobTitle, 200) &&
    (p.source === "profile" || p.source === "account")
  );
}
function failure(e: unknown, fallback: string) {
  if (e === "FACTOR_SESSION_EXPIRED") return EXPIRED;
  // IPC and OS diagnostics may include argument details. Only the short
  // localized messages issued by the native profile client are displayable.
  if (
    typeof e === "string" &&
    e.length <= 160 &&
    /^(?:프로필|이름|연락처|직무|요청|FACTOR 계정 서버)/.test(e) &&
    !/Bearer|\beyJ|sb_secret|[\r\n]/i.test(e)
  )
    return e;
  return fallback;
}

const unclear =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const keys = ["name", "phone", "jobTitle"] as const;
function trimmed(changes: ProfileChanges): ProfileChanges {
  const next: ProfileChanges = {};
  for (const key of keys) {
    const value = changes[key];
    if (typeof value === "string") next[key] = value.trim();
  }
  return next;
}
// What a save of this form writes: each field that differs from the stored
// value. An account without a work profile has a name only.
export function profileChanges(
  draft: ProfileFields,
  stored: FactorProfile,
): ProfileChanges {
  const next = trimmed(draft);
  const changes: ProfileChanges = {};
  for (const key of stored.source === "profile" ? keys : keys.slice(0, 1))
    if (next[key] !== stored[key]) changes[key] = next[key];
  return changes;
}
// Mirrors factor_auth/profile.rs for early feedback. Rust decides. A field
// that is not written is not checked, so a stored value an older rule let in
// does not stop a save of the others.
export function profileErrors(
  changes: ProfileChanges,
  source: FactorProfile["source"],
): ProfileErrors {
  const { name, phone, jobTitle } = trimmed(changes);
  const errors: ProfileErrors = {};
  if (name !== undefined) {
    const length = [...name].length;
    if (!length || length > 40) errors.name = "이름 1~40자 입력";
    else if (unclear.test(name) || /[<>]/.test(name))
      errors.name = "이름에 쓸 수 없는 문자(< > 등) 포함";
  }
  if (source === "account") {
    if (phone !== undefined) errors.phone = UNLINKED;
    if (jobTitle !== undefined) errors.jobTitle = UNLINKED;
    return errors;
  }
  if (
    phone &&
    (phone.length > 20 ||
      /[^0-9 +\-()]/.test(phone) ||
      phone.replace(/[^0-9]/g, "").length < 7)
  )
    errors.phone = "연락처 숫자 7자리 이상 입력 · 기호는 + - ( )만 사용";
  if (
    jobTitle &&
    (jobTitle.length > 64 ||
      unclear.test(jobTitle) ||
      /[@<>/\\]/.test(jobTitle))
  )
    errors.jobTitle = "직무 64자 이내 입력 · @ < > / \\ 사용 불가";
  return errors;
}

async function read(generation: number): Promise<FactorProfile> {
  const reply = await invoke("factor_profile", { generation });
  if (!valid(reply)) throw Error();
  return reply;
}
export function loadProfile(generation: number): Promise<void> {
  if (state.generation !== generation) {
    resetProfile();
    state.generation = generation;
  }
  if (reading) return reading;
  if (state.saving) return Promise.resolve();
  const mine = stamp;
  state.loading = true;
  state.error = "";
  return (reading = (async () => {
    let next: FactorProfile | undefined;
    let problem = "";
    try {
      next = await read(generation);
    } catch (e) {
      problem = failure(e, LOAD);
    }
    if (mine !== stamp) return;
    reading = undefined;
    state.loading = false;
    if (next) {
      state.profile = next;
      loadedAt = Date.now();
    } else state.error = problem;
  })());
}
// The account screen and its form open on what is already known and only read
// again when that is missing, failed or old. A read in flight is shared.
export function openProfile(generation: number): Promise<void> {
  const age = Date.now() - loadedAt;
  if (
    state.generation === generation &&
    state.profile &&
    age >= 0 &&
    age < FRESH
  )
    return Promise.resolve();
  return loadProfile(generation);
}
// Writes the given fields only. The account kind the form was showing goes
// along, and the native side refuses the save once that kind has changed.
export async function saveProfile(
  generation: number,
  changes: ProfileChanges,
): Promise<boolean> {
  const current = state.profile;
  if (state.generation !== generation || !current || state.saving) return false;
  const fields = trimmed(changes);
  if (!Object.keys(fields).length) return false;
  const problem = Object.values(profileErrors(fields, current.source))[0];
  if (problem) {
    state.saveError = problem;
    return false;
  }
  settle();
  const mine = stamp;
  state.saving = true;
  state.saveError = "";
  try {
    const update = { expect: current.source, ...fields };
    const reply = await invoke("factor_profile_save", { generation, update });
    if (mine !== stamp) return false;
    if (!valid(reply)) throw Error();
    state.profile = reply;
    loadedAt = Date.now();
    return true;
  } catch (e) {
    if (mine !== stamp) return false;
    state.saveError = failure(e, SAVE);
    // The account gained or lost its work profile. What is stored now is
    // read before the form is given back, and the form keeps its draft.
    if (e === CHANGED)
      try {
        const next = await read(generation);
        if (mine !== stamp) return false;
        state.profile = next;
        loadedAt = Date.now();
      } catch (again) {
        if (mine === stamp) state.saveError = failure(again, LOAD);
      }
    return false;
  } finally {
    if (mine === stamp) state.saving = false;
  }
}
export function clearSaveError() {
  state.saveError = "";
}

// The profile name once it is known, otherwise the sign-in email. The first
// use after a login starts the read, outside the caller's render.
export function displayName(account: FactorAccount) {
  const generation = account.generation;
  if (state.generation !== generation && queued !== generation) {
    queued = generation;
    queueMicrotask(() => {
      if (queued !== generation) return;
      queued = 0;
      void loadProfile(generation);
    });
  }
  return (
    (state.generation === generation && state.profile?.name) || account.email
  );
}

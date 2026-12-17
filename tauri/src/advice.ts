// 설정 › 화면 조언 (advice mode). The allow list, the company domains and
// the wish to see every result stay in this PC's storage; the watch itself
// runs in the Rust side, which reads the screen only in the allowed
// programs and keeps nothing it read. Reviews come from rules on this PC.
import { invoke } from "@tauri-apps/api/core";
import { reactive } from "vue";

export type AdviceLevel = "note" | "caution" | "risk";
export type AdviceFinding = {
  rule: string;
  level: AdviceLevel;
  title: string;
  detail: string;
};
export type AdviceReview = {
  level: AdviceLevel | null;
  verdict: string;
  findings: AdviceFinding[];
};
export type AdviceCard = { app: string; review: AdviceReview };
export type AdviceProgram = { file: string; name: string };
export type AdviceConfig = {
  on: boolean;
  apps: AdviceProgram[];
  domains: string[];
  always: boolean;
};

export const adviceCopy = {
  title: "화면 조언",
  lead: "허용한 앱에서 클릭하거나 드래그하면 주변 글을 이 PC에서만 검토합니다. 비밀번호 칸은 제외하며, 읽은 글은 저장하거나 전송하지 않습니다.",
  mode: "조언 모드",
  state: { on: "켜짐", off: "꺼짐", failed: "시작 실패" },
  onAbout: (n: number, always: boolean) =>
    "앱 " +
    n +
    "개에서 클릭 · 드래그 검토 · " +
    (always ? "결과 항상 표시" : "위험 · 주의만 카드로 알림"),
  offAbout: "켜면 아래 앱에서 클릭 · 드래그한 글을 이 PC에서 검토",
  needApps: "조언 받을 앱을 먼저 추가",
  turnOn: "켜기",
  turnOff: "끄기",
  retry: "다시 켜기",
  consent:
    "허용한 앱의 글을 이 PC에서만 검토합니다. 같은 계정으로 이 PC에 다시 로그인하면 자동으로 켜집니다. 언제든 끌 수 있습니다.",
  cancel: "취소",
  applied: "조언 받는 앱",
  appliedEmpty: "추가한 앱 없음 · 아래에서 메일 · 업무 앱 추가",
  available: "추가할 수 있는 앱",
  availableEmpty: "더 추가할 앱 없음 · 앱을 연 뒤 다시 찾기",
  scanning: "열린 앱 찾는 중",
  rescan: "다시 찾기",
  rescanTitle: "지금 열려 있는 앱 다시 찾기",
  add: "추가",
  full: "조언 받는 앱은 20개까지",
  remove: "목록에서 빼기",
  more: (name: string) => name + " 더보기",
  watching: "검토 중",
  paused: "꺼짐",
  rules: "판정 기준",
  domains: "회사 도메인",
  domainsNone: "없음 · 입력하면 회사와 비슷한 가짜 도메인 찾기",
  domainsEdit: "변경",
  domainsSave: "저장",
  domainsHint: "쉼표로 구분 · 예: example.com, example.co.kr",
  domainsBad: "도메인 형식 확인 · 10개까지",
  always: "결과 항상 표시",
  alwaysAbout: "위험 · 주의가 없어도 드래그 · 보내기 · 결재 결과 표시",
  trial: "시험해 보기",
  trialHint: "메일 · 문서 글을 붙여 넣고 검토 · 이 PC에서만 판정",
  trialPlaceholder:
    "예: 거래처 결제 계좌가 변경되었습니다. 오늘 중 새 계좌로 송금 부탁드립니다.",
  check: "검토",
  checking: "검토 중",
  none: "특이 사항 없음",
  footer: "이 PC에서만 검토 · 누르면 닫힘",
  level: { risk: "위험", caution: "주의", note: "참고" } as Record<
    AdviceLevel,
    string
  >,
  failed: "조언 모드를 시작하지 못함 · 다시 켜기",
  request: "화면 조언 요청 실패 · 다시 시도",
};

const LEVELS: readonly string[] = ["note", "caution", "risk"];
const isLevel = (value: unknown): value is AdviceLevel =>
  typeof value === "string" && LEVELS.includes(value);
const text = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.length <= most;

/** A review as the Rust side sends it, or null for anything else. */
export function reviewOf(value: unknown): AdviceReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { level, verdict, findings } = value as Record<string, unknown>;
  if (
    !(level === null || isLevel(level)) ||
    !text(verdict, 40) ||
    !verdict ||
    !Array.isArray(findings) ||
    findings.length > 6
  )
    return null;
  const list = findings.flatMap((item): AdviceFinding[] => {
    const { rule, level, title, detail } = (item ?? {}) as Record<
      string,
      unknown
    >;
    return text(rule, 40) &&
      isLevel(level) &&
      text(title, 60) &&
      text(detail, 400)
      ? [{ rule, level, title, detail }]
      : [];
  });
  return list.length === findings.length
    ? { level: level ?? null, verdict, findings: list }
    : null;
}
/** What the card page is given: the program and the review. */
export function cardOf(value: unknown): AdviceCard | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { app, review } = value as Record<string, unknown>;
  const checked = reviewOf(review);
  return text(app, 80) && checked ? { app, review: checked } : null;
}
function programOf(value: unknown): AdviceProgram[] {
  const { file, name } = (value ?? {}) as Record<string, unknown>;
  return typeof file === "string" &&
    /^[^\\/:*?"<>|\u0000-\u001f]{1,60}\.exe$/i.test(file) &&
    text(name, 60) &&
    !!name.trim()
    ? [{ file, name }]
    : [];
}
const DOMAIN = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** The company domains typed in, or null when one of them is no domain. */
export function domainsOf(input: string): string[] | null {
  const list: string[] = [];
  for (const raw of input.split(/[\s,·]+/)) {
    const name = raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .replace(/\/.*$/, "");
    if (!name) continue;
    if (name.length > 100 || !DOMAIN.test(name)) return null;
    if (!list.includes(name)) list.push(name);
  }
  return list.length <= 10 ? list : null;
}
export function configOf(value: unknown): AdviceConfig {
  const v = (value && typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  const apps: AdviceProgram[] = [];
  for (const one of Array.isArray(v.apps) ? v.apps.flatMap(programOf) : [])
    if (
      apps.length < 20 &&
      !apps.some((a) => a.file.toLowerCase() === one.file.toLowerCase())
    )
      apps.push(one);
  const domains = Array.isArray(v.domains)
    ? (domainsOf(v.domains.filter((d) => typeof d === "string").join(",")) ??
      [])
    : [];
  return {
    on: v.on === true && apps.length > 0,
    apps,
    domains,
    always: v.always === true,
  };
}

// Only the native account service can establish the storage partition.
// Never inherit an unscoped allow list from an older build on a shared PC.
let storageKey: string | undefined;
let owner: number | undefined;
let session = 0;
let turn = 0;
const prefix = "factor.advice.";
// A fresh installation has no watch to resume. Check key names only,
// without loading any other account's settings or making a native call.
function hasSavedAdvice() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (
        key?.startsWith(prefix) &&
        /^[a-f0-9]{64}$/.test(key.slice(prefix.length))
      )
        return true;
    }
  } catch {
    // Storage can be disabled. Opening settings still works for this session.
  }
  return false;
}
function loadAdvice(): AdviceConfig {
  try {
    if (storageKey)
      return configOf(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
  } catch {
    /* unavailable or invalid storage */
  }
  return configOf(null);
}
function saveAdvice(config: AdviceConfig) {
  try {
    if (storageKey) localStorage.setItem(storageKey, JSON.stringify(config));
  } catch {
    /* kept for this session */
  }
}

const blank = () => ({
  config: configOf(null),
  watching: false,
  busy: false,
  error: "",
  apps: [] as AdviceProgram[],
  scanning: false,
  scanned: false,
});
export const advice = reactive(blank());
type Reply = {
  settingsKey?: unknown;
  watching?: unknown;
  apps?: unknown;
  review?: unknown;
} | null;
const call = (generation: number, request: Record<string, unknown>) =>
  invoke<Reply>("advice_watch", { generation, request });
function problem(error: unknown) {
  const message = typeof error === "string" ? error : "";
  return message && message.length <= 80 && /[가-힣]/.test(message)
    ? message
    : adviceCopy.request;
}

export function clearAdvice(generation: number) {
  if (owner !== generation) return;
  ++turn;
  ++session;
  owner = undefined;
  storageKey = undefined;
  Object.assign(advice, blank());
}
export async function beginAdvice(
  generation: number,
  source: "settings" | "startup" = "settings",
) {
  if (owner === generation) return;
  if (owner !== undefined) clearAdvice(owner);
  if (!Number.isSafeInteger(generation) || generation <= 0) return;
  if (source === "startup" && !hasSavedAdvice()) return;
  const mine = ++session;
  owner = generation;
  advice.busy = true;
  try {
    const key = (await call(generation, { kind: "status" }))?.settingsKey;
    if (mine !== session) return;
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return;
    storageKey = prefix + key;
    advice.config = loadAdvice();
    if (advice.config.on) await applyAdvice(generation);
  } catch {
    // With no verified partition, never resume a previous watch.
    if (mine === session) advice.error = adviceCopy.request;
  } finally {
    if (mine === session) advice.busy = false;
  }
}
/** Starts or ends the watch to match the saved settings. */
export async function applyAdvice(generation: number) {
  if (generation !== owner) return;
  const mine = ++turn;
  const config = advice.config;
  const wanted = config.on && config.apps.length > 0;
  advice.busy = true;
  advice.error = "";
  try {
    const reply = await call(
      generation,
      wanted
        ? {
            kind: "start",
            apps: config.apps.map((app) => app.file),
            domains: config.domains,
            always: config.always,
          }
        : { kind: "stop" },
    );
    if (mine !== turn) return;
    advice.watching = reply?.watching === true;
    if (wanted && !advice.watching) advice.error = adviceCopy.failed;
  } catch (error) {
    if (mine !== turn) return;
    advice.watching = false;
    advice.error = problem(error);
  } finally {
    if (mine === turn) advice.busy = false;
  }
}
export async function changeAdvice(
  generation: number,
  patch: Partial<AdviceConfig>,
) {
  if (generation !== owner || advice.busy) return;
  advice.config = configOf({ ...advice.config, ...patch });
  saveAdvice(advice.config);
  await applyAdvice(generation);
}
export async function scanApps(generation: number) {
  if (generation !== owner) return;
  const mine = session;
  advice.scanning = true;
  try {
    const reply = await call(generation, { kind: "apps" });
    if (mine !== session) return;
    advice.apps = Array.isArray(reply?.apps)
      ? reply.apps.flatMap(programOf)
      : [];
    advice.scanned = true;
  } catch (error) {
    if (mine === session) advice.error = problem(error);
  } finally {
    if (mine === session) advice.scanning = false;
  }
}
export async function checkAdvice(
  generation: number,
  input: string,
): Promise<AdviceReview | null> {
  if (generation !== owner) return null;
  const mine = session;
  try {
    const reply = await call(generation, {
      kind: "check",
      text: input.slice(0, 8000),
      domains: advice.config.domains,
    });
    return mine === session ? reviewOf(reply?.review) : null;
  } catch (error) {
    if (mine === session) advice.error = problem(error);
    return null;
  }
}

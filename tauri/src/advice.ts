// 설정 › 메티스라이브 (advice mode). The allow list, the company domains and
// the wish to see every result stay in this PC's storage; the watch itself
// runs in the Rust side, which reads the screen only in the allowed
// programs and keeps nothing it read. Reviews come from rules on this PC.
// A separate opt-in per account and destination is required for a model
// opinion. The actual selection is sent only on a deliberate user gesture.
import { claudeModels, type ClaudeModel } from "./claude-models";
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
export type AdviceModel = "factor" | ClaudeModel;
export type AdviceProvider = "FACTOR" | "Claude Code";
export const providerOf = (model: AdviceModel): AdviceProvider =>
  model === "factor" ? "FACTOR" : "Claude Code";
/** Where the requested opinion stands on a card. */
export type AdviceOpinion =
  | { state: "ask" }
  | { state: "asking" }
  | { state: "answer"; lines: { text: string; rows: number }[] }
  | { state: "failed"; why: string };
export type AdviceCard = {
  app: string;
  review: AdviceReview;
  opinion?: AdviceOpinion;
  provider?: AdviceProvider;
};
export type AdviceProgram = { file: string; name: string };
export type AdviceConfig = {
  on: boolean;
  apps: AdviceProgram[];
  domains: string[];
  always: boolean;
  opinion: boolean;
  model: AdviceModel;
};

export const adviceCopy = {
  title: "메티스라이브",
  lead: (opinion: boolean) =>
    "PC 실시간 조언은 허용한 앱에서 클릭하거나 드래그한 주변 글을 검토합니다. 비밀번호 칸은 제외합니다. " +
    (opinion
      ? "글 검토를 요청하면 선택한 글만 보냅니다."
      : "읽은 글은 이 PC에서만 처리하며 저장하거나 전송하지 않습니다."),
  mode: "실시간 조언",
  state: { on: "켜짐", off: "꺼짐", failed: "시작 실패" },
  onAbout: (n: number, always: boolean) =>
    "앱 " +
    n +
    "개에서 클릭 · 드래그 검토 · " +
    (always ? "결과 항상 표시" : "위험 · 주의만 카드로 알림"),
  offAbout: "켜면 아래 앱에서 클릭 · 드래그한 글을 이 PC에서 검토",
  needApps: "검토할 앱을 먼저 추가하세요",
  turnOn: "켜기",
  turnOff: "끄기",
  retry: "다시 켜기",
  consent: (opinion: boolean) =>
    "허용한 앱의 글을 이 PC에서만 검토합니다. 같은 계정으로 이 PC에 다시 로그인하면 자동으로 켜집니다. " +
    (opinion
      ? "모델 의견을 누를 때만 선택한 글을 보냅니다. "
      : "읽은 글은 저장하거나 전송하지 않습니다. ") +
    "언제든 끌 수 있습니다.",
  cancel: "취소",
  applied: "허용한 앱",
  appliedEmpty: "추가한 앱 없음 · 아래에서 메일 · 업무 앱 추가",
  available: "추가할 수 있는 앱",
  availableEmpty: "더 추가할 앱 없음 · 앱을 연 뒤 다시 찾기",
  scanning: "열린 앱 찾는 중",
  rescan: "다시 찾기",
  rescanTitle: "지금 열려 있는 앱 다시 찾기",
  add: "추가",
  full: "허용한 앱은 20개까지",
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
  opinion: "선택한 글 검토",
  opinionAbout: "드래그한 글이나 시험 문구를 직접 보낼 때만 모델이 검토합니다.",
  opinionNeeds: "연결 필요",
  opinionNeedsAbout: "Claude Code 연결을 확인하거나 검토 모델을 변경하세요.",
  opinionConnect: "Claude Code 연결",
  opinionConsent: (model: AdviceModel) =>
    (model === "factor"
      ? "FACTOR 공통 Claude API로"
      : "본인 Claude Code의 " +
        claudeModels.find((m) => m.id === model)?.label +
        "로") +
    " 선택한 글을 보냅니다. 숫자는 가리며 이름 등 다른 개인정보는 포함될 수 있습니다. 검토할 때마다 해당 계정의 사용량이 차감됩니다.",
  askNote: "선택한 글만 전송",
  asking: "검토 중",
  trial: "시험해 보기",
  trialHint: "검토할 문구",
  trialPlaceholder:
    "예: 거래처 결제 계좌가 변경되었습니다. 오늘 중 새 계좌로 송금 부탁드립니다.",
  check: "이 PC에서 검토",
  checking: "검토 중",
  none: "이 PC의 기준에서 특이 사항을 찾지 못했습니다.",
  footer: "이 PC에서만 검토 · 누르면 닫힘",
  footerAsk: "PC 검토 결과 · 의견 요청 외 영역을 누르면 닫힘",
  footerAnswer: "모델 의견은 참고용입니다 · 누르면 닫힘",
  level: { risk: "위험", caution: "주의", note: "참고" } as Record<
    AdviceLevel,
    string
  >,
  failed: "메티스라이브를 시작하지 못했습니다. 다시 켜 주세요.",
  request: "메티스라이브 요청 실패 · 다시 시도",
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
/** The opinion as the Rust side sends it, or null for anything else. */
export function opinionOf(value: unknown): AdviceOpinion | null {
  const { state, lines, why } = (value ?? {}) as Record<string, unknown>;
  if (state === "ask" || state === "asking") return { state };
  if (state === "failed" && text(why, 80) && why) return { state, why };
  return state === "answer" &&
    Array.isArray(lines) &&
    lines.length > 0 &&
    lines.length <= 4 &&
    lines.every(
      (line) =>
        text(line?.text, 100) &&
        line.text &&
        (line.rows === 1 || line.rows === 2),
    )
    ? { state, lines: lines.map(({ text, rows }) => ({ text, rows })) }
    : null;
}
/** What the card page is given: the program, the review and the opinion. */
export function cardOf(value: unknown): AdviceCard | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { app, review, opinion, provider } = value as Record<string, unknown>;
  const checked = reviewOf(review);
  if (!text(app, 80) || !checked) return null;
  if (opinion === undefined || opinion === null)
    return { app, review: checked };
  if (provider !== "FACTOR" && provider !== "Claude Code") return null;
  const asked = opinionOf(opinion);
  return asked && { app, review: checked, opinion: asked, provider };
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
  const model =
    v.model === "factor"
      ? "factor"
      : claudeModels.find((m) => m.id === v.model)?.id;
  return {
    on: v.on === true && apps.length > 0,
    apps,
    domains,
    always: v.always === true,
    opinion: v.opinion === true && model !== undefined,
    model: model ?? "factor",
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
  /** This login's Claude Code is connected; null until the Rust side said. */
  claude: null as boolean | null,
});
export const advice = reactive(blank());
type Reply = {
  claude?: unknown;
  settingsKey?: unknown;
  watching?: unknown;
  apps?: unknown;
  review?: unknown;
  opinion?: unknown;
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
    const status = await call(generation, { kind: "status" });
    const key = status?.settingsKey;
    if (mine !== session) return;
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return;
    if (!advice.scanned) advice.claude = status?.claude === true;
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
            ...(config.opinion && { opinion: true, model: config.model }),
          }
        : { kind: "stop" },
    );
    if (mine !== turn) return;
    if (typeof reply?.claude === "boolean") advice.claude = reply.claude;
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
  // Never carry a grant to a different model, even in a single compound patch.
  const next = configOf({ ...advice.config, ...patch });
  if (
    next.model !== advice.config.model ||
    (next.model !== "factor" && patch.opinion === true && !advice.claude)
  )
    next.opinion = false;
  advice.config = next;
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
    advice.claude = reply?.claude === true;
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
export type AdviceResult = Pick<AdviceCard, "review" | "opinion" | "provider">;
export async function reviewSelection(
  generation: number,
  input: string,
  model?: AdviceModel,
  current: () => boolean = () => true,
): Promise<AdviceResult | null> {
  if (generation !== owner || !current() || !input.trim()) return null;
  if (
    model !== undefined &&
    (!advice.config.opinion ||
      model !== advice.config.model ||
      (model !== "factor" && !advice.claude) ||
      input.length > 8000)
  )
    return null;
  const mine = session;
  const valid = () =>
    mine === session &&
    current() &&
    (model === undefined ||
      (advice.config.opinion && model === advice.config.model));
  advice.error = "";
  try {
    const reply = await call(generation, {
      kind: "check",
      text: input.slice(0, 8000),
      domains: advice.config.domains,
      ...(model !== undefined && { model }),
    });
    if (!valid()) return null;
    const review = reviewOf(reply?.review);
    if (!review) {
      advice.error = adviceCopy.request;
      return null;
    }
    if (!model) return { review };
    const opinion = opinionOf(reply?.opinion);
    if (model !== "factor" && typeof reply?.claude === "boolean")
      advice.claude = reply.claude;
    return {
      review,
      provider: providerOf(model),
      opinion:
        opinion?.state === "answer" || opinion?.state === "failed"
          ? opinion
          : {
              state: "failed",
              why: "모델 의견을 받지 못해 PC 검토 결과만 표시합니다.",
            },
    };
  } catch (error) {
    if (valid()) advice.error = problem(error);
    return null;
  }
}

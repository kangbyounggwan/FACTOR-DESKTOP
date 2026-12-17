// API 공급자: the user's own AI API in AI 공급자 계정, an OpenAI-compatible
// address such as MonoGPT's MonoRouter. FACTOR keeps the address and the
// model list; the key goes to the Rust side once, sealed there for this
// Windows user and FACTOR account, and never comes back to this screen. The
// chat box asks it through `api_chat`, only from the user's send.
import { Channel, invoke } from "@tauri-apps/api/core";
import { ref } from "vue";
import { chatProblem, createClaudeChat, type ChatProblem } from "./agent-link";
import type { ClaudeClient, Turn } from "./harness-contract";

export type ApiProvider = {
  id: string;
  name: string;
  base: string;
  models: string[];
  checkedAt: number;
  hasKey: boolean;
};
export type ApiRequest =
  | { kind: "list" }
  | {
      kind: "save";
      id?: string;
      name: string;
      base: string;
      key?: string;
      models?: string[];
    }
  | { kind: "refresh"; id: string }
  | { kind: "remove"; id: string };
type ApiStatus = { providers: ApiProvider[] };

/** Every phrase of the API 공급자 screens, in one place. */
export const apiCopy = {
  // The row that adds one, among what can still be connected.
  addTitle: "API 공급자 추가",
  addDetail:
    "MonoGPT(MonoRouter) 등 OpenAI 호환 API 키로 GPT · Claude · Gemini 사용 · 키는 이 PC에 암호화 보관",
  add: "추가",
  full: "API 공급자는 4개까지",
  save: "연결 확인 후 저장",
  saving: "연결 확인 중",
  cancel: "취소",
  refresh: "모델 다시 읽기",
  remove: "삭제",
  removeAsk: (name: string) =>
    name + " 삭제 · 이 PC에 보관한 주소 · 키 · 모델 목록도 삭제",
  removeTitle: "이 PC에 보관한 주소 · 키 · 모델 목록 삭제",
  rekey: "키 바꾸기",
  more: (name: string) => name + " 더보기",
  edit: "설정 변경",
  label: {
    name: "이름",
    base: "API 주소",
    key: "API 키",
    keep: "비워 두면 지금 키 유지",
    models: "모델",
    modelsHint: "비워 두면 API에서 목록 읽기 · 직접 입력은 쉼표로 구분",
  },
  preset: { name: "MonoGPT", base: "https://monogpt.kr/api/monorouter/v1" },
  connected: "연결됨",
  models: (n: number) => "모델 " + n.toLocaleString() + "개",
  source: (name: string, model: string) => name + " · " + model,
  group: (name: string) => name + " (API)",
  groupDetail: "내 API 키로 답변 · 이 대화창에서 사용",
  prompt: (name: string) => name + "에 질문 · 내 API 키로 답변",
  composerHint: (name: string) =>
    "질문은 " + name + " API로 전송 · 답변은 이 대화에 표시",
};

/** Settings and chat refusals, as lines. Only known codes reach the
 * screen, and the API's own words only after the Rust side cleaned them. */
const lines: Record<string, string> = {
  API_OFF: "이 FACTOR 버전에서 사용 중지",
  API_NAME: "이름 확인 · 40자까지",
  API_ADDRESS: "API 주소 확인 · https 주소만",
  API_KEY_FORMAT: "API 키 형식 확인",
  API_KEY: "API 키 확인 필요 · AI 공급자 계정에서 키 다시 등록",
  API_MODELS: "모델 목록을 읽지 못함 · 모델 직접 입력",
  API_MODEL: "목록에 없는 모델 · 입력창 메뉴에서 다시 선택",
  API_FULL: "API 공급자는 4개까지",
  API_GONE: "API 공급자 없음 · AI 공급자 계정에서 다시 추가",
  API_NETWORK: "API 서버 연결 실패 · 주소 · 네트워크 확인",
  API_LIMIT: "API 사용 한도 도달 · 잠시 후 다시 시도",
  API_REQUEST: "API 요청 거절 · 모델 · 주소 확인",
  API_SERVER: "API 서버 오류 · 잠시 후 다시 시도",
  API_BROKEN: "API 답변 수신 실패 · 다시 시도",
  API_LONG: "답변 길이 한도 도달 · 범위를 줄여 다시 질문",
  API_INPUT: "질문 형식 확인 · 4,000자까지",
  API_BUSY: "이전 답변 대기 중 · 끝난 뒤 다시 질문",
  API_CANCELLED: "답변 생성 중단",
  API_FILES: "저장 실패 · 다시 시도",
  API_STATE: "상태 확인 실패 · 다시 시도",
  FACTOR_SESSION_EXPIRED: "FACTOR 로그인 확인 필요 · 다시 시도",
};
/** What AI 공급자 계정 settles: the key, or the provider itself. */
const setup = new Set(["API_KEY", "API_GONE", "API_OFF"]);
const plain = (text: string) => {
  const line = text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...line].length > 300 ? [...line].slice(0, 299).join("") + "…" : line;
};
export function apiError(e: unknown) {
  if (typeof e === "string" && e.startsWith("API_SAID:")) {
    const said = plain(e.slice("API_SAID:".length));
    if (said) return "API · " + said;
  }
  return typeof e === "string" && Object.hasOwn(lines, e)
    ? lines[e]
    : lines.API_STATE;
}
export function apiProblem(e: unknown): ChatProblem {
  const code = typeof e === "string" ? e : "";
  return {
    line: code.startsWith("API_SAID:")
      ? apiError(code)
      : Object.hasOwn(lines, code)
        ? lines[code]
        : lines.API_BROKEN,
    setup: setup.has(code),
    cancelled: code === "API_CANCELLED",
  };
}

// ── The providers, shared by AI 공급자 계정 and the composer's menu ──
export const apiList = ref<ApiProvider[]>([]);
export const apiProviders = (generation: number, request: ApiRequest) =>
  invoke<ApiStatus>("api_providers", { generation, request });
function keepList(status: ApiStatus | null | undefined) {
  if (status && Array.isArray(status.providers))
    apiList.value = status.providers;
  return apiList.value;
}
export async function loadApis(generation: number) {
  try {
    return keepList(await apiProviders(generation, { kind: "list" }));
  } catch {
    return apiList.value;
  }
}
/** The model ids a user typed: split on commas and new lines, trimmed,
 * without repeats. The Rust side checks each again. */
export function typedModels(text: string) {
  return [
    ...new Set(
      text
        .split(/[,\n]/)
        .map((m) => m.trim())
        .filter(Boolean),
    ),
  ];
}
export type ApiForm = {
  id?: string;
  name: string;
  base: string;
  key: string;
  models: string;
};
/** One action of the settings screen; the error is a line to show. */
export async function changeApis(
  generation: number,
  request: ApiRequest,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    keepList(await apiProviders(generation, request));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: apiError(e) };
  }
}
export function saveRequest(form: ApiForm): ApiRequest {
  const models = typedModels(form.models);
  return {
    kind: "save",
    ...(form.id ? { id: form.id } : {}),
    name: form.name.trim(),
    base: form.base.trim(),
    ...(form.key.trim() ? { key: form.key.trim() } : {}),
    ...(models.length ? { models } : {}),
  };
}

// ── The model picked in the composer's menu, when it is an API's ──
export type ApiPick = { provider: string; model: string };
const pickKey = "factor.api-pick";
function savedPick(): ApiPick | null {
  try {
    const value = JSON.parse(localStorage.getItem(pickKey) ?? "null");
    return value &&
      typeof value.provider === "string" &&
      typeof value.model === "string"
      ? { provider: value.provider, model: value.model }
      : null;
  } catch {
    return null;
  }
}
/** The API model that answers instead of Claude Code, or none. */
export const apiPick = ref<ApiPick | null>(savedPick());
export function pickApi(pick: ApiPick | null) {
  apiPick.value = pick;
  try {
    if (pick) localStorage.setItem(pickKey, JSON.stringify(pick));
    else localStorage.removeItem(pickKey);
  } catch {
    // The pick holds for this start of FACTOR.
  }
}
/** The picked API model, while its provider and model are still listed. */
export function pickedApi() {
  const pick = apiPick.value;
  const provider = pick && apiList.value.find((p) => p.id === pick.provider);
  return provider && pick && provider.models.includes(pick.model)
    ? { provider, model: pick.model }
    : null;
}

// ── The chat box: the user's own AI account, Claude Code or an API ──
type Pair = { question: string; answer: string };
/** The pairs an API conversation goes on with, at most the six last and
 * 16,000 characters, as FACTOR's own chat sends them. */
export function nextHistory(history: Pair[], pair: Pair) {
  const next = [
    ...history,
    {
      question: pair.question.slice(0, 4000),
      answer: pair.answer.slice(0, 8192),
    },
  ].slice(-6);
  while (
    next.length &&
    next.reduce((n, p) => n + p.question.length + p.answer.length, 0) > 16000
  )
    next.shift();
  return next;
}
/** The client the harness gets for the "account" source: the picked API
 * model when there is one, else the user's own Claude Code. */
export function createAccountChat(
  generation: number,
  // Company data on for Claude, with a company that opens reads to it.
  reads: () => boolean = () => false,
): ClaudeClient & { name(t: Turn): string } {
  const claude = createClaudeChat(generation);
  const histories = new Map<string, Pair[]>();
  const viaApi = new Set<string>();
  const viaClaude = new Set<string>();
  const once = (ids: Set<string>, id: string) => {
    ids.add(id);
    if (ids.size > 64) ids.delete(ids.values().next().value!);
  };
  return {
    // Who answers the turn, for its status lines: known once it was asked,
    // and before that the pick it is about to be asked with.
    name: (t) =>
      viaApi.has(t.id)
        ? (t.via ?? "API").split(" · ")[0]
        : viaClaude.has(t.id)
          ? "Claude"
          : (pickedApi()?.provider.name ?? "Claude"),
    // Only Claude Code reads company data; an API answers without it.
    reads: () => !pickedApi() && reads(),
    async ask(t, conversation, delta, read) {
      const picked = pickedApi();
      if (!picked) {
        once(viaClaude, t.id);
        t.via = undefined;
        return claude.ask(t, conversation, delta, { reads: reads(), read });
      }
      once(viaApi, t.id);
      t.via = apiCopy.source(picked.provider.name, picked.model);
      const key = picked.provider.id + ":" + conversation;
      const sink = new Channel<string>();
      let active = true;
      sink.onmessage = (value) => {
        if (active && typeof value === "string" && value.length <= 16384)
          delta(value);
      };
      try {
        const reply = await invoke<{
          text?: unknown;
          unshared?: unknown;
        } | null>("api_chat", {
          generation,
          input: {
            id: t.id,
            provider: picked.provider.id,
            model: picked.model,
            question: t.question,
            history: histories.get(key) ?? [],
            // The run whose result goes with the question, once the user
            // allows it in FACTOR's Windows prompt for this conversation.
            ...(t.share
              ? {
                  run: t.share,
                  conversation,
                  offset: -new Date().getTimezoneOffset(),
                }
              : {}),
          },
          sink,
        });
        const text = reply?.text;
        if (typeof text !== "string" || !text.trim() || text.length > 131072)
          throw "API_BROKEN";
        histories.set(
          key,
          nextHistory(histories.get(key) ?? [], {
            question: t.question,
            answer: text,
          }),
        );
        if (histories.size > 30)
          histories.delete(histories.keys().next().value!);
        return reply?.unshared === true ? { text, unshared: true } : { text };
      } finally {
        active = false;
      }
    },
    stop: (id) =>
      viaApi.has(id)
        ? invoke<void>("api_chat_stop", { generation, id }).then(() => {})
        : claude.stop(id),
    problem: (e) =>
      typeof e === "string" && e.startsWith("API_")
        ? apiProblem(e)
        : chatProblem(e),
  };
}

/** The models a Claude answer may ask for, by their full names: the same
 * closed list the Rust side takes. */
export type ClaudeModel =
  | "claude-opus-5-5"
  | "claude-fable-5-2"
  | "claude-sonnet-5-5"
  | "claude-haiku-5-5"
  | "claude-fable-5-1"
  | "claude-haiku-4-5";
export type ClaudeModelInfo = {
  id: ClaudeModel;
  label: string;
  detail: string;
  /** Takes an effort level; Haiku 4.5 does not. */
  effort: boolean;
};
export const claudeModels: ClaudeModelInfo[] = [
  {
    id: "claude-opus-5-5",
    label: "Opus 5.5",
    detail: "깊은 분석 · 기본",
    effort: true,
  },
  {
    id: "claude-fable-5-2",
    label: "Fable 5.2",
    detail: "가장 강한 모델 · 사용 한도 작음",
    effort: true,
  },
  {
    id: "claude-sonnet-5-5",
    label: "Sonnet 5.5",
    detail: "빠른 업무 답변",
    effort: true,
  },
  {
    id: "claude-haiku-5-5",
    label: "Haiku 5.5",
    detail: "짧은 답변 · 가장 빠름",
    effort: true,
  },
  {
    id: "claude-fable-5-1",
    label: "Fable 5.1",
    detail: "이전 Fable",
    effort: true,
  },
  {
    id: "claude-haiku-4-5",
    label: "Haiku 4.5",
    detail: "이전 Haiku · 생각 수준 없음",
    effort: false,
  },
];

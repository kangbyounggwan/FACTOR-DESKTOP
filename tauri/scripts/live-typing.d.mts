import type { ComputedRef } from "vue";
export const MAX_REVEAL_MS: number;
export function createReveal(write: (part: string, typing: boolean) => void): {
  set: (next: string, immediate?: boolean) => void;
  flush: () => void;
  stop: () => void;
};
export function useTypingReveal(
  getText: () => string,
  options?: { instant?: () => boolean },
): {
  visible: ComputedRef<string>;
  typing: ComputedRef<boolean>;
  flush: () => void;
};

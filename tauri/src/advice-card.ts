// The page of the 메티스라이브 card. It calls no command: the Rust side hands it
// each review through `window.__factorAdvice`, and keeps the last one in
// `window.__factorPending` for a page that loads after it was sent.
import { createApp, reactive } from "vue";
import AdviceCard from "./AdviceCard.vue";
import { cardOf, type AdviceCard as Card } from "./advice";
import "./style.css";

const state = reactive<{ card: Card | null; seen: number }>({
  card: null,
  seen: 0,
});
function take(value: unknown) {
  if (value === null) {
    state.card = null;
    return;
  }
  const card = cardOf(value);
  if (!card) return;
  state.card = card;
  state.seen++;
}
const host = window as Window & {
  __factorAdvice?: (value: unknown) => void;
  __factorPending?: unknown;
  __factorMeasure?: (width: number, limit: number) => number[] | null;
  __factorHit?: (x: number, y: number) => boolean;
};
host.__factorHit = (x, y) => {
  const scale = window.devicePixelRatio || 1;
  const row = document
    .elementFromPoint(x / scale, y / scale)
    ?.closest('[data-testid="advice-opinion"]');
  return (
    !!state.card?.provider &&
    !!row?.matches('[data-state="ask"], [data-state="asking"]')
  );
};
// Only the native host reads this. No new IPC permission for the floating
// window. Measure the rendered text with the actual WebView font and zoom.
host.__factorMeasure = (width, limit) => {
  const box = document.querySelector<HTMLElement>(".advice-card .review");
  if (!box || !state.card) return null;
  const scale = window.devicePixelRatio || 1;
  const cssWidth = Math.min(width, Math.floor(limit / scale));
  box.style.width = cssWidth + "px";
  box.dataset.measuring = "";
  try {
    return [
      Math.ceil(cssWidth * scale),
      Math.ceil((box.getBoundingClientRect().height + 2) * scale),
    ];
  } finally {
    delete box.dataset.measuring;
    box.style.removeProperty("width");
  }
};
host.__factorAdvice = take;
if (host.__factorPending) take(host.__factorPending);
createApp(AdviceCard, { state }).mount("#advice");

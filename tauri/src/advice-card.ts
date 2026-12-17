// The page of the 화면 조언 card. It calls no command: the Rust side hands it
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
  const card = cardOf(value);
  if (!card) return;
  state.card = card;
  state.seen++;
}
const host = window as Window & {
  __factorAdvice?: (value: unknown) => void;
  __factorPending?: unknown;
};
host.__factorAdvice = take;
if (host.__factorPending) take(host.__factorPending);
createApp(AdviceCard, { state }).mount("#advice");

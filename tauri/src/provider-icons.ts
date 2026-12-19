// The marks of the AI accounts FACTOR names: FACTOR's own, Claude, OpenAI
// for GPT and Codex, and MonoGPT. Bundled files from src/service-icons
// (sources in SOURCES.txt), never fetched: they only say whose model it is.
import { serviceIcons } from "./service-icons";

export const providerIcons = {
  factor: serviceIcons.factory,
  claude: serviceIcons.claude,
  codex: serviceIcons.openai,
  openai: serviceIcons.openai,
  monogpt: serviceIcons.monogpt,
};
/** An API's mark, by its address: MonoGPT's for monogpt.kr, else none. */
export function apiIcon(base: string) {
  try {
    const host = new URL(base).hostname.toLowerCase();
    return host === "monogpt.kr" || host.endsWith(".monogpt.kr")
      ? providerIcons.monogpt
      : "";
  } catch {
    return "";
  }
}
/** A model's family mark inside an API's list: Claude's and GPT's models,
 * also when the id names its vendor first ("openai/gpt-5"). */
export function modelIcon(model: string) {
  const id = model.toLowerCase().replace(/^[\w.-]+\//, "");
  if (id.startsWith("claude")) return providerIcons.claude;
  if (/^(?:gpt|chatgpt|o\d)/.test(id)) return providerIcons.openai;
  return "";
}

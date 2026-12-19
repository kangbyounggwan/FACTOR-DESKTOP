// The standalone shell also builds without a Report checkout. report-title.mjs
// is the unmodified report-web/src/lib/chat/conversationTitle.js at the pinned
// revision. The parity test checks the copy whenever Report is bootstrapped.
import { compactConversationTitle } from "./report-title.mjs";

// Keep both the user's explicit name and its subject. Do not infer a name
// from an answer, an example in another thread, or the company's data.
function namedSubject(sentence) {
  const named =
    /^(.{1,100})(?:을|를)\s+(.{1,48}?)이?라(?:고)?\s*(?:부를게요?|부르자|불러(?:\s*(?:줘|주세요))?)$/u.exec(
      sentence,
    );
  if (!named) return;
  const topic = named[1].replace(/^가상의\s+/u, "").trim();
  const name = named[2].replace(/^["'‘“]|["'’”]$/gu, "").trim();
  if (!name || !topic) return;
  if (topic.includes(name)) return topic;
  return name + " " + topic;
}

export function conversationTitle(question) {
  const text = question
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^안녕하세요[.!?。~,，]+\s*(?=[\p{L}\p{N}])/u, "");
  const first = text.split(/[.!?。](?:\s+|$)/u, 1)[0];
  const compact = compactConversationTitle(namedSubject(first) ?? text);
  // An isolated greeting with repeated punctuation can lose all its words.
  if (/^\p{P}+$/u.test(compact) && Array.from(text).length <= 28) return text;
  return compact;
}

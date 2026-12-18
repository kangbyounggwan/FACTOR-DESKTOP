/** Bound the permitted conversation for transport. Never use this helper
 * to decide whether a turn can be shared. Check the unabridged input first. */
type Pair = { question: string; answer: string };
const OMIT = "\n[…]\n";
const word = /[\p{L}\p{N}]{2,}/gu;

function excerpt(text: string, limit: number, query: string) {
  if (text.length <= limit) return text;
  // Preserve the ends, plus the best matching middle passage. Keep exact
  // original text, in order, with explicit breaks. Indices are UTF-16 units.
  const room = limit - 2 * OMIT.length;
  const block = Math.floor(room / 3);
  const head = block;
  const tail = text.length - (room - 2 * block);
  const terms = new Set(
    (query.toLowerCase().match(word) ?? [])
      .slice(0, 48)
      .map((s) => s.slice(0, 48)),
  );
  let at = Math.floor((text.length - block) / 2);
  let best = 0;
  for (
    let i = head;
    i + block <= tail;
    i += Math.max(1, Math.floor(block / 2))
  ) {
    const chunk = text.slice(i, i + block);
    const tokens = new Set(chunk.toLowerCase().match(word) ?? []);
    let score = /[\d“”‘’「」]/u.test(chunk) ? 1 : 0;
    for (const key of terms) {
      if (tokens.has(key)) score += 4;
      else if (/^[가-힣]{3,}$/u.test(key) && chunk.includes(key.slice(0, -1)))
        score++;
    }
    if (score > best) {
      best = score;
      at = i;
    }
  }
  // Never turn a partial identifier (including digits, signs or a decimal
  // point) into a different item at either edge of an excerpt.
  const span = (a: number, b: number) => {
    const part = /[a-zA-Z\d_.,:+/%-]/u;
    if (a > 0 && /[\udc00-\udfff]/u.test(text[a])) a++;
    if (b < text.length && /[\ud800-\udbff]/u.test(text[b - 1])) b--;
    if (a > 0 && part.test(text[a - 1])) {
      while (a < b && part.test(text[a])) a++;
    }
    if (b < text.length && part.test(text[b])) {
      while (b > a && part.test(text[b - 1])) b--;
    }
    return text.slice(a, b);
  };
  // Join adjacent passages before checking their boundaries. Otherwise a
  // complete numeric value at the seam could be lost for no reason.
  if (at === head) {
    return (
      span(0, head + block + OMIT.length) +
      OMIT +
      span(tail, text.length)
    ).trim();
  }
  if (at + block === tail) {
    return (span(0, head) + OMIT + span(at - OMIT.length, text.length)).trim();
  }
  const middle = span(at, at + block);
  return (
    span(0, head) +
    OMIT +
    (middle ? middle + OMIT : "") +
    span(tail, text.length)
  ).trim();
}

/** Keep a suffix of pairs, reserve space for earlier user requests, then
 * spend the remaining room on answers from newest to oldest. */
export function fitHistory(pairs: Pair[], query = "", budget = 16000): Pair[] {
  const chosen: Pair[] = [];
  let room = budget;
  for (let i = pairs.length - 1; i >= 0 && chosen.length < 6; i--) {
    const p = pairs[i];
    const question = excerpt(p.question, 4000, query);
    const reserved = question.length + Math.min(320, p.answer.length);
    if (reserved > room) break;
    chosen.unshift({ question, answer: p.answer });
    room -= reserved;
  }
  for (let i = chosen.length - 1; i >= 0; i--) {
    const p = chosen[i];
    room += Math.min(320, p.answer.length);
    p.answer = excerpt(p.answer, Math.min(room, 8192), query);
    room -= p.answer.length;
  }
  return chosen;
}

export function apiHistory(pairs: Pair[], query: string) {
  // Keep the full authorised window when the task depends on exact text.
  const exact =
    /원문|전문|그대로|통째|빠짐없이|전체|전부|모두|모든|누락|빠뜨리|요약|번역|인용|다듬|재작성|다시\s*쓰|바꿔|건수|합[계산]|평균|누계|총[계량액]|최[대소고저]|순위|정렬|몇\s*(?:개|건|줄|행)|\b(?:verbatim|entire|exact|all|each|translate|summari[sz]e|rewrite|quote|sum|total|count|average|rank|sort)\b/iu;
  const floor = pairs
    .slice(-6)
    .reduce(
      (n, p) =>
        n + Math.min(4000, p.question.length) + Math.min(400, p.answer.length),
      0,
    );
  return fitHistory(
    pairs,
    query,
    exact.test(query) ? 16000 : Math.min(16000, Math.max(floor, 5600)),
  );
}

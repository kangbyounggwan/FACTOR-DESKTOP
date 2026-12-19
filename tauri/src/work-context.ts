import { z } from "zod";
import { choiceText } from "./legacy-schema.mjs";
import {
  exampleActive,
  illustrative,
  independent,
  profileOnly,
} from "./example-context";
import type { Thread, Turn } from "./harness-contract";
import type { Skill } from "./skills/model";
import type { Knowledge } from "./skills/knowledge";

// Nothing in this module grants access to a tool or upgrades an account.
export function shareable(s: string, limit = 380) {
  return (
    choiceText(s, limit) &&
    !/@|(?:\d[ -]?){9}|-----BEGIN|github_pat_|passcode|비밀키|개인키|주민\s*등록\s*번호|카드\s*번호|신용카드\s*정보|인증\s*토큰|(?:^|\s)[a-z]:[\\/]/iu.test(
      s,
    )
  );
}
const label = (n: number) => z.string().refine((s) => shareable(s, n));
const partition = z.string().regex(/^[a-f0-9]{64}$/);
const scope = z.union([z.literal("personal"), partition]);
const bookmark = z.strictObject({
  scope: partition,
  question: label(200),
});
const fields = {
  topic: label(56),
  condition: label(100),
  rule: label(200).refine((s) => [...s].length >= 4),
};
const proposal = z.strictObject({
  ...fields,
  replaces: z.number().int().min(0).max(8),
});
export const ruleSchema = z.strictObject({
  ...fields,
  id: z.uuid(),
  scope,
  updated: z.number().int().positive().max(8640000000000000),
});
export const snapshotSchema = z.strictObject({
  revision: z.string().max(64),
  data: z.strictObject({
    v: z.literal(1),
    enabled: z.boolean(),
    history: z.boolean(),
    profile: z.boolean(),
    skills: z.boolean(),
    skillScope: partition.optional(),
    bookmarks: z.array(bookmark).max(20).default([]),
    rules: z
      .array(ruleSchema)
      .max(80)
      .refine((a) => new Set(a.map((r) => r.id)).size === a.length),
  }),
});
export const profileSchema = z
  .strictObject({
    scope: partition,
    department: z.string().max(64),
    jobTitle: z.string().max(64),
    personal: z.boolean().optional(),
  })
  .refine((p) => !p.personal || (!p.department && !p.jobTitle))
  .nullable();

export type Profile = z.infer<typeof profileSchema>;
export type Bookmark = z.infer<typeof bookmark>;
export type Rule = z.infer<typeof ruleSchema>;
export type Fields = Pick<Rule, "topic" | "condition" | "rule">;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Preferences = Snapshot["data"];
export type Setting = "enabled" | "profile" | "history" | "skills";
export function usesSkills(data?: Preferences, profile?: Profile) {
  return !!(
    data?.skills &&
    !profile?.personal &&
    profile?.department &&
    data.skillScope === profile.scope
  );
}
export type Suggestion = Fields & {
  scope: string;
  previous?: Rule;
  status: "review" | "saved" | "dismissed";
};
export interface Reference {
  source: "prior" | "skill" | "rule" | "profile";
  text: string;
}
interface Candidate extends Reference {
  rule?: Rule;
}
export interface Recall {
  key: string;
  scope?: string;
  references: Reference[];
  suggest: (value: unknown) => Suggestion | undefined;
}
export type RecallForTurn = (
  question: string,
  history: { question: string }[],
  resuming: boolean,
) => Recall | undefined;

const norm = (s: string) =>
  s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
// Grammatical filler cannot establish a connection to a past conversation.
// There is no menu of jobs, departments or industry-specific keywords here.
const filler =
  /^(?:그거|이거|저거|이걸|그걸|이전|지난번|어떻게|알려|보여|정리|작성|해줘|해주|부탁|줘요|주세요|다시|해요|뭐야|어떤|please|help|show|tell|the|and|for|this|that|with|about|what|how|can|you|my|me|to|of)(?:줘|해|해줘|주세요|줘요|해줘요|해주세(?:요)?|처럼|으로|부터|대로|할까|해볼까)?$/iu;
const words = (s: string) =>
  Array.from(new Set(norm(s).match(/[\p{L}\p{N}]{2,}/gu) || []))
    .filter((w) => !filler.test(w) && !/^\d+$/.test(w))
    .slice(0, 40);
const same = (a: string, b: string) => norm(a) === norm(b);
export const sameQuestion = same;
export const sameCondition = (a: Fields, b: Fields) =>
  same(a.topic, b.topic) && same(a.condition, b.condition);

// Rank only evidence that shares content with the request. This measures
// lexical support, not similarity of people, department popularity or a
// predefined business vocabulary. Handle Korean compounds and suffixes.
function overlap(a: string, b: string) {
  if (a === b) return 1;
  const [s, l] = a.length > b.length ? [b, a] : [a, b];
  if (!/[\p{Script=Hangul}]/u.test(s)) return 0;
  if (l.startsWith(s)) return 0.94;
  if (l.includes(s)) return 0.78;
  let len = 0;
  while (len < s.length && s[len] === l[len]) len++;
  return len >= 2 && len >= s.length * 0.6 ? 0.8 : 0;
}
function rank(items: Candidate[], q: string) {
  const tokens = words(q);
  if (!tokens.length) return [];
  // A rule's action describes what to do once it applies. Shared verbs in
  // that action do not establish that its topic or condition is relevant.
  const documents = items.map((item) =>
    words(
      item.rule ? [item.rule.topic, item.rule.condition].join(" ") : item.text,
    ),
  );
  const hits = documents.map((doc) =>
    tokens.map((t) =>
      doc.reduce((best, d) => Math.max(best, overlap(t, d)), 0),
    ),
  );
  const weight = tokens.map(
    (_, i) =>
      1 +
      Math.log(
        (items.length + 1) / (1 + hits.filter((row) => row[i] > 0).length),
      ),
  );
  return items
    .map((item, i) => {
      const row = hits[i];
      // Matching only the final predicate of two requests does not identify
      // the subject. Never send a conversation just for this resemblance.
      const lastOnly =
        item.source === "prior" &&
        tokens.length > 1 &&
        !row.slice(0, -1).some(Boolean) &&
        overlap(tokens.at(-1)!, documents[i].at(-1) || "") > 0;
      const score = lastOnly
        ? 0
        : row.reduce((n, value, j) => n + value * weight[j], 0);
      return { item, score };
    })
    .filter((a) => a.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((a) => a.item);
}
function ruleText(r: Fields) {
  return [r.topic, r.condition, r.rule].join(" · ");
}
// A request to recover the previous question can be meaningful without
// repeating any subject words. Restrict this to explicit, unqualified recall.
export function asksForLastQuestion(q: string) {
  const line = norm(q)
    .replace(/[?.!…]+$/u, "")
    .trim();
  if (
    /^(?:what (?:was my (?:last|previous) question|did i ask (?:you )?(?:last|before|last time))|(?:show|repeat|recall) my (?:last|previous) question)$/u.test(
      line,
    )
  )
    return true;
  const request = line
    .replace(/\s+/gu, "")
    .replace(/^(?:내가|제가|내|제)/u, "");
  const when =
    /^(?:최근|마지막|바로전|이전|지난번?|저번|아까|방금)(?:대화)?(?:에서|에|으로|의)?/u;
  if (!when.test(request)) return false;
  const rest = request
    .replace(when, "")
    .replace(/^(?:내가|제가|내|제)?(?:한|했던|남긴|무슨|어떤)?/u, "");
  return (
    /^(?:질문|요청)(?:은|이|을|내용|한게)?(?:다시)?(?:뭐(?:야|였지|였어|였나요)?|알려줘|보여줘|기억해|말해줘|이었지)?$/u.test(
      rest,
    ) ||
    /^(?:뭘|뭐라고|뭐)(?:물어봤|물었|질문했|요청했)(?:지|어|나요|었지)?$/u.test(
      rest,
    )
  );
}
export function asksForProfile(query: string) {
  return /(?:내(?:가)?|저(?:는|희|의)?|제|우리|나의?|나는|본인|현재|로그인한)\s*(?:속한|무슨|어느|어떤)?\s*(?:소속|부서|직무|직책|팀|역할)|(?:부서|직무|소속|직책)\s*(?:이름|기준|에\s*맞|알려|뭐|어디)|\b(?:my|our)\s+(?:team|department|role|job title)\b/iu.test(
    norm(query),
  );
}
function priorTurn(t: Turn, scope: string) {
  return (
    t.contextScope === scope &&
    t.source === "factor" &&
    t.phase === "done" &&
    !t.enterprise &&
    !t.scheduling &&
    !t.approval &&
    !t.skill &&
    !t.preview &&
    !t.taskAction &&
    !t.needsConnector &&
    !t.seohan &&
    !t.clarifiedBy &&
    !t.clarification &&
    !t.learning &&
    shareable(t.question, 200)
  );
}
// A later correction vetoes all preceding turns. Only a standalone request
// in the same user scope can start a new segment after the last example.
function reusable(thread: Thread, scope: string) {
  if (thread.target && thread.target !== "factor") return [];
  let start = 0;
  for (let i = 0; i < thread.turns.length; i++) {
    const t = thread.turns[i];
    if (illustrative(t.question)) start = -1;
    else if (start < 0 && priorTurn(t, scope) && independent(t.question))
      start = i;
  }
  return start < 0 ? [] : start ? thread.turns.slice(start) : thread.turns;
}
export function rememberableTurns(thread: Thread, scope?: string) {
  return new Set(
    scope
      ? reusable(thread, scope).filter(
          (t) => priorTurn(t, scope) && t.question.length >= 4,
        )
      : [],
  );
}
// Starter prompts are private drafts, never requests to repeat an action.
// These are user's own complete questions, not synthesized tasks.
export function recentPrompts(
  threads: Thread[],
  scope: string,
  bookmarks: Bookmark[] = [],
): string[] {
  const seen = new Set<string>(),
    recent: string[] = [];
  for (const thread of threads) {
    for (const t of reusable(thread, scope).slice(-12).reverse()) {
      if (
        !priorTurn(t, scope) ||
        seen.has(norm(t.question)) ||
        t.question.length < 4
      )
        continue;
      seen.add(norm(t.question));
      recent.push(t.question);
      if (recent.length === 3) return recent;
      break;
    }
  }
  for (const b of bookmarks) {
    if (
      b.scope !== scope ||
      !shareable(b.question, 200) ||
      illustrative(b.question) ||
      seen.has(norm(b.question))
    )
      continue;
    seen.add(norm(b.question));
    recent.push(b.question);
    if (recent.length === 3) break;
  }
  return recent;
}
export function authoredSkills(skills: Skill[], department: string) {
  if (!department || !shareable(department, 64)) return [];
  return skills.filter(
    (s) =>
      same(s.dept, department) &&
      shareable(s.name, 90) &&
      s.steps.some((step) => step.from !== "template"),
  );
}
function skillFacts(
  skills: Skill[],
  graph: Knowledge,
  department: string,
  query: string,
) {
  const facts: Candidate[] = [];
  if (!department || !shareable(department, 64)) return facts;
  // Walk only personal, saved skills. The global graph also contains
  // example templates and derived nodes, which must never become evidence.
  const permitted = new Map(
    authoredSkills(skills, department).map((s) => [s.id, s]),
  );
  const tokens = words(query);
  for (const skill of permitted.values()) {
    // Rank the entire local term list before applying the disclosure limit.
    // Unrelated terms never crowd a matching fifth (or twentieth) term out.
    const terms = skill.terms
      .filter((t) => shareable(t, 60))
      .map((term) => {
        const parts = words(term);
        const score = tokens.reduce(
          (total, token) =>
            total +
            parts.reduce(
              (best, part) => Math.max(best, overlap(token, part)),
              0,
            ),
          0,
        );
        return { term, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map(({ term }) => term);
    if (terms.length)
      facts.push({ source: "skill", text: [skill.name, ...terms].join(" · ") });
  }
  for (const edge of graph.edges) {
    const skill = permitted.get(edge.skill);
    if (!skill) continue;
    const step = graph.nodes.get(edge.from),
      reason = graph.nodes.get(edge.to);
    if (step?.kind !== "step" || reason?.kind !== "reason") continue;
    if (
      !skill.steps.some(
        (s) =>
          s.from !== "template" &&
          s.action === step.label &&
          s.reason === reason.label,
      )
    )
      continue;
    const text = [skill.name, step.label, reason.label].join(" · ");
    if (shareable(text)) facts.push({ source: "skill", text });
  }
  return facts;
}

export function recall(input: {
  question: string;
  history: { question: string }[];
  resuming: boolean;
  data: Preferences;
  profile: Profile;
  others: Thread[];
  skills: Skill[];
  graph: Knowledge;
}): Recall | undefined {
  const { question, history, resuming, data, profile, others, skills, graph } =
    input;
  if (!data.enabled || !profile || exampleActive(question, history, resuming))
    return;
  const scope = profile.scope;
  const original = resuming ? history.at(-1)?.question : "";
  const query = original ? original + " " + question : question;
  const onlyProfile = !resuming && profileOnly(question);
  const rules = onlyProfile
    ? []
    : data.rules
        .filter((r) => r.scope === scope)
        .sort((a, b) => b.updated - a.updated);
  const candidates: Candidate[] = rules.map((rule) => ({
    source: "rule",
    text: ruleText(rule),
    rule,
  }));
  if (data.history && !onlyProfile) {
    const already = new Set(
      [question, ...history.map((p) => p.question)].map(norm),
    );
    const addQuestion = (text: string) => {
      if (
        already.has(norm(text)) ||
        !shareable(text, 200) ||
        illustrative(text)
      )
        return;
      already.add(norm(text));
      candidates.push({ source: "prior", text });
    };
    for (const thread of others) {
      for (const t of reusable(thread, scope).slice(-12).reverse()) {
        if (priorTurn(t, scope)) addQuestion(t.question);
      }
    }
    for (const item of data.bookmarks ?? [])
      if (item.scope === scope) addQuestion(item.question);
  }
  if (!onlyProfile && usesSkills(data, profile))
    candidates.push(...skillFacts(skills, graph, profile.department, query));
  const refs: Candidate[] = [];
  // A single fragment in a fresh chat is not enough to infer a workflow.
  const fragment =
    !history.length && /^[\p{L}\p{N}]+[.?!…]*$/u.test(query.trim());
  const ranked =
    fragment || onlyProfile
      ? []
      : !history.length && asksForLastQuestion(query)
        ? candidates.filter((c) => c.source === "prior").slice(0, 1)
        : rank(
            candidates.filter((c) => shareable(c.text)),
            query,
          );
  // A profile gives background, not a default task. Only pass it for a
  // question about the user's role or relevant scoped knowledge.
  const related =
    ranked.some((r) => r.source === "skill" || r.source === "rule") ||
    [profile.department, profile.jobTitle].some(
      (name) => name.length >= 2 && norm(query).includes(norm(name)),
    );
  if (
    !profile.personal &&
    data.profile &&
    (onlyProfile || asksForProfile(query) || (related && !fragment))
  ) {
    const labels = [
      profile.department && shareable(profile.department, 64)
        ? "부서 " + profile.department
        : "",
      profile.jobTitle && shareable(profile.jobTitle, 64)
        ? "직무 " + profile.jobTitle
        : "",
    ].filter(Boolean);
    if (labels.length)
      refs.push({ source: "profile", text: labels.join(" · ") });
  }
  const caps = { prior: 2, skill: 2, rule: 4, profile: 1 };
  const seen = new Set<string>();
  // If a question resumes a clarification, keep the original subject even
  // when the reply is just a few characters. No private account id, raw node
  // id, revision, transcript, task, video or assistant answer is serialized.
  for (const item of ranked) {
    const key = norm(item.text);
    if (!caps[item.source] || seen.has(key)) continue;
    refs.push(item);
    seen.add(key);
    caps[item.source]--;
    if (refs.length === 8) break;
  }
  return {
    key: scope,
    scope: data.history ? scope : undefined,
    references: refs.map(({ source, text }) => ({ source, text })),
    suggest(raw) {
      if (onlyProfile) return;
      const draft = proposal.safeParse(raw);
      if (!draft.success) return;
      const { topic, condition, rule, replaces } = draft.data;
      if (!question.includes(rule)) return;
      const prior = replaces ? refs[replaces - 1]?.rule : undefined;
      if (replaces && !prior) return;
      const match = rules.find((r) => sameCondition(r, draft.data));
      if (match && prior && match.id !== prior.id) return;
      const previous = prior ?? match;
      if (previous && same(previous.rule, rule)) return;
      return { topic, condition, rule, scope, previous, status: "review" };
    },
  };
}

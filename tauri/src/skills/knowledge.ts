import { dayOf, validDate } from "../today";
import { illustrative } from "../example-context";
import {
  amount,
  checkOrder,
  inputError,
  ruleLabels,
  blankValues,
  normalize,
  privateValue,
  shift,
  skillSchema,
  templates,
  timestr,
  uid,
  won,
} from "./model";
import type { Draft, Skill, Values } from "./model";

export const entityLabels = {
  dept: "부서",
  work: "업무",
  field: "입력",
  system: "도구",
  term: "개념",
  step: "단계",
  reason: "판단 기준",
  output: "결과물",
  rule: "검토 조건",
} as const;
export type Kind = keyof typeof entityLabels;
type Node = { key: string; kind: Kind; label: string };
type Edge = { from: string; to: string; relation: string; skill: string };
// Identity is local to a department and a type. An identical term in another
// department is never used as authority for this procedure.
export function knowledge(skills: Skill[]) {
  const nodes = new Map<string, Node>(),
    edges: Edge[] = [];
  const index = new Map<string, { text: string; kind: Kind }[]>();
  for (const s of skills) {
    const words: { text: string; kind: Kind }[] = [];
    const ref = (kind: Kind, label: string, identity = normalize(label)) => {
      const key = JSON.stringify([normalize(s.dept), kind, identity]);
      if (!nodes.has(key)) nodes.set(key, { key, kind, label });
      words.push({ kind, text: normalize(label) });
      return key;
    };
    const link = (from: string, relation: string, to: string) =>
      edges.push({ from, relation, to, skill: s.id });
    const dept = ref("dept", s.dept);
    const task = ref("work", s.name, s.id);
    link(dept, "담당", task);
    words.push({ kind: "work", text: normalize(s.purpose) });
    for (const term of s.terms) link(task, "주제", ref("term", term));
    for (const name of s.systems) link(task, "사용", ref("system", name));
    for (const f of s.fields)
      link(task, f.required ? "필수 입력" : "선택 입력", ref("field", f.label));
    for (const r of ruleLabels(s)) link(task, "검토 조건", ref("rule", r));
    let prior = task;
    for (const [i, x] of s.steps.entries()) {
      const step = ref("step", x.action, s.id + "-" + i);
      link(prior, i === 0 ? "시작" : "다음", step);
      if (x.reason.trim())
        link(step, "판단", ref("reason", x.reason, s.id + "-" + i));
      prior = step;
    }
    link(
      prior,
      "작성",
      ref("output", s.kind === "purchase" ? "발주서 초안" : s.name + " 초안"),
    );
    index.set(s.id, words);
  }
  return { nodes, edges, index };
}
export type Knowledge = ReturnType<typeof knowledge>;
export function findSkills(
  all: Skill[],
  graph: Knowledge,
  dept: string,
  query: string,
) {
  const words = query
    .trim()
    .split(/[\s,]+/u)
    .map(normalize)
    .filter(Boolean);
  const ranked = [];
  for (const s of all) {
    if (dept && s.dept !== dept) continue;
    let score = 0;
    const entries = graph.index.get(s.id) || [];
    for (const word of words) {
      const hits = entries.filter((e) => e.text.includes(word));
      if (!hits.length) {
        score = -1;
        break;
      }
      score += Math.max(
        ...hits.map(
          (e) =>
            (e.text === word ? 12 : 0) +
            (e.kind === "work" ? 8 : e.kind === "term" ? 5 : 2),
        ),
      );
    }
    if (score >= 0) ranked.push({ s, score });
  }
  return ranked.sort((a, b) => b.score - a.score).map((row) => row.s);
}
export function neighbors(s: Skill, graph: Knowledge, all: Skill[]) {
  const ids = new Set(
    graph.edges
      .filter(
        (e) =>
          e.skill === s.id &&
          ["term", "system", "field"].includes(graph.nodes.get(e.to)!.kind),
      )
      .map((e) => e.to),
  );
  return all
    .filter((x) => x.dept === s.dept && x.id !== s.id)
    .map((x) => ({
      skill: x,
      topics: [
        ...new Set(
          graph.edges
            .filter((e) => e.skill === x.id && ids.has(e.to))
            .map((e) => graph.nodes.get(e.to)!.label),
        ),
      ],
    }))
    .filter((x) => x.topics.length);
}
// Give an exported graph stable, file-local identifiers. No reference to
// an account, a saved draft, a recording or an internal skill id leaves the app.
export function ontologyJSON(skills: Skill[]) {
  const selected = skills.map((s, i) => ({
    ...skillSchema.parse(s),
    id: "work-" + (i + 1),
  }));
  const graph = knowledge(selected);
  const ids = new Map<string, string>();
  const nodes = [...graph.nodes.values()].map(({ key, kind, label }, i) => {
    const id = "n" + (i + 1);
    ids.set(key, id);
    return { id, kind, label };
  });
  const edges = graph.edges.map(({ from, to, relation }) => ({
    from: ids.get(from),
    to: ids.get(to),
    relation,
  }));
  return JSON.stringify(
    { format: "factor.ontology.v1", kinds: entityLabels, nodes, edges },
    null,
    2,
  );
}
// A step as a file carries it: the procedure alone. A click step becomes a
// written one, so that no build reads a control back out of its wording.
const written = ({ event, ...step }: Skill["steps"][number]) =>
  step.from === "click" ? { ...step, from: "manual" as const } : step;
export function exportSkill(s: Skill) {
  // No orders, schedules, media, account IDs or local keys are exported, and
  // neither is where the skill was recorded or which controls were pressed.
  const { id, target, ...definition } = skillSchema.parse(s);
  const steps = definition.steps.map(written);
  return JSON.stringify(
    { format: "factor.skill.v1", definition: { ...definition, steps } },
    null,
    2,
  );
}
export function importSkill(text: string) {
  if (!text || text.length > 64000)
    throw Error("스킬 파일의 크기를 확인해 주세요.");
  const parsed = JSON.parse(text);
  if (
    parsed?.format !== "factor.skill.v1" ||
    Object.keys(parsed).length !== 2 ||
    !parsed.definition ||
    "id" in parsed.definition
  )
    throw Error("스킬 형식을 확인해 주세요.");
  // A file brings a procedure only: no place to run at, no control to press,
  // also from a file an earlier build wrote with its click steps.
  const { target, ...skill } = skillSchema.parse({
    ...parsed.definition,
    id: uid(),
  });
  return { ...skill, steps: skill.steps.map(written) };
}
function literal(s: string) {
  return s
    .replace(/\s+/gu, " ")
    .replace(/[\\&<>\[\]#*_~\x60]/gu, (x) => "\\" + x);
}
export function skillMarkdown(s: Skill) {
  const def = skillSchema.parse(s);
  const name = def.kind === "purchase" ? "purchase-draft-" : "work-draft-";
  const lines = [
    "---",
    "name: " + name + def.id.slice(0, 40),
    "description: " +
      JSON.stringify(
        def.dept +
          "에서 " +
          def.name +
          " 초안을 요청할 때 사용합니다. " +
          def.purpose,
      ),
    "---",
    "",
    "# " + literal(def.name),
    "",
    "## 입력",
    "",
    ...def.fields.map(
      (f) => "- " + literal(f.label) + (f.required ? " (필수)" : " (선택)"),
    ),
    "",
    "## 절차와 판단 기준",
    "",
  ];
  def.steps.forEach((step, i) => {
    lines.push(
      i +
        1 +
        ". " +
        literal(step.action) +
        (step.at !== null ? " (" + timestr(step.at) + ")" : ""),
    );
    if (step.reason) lines.push("   - " + literal(step.reason));
  });
  if (def.orderRules)
    lines.push(
      "",
      "## 발주 조건",
      "",
      ...ruleLabels(def).map((s) => "- " + literal(s)),
      "",
      "기준에 맞지 않으면 검토할 부분을 안내합니다. 수량과 단가는 자동으로 변경하지 않습니다.",
    );
  lines.push(
    "",
    "## 결과 검토",
    "",
    "미확인 값은 추정하지 않고 비워 둡니다. 사람이 검토할 초안만 작성합니다. 외부 전송이나 시스템 등록은 수행하지 않습니다.",
  );
  if (def.kind === "purchase")
    lines.push(
      "업체나 품목이 바뀌면 단가를 재확인합니다. 수량과 원 단위 단가를 곱하고 세액을 임의로 추가하지 않습니다.",
    );
  return lines.join("\n") + "\n";
}

const fieldLabels: Record<string, string> = {
  업체명: "vendor",
  업체: "vendor",
  공급사: "vendor",
  거래처: "vendor",
  품목명: "item",
  품목: "item",
  품명: "item",
  수량: "quantity",
  단위: "unit",
  단가: "price",
  납기일: "delivery",
  납기: "delivery",
  납품일: "delivery",
  납품장소: "place",
  납품지: "place",
  비고: "memo",
  요청사항: "memo",
};
const unit =
  "개|EA|세트분|세트|박스|팩|상자|kg|톤|장|대|롤|묶음|봉|병|짝|매|통|벌|포|m";
const numeric = "[-+]?[0-9][0-9,]*(?:[.][0-9]+)?";
const unitAmount = new RegExp(
  "^(?:" +
    numeric +
    ")\\s*(" +
    unit +
    ")(?=$|[\\s,，;]|만|씩|을|를|으로|로|에|짜리)",
  "iu",
);
const quantityRE = new RegExp(
  "(?:^|[\\s,，;])(" +
    numeric +
    ")\\s*(" +
    unit +
    ")(?=$|[\\s,，;]|만|씩|을|를|으로|로|에|짜리)",
  "giu",
);
// Collapse only an explicit quantity replacement. Independent order lines
// such as "10개 및 20개" must continue to reach the ambiguity check.
const quantityChange = new RegExp(
  "(^|[\\s,;])((?:수량(?:을|만|은)?\\s*[:=]?\\s*)?)" +
    numeric +
    "\\s*(?:" +
    unit +
    ")?에서\\s*(" +
    numeric +
    "(?:\\s*(?:" +
    unit +
    "))?)(?=\\s*(?:으로|로|변경|수정|바꿔|바꾸|$|[,;]))",
  "iu",
);
const orderPrefix =
  /^(?:(?:직전|마지막|최근|지난번?|이전|기존)\s*)?(?:발주(?:서)?|구매\s*주문서)(?:\s*초안)?(?:에서|으로|의|로|를|을)?\s*/u;
const stripChange = (s: string) =>
  s
    .replace(
      /(?:으로|로|을|를)?\s*(?:바꿔|바꾸|변경|수정|부탁|만들|작성|생성|준비|해\s*줘|발주(?:서)?\s*(?:초안|해|작성|$)).*$/u,
      "",
    )
    .trim();
function dueDate(s: string, now: Date) {
  const rel = s.match(/오늘|내일|모레/u)?.[0];
  if (rel) return shift(dayOf(now), ["오늘", "내일", "모레"].indexOf(rel));
  const m = s.match(
    /^(?:(20\d\d)\s*(?:년|[-./])\s*)?(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})(?!\d)(?:일)?/u,
  );
  if (m) {
    const x = [
      m[1] || now.getFullYear(),
      m[2].padStart(2, "0"),
      m[3].padStart(2, "0"),
    ].join("-");
    if (validDate(x)) return x;
  }
  return "";
}
function cleanCommand(raw: string) {
  return raw
    .normalize("NFKC")
    .trim()
    .replace(/^\/발주(?:서)?\s*/u, "")
    .replace(orderPrefix, "")
    .replace(/납품\s+장소/gu, "납품장소")
    .replace(/요청\s+사항/gu, "요청사항")
    .replace(/단가\s*[(（]원[)）]/gu, "단가")
    .replace(/(?:개|세트|박스|EA|장)당\s*/giu, "단가 ")
    .trim();
}
function findPrice(raw: string) {
  const n = raw.match(/^[-+]?\d[\d,]*(?:[.]\d+)?/u);
  if (
    !n ||
    /^\s*(?:만|천|백|억|달러|엔|위안|USD|EUR|%)/iu.test(raw.slice(n[0].length))
  )
    return "";
  return /^(?:\s|원|씩|으로|로|$)/u.test(raw.slice(n[0].length)) ? n[0] : "";
}
// Named fields take priority over compact commands. Ambiguous or multiple order
// lines are left for review, never turned into a guessed quantity or unit price.
export function orderEdits(text: string, now: Date): Values {
  const result: Values = {};
  const q = cleanCommand(text).replace(quantityChange, "$1$2$3");
  const changing = /바꿔|바꾸|변경|수정/u.test(q);
  const named = Array.from(
    q.matchAll(
      /(?:^|[\s,;])(업체명|업체|공급사|거래처|품목명|품목|품명|수량|단위|단가|납기일|납기|납품일|납품장소|납품지|비고|요청사항)(?:으로|만|을|를|은|는|이|가)?(?:\s*[:=]\s*|\s+)/gu,
    ),
  );
  const beforeMemo = named.find((n) => ["비고", "요청사항"].includes(n[1]));
  const head = q.slice(0, beforeMemo?.index);
  const quantities = Array.from(head.matchAll(quantityRE));
  const found = quantities.length === 1 ? quantities[0] : undefined;
  for (const [i, m] of named.entries()) {
    const k = fieldLabels[m[1]];
    const raw = q
      .slice(m.index! + m[0].length, named[i + 1]?.index)
      .replace(/[,;\s]+$/u, "");
    if (/^(?:기존과\s*)?(?:그대로|유지|동일)(?:해줘|하고|로)?$/u.test(raw))
      continue;
    if (k === "delivery") result.delivery = dueDate(raw, now);
    else if (k === "price") result.price = findPrice(raw);
    else if (k === "quantity") {
      const num = raw.match(/^[-+]?\d[\d,]*(?:[.]\d+)?/u)?.[0] || "";
      const hasUnit = raw.match(unitAmount);
      const remainder = raw.slice(num.length);
      result.quantity =
        hasUnit ||
        /^(?:$|\s*(?:으로|로|만\s*변경|바꿔|변경|수정|발주|주문|초안))/u.test(
          remainder,
        )
          ? num
          : "";
      if (hasUnit) result.unit = hasUnit[1];
    } else {
      const renamed = k === "vendor" || k === "item" || k === "place";
      const target =
        renamed && changing
          ? raw.replace(/^.+?에서\s+(?=.+(?:으로|로)(?:\s|$))/u, "")
          : raw;
      const clean =
        k === "memo"
          ? raw
          : stripChange(
              renamed && changing && named[i + 1]
                ? target.replace(/(?:으로|로)$/u, "")
                : target,
            )
              .split(/[,;]|\s+[-+]?\d[\d,]*\s*(?:개|EA|세트|박스|kg|원)/iu)[0]
              .trim();
      if (clean) result[k] = clean;
    }
  }
  if (quantities.length > 1) {
    result.quantity = "";
    delete result.price;
  } else if (found) {
    result.quantity ??= found[1];
    result.unit ??= found[2];
  }
  const price = head.match(/(?:^|\s)([0-9][\d,]*)\s*원씩(?:\s|에|으로|,|$)/u);
  if (price && !("price" in result) && !/(?:총액|합계|금액|예산)/u.test(head))
    result.price = price[1];
  const loose = (found ? head.slice(0, found.index) : head).trim();
  const to = loose.match(/^([^\s,;]+?)(?:에게|에서|로부터|에)\s+(.+)$/u);
  if (!result.vendor && to && !named.some((t) => t.index === 0))
    result.vendor = to[1];
  if (found && !named.some((n) => n.index! < found.index!)) {
    if (to) result.item ??= to[2];
    else {
      const prefix = loose.split(/\s+/u);
      if (
        prefix.length >= 2 &&
        !/^(수량|이전|기존|같은|다시|방금|지난|직전|최근|그대로|발주|오늘|내일|모레|지난번)/u.test(
          prefix[0],
        )
      ) {
        result.vendor ??= prefix[0];
        result.item ??= prefix.slice(1).join(" ");
      }
    }
  }
  if (!("delivery" in result)) {
    const before = head.match(
      /(오늘|내일|모레|(?:20\d\d[-./])?\d{1,2}[-./]\d{1,2}|(?:20\d\d년\s*)?\d{1,2}월\s*\d{1,2}일)\s*(?:까지|납기|납품)/u,
    );
    if (before) result.delivery = dueDate(before[1], now);
  }
  return result;
}
export function revised(previous: Values, changes: Values) {
  const next = { ...previous, ...changes };
  let priceReset = false;
  if (
    previous.price &&
    !("price" in changes) &&
    ["vendor", "item", "unit"].some(
      (k) =>
        k in changes && normalize(previous[k] || "") !== normalize(changes[k]),
    )
  ) {
    delete next.price;
    priceReset = true;
  }
  return { next, priceReset };
}
export type SkillResult = {
  kind: "draft" | "find" | "skip";
  message: string;
  options: string[];
  values: Values;
  skillId?: string;
};
// Keep exact library queries first. Only strip conversational wording if the
// literal text didn't match; a name ending in 을/를 can itself be valid.
function skillSearch(all: Skill[], graph: Knowledge, raw: string) {
  let query = raw.trim();
  let hits = findSkills(all, graph, "", query);
  if (query && !hits.length) {
    const subject = query
      .replace(/[?.!~]+$/u, "")
      .replace(
        /\s*(?:찾아|검색해|보여|알려|추천해)\s*(?:줘요?|주세요|줄래요?|봐)?$/u,
        "",
      )
      .trim();
    for (const candidate of [subject, dropParticle(subject)]) {
      if (!candidate || candidate === query) continue;
      hits = findSkills(all, graph, "", candidate);
      if (hits.length) {
        query = candidate;
        break;
      }
    }
  }
  return { query, hits: hits.slice(0, 5) };
}
function dropParticle(text: string) {
  return text.replace(/([가-힣])(?:을|를|으로|로)$/u, "$1");
}
const declineSkill =
  /(?:하|들|쓰|꾸|열|보내|주|키|치|되)지\s*(?:마|말|않)|(?:작성|등록|변경|수정|생성|실행|초안|만들기)\s*(?:금지|취소|보류|안\s*해|불필요)|(?:취소|보류)(?:해|해줘|할게)?[.! ]*$|안\s*(?:만들|바꿔|쓸|해도|필요)|필요\s*없/u;
const scheduleRequest =
  /(?:일정|할\s*일|알림|투두)\s*(?:에|으로|을|를)?\s*(?:추가|등록|알려|넣|저장)|(?:추가|등록|넣어)\s*(?:해)?\s*줘.*(?:일정|할\s*일)|(?:알림|리마인드)\s*(?:설정|해)?\s*(?:줘|주세요)?$/u;
export function understandSkill(
  all: Skill[],
  graph: Knowledge,
  text: string,
  now: Date,
  prior?: SkillResult,
  drafts: Draft[] = [],
): SkillResult | undefined {
  const q = text.trim();
  if (!q) return;
  function options(message: string, items: Skill[] = []): SkillResult {
    return {
      kind: "find",
      options: items.map((s) => s.id),
      values: {},
      message,
    };
  }
  if (privateValue(q)) {
    if (/^\/(?:발주|스킬)/u.test(q) || prior?.kind === "draft")
      return options(
        "인증 정보 또는 허용되지 않는 내용이 포함돼 요청을 처리하지 않았습니다.",
      );
    return;
  }
  const term = q.match(/^\/스킬(?:\s+([\s\S]*))?$/u);
  if (!term && !/^\/발주서?(?:\s|$)/u.test(q) && illustrative(q)) return;
  const draftEdit =
    prior?.kind === "draft" &&
    /업체|공급사|수량|단가|납기|거래처|품목|품명|납품|요청\s*사항|단위|초안|수정|변경|바꾸|바꿔|취소|보류/u.test(
      q,
    );
  if (
    !term &&
    (draftEdit || /발주|구매\s*주문서|스킬/u.test(q)) &&
    declineSkill.test(q)
  )
    return {
      kind: "skip",
      message: "스킬을 실행하거나 초안을 변경하지 않았습니다.",
      options: [],
      values: {},
    };
  if (!term && !q.startsWith("/") && scheduleRequest.test(q)) return;
  const find = q.startsWith("/")
    ? null
    : q.match(
        /^(.*?)\s*(?:업무\s*)?스킬(?:을|로|좀|을\s*좀)?\s*(?:찾아|찾아\s*봐|검색해|보여|알려|추천해|열어|사용해)\s*(?:줘요?|주세요|줄래요?|봐)?[.!?~]*$/u,
      );
  if (term || find) {
    const { query, hits } = skillSearch(all, graph, (term || find)?.[1] || "");
    const matched =
      hits.length === 1 &&
      hits[0]?.steps.find(
        (x) =>
          query &&
          query
            .split(/\s+/u)
            .some((t) =>
              normalize(x.action + " " + x.reason).includes(normalize(t)),
            ) &&
          x.reason,
      );
    const reply = matched
      ? (templates.some((t) => t.id === hits[0].id) ||
        matched.from === "template"
          ? "예시 양식에 담긴 "
          : "") +
        "‘" +
        hits[0].name +
        "’의 판단 기준입니다. " +
        matched.reason
      : hits.length > 1
        ? "판단 기준을 보려면 사용할 스킬을 선택해 주세요."
        : hits.length
          ? "이 PC에서 관련 업무 스킬을 찾았습니다."
          : "일치하는 업무 스킬이 없습니다. 다른 부서명이나 판단 기준으로 검색해 보세요.";
    return options(reply, hits);
  }
  if (
    /^\/스킬/u.test(q) ||
    (/^\/발주/u.test(q) && !/^\/발주서?(?:\s|$)/u.test(q))
  )
    return options("명령과 검색어 사이를 한 칸 띄어 주세요.");
  // A named procedure can be opened from the chat regardless of its form.
  // Only offer a local picker. Never infer field values or execute actions.
  const saved = all.filter((s) => !templates.some((t) => t.id === s.id));
  if (
    !q.startsWith("/") &&
    !/방법|어떻게|절차|번역|설명/u.test(q) &&
    (/(?:스킬|양식)(?:로|으로|을|를|에서)?\s*.*(?:초안|작성|만들|사용|실행|준비|열어|적용)/u.test(
      q,
    ) ||
      /초안\s*(?:을|를)?\s*(?:작성|만들|준비|생성)/u.test(q))
  ) {
    const subject = normalize(q);
    const named = saved.filter(
      (s) => s.name.length >= 2 && subject.includes(normalize(s.name)),
    );
    const byDept = named.filter((s) => subject.includes(normalize(s.dept)));
    const matches = byDept.length ? byDept : named;
    if (
      matches.some((s) => s.kind === "document") ||
      (matches.length && /스킬/u.test(q))
    )
      return options(
        "저장한 스킬을 확인한 뒤 사용할 양식을 열어 주세요.",
        matches.slice(0, 5),
      );
    if (!matches.length && /스킬/u.test(q)) {
      const before = q.split("스킬")[0].trim();
      const { hits } = before
        ? skillSearch(saved, graph, before)
        : { hits: [] };
      return options(
        hits.length
          ? "관련 스킬을 선택해 주세요."
          : "저장한 스킬을 찾지 못했습니다. 사용할 스킬의 이름을 알려 주세요.",
        hits,
      );
    }
  }
  const fresh = /^(?:새|신규|새로운)\s*(?:발주|구매\s*주문서)/u.test(q);
  const follow =
    !fresh &&
    !/방법|절차|알려|어떻게|예시/u.test(q) &&
    prior?.kind === "draft" &&
    !!prior.skillId &&
    /업체|공급사|수량|단가|납기|거래처|품목|품명|납품|요청\s*사항|단위|\d\s*개/u.test(
      q,
    ) &&
    /(?:바꿔|바꾸|변경|수정|다시|만\s*[\d,]+\s*개)|^(?:수량|업체명|거래처|품목|단가|납기일?)(?:은|는|만|을|를)?\s*[:= ]/u.test(
      q,
    );
  const explicit = /^\/발주(?:서)?(?:\s|$)/u.test(q);
  const useLatest =
    /(?:직전|마지막|최근|지난번?|이전|기존|저장한)\s*(?:발주|구매\s*주문서)/u.test(
      q,
    ) ||
    (explicit &&
      /^\/발주서?\s+(?:직전|마지막|최근|이전|지난번?)(?:$|\s)/u.test(q));
  if (
    !explicit &&
    !follow &&
    (!/발주|구매\s*주문서/u.test(q) ||
      !/초안|작성|만들|준비|생성|발주해|발주\s*해|주문해|바꿔|바꾸|변경|수정|재사용/u.test(
        q,
      ) ||
      /방법|절차|알려|어떻게|예시|(?:일정|할\s*일|알림)\s*(?:추가|등록)|(?:추가|등록|넣어)\s*(?:해)?\s*줘.*(?:일정|할\s*일)/u.test(
        q,
      ))
  )
    return;
  const available = all.filter((s) => s.kind === "purchase");
  const named = available
    .filter(
      (s) =>
        s.id !== "purchase" &&
        s.name.length >= 2 &&
        normalize(q).includes(normalize(s.name)),
    )
    .sort((a, b) => b.name.length - a.name.length);
  const scoped = named.filter((s) => normalize(q).includes(normalize(s.dept)));
  const choices = scoped.length ? scoped : named;
  if (!choices.length && !follow && !useLatest && !explicit) {
    // Distinctive user-authored aliases are evidence for showing candidates,
    // never for silently applying a department's rules to a different form.
    const query = normalize(q);
    const builtins = new Set(templates.flatMap((s) => s.terms.map(normalize)));
    const candidates = saved.filter(
      (s) =>
        s.kind === "purchase" &&
        s.terms.some((term) => {
          const key = normalize(term);
          return key.length >= 2 && !builtins.has(key) && query.includes(key);
        }),
    );
    if (candidates.length)
      return options(
        "관련된 저장 양식이 있습니다. 적용할 스킬을 선택해 주세요.",
        candidates.slice(0, 5),
      );
  }
  if (
    choices.length > 1 &&
    normalize(choices[0].name) === normalize(choices[1].name)
  )
    return options(
      "같은 이름의 스킬이 있습니다. 부서를 확인하고 선택하세요.",
      choices,
    );
  const recent = useLatest
    ? drafts.find(
        (d) =>
          d.skill.kind === "purchase" &&
          (!choices[0] || choices[0].id === d.skill.id),
      )
    : undefined;
  if (useLatest && !recent)
    return options(
      "이 PC에 해당 발주 초안이 없습니다. 양식을 선택해 첫 초안을 작성하세요.",
      choices.length ? choices : available.slice(0, 5),
    );
  const source =
    recent?.skill.id ||
    choices[0]?.id ||
    (follow && prior?.skillId) ||
    "purchase";
  const skill = available.find((s) => s.id === source);
  if (!skill)
    return options(
      "이전에 사용한 발주 스킬이 삭제됐습니다. 초안함에서 저장된 문서를 열어 주세요.",
      available.slice(0, 5),
    );
  const base = recent
    ? { ...recent.values }
    : follow && prior?.skillId === skill.id
      ? { ...prior.values }
      : blankValues(skill);
  const expired = !!base.delivery && base.delivery < dayOf(now);
  if (expired) delete base.delivery;
  let raw = fresh ? q.replace(/^(?:새로운|신규|새)\s*/u, "") : q;
  if (choices[0])
    raw = raw.replace(choices[0].name, "").replace(choices[0].dept, "").trim();
  if (useLatest)
    raw = raw
      .replace(
        /(?:직전|마지막|최근|지난번?|이전|기존|저장한)\s*(?:발주서?|구매\s*주문서)?(?:에서|로|의|를)?/u,
        "",
      )
      .trim();
  const edits = orderEdits(raw, now);
  const { next, priceReset } = revised(base, edits);
  const sum = amount(next);
  const error = inputError(skill, next, dayOf(now));
  const missing = skill.fields
    .filter((f) => f.required && !next[f.key]?.trim())
    .map((f) => f.label);
  const message = [
    skill.id === "purchase" && !recent ? "기본 예시 양식으로 준비합니다." : "",
    recent ? "초안함의 최근 발주서(" + recent.day + ")를 복제했습니다." : "",
    missing.length
      ? "저장하기 전에 " + missing.join(", ") + " 항목을 입력하세요."
      : error || "검토용 발주 초안을 준비했습니다.",
    sum !== undefined
      ? "수량과 단가를 곱한 금액은 " + won(sum) + "입니다."
      : "",
    priceReset ? "기존 단가를 비웠습니다. 새 견적을 확인하세요." : "",
    expired && !("delivery" in edits) ? "지난 납기일을 비웠습니다." : "",
    edits.delivery === "" ? "납기일을 해석하지 못해 비워 두었습니다." : "",
    edits.price === "" ? "단가를 원 단위로 확인하세요." : "",
    ...checkOrder(skill, next),
    /전송|보내|제출|접수|발주\s*해/u.test(q)
      ? "거래처에 전송하지 않았습니다."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    kind: "draft",
    message,
    options: [skill.id],
    skillId: skill.id,
    values: next,
  };
}

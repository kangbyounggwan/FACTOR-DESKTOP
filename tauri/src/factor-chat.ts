import { hasCredential } from "./chat-safety";
import { fitHistory } from "./chat-history";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Turn } from "./harness-contract";
import { readTaskSuggestion } from "./legacy-schema.mjs";
import { promptContext, readQuestion } from "./clarification";
import type { RecallForTurn } from "./work-context";
import type { WorkContext } from "./use-work-context";

type Pair = { question: string; answer: string };
interface Reply {
  text: string;
  task?: unknown;
  clarification?: unknown;
  memory?: unknown;
  contextAvailable?: boolean;
}
export type ChatTarget = "factor" | "company" | "report" | "gateway" | "claude";

// This only chooses the destination for a review. The report service binds
// the actual choice to its own last turn and checks the caller's access.
export function companyReply(question: string, previous?: Turn) {
  if (previous?.enterprise !== "company" || previous.phase !== "done")
    return false;
  const choices = previous.preview?.choices;
  if (!choices?.length) return false;
  const compact = (s: string) =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .replace(/\s+/gu, "")
      .replace(/[?!.,~]+$/u, "");
  const labels = choices.map(compact);
  const text = compact(question);
  if (!text || labels.some((s) => !s) || new Set(labels).size !== labels.length)
    return false;
  if (labels.includes(text)) return true;
  // Recognize a reply only to offer MCP review. The server binds it to the
  // last question, checks the catalog again and decides what may be read.
  const reply = text.replace(/^(?:그럼|그러면|네(?!번째)|응)[,·]?/u, "");
  if (!reply || reply.length > 400) return false;
  const ending =
    /^(?:으로|로|을|를|만|도|이)?(?:각각|다|모두|전부)?(?:좀)?(?:조회|확인|비교|정리|선택|부탁|보여|알려|해|봐)?(?:해|해봐|해줘|해주세요|해주실래요|해줄래|줘|주세요|줄래|볼래|봐|봐줘|할게|부탁해|부탁드립니다|입니다)?요?$/u;
  for (const name of labels) {
    if (!reply.startsWith(name)) continue;
    const rest = reply.slice(name.length);
    if (ending.test(rest)) return true;
    const second = rest.replace(/^(?:와|과|및|하고|랑|·|,)/u, "");
    if (
      second !== rest &&
      labels.some(
        (v) => second.startsWith(v) && ending.test(second.slice(v.length)),
      )
    )
      return true;
  }
  if (labels.length < 2) return false;
  const order =
    /^(?:([1-4])번?|([첫두세네])번째|([첫둘셋넷])째)(?:항목|것|거)?/u.exec(
      reply,
    );
  if (order && ending.test(reply.slice(order[0].length))) {
    const index = order[1]
      ? Number(order[1]) - 1
      : order[2]
        ? "첫두세네".indexOf(order[2])
        : "첫둘셋넷".indexOf(order[3]);
    return index >= 0 && index < labels.length;
  }
  if (!labels.some((s) => ["둘다", "모두", "전체", "전부"].includes(s)))
    return false;
  const all =
    /^(?:(?:모든|전체)(?:항목|비용|구분)|(?:항목|비용)?(?:전부|전체|모두|다)|두(?:가지|개|항목|비용)(?:다|모두|전부)?|둘(?:다|모두|전부))/u.exec(
      reply,
    );
  return !!all && ending.test(reply.slice(all[0].length));
}

// Do not infer permission to read a company just because it is connected.
// Stop obvious requests for live business data before sending to the common AI.
export function needsData(question: string, previous?: Turn) {
  const q = question.normalize("NFC").trim();
  const specific =
    /(?:서한|seohan|사내|(?:our|my)\s+(?:company|factory|team)|우리\s*(?:회사|공장|라인|공정|팀)|사업장|(?:기업|회사)\s*(?:MCP|자료|데이터)|[a-z]\d{2,3}[a-z](?:\b|[가-힣]))/i;
  const data =
    /\b(?:LMS|SPC|ERP|MES|EIS|NCR|OEE)\b|오픈\s*이슈|open\s*issues?|자주\s*검사|불량\s*라인|공정\s*불량|클레임\s*(?:비용|건수|금액|내역)|열처리\s*(?:설비|조건)|\b(?:production (?:targets?|volumes?|data)|line defects?|scrap rate|plant output|sales figures?|shipments?|quality data)\b|출하량|출하\s*(?:실적|금액|수량)|가동률|목표량|불량률|라인별|검사\s*이력|(?:생산|라인|재고|판매|매출|설비|수주|납품|품질|불량|검사)\s*(?:목표|실적|수량|현황|이력|추이|기록|내역|계획|건수|량|율|률|액|데이터)/i;
  const scope =
    /오늘|금일|전일|당일|이번\s*[주달]|어제|지난|현[재황]|실시간|최근|\d+\s*(?:월|일|분기|년)|\d{4}[-/.]\d|조회|불러|몇\s*(?:개|건|대)|보여\s*줘|실제|원천|실데이터|\b(?:this|last|today|yesterday|current|past|latest|show|fetch|actual|look up)\b/i;
  const explain =
    /뜻|정의|개념|예시|예제|가상|가정|원리|일반적|예를\s*들|샘플|\b(?:define|explain|what is|example|template|how (?:to|does))\b|무엇|뭐[야지]|어떤\s*(?:의미|뜻)|계산법|방법|양식|템플릿|산식|공식|영어로|번역|차이점|[A-Za-z]란(?:\s|$)/i;
  if (
    specific.test(q) &&
    (scope.test(q) ||
      data.test(q) ||
      /대장|데이터|목록|기록|매출|자료|문서|파일|지표|통계|정보/.test(q))
  )
    return true;
  if (
    explain.test(q) &&
    (!scope.test(q) ||
      (/(?:예시|예제|양식|가상|샘플|템플릿|template|example)/i.test(q) &&
        !/(?:조회|실제|원천|실데이터|가져[오와]|반영|불러|fetch|actual)/i.test(
          q,
        )))
  )
    return false;
  if (
    (data.test(q) ||
      /(?:영업|출하|생산)\s*(?:출하\s*)?(?:단위\s*)?경비|(?:운반|포장)비/u.test(
        q,
      )) &&
    (scope.test(q) ||
      /(?:확인|체크|점검|검토)(?:\s*(?:해\s*(?:봐요?|보자|줘요?|주세요|요|라)?|부탁(?:합니다|해요?)?|바람))?\s*[.!?~。？！]*$|가져\s*(?:와|오|다)|찾아\s*(?:봐|보|줘|주)|(?:봐\s*(?:줘요?|주세요)|보여\s*(?:주세?요?|줄래요?)|볼래요?)\s*[.!?~。？！]*$|\b(?:check|retrieve)\b/i.test(
        q,
      ) ||
      /실적|불량\s*라인|자주\s*검사|오픈\s*이슈|open\s*issues?|지표|월별|일별|현황|목표량|클레임\s*비용|가동률|불량률|생산량|출하량|이력|추이|조회|리스트|라인별|알려\s*줘|정리|출력/i.test(
        q,
      ))
  )
    return true;
  if (
    previous &&
    (previous.enterprise ||
      previous.source === "server" ||
      previous.seohan ||
      previous.needsConnector) &&
    /^(?:그럼|그러면|위|이거|이걸|이전|그\s*(?:내용|결과|수치)|계속|방금|같은|다시|나머지|표로|차트로|그래프로|보고서로|어제는|지난달은)/.test(
      q,
    )
  )
    return true;
  return false;
}

// Only completed FACTOR dialogue, including a clarification the user answered.
// Local shortcuts, tasks, skills and company results are never included.
export function factorHistory(
  previous: Turn[],
  scope?: string,
  query = "",
): Pair[] {
  const pairs: Pair[] = [];
  for (let i = previous.length - 1; i >= 0 && pairs.length < 6; i--) {
    const t = previous[i];
    if (
      (t.source === "factor" && t.workScope !== scope) ||
      t.enterprise ||
      t.source === "server" ||
      t.seohan ||
      t.source === "mcp" ||
      t.needsConnector
    )
      break;
    const ask = t.clarification;
    if (ask && ask.status !== "answered") continue;
    if (
      t.source !== "factor" ||
      t.phase !== "done" ||
      t.scheduling ||
      t.skill ||
      t.approval ||
      t.preview ||
      t.taskAction ||
      !t.answer.trim() ||
      !t.question.trim()
    )
      continue;
    const { question } = t;
    const answer = ask ? promptContext(ask.spec, t.answer) : t.answer;
    // The full question determines the scope of examples and corrections.
    // Never truncate it in a way that could remove a scope boundary.
    if (question.length > 4000) break;
    if (
      hasCredential(question) ||
      hasCredential(answer) ||
      /Bearer\s+|(?:access[_ -]?token|password|api[_ -]?key|비밀번호|개인키|인증\s*토큰)\s*[:=]|eyJ[\w-]{5,}\.[\w-]+\.|sk-ant-|sb_secret_/i.test(
        question + answer,
      )
    )
      break;
    pairs.unshift({ question, answer });
  }
  return fitHistory(pairs, query);
}
export function createFactorChat(
  generation: number,
  recall?: RecallForTurn,
  work?: Pick<WorkContext, "currentScope" | "prepare" | "reportSupport">,
) {
  return {
    scope: work?.currentScope,
    abort: (id: string) => invoke<void>("factor_abort", { generation, id }),
    async ask(t: Turn, previous: Turn[], delta: (text: string) => void) {
      const lookup = work?.prepare(t.question);
      if (lookup) await lookup;
      const sink = new Channel<string>();
      let active = true;
      sink.onmessage = (value) => {
        if (active && typeof value === "string" && value.length <= 16384)
          delta(value);
      };
      t.workScope = work?.currentScope();
      const history = factorHistory(previous, t.workScope, t.question);
      const context = recall?.(t.question, history, !!t.clarifiedBy);
      t.contextScope = context?.scope;
      const selected =
        t.clarifiedBy &&
        previous
          .find((p) => p.id === t.clarifiedBy)
          ?.clarification?.spec.options.some((o) => o.label === t.question);
      const input = {
        id: t.id,
        question: t.question,
        history,
        ...(history.length && t.workScope ? { historyScope: t.workScope } : {}),
        ...(context?.key ? { contextKey: context.key } : {}),
        ...(context?.references.length
          ? { references: context.references }
          : {}),
        ...(t.clarifiedBy ? { resuming: true } : {}),
        offset: -new Date(t.created).getTimezoneOffset(),
      };
      try {
        const result = await invoke<Reply>("factor_chat", {
          input,
          generation,
          sink,
        });
        if (
          typeof result?.text !== "string" ||
          !result.text.trim() ||
          result.text.length > 131072
        )
          throw Error();
        if (context && typeof result.contextAvailable === "boolean")
          work?.reportSupport(context.key, result.contextAvailable);
        const clarification = readQuestion(result.clarification);
        if (
          result.memory != null &&
          (result.task != null || result.clarification != null)
        )
          throw Error();
        if (
          result.clarification != null &&
          (!clarification || result.task != null || t.clarifiedBy)
        )
          throw Error();
        return {
          text: result.text,
          task: readTaskSuggestion(result.task),
          clarification,
          learning:
            selected || result.contextAvailable === false
              ? undefined
              : context?.suggest(result.memory),
        };
      } finally {
        active = false;
      }
    },
  };
}
export type FactorChat = ReturnType<typeof createFactorChat>;
export const factorError = (error: unknown) => {
  if (error === "FACTOR_LOCAL_CHAT_UNREACHABLE")
    return "이 PC의 채팅 서버에 연결할 수 없습니다. 로컬 실행 바로가기로 서버와 앱을 함께 시작해 주세요. 일정 등록과 계산은 계속 사용할 수 있습니다.";
  const allowed =
    /^(?:FACTOR 채팅 서버에 연결하지 못했습니다|FACTOR 계정 인증이 필요합니다|FACTOR가 답변을 생성하지 못했습니다|요청이 많습니다|답변 수신이 중단됐습니다|질문과 대화 길이를 확인하세요|이전 답변을 기다리고 있습니다|답변 길이 한도에 도달했습니다)[가-힣. ,]*$/;
  if (typeof error === "string" && allowed.test(error)) return error;
  if (error === "FACTOR_SESSION_EXPIRED")
    return "FACTOR 세션이 만료되었습니다. 다시 로그인해 주세요.";
  return "FACTOR 답변을 받지 못했습니다. 잠시 후 다시 시도하세요.";
};

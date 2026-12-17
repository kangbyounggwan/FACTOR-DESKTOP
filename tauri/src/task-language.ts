import { dayOf, pastSlot, taskTitle, titleError, validDate } from "./today";
import { illustrative } from "./example-context";

export interface TaskSpec {
  title: string;
  date: string;
  time: string;
  daily: boolean;
  // Only the local parser can propose recording an elapsed one-off.
  // The model's task schema has no permission to mark an item complete.
  record?: true;
}
export interface TaskAction {
  task: TaskSpec;
  status: "proposed" | "added" | "duplicate" | "removed";
  id?: string;
  error?: string;
}
export type Intent =
  | { kind: "pass" }
  | { kind: "clarify"; text: string }
  | { kind: "suggest" | "add"; task: TaskSpec };
const pass: Intent = { kind: "pass" };
export type TaskListRequest = { kind: "list"; day: "today" | "tomorrow" };

// Read only an explicitly requested personal list. Never treat a quoted
// example, plant schedule, or multi-part instruction as permission to read it.
export function taskListRequest(raw: string): TaskListRequest | undefined {
  const q = raw
    .normalize("NFC")
    .replace(/\s+/gu, "")
    .replace(/[.!?。？！~]+$/u, "");
  const match =
    /^(?:오른쪽)?(?:나의|제|내(?!일))?(오늘|내일)?(?:은|는|에|의)?(?:내|제)?(?:무슨|어떤)?(할일|투두|일정|스케줄)(?:목록|리스트)?(?:이|가|을|를|은|는)?(?:좀)?(?:뭐(?:야|지|예요|가있어|있어)|있(?:어|나|나요|어요)|몇(?:개|건)(?:야|이야|있어|인가요)?|(?:알려|보여|열어)(?:줘요?|주세요|줄래요?|봐)?|(?:확인|조회)(?:해줘요?|해주세요|해봐|해)?|어떻게돼요?)$/u.exec(
      q,
    );
  if (!match) return;
  return { kind: "list", day: match[1] === "내일" ? "tomorrow" : "today" };
}
const clarify = (text: string): Intent => ({ kind: "clarify", text });
const two = (n: number) => String(n).padStart(2, "0");
const hhmm = (d: Date) => two(d.getHours()) + ":" + two(d.getMinutes());
const clock =
  /(?<![A-Za-z\d])(?:(오전|오후|새벽|아침|저녁|밤|낮)\s*)?(\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열한|열두|열)\s*(?:시(?!간|점|설|작|행|장|스템|운전|트|화|험|리즈|설|안|행)(?:\s*(반|\d{1,2}\s*분))?|:(\d{2})(?!\d))|정오|자정/gu;
const hours = [
  "",
  "한",
  "두",
  "세",
  "네",
  "다섯",
  "여섯",
  "일곱",
  "여덟",
  "아홉",
  "열",
  "열한",
  "열두",
];
// A threshold such as 11.25% is not a month/day, even if the report asks
// to "적어줘". Leave it intact when a separate date schedules a real task.
const calendar =
  /(?<![\dA-Za-z])(?:(\d{4})\s*(?:년|[-./])\s*)?(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})\s*일?(?!\d|\s*(?:[%％‰]|퍼센트))|그저께|그제|어제|오늘|내일|모레|글피|(?:(이번|다음|다다음|지난)\s*주\s*)?([월화수목금토일])요일/gu;
const delta =
  /(?<![\dA-Za-z])(\d{1,4}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열한|열두|열)\s*(시간|분|일)\s*(뒤|후)/gu;
const noWrite =
  /하지\s*마|하지\s*않|추가\s*(?:안|말)|등록\s*(?:안|말)|안\s*넣|제거|취소해|취소된|취소됐|없어졌|안\s*해도|하지\s*말|하지마|(?<!잊지 )말고|빼\s*줘|제외|취소|지워|삭제|안\s*(?:해|돼|되|될|할|넣|추가|등록)|추가\s*없이|등록\s*없이|필요\s*없|보류|생략|금지|필요\s*없|않[아을는]|마세요|마라|아니야/;
const advice =
  /예시|방법|가능(?:한|해|할|하|합)|할\s*수\s*있|어떻게|되는지|[가어]면|하려면|하면|한다면|일\s*때|해야\s*할\s*때|도구\s*(?:호출|찾)|요청(?:이|을)|코드|테스트용|이란|이라는|작동|기능\s*(?:을|추가|만들)|이렇게\s*말|개발해|번역|프롬프트|기획/;
const confidential =
  /(?:sk-ant-|sb_secret_|Bearer\s+|eyJ[\w-]{5,}\.|https?:\/\/|(?:password|api[_-]?key|비밀번호|비밀키|개인키|access[_-]?token|인증\s*토큰)\s*[:=]?|[\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff])/i;
const unsupported =
  /매\s*(?:주|월|년|달)|격주|격일|주말마다|평일|요일마다|마다|월말|월초|주말|이따|나중에|잠시\s*후|(?:지난|다음)\s*달|(?:지난|다음)\s*주(?!\s*[월화수목금토일]요일)|\d+\s*(?:분|시간)\s*(?:전|마다)|엊그|[0-9]일\s*(?:간|동안)|분기말|금일\s*이전/;
const suffix =
  /(?:추가|저장|등록|기록|메모|예약|잡아|넣어|적어|올려|설정|기억)(?:해\s*(?:둬|놔|두)?|하|다|두|둬|놔)?\s*(?:줘요?|주세요|주실래요|부탁해요?|줄래요?|주라|요)?$/;
const reminder =
  /(?:(?:잊지 말고\s*)?알려\s*(?:줘|주세요|주라|줘요)|알림(?:을)?\s*(?:줘|주세요|설정해?\s*(?:줘|주세요)?|예약해?\s*(?:줘|주세요)?|해\s*줘)?|리마인드\s*(?:해\s*)?(?:줘|주세요)?|잊지\s*않게\s*해\s*줘|상기시켜\s*(?:줘|주세요))$/;
const list =
  /(?:오른쪽\s*)?(?:(?:오늘\s*)?할\s*일(?:\s*목록)?|투두(?:\s*리스트)?|to[-\s]?do(?:\s*list)?|내\s*일정|일정(?:표|목록)?|캘린더|스케줄)(?:\s*(?:으?로|에다?가?|을|를|:|에))?/i;
const signal =
  /해야\s*(?:겠|해|돼|하|합|한다|합니다|됩니다|한다|되|함)|예정(?:이|입|$)|하기로|약속(?:이|$)|(?:회의|미팅|면담|행사|출근|검토|점검|마감|제출|인수인계|교육|보고|방문|상담|예약|발표)(?:(?:이|가)?\s*있|(?:해|하|이|입|할|예정)|$)|마쳐야|잊지\s*말|할\s*필요|완료하세요|제출하세요|확인하세요|점검하세요|챙겨야/;

// Preserve the distinction between naming a task destination and using a
// calendar expression as a filter. The router compares this evidence with
// the selected channel before a task is allowed to touch the store.
export function taskEvidence(raw: string) {
  const text = taskTitle(raw)
    .normalize("NFC")
    .replace(/[.!?。？！~]+$/, "")
    .trim();
  const timed = !!text.match(clock) || !!text.match(delta);
  const notify = reminder.test(text);
  const read =
    !(timed && notify) &&
    /(?:보여|찾아|불러와|가져와|뽑아|조회해|비교해|분석해|알려)\s*(?:줘|주세요|주실래요|줄래|주고|봐|보고|서|[.!?。？！]|$)/u.test(
      text,
    );
  const personal =
    list.test(text) ||
    (!read && (notify || timed || /매\s*일|날마다/.test(text)));
  return { personal, read };
}

function shift(today: Date, days: number) {
  const d = new Date(today);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return dayOf(d);
}
function parseDay(m: RegExpMatchArray, now: Date, retrospective: boolean) {
  if (m[2]) {
    const suffix = "-" + two(+m[2]) + "-" + two(+m[3]);
    const year = m[1] ? +m[1] : now.getFullYear();
    const date = year + suffix;
    if (!m[1] && retrospective && date > dayOf(now)) return year - 1 + suffix;
    return !m[1] && !retrospective && date < dayOf(now)
      ? year + 1 + suffix
      : date;
  }
  if (m[5]) {
    const weekday = "월화수목금토일".indexOf(m[5]);
    let days = weekday - ((now.getDay() + 6) % 7);
    if (m[4] === "다음") days += 7;
    if (m[4] === "다다음") days += 14;
    if (m[4] === "지난") days -= 7;
    if (!m[4] && days < 0 && !retrospective) days += 7;
    if (!m[4] && days > 0 && retrospective) days -= 7;
    return shift(now, days);
  }
  if (m[0] === "그저께" || m[0] === "그제") return shift(now, -2);
  return shift(now, ["어제", "오늘", "내일", "모레", "글피"].indexOf(m[0]) - 1);
}
function parseTime(m: RegExpMatchArray) {
  if (m[0] === "정오") return "12:00";
  if (m[0] === "자정") return "00:00";
  const period = m[1];
  let h = /^\d+$/.test(m[2]) ? +m[2] : hours.indexOf(m[2]);
  const min = m[3] === "반" ? 30 : parseInt(m[3] || m[4] || "0", 10);
  if (min > 59 || h > 23 || h < 0 || (period && (h < 1 || h > 12))) return "";
  if (period) {
    h %= 12;
    if (/오후|저녁|낮/.test(period) || (period === "밤" && h !== 0)) h += 12;
  }
  return two(h) + ":" + two(min);
}
function removePart(value: string, part: string) {
  const i = value.indexOf(part);
  // Skip the particle only at a word boundary. "9시 에너지 회의" must retain 에.
  const rest = value
    .slice(i + part.length)
    .replace(
      /^에(?=보고서|출하|영업|고객|외근|자료|점검|회의|알림|확인|전화)/u,
      "",
    )
    .replace(
      /^(?:부터|까지는|까지|에는|마다|에|은|는|쯤|경|로|으로)(?=\s|$|[,:])/u,
      "",
    );
  return value.slice(0, i) + " " + rest.replace(/^\s*(?:,|:)\s*/, " ");
}
function dropObjectMarker(title: string) {
  // Only a grammatically matching particle, only once (e.g. 인천마을을).
  return title.replace(/([가-힣])([을를])$/u, (pair, last, marker) =>
    ((last.charCodeAt(0) - 0xac00) % 28 ? "을" : "를") === marker ? last : pair,
  );
}
const trimTitle = (value: string) =>
  taskTitle(value)
    .replace(/^(?:[-•·:,]\s*|(?:이거|그거|그리고)\s+|(?:에|로|을|를)\s+)+/u, "")
    .replace(
      /\s*(?:해야\s*(?:해요?|한다|돼요?|함|겠어요?|겠네|합니다|됩니다|하지)|하기로\s*했[어다]요?|(?:이|가)?\s*있(?:어|다|습니다)요?|(?:할\s*)?예정(?:이야|입니다|이에요)?|하세요|해야겠어|할게요?|할\s*것|하기로|[:,-])$/u,
      "",
    )
    .replace(/^(?:[「'“"])(.*)(?:[」'”"])$/, "$1")
    .trim();

export function taskProblem(task: TaskSpec, now: Date) {
  const title = titleError([], task.title);
  if (
    title ||
    taskTitle(task.title) !== task.title ||
    confidential.test(task.title)
  )
    return title || "개인정보와 링크를 빼고 할 일을 짧게 적어 주세요.";
  if (!validDate(task.date)) return "정확한 날짜를 알려 주세요.";
  if (task.time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(task.time))
    return "알림 시각을 확인해 주세요.";
  if (task.daily && !task.time)
    return "매일 몇 시에 알려드릴까요? 시간과 할 일을 함께 적어 주세요.";
  const past = pastSlot(task.date, task.time, now);
  if (task.record && (task.daily || !past))
    return "지난 일회성 일정만 완료로 기록할 수 있습니다.";
  if (past && !task.record)
    return "예정 시각이 지났습니다. 지난 일정으로 기록하거나 새 시각을 지정해 주세요.";
  return "";
}

// Interpret one short sentence in the PC's calendar. Only a user's own direct
// instruction may authorize a write. Answer text is always suggestion-only.
export function understandTask(
  raw: string,
  now: Date,
  previous?: TaskSpec | string,
  answer = false,
): Intent {
  const question = taskTitle(raw).normalize("NFC");
  let s = question.replace(/[.!?。？！~]+$/, "").trim();
  if (
    !s ||
    illustrative(s) ||
    noWrite.test(s) ||
    advice.test(s) ||
    /[\x60“”「」"‘’]/u.test(s)
  )
    return pass;
  s = s.replace(/^오른쪽(?:에|으로)?\s+/, "");
  if (/매\s*일|날마다/.test(s)) {
    s = s
      .replace(/날마다|매\s*일마다/g, "매일")
      .replace(/((?:\d{1,2}|[한두세네])\s*시(?:\s*\d{1,2}\s*분)?)마다/g, "$1");
  }
  // Normalize "할 일 추가: …" before looking for a command at the end.
  const prefix = s.match(
    /^((?:오늘\s*)?(?:할\s*일|투두|일정)(?:에)?\s*(?:추가|등록)(?:해\s*(?:줘|주세요))?)(?:\s*[:：]\s*|\s+)(.+)$/,
  );
  if (prefix && !suffix.test(prefix[2])) s = prefix[2] + " " + prefix[1];
  const listName = s.match(list)?.[0];
  const action = s.match(suffix)?.[0];
  const remind = s.match(reminder)?.[0];
  const temporal = (v: string) =>
    !!(
      v.match(clock) ||
      v.match(delta) ||
      v.match(calendar) ||
      /매일|매\s*일|날마다/.test(v)
    );
  const reportQuestion =
    /(?:생산량|생산\s*목표|수량|목표량|출하량|불량률|가동률|[Nn][Gg]\s*건수|추이|건수|실적|현황|통계|집계|지표|명단|목록|항목|[이였]던|기준|[이있]었던|조회|검색|분석|보고서|몇\s*(?:건|개|대|명))/.test(
      s,
    ) &&
    !/(?:확인|작성|제출|챙기|할\s*일에|알림|리마인드|검토|전송|발송|연락|준비)/.test(
      s,
    );
  if (
    remind?.startsWith("알려") &&
    (/(?:날씨|뉴스|환율|주가|몇\s*시|어디|무엇|뭐야|어떤|얼마|확인해서|찾아서|검색해서|조회해서|정리해서|계산해서|보고해|비교해)/.test(
      s,
    ) ||
      reportQuestion ||
      !temporal(s) ||
      /(?:[가어]요?|인가요?|있나|인지|[였했]는지)\s*알려/.test(s))
  )
    return pass;
  if (
    !listName &&
    /(?:표|차트|그래프|문서|리포트|보고서|답변|요약|쿼리|데이터)(?:에|에다|의|내)\s*/.test(
      s,
    )
  )
    return pass;
  const explicit = Boolean(
    (listName && action) ||
    (remind &&
      (temporal(s) || listName) &&
      (!/^알려/.test(remind) || s.match(clock) || s.match(delta))) ||
    (action &&
      temporal(s) &&
      /^(?:추가|등록|예약|잡아|저장|넣어|적어|기록)/.test(action)),
  );
  // When the destination is missing, "추가" could mean a change to data.
  if (
    !listName &&
    action &&
    !remind &&
    /(?:테이블|열|행|값|필드|수치|데이터|실적|재고|항목|불량률)(?:을|를|도)?\s*(?:추가|등록|저장|넣어)/.test(
      s,
    )
  )
    return pass;
  const canSuggest =
    ((signal.test(s) && temporal(s)) ||
      /^(?:오늘\s*)?(?:할\s*일|투두|일정)(?:에\s+|\s*[:：]\s*).{2,}/.test(s)) &&
    !/[?？]$|인가요?$|어떻게|보여|알려|조회|몇\s*(?:개|시)|있어\?|언제|분석해|하나$|할까$|했어|했습|했나|완료했/.test(
      question.replace(/하기로\s*했(?:어|다|습니다)요?[.!]*$/, ""),
    );
  if (!explicit && !canSuggest) return pass;
  const problem = (text: string): Intent => (answer ? pass : clarify(text));
  if (raw.length > 300 || /[\r\n]/.test(raw) || confidential.test(raw))
    return problem("민감한 정보나 링크를 빼고 할 일을 한 줄로 적어 주세요.");
  // A choice or an unresolved condition is not a single write instruction.
  // Let the conversation resolve it. Never infer a task from any alternative.
  if (
    /(?:중(?:에서|에)?\s*(?:하나|한\s*(?:개|건)|어느|어떤|뭐|무엇|고르|골라|선택|먼저)|또는|혹은|아니면|[가-힣]거나\s|[을할갈볼될]지\s|[으되하한나오주받]면\s|경우에만|확정\s*전|미정)/u.test(
      s,
    )
  )
    return pass;
  if (
    unsupported.test(s) ||
    /(?:하고|그리고|각각|같이|또는|이나|및)\s+.*(?:일정|알림|추가)/.test(s)
  )
    return problem(
      "한 번에 할 일 하나와 날짜를 적어 주세요. 반복 알림은 매일만 지원합니다.",
    );
  if (explicit) {
    const tail = remind || action!;
    s = s.slice(0, -tail.length).trim();
    const strongList = s.match(
      /(?:(?:오른쪽\s*)?(?:오늘\s*)?할\s*일(?:\s*목록)?|투두(?:\s*리스트)?|to[-\s]?do(?:\s*list)?)(?:\s*(?:으?로|에다가|에다|에|을|를|:))?/i,
    )?.[0];
    const part = strongList || s.match(list)?.[0];
    if (part) {
      const idx = s.indexOf(part);
      const before = s.slice(0, idx).trim();
      const after = s.slice(idx + part.length).trim();
      s = (before + " " + after).trim();
    }
    s = s
      .replace(/^[:：]\s*/, "")
      .replace(/\s*(?:하는\s*걸|하는\s*것을|하라고|라고)\s*$/, "")
      .trim();
  } else if (
    listName &&
    /^(?:오늘\s*)?(?:할\s*일|투두|일정)(?:에\s+|\s*[:：])/.test(s)
  )
    s = s.slice(listName.length).trim();
  const daily = /매\s*일|날마다/.test(s);
  // Preserve prospective expressions such as "하기로 했어". Retrospective
  // language only changes the calendar of an explicit, single record request.
  const pastEnding =
    /(?:(?:이|가)?\s*있었(?:어|어요|다|습니다)|(?<!기로\s)(?:했었|했)(?:어요|어|다|습니다)|(?:을|를)?\s*완료했(?:어|어요|다|습니다))$/u;
  const retrospective =
    explicit &&
    !daily &&
    !remind &&
    (pastEnding.test(s) || /지난\s*일정|완료한\s*일정/.test(question));
  s = s.replace(/매\s*일(?:마다)?|날마다/g, " ").trim();
  const dates = Array.from(s.matchAll(calendar));
  const times = Array.from(s.matchAll(clock));
  const shifts = Array.from(s.matchAll(delta));
  if (
    dates.length > 1 ||
    times.length > 1 ||
    shifts.length > 1 ||
    (shifts.length &&
      (dates.length ||
        daily ||
        (times.length && !shifts[0][0].includes(times[0][0]))))
  )
    return problem(
      "여러 날짜나 시각이 보입니다. 한 번에 일정 하나씩 알려 주세요.",
    );
  let date = dayOf(now),
    time = "";
  if (shifts.length) {
    const offset = /^\d+$/.test(shifts[0][1])
      ? Number(shifts[0][1])
      : hours.indexOf(shifts[0][1]);
    if (!offset) return problem("몇 분 뒤에 알려드릴까요? 양수로 적어 주세요.");
    if (shifts[0][2] === "일") date = shift(now, offset);
    else {
      const at = new Date(
        now.getTime() + offset * (shifts[0][2] === "시간" ? 3600000 : 60000),
      );
      date = dayOf(at);
      time = hhmm(at);
    }
    s = removePart(s, shifts[0][0]);
  }
  if (dates.length) {
    date = parseDay(dates[0], now, retrospective);
    s = removePart(s, dates[0][0]);
  }
  if (times.length && !shifts.length) {
    time = parseTime(times[0]);
    if (!time)
      return problem(
        "시각을 확인해 주세요. 예를 들어 ‘오후 3시 30분’으로 적을 수 있어요.",
      );
    s = removePart(s, times[0][0]);
  }
  if (
    /(?:오전|오후|새벽|저녁|아침|점심|밤|낮|(?:^|\s)\d{1,2}[:월일시]|매주|월요일|다음\s*주|내년|\d{4}년|작년)/.test(
      s,
    )
  )
    return problem(
      "날짜와 시각을 더 정확하게 적어 주세요. 예를 들어 ‘내일 오전 9시’처럼요.",
    );
  if (daily && date === dayOf(now) && time && time < hhmm(now))
    date = shift(now, 1);
  const elapsed = pastSlot(date, time, now);
  if (daily && elapsed)
    return problem(
      "매일 반복은 오늘부터 시작할 수 있습니다. 시작 날짜를 확인해 주세요.",
    );
  if (elapsed && (answer || !explicit)) return pass;
  if (retrospective && !elapsed && (date > dayOf(now) || time > hhmm(now)))
    return problem("이미 끝난 일정이라면 실제 날짜와 시각을 다시 알려 주세요.");
  if (elapsed && retrospective) s = s.trim().replace(pastEnding, "").trim();
  let title = dropObjectMarker(trimTitle(s));
  if (
    !explicit &&
    /[?？]$|(?:리포트|보고서|목록|조회|위해|제안)\s*(?:생성|만들어|작성해|검색|보여줘)/.test(
      question,
    )
  )
    return pass;
  if (
    !title ||
    /^(?:이거|그거|이걸|그걸|이것|그것|위\s*(?:답변|내용)|방금\s*(?:말한|한)\s*(?:거|것)|이\s*(?:내용|일정|건)|그\s*(?:내용|일정|건))(?:도|을|를)?$/.test(
      title,
    )
  ) {
    if (!explicit || answer) return pass;
    if (
      previous &&
      typeof previous !== "string" &&
      !time &&
      !dates.length &&
      !shifts.length &&
      !daily
    ) {
      const message = taskProblem(previous, now);
      return message
        ? clarify(message)
        : { kind: "add", task: { ...previous } };
    }
    title = taskTitle(
      typeof previous === "string" ? previous : previous?.title || "",
    );
    if (!title || confidential.test(title) || title.length > 160)
      return clarify(
        "무엇을 추가할까요? 예를 들어 ‘내일 오전 9시 출하 확인을 할 일에 추가해 줘’라고 입력해 주세요.",
      );
  }
  if (/^(?:일정|알림|할\s*일|투두|추가|등록|매일)$/.test(title))
    return problem("무슨 일을 추가할까요? 할 일의 제목을 함께 알려 주세요.");
  const task: TaskSpec = { title, date, time, daily };
  if (elapsed) task.record = true;
  const issue = taskProblem(task, now);
  if (issue) return problem(issue);
  if ((remind && !time && !listName) || (daily && !time))
    return problem(
      "몇 시에 알려드릴까요? 알림 시각과 할 일을 함께 적어 주세요.",
    );
  // An expired reminder cannot ring in the past. For an unqualified 9시
  // also show the interpreted hour before saving instead of guessing PM.
  const bareHour =
    times.length === 1 &&
    !times[0][1] &&
    !times[0][4] &&
    !/정오|자정/.test(times[0][0]) &&
    !!time &&
    time >= "01:00" &&
    time < "12:00";
  if (
    elapsed &&
    (remind || (!retrospective && bareHour && date === dayOf(now)))
  )
    return { kind: "suggest", task };
  return { kind: explicit && !answer ? "add" : "suggest", task };
}

export function answerSuggestion(
  answer: string,
  now: Date,
): TaskSpec | undefined {
  // Never turn a quotation, code sample, tool result or table into an instruction.
  if (answer.includes("\x60\x60\x60")) return;
  for (const sentence of answer
    .slice(0, 4000)
    .split(/[\r\n]+|(?<=[.!?。])\s+/)
    .slice(0, 30)) {
    if (
      !sentence ||
      sentence.length > 180 ||
      /[|\x60<>{}\[\]“”"]/.test(sentence)
    )
      continue;
    const value = understandTask(
      sentence.replace(/^[*•\-]\s+/, ""),
      now,
      undefined,
      true,
    );
    if (value.kind === "suggest") return value.task;
  }
}

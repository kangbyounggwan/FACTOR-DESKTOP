// Conservative veto for explicit example framing. This never selects a skill,
// infers an industry or authorizes any action. A real task can itself be a test.
export function illustrative(text: string) {
  return /예를\s*들(?:어|면|자면)|예시(?:로|야|일|입|인|였|라|만|를|에|\s|$)|가정(?:해\s*보|한다면|하자|하고|일\s*뿐)|(?<![가-힣])가상의\s+|가상의?\s*(?:상황|사례|예시)|테스트(?:\s*중|용으로)|시연용|연습용|\b(?:for example|hypothetically|as an example)\b/iu.test(
    text.normalize("NFKC").trim().replace(/\s+/gu, " "),
  );
}

// A separate, explicit profile lookup can leave an example. A reference to
// one's department inside a scenario cannot. Mirror desktop_context.py.
export function profileOnly(text: string) {
  return /^(?:(?:내|제|나의|저의|우리|로그인한(?:내|사용자의)?)(?:소속|부서|직무|직책|팀|역할)(?:(?:와|과|및|·)(?:소속|부서|직무|직책|팀|역할))?(?:이름|정보)?(?:은|는|이|가|을|를)?(?:뭐야|뭐지|뭔가요|어디야|어디지|어디인가요|(?:알려|말해|보여)(?:줘요?|주세요))?|(?:what(?:is|'s)|show|tellme)my(?:department|team|role|jobtitle))$/iu.test(
    text
      .normalize("NFKC")
      .replace(/\s+/gu, "")
      .replace(/[.?!…]+$/u, ""),
  );
}

export function independent(text: string) {
  return (
    profileOnly(text) ||
    /^(?:새(?:로운)?\s*(?:주제|질문)|다른\s*(?:질문|주제)|new (?:topic|question))\s*[:：]\s*\S/iu.test(
      text.normalize("NFKC").trim(),
    )
  );
}

export function exampleActive(
  question: string,
  history: { question: string }[],
  resuming: boolean,
) {
  if (illustrative(question)) return true;
  if (!resuming && independent(question)) return false;
  for (let i = history.length - 1; i >= 0; i--) {
    const text = history[i].question;
    if (illustrative(text)) return true;
    if (independent(text)) return false;
  }
  return false;
}

// A transient reading of what the user asked for, never an answer. Only
// recognized dates, line codes and fixed labels can reach the opening line.
// In particular never echo an identifier from an arbitrary part of a prompt.
function requestedScope(q: string) {
  const dates = [
    ...q.matchAll(
      /(?<!\d)(20\d{2})\s*(?:년\s*|[-./])(\d{1,2})\s*(?:월\s*|[-./])(\d{1,2})(?:일)?(?!\d)/gu,
    ),
  ];
  const range = /부터|까지|[~～]|기간|지난주|지난\s*달|최근\s*\d/u.test(q);
  let day = "";
  if (dates.length === 1 && !range) {
    const [, year, month, date] = dates[0].map(Number);
    const stamp = new Date(Date.UTC(year, month - 1, date));
    if (stamp.getUTCMonth() + 1 === month && stamp.getUTCDate() === date)
      day = year + "년 " + month + "월 " + date + "일";
  } else if (!dates.length && !range) {
    const relative = q.match(/오늘|어제|그제/gu);
    if (relative?.length === 1) day = relative[0];
  }
  const lines = new Set(
    q.match(/\bP\d{1,3}[A-Z]\b/gi)?.map((s) => s.toUpperCase()),
  );
  const line =
    lines.size === 1 &&
    !/제외|빼고/u.test(q.replace(/다른\s*라인(?:은|을)?\s*(?:제외|빼고)/gu, ""))
      ? [...lines][0] + " 라인"
      : "";
  return [day, line].filter(Boolean).join(" ");
}

export function replyOpening(question: string) {
  const q = question.slice(0, 4000);
  if (/비밀|인증|사번|토큰|password|bearer|secret|https?:/iu.test(q))
    return "요청하신 내용을 확인하겠습니다.";
  const scope = requestedScope(q);
  const prefix = scope ? scope + " " : "";
  if (/보고서|리포트/iu.test(q) && /만들|작성|생성|정리/u.test(q))
    return prefix + "보고서에 넣을 자료와 구역을 확인하겠습니다.";
  if (/오픈\s*이슈|open\s*issues?|\bNCR\b/iu.test(q))
    return (
      prefix +
      (/사진|이미지|첨부/u.test(q)
        ? "오픈이슈의 현상과 사진을 건별로 확인하겠습니다."
        : "오픈이슈 목록과 처리 상태를 확인하겠습니다.")
    );
  if (/EIS/i.test(q) && /LMS/i.test(q) && /월|작업일|일별/u.test(q))
    return "EIS와 LMS의 조회 기간을 확인하고, 월간 집계와 작업일 수량은 따로 보겠습니다.";
  if (/EIS/i.test(q) && /불량|부적합/u.test(q))
    return prefix + "EIS 불량 등록 내역에서 수량과 유형을 확인하겠습니다.";
  if (/자주\s*검사|SPC/iu.test(q) && /NG|미측정|불량/iu.test(q))
    return prefix + "검사 항목별로 NG 기록과 미측정 내역을 구분해 보겠습니다.";
  if (/목표량|생산\s*(?:목표|계획)/u.test(q))
    return (
      prefix +
      (/품번/u.test(q)
        ? "품번별 생산 목표량을 확인하겠습니다."
        : "생산 목표와 조회 기준을 확인하겠습니다.")
    );
  if (/생산\s*실적|달성률/u.test(q))
    return prefix + "생산 실적과 집계 기준을 확인하겠습니다.";
  if (/표|그래프|차트/u.test(q) && /비교|보여|정리|추이/u.test(q))
    return prefix + "자료의 항목과 단위를 확인하겠습니다.";
  return "질문의 핵심부터 정리하겠습니다.";
}

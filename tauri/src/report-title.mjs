/** Compact the question for the saved thread title; message text is never changed. */
export function compactConversationTitle(value) {
    const original = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!original) return '';
    // Use the first request, not the following instructions about answer format.
    // Sentence boundaries require whitespace, so decimal thresholds and dates survive.
    const subject = original.split(/[.!?。]\s+(?=\S)/u)[0];
    let concise = subject
        .replace(/^(?:안녕하세요[.!]?\s*|혹시\s+|부탁인데\s+|제발\s+)/u, '')
        .replace(/\bSEOHAN\s*[·:]\s*/giu, '')
        .replace(/\s*(?:(?:정리|확인|분석|조사|비교)(?:해\s*(?:줘|주세요|줄래|주시겠어요)|해\s*봐|해주세요)|(?:알려|보여|만들어)\s*(?:줘|주세요|줄래|주시겠어요)|부탁(?:해요|합니다|드려요|드립니다))\s*[.!?~\\]*$/u, '')
        .replace(/(라인|설비|공정)의\s+/gu, '$1 ')
        .replace(/([가-힣A-Za-z]{2,})\s+(\S+?)(?:와|과)\s+\1\s+(\S+)/gu, '$1 $2·$3')
        .replace(/\s+및\s+/gu, ' · ')
        .replace(/([가-힣%\d])(?:을|를)\s*$/u, '$1')
        .replace(/\b(20\d{2})(?:년\s*|[-.])(\d{1,2})(?:월\s*|[-.])(\d{1,2})일?/gu, (_, year, month, day) => `${year.slice(2)}.${month.padStart(2, '0')}.${day.padStart(2, '0')}`)
        .replace(/(\d{1,2})월\s*(\d{1,2})일/gu, '$1/$2')
        .replace(/공구\s*교체/gu, '공구교체')
        .replace(/공구사용량\s*통계/gu, '공구사용')
        .replace(/(공구교체|코일사용|코일교체)\s+현황/gu, '$1')
        .replace(/드릴\s+라인/gu, '드릴')
        .replace(/설비\s+목록/gu, '설비')
        .replace(/\s*·\s*/gu, '·')
        .trim() || original;
    if (Array.from(concise).length > 28) {
        concise = concise
            .replace(/\s+(?:상세하게|자세하게|상세히|자세히|한눈에|함께)\b/gu, '')
            .replace(/\s+그리고\s+/gu, ' · ')
            .replace(/(\S+)(?:와|과)\s+(?=\S)/gu, '$1·');
    }
    // Keep whole words/identifiers when possible; bound by Unicode code points.
    const chars = Array.from(concise);
    if (chars.length <= 28) return concise;
    const prefix = chars.slice(0, 27).join('');
    const boundary = prefix.lastIndexOf(' ');
    return `${(boundary >= 18 ? prefix.slice(0, boundary) : prefix).trimEnd()}…`;
}

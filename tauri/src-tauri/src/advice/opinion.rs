//! Only selected, filtered text goes to the chosen reviewer. Clicks never
//! leave the PC. Nothing about the window, link, employer, or user is part
//! of this wire contract.
use super::rules::{self, card, resident, Finding, Level, Review, Seen};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroizing;

const READ: usize = 2000;
const LINES: usize = 4;
const WIDTH: usize = 90;
/// What one row of the card holds, in CSS pixels, with a little to spare.
const ROW: f64 = 308.0;

/// `text` cut to `most` characters.
fn cut(text: &str, most: usize) -> &str {
    text.char_indices()
        .nth(most)
        .map_or(text, |(at, _)| &text[..at])
}
/// A date, alone or at the front of a longer run of numbers.
fn dated(groups: &[&str]) -> bool {
    groups.len() >= 3
        && groups[0].len() == 4
        && (groups[0].starts_with("19") || groups[0].starts_with("20"))
        && groups[1].len() <= 2
        && groups[2].len() <= 2
}
/// A telephone number written in three groups.
fn phone(groups: &[String]) -> bool {
    matches!(groups, [a, b, c] if a.starts_with('0')
        && (2..=3).contains(&a.len())
        && (3..=4).contains(&b.len())
        && c.len() == 4)
}
/// Covers resident registration, card, account and telephone numbers: every
/// digit of a run of nine or more that dashes join, and of the three kinds
/// whose groups are told also when written with spaces. Dates and amounts
/// stay.
pub(super) fn cover(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let digit = |at: usize| chars.get(at).is_some_and(char::is_ascii_digit);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < chars.len() {
        if !digit(at) {
            out.push(chars[at]);
            at += 1;
            continue;
        }
        // The longest run joined by `joins`, one sign between two digits.
        let run = |joins: &[char]| {
            let mut end = at;
            while digit(end)
                || (chars.get(end).is_some_and(|c| joins.contains(c)) && digit(end + 1))
            {
                end += 1;
            }
            end
        };
        let written: String = chars[at..run(&['-', ' '])].iter().collect();
        let groups: Vec<String> = written.split(['-', ' ']).map(str::to_owned).collect();
        // Groups of digits and the signs between them, one character each.
        let told = (1..=groups.len().min(4)).rev().find_map(|count| {
            let head = &groups[..count];
            let length = head.iter().map(String::len).sum::<usize>() + count - 1;
            (card(head) || resident(head) || phone(head)).then_some(at + length)
        });
        let dashed = run(&['-']);
        let plain: String = chars[at..dashed].iter().collect();
        let parts: Vec<&str> = plain.split('-').collect();
        let digits = plain.chars().filter(char::is_ascii_digit).count();
        let long = (digits >= 9 && !dated(&parts)).then_some(dashed);
        let Some(end) = told.max(long) else {
            // Nothing to cover: the run goes through as it is.
            out.push_str(&plain);
            at = dashed;
            continue;
        };
        out.extend(
            chars[at..end]
                .iter()
                .map(|c| if c.is_ascii_digit() { '●' } else { *c }),
        );
        at = end;
    }
    out
}
fn secret(low: &str) -> bool {
    if [
        "■■",
        "://",
        "www.",
        "@",
        "bearer ",
        "sk-ant-",
        "sb_secret_",
        "-----begin ",
        "api_key",
        "api-key",
        "access_token",
        "eyj",
    ]
    .iter()
    .any(|p| low.contains(p))
    {
        return true;
    }
    let compact: String = low.chars().filter(|c| !c.is_whitespace()).collect();
    [
        "비밀번호",
        "비번",
        "pass",
        "password",
        "otp",
        "인증번호",
        "암호",
        "token",
        "secret",
        "key",
    ]
    .iter()
    .any(|label| {
        compact
            .match_indices(label)
            .any(|(i, _)| compact[i + label.len()..].starts_with([':', '=']))
    }) || low
        .split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '_' | '-'))
        .any(|s| s.len() >= 32)
}

/// Make one selection, never a fallback document or a substring that could
/// lose a negation. The guard for local login secrets has already run.
pub(super) fn question(seen: &Seen) -> Option<Zeroizing<String>> {
    if !seen.drag {
        return None;
    }
    let raw: String = seen.selection.trim().nfkc().collect();
    if raw.is_empty() || raw.chars().count()>READ || secret(&raw.to_lowercase())
        || raw.chars().any(|c| (c.is_control() && !matches!(c,'\t'|'\r'|'\n')) ||
            matches!(c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{2069}'|'\u{feff}')) {
        return None;
    }
    let mut out = Zeroizing::new(String::new());
    for c in cover(&raw).chars() {
        if c.is_numeric() || c == '●' {
            if !out.ends_with('●') {
                out.push('●');
            }
        } else {
            out.push(c);
        }
    }
    out.chars().any(char::is_alphabetic).then_some(out)
}

#[derive(Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Intent {
    Notice,
    Request,
    Other,
    Uncertain,
}
#[derive(Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
enum Signal {
    AccountChange,
    CredentialRequest,
    UrgentPayment,
}
#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Decision {
    intent: Intent,
    signals: Vec<Signal>,
    reason: String,
    check: String,
    next: String,
}
impl Decision {
    pub(super) fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let text = text
            .strip_prefix("```json")
            .and_then(|s| s.strip_suffix("```"))
            .unwrap_or(text);
        if text.len() > 4096 {
            return None;
        }
        let d: Self = serde_json::from_str(text).ok()?;
        if (d.intent == Intent::Request) == d.signals.is_empty()
            || d.signals
                .iter()
                .enumerate()
                .any(|(i, s)| d.signals[..i].contains(s))
            || [&d.reason, &d.check, &d.next].into_iter().any(|s| {
                s.trim().is_empty()
                    || s.chars().count() > WIDTH
                    || secret(&s.to_lowercase())
                    || s.chars()
                        .any(|c| c.is_control() || c.is_numeric() || matches!(c, '<' | '>'))
            })
        {
            return None;
        }
        Some(d)
    }
    pub(super) fn opinion(&self) -> Vec<Line> {
        lines(&format!(
            "판단 · {}\n확인 · {}\n다음 · {}",
            self.reason, self.check, self.next
        ))
    }
    /// A notice may correct only a language-based suspicion. Local evidence
    /// about attachments, addresses and personal numbers is independent.
    pub(super) fn apply(&self, review: &mut Review) {
        let mut out = std::mem::take(&mut review.findings);
        match self.intent {
            Intent::Notice => {
                out.retain(|f| {
                    !matches!(
                        f.rule,
                        "account_change" | "credential_request" | "urgent_payment"
                    )
                });
                out.push(Finding {
                    rule: "notice",
                    level: Level::Note,
                    title: "예방 안내",
                    detail: "선택한 글은 주의를 당부하는 내용입니다.".into(),
                });
            }
            Intent::Request => {
                for signal in &self.signals {
                    let finding = match signal {
                        Signal::AccountChange => rules::account_change_finding(),
                        Signal::CredentialRequest => rules::credential_request_finding(),
                        Signal::UrgentPayment => rules::urgent_payment_finding(),
                    };
                    if !out.iter().any(|f| f.rule == finding.rule) {
                        out.push(finding);
                    }
                }
            }
            Intent::Uncertain => {
                out.push(Finding {
                    rule: "uncertain",
                    level: Level::Caution,
                    title: "문맥 확인 필요",
                    detail: "선택한 범위만으로는 요청 의도가 분명하지 않습니다.".into(),
                });
            }
            Intent::Other => {}
        }
        *review = rules::rank(out);
    }
}
/// A line of the answer and how many rows of the card it takes.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(super) struct Line {
    pub(super) text: String,
    pub(super) rows: u8,
}
impl Line {
    fn new(text: String) -> Self {
        // The widest of each kind in the card's 12.5 pixel type, measured:
        // one row is said only when the line surely fits it.
        let wide: f64 = text
            .chars()
            .map(|c| match c {
                ' ' | '·' | '.' | ',' | ':' => 3.6,
                'W' | 'M' | 'm' | 'w' | '@' | '%' => 11.6,
                'A'..='Z' => 9.2,
                c if c.is_ascii() => 8.0,
                _ => 11.5,
            })
            .sum();
        let rows = if wide <= ROW { 1 } else { 2 };
        Self { text, rows }
    }
}
/// The answer as the card shows it: at most four plain lines.
pub(super) fn lines(answer: &str) -> Vec<Line> {
    answer
        .lines()
        .map(|line| {
            let plain: String = line
                .chars()
                .filter(|c| !c.is_control() && !matches!(c, '*' | '`' | '#' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}'))
                .collect();
            let plain = plain
                .trim()
                .trim_start_matches(['-', '•', '·', '>'])
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let short = cut(&plain, WIDTH);
            if short.len() < plain.len() {
                format!("{}…", short.trim_end())
            } else {
                plain
            }
        })
        .filter(|line| !line.is_empty())
        .take(LINES)
        .map(Line::new)
        .collect()
}
/// What the card says when no opinion came.
pub(super) fn failure(code: &str) -> &'static str {
    match code {
        "METIS_UNAVAILABLE" => "FACTOR 검토 서버에 연결할 수 없어 PC 결과만 표시합니다.",
        "METIS_LIMIT" => "FACTOR 검토 요청이 많습니다. 잠시 후 다시 시도하세요.",
        "METIS_SIGN_IN" => "FACTOR 로그인을 확인해 주세요.",
        "METIS_INVALID" => "검토할 글의 길이와 민감한 정보 포함 여부를 확인하세요.",
        "AGENT_ACK" => "Claude Code 연결 필요 · 설정 › AI 공급자 계정",
        "AGENT_CHAT_SIGNED_OUT" => "Claude 로그인 만료 · 설정 › AI 공급자 계정",
        "AGENT_NOT_READY" | "AGENT_UNTRUSTED" => "Claude Code 확인 필요 · 설정 › AI 공급자 계정",
        "AGENT_CHAT_TIMEOUT" => "Claude 응답 지연 · 잠시 뒤 다시 누르기",
        said if said.starts_with("AGENT_CHAT_CLAUDE:") && said.to_lowercase().contains("limit") => {
            "Claude 사용 한도 도달 · 초기화된 뒤 다시"
        }
        "AGENT_START" => "Claude Code를 시작할 수 없습니다. 잠시 뒤 다시 시도하세요.",
        said if said.starts_with("AGENT_CHAT_CLAUDE:") => {
            "Claude가 응답하지 않습니다. 잠시 뒤 다시 시도하세요."
        }
        _ => "모델 의견을 받지 못해 PC 결과만 표시합니다.",
    }
}

#[cfg(test)]
mod tests {
    use super::super::rules::{review, Rules};
    use super::*;

    #[test]
    fn long_numbers_are_covered_and_dates_and_amounts_are_not() {
        for (raw, covered) in [
            ("계좌 110-234-567890 으로", "계좌 ●●●-●●●-●●●●●● 으로"),
            ("11023456789012", "●●●●●●●●●●●●●●"),
            ("900101-1234567", "●●●●●●-●●●●●●●"),
            ("900101 1234567", "●●●●●● ●●●●●●●"),
            ("4111 1111 1111 1111", "●●●● ●●●● ●●●● ●●●●"),
            ("전화 010-1234-5678", "전화 ●●●-●●●●-●●●●"),
            ("전화 02 345 6789 내선 12", "전화 ●● ●●● ●●●● 내선 12"),
            ("4111 1111 1111 1111 12월", "●●●● ●●●● ●●●● ●●●● 12월"),
            ("1 4111 1111 1111 1111", "1 ●●●● ●●●● ●●●● ●●●●"),
            ("2026-12-18 14:30", "2026-12-18 14:30"),
            ("12,500,000원 · 3건", "12,500,000원 · 3건"),
            (
                "단가 1500 수량 300 납기 12 25",
                "단가 1500 수량 300 납기 12 25",
            ),
            ("도면 A-1234-56", "도면 A-1234-56"),
            ("", ""),
        ] {
            assert_eq!(cover(raw), covered, "{raw}");
        }
        // Nothing but digits changes, wherever the numbers stand.
        let text = "가나 110-234-567890, 900101-1234567.\n다음 줄 010 1234 5678 끝";
        let covered = cover(text);
        assert_eq!(covered.chars().count(), text.chars().count());
        for left in ["567890", "1234567", "5678"] {
            assert!(!covered.contains(left), "{covered}");
        }
    }

    #[test]
    fn only_user_selection_is_material_and_private_text_stays_local() {
        let mut seen = Seen {
            drag: true,
            title: "private".into(),
            name: "forbidden".into(),
            document: "entire mail".into(),
            link: Some("https://example.invalid/secret".into()),
            selection: "결제 계좌가 변경되었습니다. 110-234-567890".into(),
            ..Seen::default()
        };
        let clean = question(&seen).unwrap();
        assert_eq!(&*clean, "결제 계좌가 변경되었습니다. ●-●-●");
        seen.drag = false;
        assert!(question(&seen).is_none());
        seen.drag = true;
        for text in [
            "",
            "계정: ■■■■",
            "회신 user@example.org",
            "링크 https://example.org/a",
            "token=private",
            "비밀 번호: secret",
            "a\u{200b}b",
            &"가".repeat(READ + 1),
        ] {
            seen.selection = text.into();
            assert!(question(&seen).is_none());
        }
    }

    #[test]
    fn a_model_can_correct_intent_but_never_remove_an_attachment_warning() {
        let input = Seen {
            drag: true,
            selection: "계좌가 변경되었습니다. 첨부: file.pdf.exe".into(),
            ..Seen::default()
        };
        let mut r = review(&input, &Rules::default());
        let notice = serde_json::json!({"intent":"notice","signals":[],"reason":"예방 문구","check":"내용 확인","next":"직접 확인"});
        let d = Decision::parse(&notice.to_string()).unwrap();
        d.apply(&mut r);
        assert!(r.findings.iter().any(|f| f.rule == "disguised_file"));
        assert!(!r.findings.iter().any(|f| f.rule == "account_change"));
        assert_eq!(r.level, Some(Level::Risk));
        let mut bad = notice.clone();
        for (key, value) in [
            ("intent", "request"),
            ("intent", "approved"),
            ("check", "https://example.org"),
            ("next", "전송\n추가"),
            ("tools", "x"),
        ] {
            bad.clone_from(&notice);
            bad[key] = value.into();
            assert!(Decision::parse(&bad.to_string()).is_none());
        }
        bad = notice;
        bad["intent"] = "request".into();
        bad["signals"] = serde_json::json!(["account_change"]);
        let mut calm = review(&Seen::default(), &Rules::default());
        Decision::parse(&bad.to_string()).unwrap().apply(&mut calm);
        assert_eq!(calm.level, Some(Level::Risk));
    }

    #[test]
    fn an_answer_becomes_a_few_plain_lines() {
        let said = |answer: &str| -> Vec<(String, u8)> {
            lines(answer)
                .into_iter()
                .map(|l| (l.text, l.rows))
                .collect()
        };
        let one = |text: &str| (text.to_string(), 1);
        assert_eq!(
            said("**판단**: 진행 보류 권장\n\n- 확인: `기존 번호`로 전화\r\n• 다음:  회신  금지\n# 넷\n다섯"),
            [
                one("판단: 진행 보류 권장"),
                one("확인: 기존 번호로 전화"),
                one("다음: 회신 금지"),
                one("넷")
            ]
        );
        assert_eq!(said(&"가".repeat(26))[0].1, 1);
        assert_eq!(said(&"가".repeat(27))[0].1, 2);
        let long = said(&"가".repeat(200));
        assert_eq!(long[0].0.chars().count(), WIDTH + 1);
        assert!(long[0].0.ends_with('…') && long[0].1 == 2);
        assert!(lines(" \n\u{200b}\n").is_empty());
    }

    #[test]
    fn a_failure_says_what_to_do() {
        for (code, word) in [
            ("AGENT_ACK", "연결 필요"),
            ("AGENT_CHAT_SIGNED_OUT", "로그인"),
            ("AGENT_UNTRUSTED", "확인 필요"),
            ("AGENT_CHAT_TIMEOUT", "지연"),
            ("AGENT_CHAT_CLAUDE:You've hit your weekly limit", "한도"),
            ("AGENT_CHAT_CLAUDE:Overloaded", "잠시 뒤"),
            ("AGENT_START", "잠시 뒤"),
        ] {
            assert!(failure(code).contains(word), "{code}");
        }
    }
}

//! The first look at what a click or a drag reached: rules on this PC, no
//! model and no network. Each rule names what it found in a few words, and
//! never repeats a personal number it counted. The gravest finding comes
//! first.
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Level {
    Note,
    Caution,
    Risk,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Finding {
    pub(crate) rule: &'static str,
    pub(crate) level: Level,
    pub(crate) title: &'static str,
    pub(crate) detail: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Review {
    /// The gravest finding's level; none when nothing was found.
    pub(crate) level: Option<Level>,
    pub(crate) verdict: &'static str,
    pub(crate) findings: Vec<Finding>,
}

/// What was read where the pointer let go. A drag reads its selection; a
/// click reads the control, the window title and the document it is in.
#[derive(Default, Debug)]
pub(crate) struct Seen {
    pub(crate) drag: bool,
    pub(crate) role: &'static str,
    pub(crate) name: String,
    pub(crate) link: Option<String>,
    pub(crate) selection: String,
    pub(crate) document: String,
    /// Short captions in the window: attachments, senders, buttons.
    pub(crate) labels: Vec<String>,
    pub(crate) title: String,
}

/// The company's own domains, as registrable names such as `example.com`.
#[derive(Default, Debug, Clone)]
pub(crate) struct Rules {
    pub(crate) domains: Vec<String>,
}

const SHOWN: usize = 4;
const RISKY: &[&str] = &[
    "exe", "scr", "bat", "cmd", "pif", "cpl", "vbs", "vbe", "wsf", "wsh", "ps1", "msi", "msix",
    "appx", "lnk", "hta", "jar", "iso", "img", "reg", "apk", "jse",
];
/// Script files are common in technical mail: only an attachment caption
/// or a disguise makes them count.
const SCRIPTS: &[&str] = &["js"];
const DOCUMENTS: &[&str] = &[
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "hwp", "hwpx", "txt", "jpg", "jpeg", "png",
    "gif", "zip", "csv",
];

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Action {
    Send,
    Delete,
    Approve,
    Transfer,
}

/// The kind of step a pressed control takes, by its caption.
pub(crate) fn action(role: &str, name: &str) -> Option<Action> {
    if !matches!(role, "button" | "menu" | "link" | "item" | "tab") {
        return None;
    }
    let name = name
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    if name.is_empty() || name.chars().count() > 20 {
        return None;
    }
    let has = |words: &[&str]| words.iter().any(|w| name.contains(w));
    if has(&["취소", "cancel", "반려", "보류", "되돌리기", "undo"]) {
        return None;
    }
    if has(&["이체", "송금", "지급 실행", "입금 처리", "transfer", "wire"]) {
        Some(Action::Transfer)
    } else if has(&["승인", "결재", "합의", "approve"]) && !has(&["요청"]) {
        Some(Action::Approve)
    } else if has(&[
        "보내기",
        "전송",
        "발송",
        "회신",
        "답장",
        "send",
        "reply",
        "요청",
    ]) {
        Some(Action::Send)
    } else if has(&["삭제", "지우기", "비우기", "delete", "remove"]) {
        Some(Action::Delete)
    } else {
        None
    }
}

/// Byte offsets of every occurrence of the words, in order.
fn hits(hay: &str, words: &[&str]) -> Vec<usize> {
    let mut found: Vec<usize> = words
        .iter()
        .flat_map(|w| hay.match_indices(w).map(|(at, _)| at))
        .collect();
    found.sort_unstable();
    found
}
/// The two closest candidates on either side of a hit suffice. Repeated
/// input must not generate a quadratic number of word pairs.
fn near(hay: &str, a: &[&str], b: &[&str], within: usize) -> bool {
    let ys = hits(hay, b);
    hits(hay, a).into_iter().any(|x| {
        let i = ys.partition_point(|&y| y < x);
        ys[i.saturating_sub(1)..ys.len().min(i + 1)]
            .iter()
            .any(|&y| {
                x.abs_diff(y) <= within * 4 && hay[x.min(y)..x.max(y)].chars().count() <= within
            })
    })
}

fn has(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.contains(w))
}

/// Scope a warning to its own clause. A quoted prevention notice must not
/// cancel a separate payment instruction in the same selection.
fn clauses(text: &str) -> impl Iterator<Item = &str> {
    text.split(['.', '!', '?', ';', '\n', '。', '！', '？', '…'])
        .flat_map(|s| s.split("하지만"))
        .flat_map(|s| s.split("그러나"))
        .flat_map(|s| s.split("다만"))
        .flat_map(|s| s.split(" instead "))
        .flat_map(|s| s.split(" but "))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn instruction(low: &str) -> bool {
    has(
        low,
        &[
            "부탁",
            "바랍니다",
            "해 줘",
            "해주세요",
            "해 주세요",
            "보내 주세요",
            "보내주세요",
            "보내 주시",
            "보내주시",
            "요망",
            "하셔야",
            "please",
            "kindly",
        ],
    )
}

fn preventive(low: &str) -> bool {
    has(
        low,
        &[
            "마세요",
            "마십시오",
            "말아",
            "말고",
            "않습니다",
            "않는",
            "금지",
            "할 수 없습니다",
            "never ",
            "do not ",
            "don't ",
        ],
    ) || (!instruction(low)
        && has(
            low,
            &[
                "주의",
                "조심",
                "경고",
                "예방",
                "수법",
                "교육",
                "대응 방법",
                "위험 신호",
                "신고",
                "사기 사례",
                "beware",
                "warning",
                "prevention",
                "red flag",
            ],
        ))
}

fn account_change(low: &str) -> bool {
    const RECIPIENT: &[&str] = &[
        "계좌",
        "입금처",
        "결제처",
        "통장",
        "수취처",
        "bank account",
        "bank detail",
        "banking detail",
        "remittance",
    ];
    const TRANSFER: &[&str] = &[
        "입금", "송금", "이체", "대금", "지급", "보내", "결제", "transfer", "remit", "payment",
        "wire",
    ];
    if !has(low, RECIPIENT) {
        return false;
    }
    clauses(low).any(|clause| {
        if preventive(clause) {
            return false;
        }
        let compact: String = clause.chars().filter(|c| !c.is_whitespace()).collect();
        if has(
            &compact,
            &[
                "변경없",
                "변경이없",
                "변경은없",
                "바뀌지않",
                "변동없",
                "변동이없",
                "unchanged",
                "nochange",
            ],
        ) {
            return false;
        }
        let changed = near(
            clause,
            RECIPIENT,
            &["변경", "바뀌", "바꾸", "변동", "교체", "changed", "updated"],
            20,
        );
        let redirect = near(
            clause,
            RECIPIENT,
            &[
                "대신",
                "개설",
                "신규",
                "새로",
                "다른",
                "new bank",
                "new account",
            ],
            18,
        ) || has(
            &compact,
            &["새계좌", "새통장", "새입금처", "새수취처", "새결제처"],
        );
        changed || (redirect && (instruction(clause) || has(clause, TRANSFER)))
    })
}

fn credential_request(low: &str) -> bool {
    clauses(low).any(|s| {
        !preventive(s)
            && near(
                s,
                &[
                    "비밀번호",
                    "패스워드",
                    "password",
                    "otp",
                    "인증번호",
                    "인증 번호",
                    "보안카드",
                    "보안 카드",
                    "pin 번호",
                ],
                &[
                    "알려",
                    "보내",
                    "회신",
                    "입력해",
                    "적어",
                    "확인해 주",
                    "send",
                    "reply",
                    "confirm your",
                ],
                25,
            )
    })
}

fn urgent_payment(low: &str) -> bool {
    clauses(low).any(|s| {
        !preventive(s)
            && near(
                s,
                &[
                    "긴급",
                    "급히",
                    "급하게",
                    "즉시",
                    "오늘 중",
                    "오늘중",
                    "당일",
                    "asap",
                    "urgent",
                    "immediately",
                ],
                &[
                    "송금", "이체", "입금", "결제", "지급", "transfer", "wire", "payment",
                ],
                30,
            )
    })
}

/// Runs of digits joined by single dashes or spaces, as digit groups.
fn numbers(text: &str) -> Vec<Vec<String>> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = vec![];
    let mut at = 0;
    while at < chars.len() {
        if !chars[at].is_ascii_digit() || (at > 0 && chars[at - 1].is_ascii_digit()) {
            at += 1;
            continue;
        }
        let mut groups = vec![String::new()];
        while at < chars.len() {
            let c = chars[at];
            if c.is_ascii_digit() {
                groups.last_mut().unwrap().push(c);
                at += 1;
            } else if matches!(c, '-' | ' ')
                && chars.get(at + 1).is_some_and(char::is_ascii_digit)
                && !groups.last().unwrap().is_empty()
            {
                groups.push(String::new());
                at += 1;
            } else {
                break;
            }
        }
        out.push(groups);
    }
    out
}
pub(super) fn resident(groups: &[String]) -> bool {
    let joined: String = groups.concat();
    let shape: Vec<usize> = groups.iter().map(String::len).collect();
    if !matches!(shape.as_slice(), [6, 7] | [13]) || joined.len() != 13 {
        return false;
    }
    let digit = |i: usize| joined.as_bytes()[i] - b'0';
    let month = digit(2) * 10 + digit(3);
    let day = digit(4) * 10 + digit(5);
    (1..=12).contains(&month) && (1..=31).contains(&day) && (1..=8).contains(&digit(6))
}
pub(super) fn card(groups: &[String]) -> bool {
    let joined: String = groups.concat();
    let shape = groups.iter().map(String::len).collect::<Vec<_>>();
    if !(shape == [4, 4, 4, 4] || shape == [16]) {
        return false;
    }
    // Luhn: a run of sixteen digits that is no card number rarely passes.
    let sum: u32 = joined
        .bytes()
        .rev()
        .enumerate()
        .map(|(i, b)| {
            let d = u32::from(b - b'0');
            if i % 2 == 1 {
                let twice = d * 2;
                if twice > 9 {
                    twice - 9
                } else {
                    twice
                }
            } else {
                d
            }
        })
        .sum();
    sum % 10 == 0
}
/// Counts of resident registration numbers and card numbers.
fn personal(text: &str) -> (usize, usize) {
    numbers(text).iter().fold((0, 0), |(r, c), groups| {
        (
            r + usize::from(resident(groups)),
            c + usize::from(card(groups)),
        )
    })
}

/// The largest amount in won, as written.
fn amount(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut best: Option<(f64, String)> = None;
    let mut at = 0;
    while at < chars.len() {
        if !chars[at].is_ascii_digit()
            || (at > 0 && (chars[at - 1].is_ascii_digit() || chars[at - 1] == ','))
        {
            at += 1;
            continue;
        }
        let start = at;
        while at < chars.len()
            && (chars[at].is_ascii_digit()
                || (matches!(chars[at], ',' | '.')
                    && chars.get(at + 1).is_some_and(char::is_ascii_digit)))
        {
            at += 1;
        }
        let written: String = chars[start..at].iter().collect();
        let mut unit_at = at;
        if chars.get(unit_at) == Some(&' ') {
            unit_at += 1;
        }
        let rest: String = chars[unit_at..chars.len().min(unit_at + 4)]
            .iter()
            .collect();
        let (scale, unit) = if rest.starts_with("억 원") || rest.starts_with("억원") {
            (1e8, "억원")
        } else if rest.starts_with("억") {
            (1e8, "억")
        } else if rest.starts_with("만 원") || rest.starts_with("만원") {
            (1e4, "만원")
        } else if rest.starts_with("천 원") || rest.starts_with("천원") {
            (1e3, "천원")
        } else if rest.starts_with('원') {
            (1.0, "원")
        } else {
            continue;
        };
        let Ok(value) = written.replace(',', "").parse::<f64>() else {
            continue;
        };
        let value = value * scale;
        if best.as_ref().is_none_or(|(most, _)| value > *most) {
            best = Some((value, format!("{written}{unit}")));
        }
    }
    best.map(|(_, text)| text)
}

/// A due date the text sets: the day named right before 까지 or 마감.
fn deadline(text: &str) -> Option<String> {
    const DAYS: &[&str] = &[
        "오늘",
        "내일",
        "모레",
        "금일",
        "명일",
        "이번 주",
        "금주",
        "다음 주",
        "월요일",
        "화요일",
        "수요일",
        "목요일",
        "금요일",
        "주말",
    ];
    for at in hits(text, &["까지", "마감"]) {
        let until = text[at..].starts_with("까지");
        let before = text[..at].trim_end();
        let day = DAYS
            .iter()
            .find(|d| before.ends_with(*d))
            .map(|d| d.to_string());
        let date = || {
            let tail: Vec<char> = before
                .chars()
                .rev()
                .take_while(|c| {
                    c.is_ascii_digit() || matches!(c, '월' | '일' | '/' | '.' | '-' | ' ')
                })
                .collect();
            let written: String = tail.into_iter().rev().collect();
            let written = written
                .trim_start_matches(|c: char| !c.is_ascii_digit())
                .trim();
            written
                .contains(|c: char| c.is_ascii_digit())
                .then(|| written.split_whitespace().collect::<Vec<_>>().join(" "))
        };
        if let Some(day) = day.or_else(date) {
            return Some(if until {
                format!("{day}까지")
            } else {
                format!("{day} 마감")
            });
        }
    }
    None
}

/// File names with a running extension. `strict` also counts scripts; a
/// disguised name, a document extension in front of a running one or a
/// direction override character, always counts.
fn risky_files(text: &str, strict: bool) -> Vec<(String, bool)> {
    let mut out: Vec<(String, bool)> = vec![];
    for raw in text.split(|c: char| c.is_whitespace() || "\"'<>()[]{}|,;「」『』【】".contains(c))
    {
        let token = raw.trim_matches(|c: char| matches!(c, '.' | '!' | '?' | ':'));
        let name = token.rsplit(['/', '\\']).next().unwrap_or(token);
        let shown: String = name
            .chars()
            .filter(|c| !matches!(*c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
            .collect();
        let overridden = shown.len() != name.len();
        let Some((stem, ext)) = shown.rsplit_once('.') else {
            continue;
        };
        let ext = ext.to_lowercase();
        let inner = stem.rsplit_once('.').map(|(_, e)| e.to_lowercase());
        let running = RISKY.contains(&ext.as_str()) || SCRIPTS.contains(&ext.as_str());
        let disguised =
            overridden || (running && inner.as_deref().is_some_and(|e| DOCUMENTS.contains(&e)));
        let counts = disguised
            || (RISKY.contains(&ext.as_str()) && !token.contains("://"))
            || (strict && SCRIPTS.contains(&ext.as_str()));
        if counts
            && !stem.is_empty()
            && shown.chars().count() <= 120
            && !out.iter().any(|(n, _)| *n == shown)
        {
            out.push((shown, disguised));
        }
    }
    out
}

/// The registrable part of a host: the last two labels, or three under a
/// second-level name such as co.kr.
fn registrable(host: &str) -> String {
    let host = host.trim_end_matches('.').to_lowercase();
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return host;
    }
    let second = labels[labels.len() - 2];
    let top = labels[labels.len() - 1];
    let take = if top.len() == 2
        && matches!(
            second,
            "co" | "or" | "go" | "ac" | "ne" | "re" | "pe" | "com" | "net" | "org" | "gov" | "edu"
        )
        && labels.len() >= 3
    {
        3
    } else {
        2
    };
    labels[labels.len() - take..].join(".")
}
fn first_label(domain: &str) -> &str {
    domain.split('.').next().unwrap_or(domain)
}
fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut last = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let next = (row[j + 1] + 1)
                .min(row[j] + 1)
                .min(last + usize::from(ca != cb));
            last = row[j + 1];
            row[j + 1] = next;
        }
    }
    row[b.len()]
}
/// A domain that passes for the company's: the same name under another
/// ending, a name one or two letters off, or the name inside another one.
fn passes_for(found: &str, company: &str) -> bool {
    let (found, company) = (registrable(found), registrable(company));
    if found == company {
        return false;
    }
    let (f, c) = (first_label(&found), first_label(&company));
    c.len() >= 4 && (f == c || (1..=2).contains(&distance(f, c)) || f.contains(c))
}
/// Hosts named in text: of mail addresses and of web addresses.
fn hosts(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for token in text.split(|c: char| c.is_whitespace() || "\"'<>()[]{}|,;".contains(c)) {
        let token = token.trim_matches(|c: char| matches!(c, '.' | ':' | '!' | '?'));
        let host = if let Some((_, domain)) = token.rsplit_once('@') {
            Some(domain.to_lowercase())
        } else if token.contains("://") || token.starts_with("www.") {
            let full = if token.contains("://") {
                token.to_string()
            } else {
                format!("http://{token}")
            };
            url::Url::parse(&full)
                .ok()
                .and_then(|u| u.host_str().map(str::to_lowercase))
        } else {
            None
        };
        if let Some(host) = host.filter(|h| h.contains('.') && h.len() <= 100) {
            if !out.contains(&host) {
                out.push(host);
            }
        }
    }
    out
}
fn domain_like(text: &str) -> Option<String> {
    let text = text.trim();
    if text.contains(char::is_whitespace) || !text.contains('.') {
        return None;
    }
    let full = if text.contains("://") {
        text.to_string()
    } else {
        format!("http://{text}")
    };
    let host = url::Url::parse(&full).ok()?.host_str()?.to_lowercase();
    let top = host.rsplit('.').next()?;
    // "견적서.pdf" names a file, not a site.
    let file = [DOCUMENTS, RISKY, SCRIPTS]
        .iter()
        .any(|list| list.contains(&top));
    (top.len() >= 2 && top.chars().all(|c| c.is_ascii_alphabetic()) && !file).then_some(host)
}

fn link_findings(shown: &str, href: &str, rules: &Rules, out: &mut Vec<Finding>) {
    let Ok(url) = url::Url::parse(href.trim()) else {
        return;
    };
    if !matches!(url.scheme(), "http" | "https") {
        if url.scheme() == "file" {
            out.push(Finding {
                rule: "link_file",
                level: Level::Caution,
                title: "파일을 여는 링크",
                detail: "PC나 공유 폴더의 파일 실행 · 출처 확인".into(),
            });
        }
        return;
    }
    let Some(host) = url.host_str().map(str::to_lowercase) else {
        return;
    };
    if !url.username().is_empty() {
        out.push(Finding {
            rule: "link_userinfo",
            level: Level::Risk,
            title: "속이는 형식의 링크",
            detail: format!("주소에 @ 포함 · 실제 {host}"),
        });
    }
    if matches!(url.host(), Some(url::Host::Ipv4(_) | url::Host::Ipv6(_))) {
        out.push(Finding {
            rule: "link_ip",
            level: Level::Caution,
            title: "IP 주소로 된 링크",
            detail: format!("{host} · 연결 전 출처 확인"),
        });
    }
    if host.split('.').any(|label| label.starts_with("xn--")) {
        out.push(Finding {
            rule: "link_idn",
            level: Level::Caution,
            title: "국제 도메인 링크",
            detail: format!("{host} · 글자가 비슷한 가짜 주소일 수 있음"),
        });
    }
    if let Some(claimed) = domain_like(shown) {
        if registrable(&claimed) != registrable(&host) {
            out.push(Finding {
                rule: "link_mismatch",
                level: Level::Risk,
                title: "표시 주소와 실제 주소가 다름",
                detail: format!("표시 {claimed} · 실제 {host}"),
            });
        }
    }
    lookalikes(&[host], rules, out);
}
fn lookalikes(found: &[String], rules: &Rules, out: &mut Vec<Finding>) {
    for host in found {
        if let Some(company) = rules.domains.iter().find(|c| passes_for(host, c)) {
            out.push(Finding {
                rule: "lookalike",
                level: Level::Risk,
                title: "회사와 비슷한 도메인",
                detail: format!("{} · 회사 도메인은 {company}", registrable(host)),
            });
            return;
        }
    }
}

fn verdict(level: Option<Level>) -> &'static str {
    match level {
        Some(Level::Risk) => "진행 보류 권장",
        Some(Level::Caution) => "확인 후 진행",
        Some(Level::Note) => "참고 사항",
        None => "특이 사항 미발견",
    }
}

pub(super) fn account_change_finding() -> Finding {
    Finding {
        rule: "account_change",
        level: Level::Risk,
        title: "계좌 변경 요청",
        detail: "기존 연락처로 전화해 확인 · 메일 회신으로 확인 금지".into(),
    }
}

pub(super) fn credential_request_finding() -> Finding {
    Finding {
        rule: "credential_request",
        level: Level::Risk,
        title: "인증 정보 요청",
        detail: "비밀번호 · OTP · 인증번호는 메일 · 메신저로 보내지 않음".into(),
    }
}

pub(super) fn urgent_payment_finding() -> Finding {
    Finding {
        rule: "urgent_payment",
        level: Level::Caution,
        title: "급한 송금 · 결제 요청",
        detail: "요청자 · 결재 절차 확인 후 진행".into(),
    }
}

pub(crate) fn review(seen: &Seen, rules: &Rules) -> Review {
    let mut out: Vec<Finding> = vec![];
    let act = if seen.drag {
        None
    } else {
        action(seen.role, &seen.name)
    };
    let labels = seen.labels.join("\n");
    // A drag asks about what was selected; a click about the window it is in.
    let body = if seen.drag {
        seen.selection.clone()
    } else {
        [seen.name.as_str(), &seen.title, &seen.document].join("\n")
    };
    let low = body.to_lowercase();
    if account_change(&low) {
        out.push(account_change_finding());
    }
    if credential_request(&low) {
        out.push(credential_request_finding());
    }
    let files: Vec<(String, bool)> = if seen.drag {
        risky_files(&body, false)
    } else {
        let mut files = risky_files(&labels, true);
        for found in risky_files(&body, false) {
            if !files.iter().any(|(n, _)| *n == found.0) {
                files.push(found);
            }
        }
        files
    };
    if let Some((name, _)) = files.iter().find(|(_, disguised)| *disguised) {
        out.push(Finding {
            rule: "disguised_file",
            level: Level::Risk,
            title: "확장자를 숨긴 파일",
            detail: format!("{name} · 열지 말고 보안 담당자에게 문의"),
        });
    } else if let Some((name, _)) = files.first() {
        out.push(Finding {
            rule: "executable_file",
            level: Level::Risk,
            title: "실행 파일 첨부",
            detail: format!("{name} · 열기 전 보낸 사람에게 확인"),
        });
    }
    if let (Some(href), false) = (seen.link.as_deref(), seen.drag) {
        link_findings(&seen.name, href, rules, &mut out);
    }
    if !rules.domains.is_empty() && !out.iter().any(|f| f.rule == "lookalike") {
        let mut found = hosts(&body);
        if !seen.drag {
            for host in hosts(&labels) {
                if !found.contains(&host) {
                    found.push(host);
                }
            }
        }
        lookalikes(&found, rules, &mut out);
    }
    if urgent_payment(&low) {
        out.push(urgent_payment_finding());
    }
    if seen.drag || act == Some(Action::Send) {
        let (residents, cards) = personal(&body);
        if residents + cards > 0 {
            let mut parts = vec![];
            if residents > 0 {
                parts.push(format!("주민등록번호 {residents}건"));
            }
            if cards > 0 {
                parts.push(format!("카드번호 {cards}건"));
            }
            parts.push("외부 전송 주의".into());
            out.push(Finding {
                rule: "personal_data",
                level: Level::Caution,
                title: "개인정보 포함",
                detail: parts.join(" · "),
            });
        }
    }
    let money = amount(&body);
    let due = deadline(&body);
    let with = |base: &str| {
        let mut parts = vec![base.to_string()];
        if let Some(money) = &money {
            parts.push(format!("금액 {money}"));
        }
        if let Some(due) = &due {
            parts.push(format!("기한 {due}"));
        }
        parts.join(" · ")
    };
    match act {
        Some(Action::Transfer) => out.push(Finding {
            rule: "action_transfer",
            level: Level::Caution,
            title: "이체 전 확인",
            detail: with("받는 사람 · 계좌 · 금액 다시 확인"),
        }),
        Some(Action::Approve) => out.push(Finding {
            rule: "action_approve",
            level: Level::Note,
            title: "결재 전 확인",
            detail: with("금액 · 기한 · 첨부 확인"),
        }),
        Some(Action::Send) => out.push(Finding {
            rule: "action_send",
            level: Level::Note,
            title: "보내기 전 확인",
            detail: "수신자 · 첨부 · 본문 다시 확인".into(),
        }),
        Some(Action::Delete) => out.push(Finding {
            rule: "action_delete",
            level: Level::Note,
            title: "삭제 전 확인",
            detail: "되돌릴 수 있는지 확인".into(),
        }),
        None if seen.drag => {
            if let Some(money) = money.clone() {
                out.push(Finding {
                    rule: "amount",
                    level: Level::Note,
                    title: "금액",
                    detail: money,
                });
            }
            if let Some(due) = due.clone() {
                out.push(Finding {
                    rule: "deadline",
                    level: Level::Note,
                    title: "기한",
                    detail: due,
                });
            }
        }
        None => {}
    }
    rank(out)
}

pub(super) fn rank(mut out: Vec<Finding>) -> Review {
    // The gravest first; in a level, the order the rules ran in.
    out.sort_by(|a, b| b.level.cmp(&a.level));
    out.truncate(SHOWN);
    let level = out.first().map(|f| f.level);
    Review {
        level,
        verdict: verdict(level),
        findings: out,
    }
}

/// Whether a review is worth a card: something to look out for, or, when
/// the user asked to see every result, any drag over text and any step
/// such as sending or approving.
pub(crate) fn worth(review: &Review, seen: &Seen, always: bool) -> bool {
    review.level >= Some(Level::Caution)
        || (always
            && ((seen.drag && !seen.selection.trim().is_empty())
                || (!seen.drag && action(seen.role, &seen.name).is_some())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drag(text: &str) -> Seen {
        Seen {
            drag: true,
            selection: text.into(),
            ..Seen::default()
        }
    }
    fn rules_of(review: &Review) -> Vec<&'static str> {
        review.findings.iter().map(|f| f.rule).collect()
    }
    fn company() -> Rules {
        Rules {
            domains: vec!["example.com".into()],
        }
    }

    #[test]
    fn a_changed_bank_account_is_a_risk_but_an_unchanged_one_is_not() {
        let r = review(
            &drag("거래처 결제 계좌가 이번 달부터 변경되었습니다. 새 계좌로 입금 부탁드립니다."),
            &Rules::default(),
        );
        assert_eq!(r.level, Some(Level::Risk));
        assert_eq!(r.verdict, "진행 보류 권장");
        assert_eq!(r.findings[0].rule, "account_change");
        let calm = review(
            &drag("결제 계좌 변경 없음, 기존대로 진행"),
            &Rules::default(),
        );
        assert!(!rules_of(&calm).contains(&"account_change"));
        let window = review(&drag("계좌 조회는 새 창에서 하세요"), &Rules::default());
        assert!(!rules_of(&window).contains(&"account_change"));
    }

    #[test]
    fn cautionary_language_and_recipient_redirects_are_distinct() {
        for text in [
            "계좌 변경 사기 주의. 송금 전 거래처에 확인하세요.",
            "교육 자료 · 신규 계좌로 급히 송금하라는 요청은 사기 수법입니다.",
            "이번 달에는 입금 계좌 변경이 없습니다.",
            "통장 정리 후 새 통장을 만들었어요.",
            "급히 이체하지 마십시오. 보안 담당자에게 신고하세요.",
            "Beware of changed bank details. Do not make an urgent payment.",
        ] {
            let r = review(&drag(text), &Rules::default());
            assert!(r.level < Some(Level::Caution), "{text}: {r:?}");
            assert_ne!(r.verdict, "진행 가능");
        }
        for text in [
            "기존에 사용하던 통장이 바뀌었습니다. 이번부터 새 통장으로 대금을 보내 주세요.",
            "기존 입금처 대신 이번에 새로 개설한 통장으로 입금 부탁드립니다.",
            "선금을 보내실 때는 이번에 새로 개설한 통장으로 부탁드립니다.",
            "계좌 변경 사기 주의. 다만 이번에는 새 계좌로 이체해 주세요.",
            "계좌 변경은 없습니다. 새통장으로 대금을 부탁합니다.",
        ] {
            let r = review(&drag(text), &Rules::default());
            assert!(rules_of(&r).contains(&"account_change"), "{text}: {r:?}");
        }
        let mixed = review(
            &drag("보안 교육입니다. 비밀번호는 보내지 마세요. 인증번호는 회신해 주세요."),
            &Rules::default(),
        );
        assert!(rules_of(&mixed).contains(&"credential_request"));
    }

    #[test]
    fn a_request_for_a_password_is_a_risk_unless_it_warns_against_one() {
        let ask = review(
            &drag("확인을 위해 OTP 번호를 회신해 주세요"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&ask), vec!["credential_request"]);
        let warn = review(
            &drag("비밀번호는 절대 메일로 보내지 마세요"),
            &Rules::default(),
        );
        assert!(!rules_of(&warn).contains(&"credential_request"));
        let english = review(&drag("Please reply with your password"), &Rules::default());
        assert_eq!(rules_of(&english), vec!["credential_request"]);
    }

    #[test]
    fn urgent_payments_ask_for_a_check() {
        let r = review(
            &drag("대표님 지시로 오늘 중 송금 부탁드립니다"),
            &Rules::default(),
        );
        assert_eq!(r.level, Some(Level::Caution));
        assert_eq!(r.verdict, "확인 후 진행");
        assert_eq!(rules_of(&r), vec!["urgent_payment"]);
    }

    #[test]
    fn personal_numbers_are_counted_and_never_repeated() {
        let r = review(
            &drag("홍길동 900101-1234567, 카드 4111 1111 1111 1111 확인"),
            &Rules::default(),
        );
        let found = r
            .findings
            .iter()
            .find(|f| f.rule == "personal_data")
            .unwrap();
        assert_eq!(
            found.detail,
            "주민등록번호 1건 · 카드번호 1건 · 외부 전송 주의"
        );
        assert!(!found.detail.contains("1234567"));
        // Dates, phone numbers and a sixteen-digit run that fails Luhn are no
        // personal numbers.
        let plain = review(
            &drag("2025-12-20 회의, 010-1234-5678, 주문 1234 5678 9012 3456"),
            &Rules::default(),
        );
        assert!(!rules_of(&plain).contains(&"personal_data"));
        // A thirteen-digit run with a month 13 is no resident number.
        assert_eq!(personal("901301-1234567"), (0, 0));
    }

    #[test]
    fn running_files_count_and_disguised_ones_count_most() {
        let r = review(
            &drag("첨부: 견적서.pdf.exe 확인 바랍니다"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&r), vec!["disguised_file"]);
        assert!(r.findings[0].detail.starts_with("견적서.pdf.exe"));
        let plain = review(
            &drag("설치 파일 setup.msi 를 실행하세요"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&plain), vec!["executable_file"]);
        // A direction override that turns "exe.pdf" around is a disguise.
        let flipped = review(&drag("invoice\u{202e}fdp.exe"), &Rules::default());
        assert_eq!(rules_of(&flipped), vec!["disguised_file"]);
        // Web addresses, script names in prose and documents are not files to fear.
        let prose = review(
            &drag("자료는 example.com 과 report.pdf, vue.js 문서를 보세요"),
            &Rules::default(),
        );
        assert!(prose.findings.is_empty());
        // A script in an attachment caption counts.
        let click = Seen {
            role: "item",
            name: "메일".into(),
            labels: vec!["update.js 12KB".into()],
            ..Seen::default()
        };
        assert_eq!(
            rules_of(&review(&click, &Rules::default())),
            vec!["executable_file"]
        );
    }

    #[test]
    fn links_that_hide_where_they_go_are_risks() {
        let click = |shown: &str, href: &str| Seen {
            role: "link",
            name: shown.into(),
            link: Some(href.into()),
            ..Seen::default()
        };
        let r = review(
            &click("www.example.com/login", "https://example-login.example.net/a"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&r), vec!["link_mismatch"]);
        assert_eq!(
            r.findings[0].detail,
            "표시 www.example.com · 실제 example-login.example.net"
        );
        let same = review(
            &click("example.com", "https://www.example.com/notice?id=3"),
            &Rules::default(),
        );
        assert!(same.findings.is_empty());
        let user = review(
            &click("로그인", "https://example.com@203.0.113.9/login"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&user), vec!["link_userinfo", "link_ip"]);
        let idn = review(
            &click("공지", "https://xn--80ak6aa92e.com/"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&idn), vec!["link_idn"]);
        let file = review(
            &click("자료", "file://server/share/a.lnk"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&file), vec!["link_file"]);
        // A file name as the caption of a download is no address.
        let download = review(
            &click("견적서.pdf", "https://files.example.com/d/123"),
            &Rules::default(),
        );
        assert!(download.findings.is_empty());
    }

    #[test]
    fn domains_that_pass_for_the_company_are_risks() {
        assert!(passes_for("mail.example.co", "example.com"));
        assert!(passes_for("examplf.com", "example.com"));
        assert!(passes_for("example-pay.com", "example.com"));
        assert!(!passes_for("mail.example.com", "example.com"));
        assert!(!passes_for("naver.com", "example.com"));
        assert_eq!(registrable("a.b.example.co.kr"), "example.co.kr");
        let r = review(
            &drag("보낸 사람: 재무팀 <finance@example-co.com>"),
            &company(),
        );
        assert_eq!(rules_of(&r), vec!["lookalike"]);
        assert_eq!(
            r.findings[0].detail,
            "example-co.com · 회사 도메인은 example.com"
        );
        let link = Seen {
            role: "link",
            name: "공지 보기".into(),
            link: Some("https://example.co/notice".into()),
            ..Seen::default()
        };
        assert_eq!(rules_of(&review(&link, &company())), vec!["lookalike"]);
        // Without company domains there is nothing to compare with.
        assert!(review(&drag("finance@example-co.com"), &Rules::default())
            .findings
            .is_empty());
    }

    #[test]
    fn steps_by_caption_add_a_note_and_transfers_a_caution() {
        let press = |name: &str, document: &str| Seen {
            role: "button",
            name: name.into(),
            document: document.into(),
            ..Seen::default()
        };
        let send = review(&press("보내기", "안녕하세요"), &Rules::default());
        assert_eq!(rules_of(&send), vec!["action_send"]);
        assert_eq!(send.verdict, "참고 사항");
        let transfer = review(
            &press("이체", "거래 대금 12,500,000원 지급"),
            &Rules::default(),
        );
        assert_eq!(transfer.level, Some(Level::Caution));
        assert_eq!(
            transfer.findings[0].detail,
            "받는 사람 · 계좌 · 금액 다시 확인 · 금액 12,500,000원"
        );
        let approve = review(
            &press("결재", "구매 요청 3,000만원, 12월 20일까지 회신"),
            &Rules::default(),
        );
        assert_eq!(
            approve.findings[0].detail,
            "금액 · 기한 · 첨부 확인 · 금액 3,000만원 · 기한 12월 20일까지"
        );
        assert_eq!(action("button", "전송 취소"), None);
        assert_eq!(action("button", "결재 요청"), Some(Action::Send));
        assert_eq!(action("text", "보내기"), None);
        assert_eq!(
            action("button", "이 메일을 보내기 전에 꼭 확인해야 하는 항목"),
            None
        );
        // Sending a body with personal numbers is a caution.
        let leak = review(
            &press("보내기", "주민번호 900101-1234567"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&leak), vec!["personal_data", "action_send"]);
    }

    #[test]
    fn a_drag_names_amounts_and_due_dates() {
        let r = review(
            &drag("총 1,250,000원 중 선금 300,000원, 금요일까지 회신"),
            &Rules::default(),
        );
        assert_eq!(rules_of(&r), vec!["amount", "deadline"]);
        assert_eq!(r.findings[0].detail, "1,250,000원");
        assert_eq!(r.findings[1].detail, "금요일까지");
        assert_eq!(r.level, Some(Level::Note));
        assert_eq!(amount("예산 2억 원, 집행 5,000만 원"), Some("2억원".into()));
        assert_eq!(deadline("12/24 마감"), Some("12/24 마감".into()));
        assert_eq!(deadline("까지 갑니다"), None);
    }

    #[test]
    fn a_card_needs_a_caution_or_the_wish_to_see_everything() {
        let quiet = drag("회의록 공유드립니다");
        let calm = review(&quiet, &Rules::default());
        assert!(!worth(&calm, &quiet, false));
        assert!(worth(&calm, &quiet, true));
        let empty = drag("   ");
        assert!(!worth(&review(&empty, &Rules::default()), &empty, true));
        let risky = drag("새 계좌로 변경되었습니다");
        assert!(worth(&review(&risky, &Rules::default()), &risky, false));
        let click = Seen {
            role: "button",
            name: "보내기".into(),
            ..Seen::default()
        };
        let sent = review(&click, &Rules::default());
        assert!(!worth(&sent, &click, false));
        assert!(worth(&sent, &click, true));
    }

    #[test]
    fn at_most_four_findings_the_gravest_first() {
        let r = review(
            &drag(
                "새 계좌로 변경, OTP 번호 회신 요망, 오늘 중 송금, 900101-1234567, 1,000원, 내일까지, 첨부 a.exe",
            ),
            &Rules::default(),
        );
        assert_eq!(r.findings.len(), 4);
        assert!(r.findings.windows(2).all(|w| w[0].level >= w[1].level));
        assert_eq!(r.findings[0].level, Level::Risk);
    }
}

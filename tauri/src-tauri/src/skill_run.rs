//! Carries out a saved skill step by step: in the FACTOR browser, a window
//! this app owns, or in a program on this PC after a native allow prompt.
//! Only a press on a named button, link, menu, tab, check or radio is ever
//! carried out. A press whose name could change data, any press but the no
//! of a dialog that asks a question, and everything else go back to the
//! user as a question, and the same run goes on with the answer. One
//! run exists per process. It ends itself when its login is over, when
//! nobody asks about it any more or when a question stays open too long.
//! Text read from a page or a program reaches the renderer only after the
//! sign-in values of `logins` are blacked out of it. The FACTOR browser
//! shows in a pane of the workspace when the renderer docks it there, and
//! every run is kept as a session in the journal of its login.
mod bar;
mod browser;
mod cdp;
mod journal;
pub(crate) use journal::requires_full_result;
mod uia;

use crate::{click_watch, factor_auth::Accounts, logins, mcp, policy, today, Viewport};
pub(crate) use browser::follow;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering::Relaxed},
        Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Webview};
use unicode_normalization::UnicodeNormalization;

const BUSY: &str = "RUN_BUSY";
const FORMAT: &str = "RUN_FORMAT";
const STEPS: usize = 50;
const LOG: usize = 120;
const PAGES: usize = 8;
/// What a result keeps of a page: its tables, the rows of one and the
/// columns of a row, the fields of its search bar and the names of a list.
pub(crate) const TABLES: usize = 6;
pub(crate) const ROWS: usize = 300;
pub(crate) const COLUMNS: usize = 24;
pub(crate) const FIELDS: usize = 12;
pub(crate) const OPTIONS: usize = 120;
/// The search conditions one run may bring.
const CONDITIONS: usize = 6;
/// How long a driver looks for the control of a step, and how long when the
/// target shows another screen than at the step before.
const FIND: Duration = Duration::from_secs(5);
const FIND_MOVED: Duration = Duration::from_secs(10);
/// A driver answers every call within this time.
pub(crate) const STEP: Duration = Duration::from_secs(20);
const ANSWER: Duration = Duration::from_secs(30 * 60);
const LOST: Duration = Duration::from_secs(20);
/// How often a waiting run looks at the clock and at its login.
const TICK: Duration = Duration::from_millis(200);
/// How long an answer or `stop` waits for the run to take it, so that the
/// reply already tells what it led to.
const SETTLE: Duration = Duration::from_secs(1);
/// Alerts and downloads a run lets pass between two steps. A page that
/// raises more is not one a run gets through.
const QUIET: usize = 20;
/// How long a page is read again for two reads that agree, and how often.
const STILL: Duration = Duration::from_secs(5);
const REREAD: Duration = Duration::from_millis(500);
/// The words a reply carries, each with a text in the renderer, whose tests
/// read them from here. Ask kinds are also the details of "asked" lines.
const ASKS: [&str; 11] = [
    "login", "missing", "several", "risky", "manual", "dialog", "program", "hidden", "unsure",
    "away", "start",
];
const STATUSES: [&str; 7] = [
    "done", "skipped", "note", "asked", "failed", "info", "unsure",
];
const DETAILS: [&str; 17] = [
    "timeout",
    "gone",
    "window",
    "protocol",
    "uia",
    "elevated",
    "alerts",
    "internal",
    "opened",
    "switched",
    "signed-in",
    "dialog",
    "download",
    "unread",
    "filled",
    "searched",
    "unmet",
];
/// The last is never a run's own: the journal tells so of a run whose
/// process went away before it ended.
const REASONS: [&str; 9] = [
    "finished",
    "stopped",
    "closed",
    "refused",
    "unanswered",
    "lost",
    "account",
    "failed",
    "interrupted",
];
const STATES: [&str; 7] = [
    "idle", "approval", "running", "asking", "done", "stopped", "failed",
];
const CHOICES: [&str; 7] = ["go", "sign", "retry", "skip", "accept", "dismiss", "stop"];
// The words of the press rules (`classify` and `held`), compared as `plain`
// text. The renderer keeps the same lists in the same order.
/// A name that holds one of these could change data: on a button the step
/// goes to the user.
const RISKY: [&str; 38] = [
    "저장",
    "삭제",
    "등록",
    "수정",
    "승인",
    "결재",
    "반려",
    "전송",
    "발송",
    "제출",
    "상신",
    "발주",
    "주문",
    "결제",
    "확정",
    "적용",
    "취소",
    "마감",
    "업로드",
    "초기화",
    "로그아웃",
    "save",
    "delete",
    "remove",
    "submit",
    "send",
    "approve",
    "reject",
    "pay",
    "order",
    "confirm",
    "apply",
    "update",
    "upload",
    "cancel",
    "reset",
    "signout",
    "logout",
];
/// Risky words that send the step to the user on any control a run
/// presses: a menu, a tab or a link as well as a button. The English ones
/// are stems, found inside a word as Approval, Deleting and Removal hold
/// them.
const ALWAYS: [&str; 13] = [
    "결재", "승인", "반려", "삭제", "결제", "전송", "발송", "approv", "reject", "delet", "remov",
    "pay", "send",
];
/// Words that do the same as a whole word only: Mark as paid, not Prepaid;
/// Sent, not Present.
const ALWAYS_WORDS: [&str; 2] = ["paid", "sent"];
/// A name whose last word ends so reads as a lookup, such as 발주 현황 or
/// 결재함, and is pressed whatever other words it holds. An always-ask word
/// only counts as looked up right before the ending: 결재 현황 and 결재함.
const LOOKUPS: [&str; 7] = ["현황", "조회", "내역", "목록", "이력", "검색", "함"];
/// English words that read as a lookup as the whole last word of a name,
/// such as Payment history. English puts a verb first: a name with a risky
/// word that is no part of a longer word, such as Submit report or Order
/// history, gives an order and reads as no lookup.
const LOOKUP_WORDS: [&str; 10] = [
    "history", "list", "status", "search", "inbox", "log", "logs", "report", "reports", "view",
];
/// A mark a list shows after a caption, left out before the last word is
/// read, as a count is: 3, (3), [12] or 99+.
const BADGES: [&str; 2] = ["n", "new"];
/// Words that make what a dialog says a question: a question mark, or a
/// Korean ending that asks, as in 보내시겠습니까, 삭제합니까, 지울까요 and
/// 하시겠어요.
const ASKING: [&str; 7] = [
    "?",
    "습니까",
    "합니까",
    "까요",
    "겠어요",
    "areyousure",
    "doyouwant",
];
/// The captions of a dialog's buttons that say yes to its question, each
/// compared whole and without a key letter or hint such as the (Y) of 예(Y).
const AFFIRMATIVE: [&str; 13] = [
    "확인",
    "예",
    "네",
    "계속",
    "진행",
    "계속하기",
    "진행하기",
    "계속진행",
    "ok",
    "okay",
    "yes",
    "continue",
    "proceed",
];
/// Those that say no to it or close it, compared the same way.
const DISMISSING: [&str; 7] = ["취소", "아니오", "아니요", "닫기", "cancel", "no", "close"];
/// The last word of a button or link that runs a search bar, compared as
/// `plain` text. Right before it is pressed the run's conditions go into
/// the bar.
const SEEKS: [&str; 5] = ["검색", "조회", "찾기", "search", "find"];
/// The watcher's roles. A press on one of the first six is carried out.
const ROLES: [&str; 14] = [
    "button", "link", "menu", "tab", "check", "radio", "combo", "edit", "tree", "header",
    "password", "item", "text", "other",
];
const PRESSED: usize = 6;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Start {
        run: Run,
    },
    Poll {},
    Answer {
        question: u64,
        choice: Choice,
    },
    Stop {},
    Clear {},
    /// Opens the browser at the address, in the pane at the area.
    Open {
        address: String,
        area: Viewport,
    },
    /// Puts the browser into the pane at the area, or out of sight.
    Dock {
        area: Option<Viewport>,
    },
    Forget {},
    Logins {},
    LoginsOpen {},
}
#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
    Go,
    Sign,
    Retry,
    Skip,
    Accept,
    Dismiss,
    Stop,
}
#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Browser,
    Program,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Program {
    pub(crate) file: String,
    pub(crate) name: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    kind: Kind,
    #[serde(default)]
    program: Option<Program>,
    #[serde(default)]
    address: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    role: String,
    name: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    address: Option<String>,
    /// Where a recording of the whole PC pressed it. A program run goes to
    /// that program's window first.
    #[serde(default)]
    program: Option<Program>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    label: String,
    #[serde(default)]
    event: Option<Event>,
}
/// What a run looks for, beside its recorded steps: the days, which go into
/// every date field of a search bar, or the value of one field by its name.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Condition {
    Days { from: String, to: String },
    Field { name: String, value: String },
}
impl Condition {
    fn valid(&self) -> bool {
        match self {
            Self::Days { from, to } => today::date_ok(from) && today::date_ok(to) && from <= to,
            Self::Field { name, value } => label(name, 40) && label(value, 80),
        }
    }
    /// Two of one name would each undo the other.
    fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Days { .. }, Self::Days { .. }) => true,
            (Self::Field { name: a, .. }, Self::Field { name: b, .. }) => plain(a) == plain(b),
            _ => false,
        }
    }
    /// The condition as a record keeps it, the sign-in values blacked out.
    fn kept(&self, guard: &logins::Guard) -> Self {
        match self {
            Self::Days { .. } => self.clone(),
            Self::Field { name, value } => Self::Field {
                name: guard.fit(name, 40),
                value: guard.fit(value, 80),
            },
        }
    }
}
fn conditions_ok(all: &[Condition]) -> bool {
    all.len() <= CONDITIONS
        && all.iter().all(Condition::valid)
        && all
            .iter()
            .enumerate()
            .all(|(at, one)| !all[..at].iter().any(|other| one.same(other)))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Run {
    id: String,
    /// The skill the automation carries out, for the journal.
    skill_id: String,
    name: String,
    scheduled: bool,
    sign_in: bool,
    target: Target,
    steps: Vec<Step>,
    #[serde(default)]
    conditions: Vec<Condition>,
}

/// The programs a run works in, its target first, each once, as the allow
/// window names them.
fn programs(run: &Run) -> String {
    let steps = run
        .steps
        .iter()
        .filter_map(|s| s.event.as_ref()?.program.as_ref());
    let mut seen: Vec<String> = vec![];
    let mut names: Vec<&str> = vec![];
    for program in run.target.program.iter().chain(steps) {
        let file = program.file.to_lowercase();
        if !seen.contains(&file) {
            seen.push(file);
            names.push(&program.name);
        }
    }
    names.join(" · ")
}
fn units(text: &str) -> usize {
    text.encode_utf16().count()
}
fn clear(text: &str) -> bool {
    !text.chars().any(|c| c.is_control() || policy::hidden(c))
}
/// Characters nobody sees that could split a word unseen: those of
/// `policy::hidden`, every format character (Unicode Cf: the soft hyphen,
/// joiners, tag characters), the grapheme joiner and variation selectors.
fn unseen(c: char) -> bool {
    policy::hidden(c)
        || matches!(c, '\u{ad}' | '\u{34f}' | '\u{600}'..='\u{605}' | '\u{6dd}' | '\u{70f}' | '\u{890}'..='\u{891}' | '\u{8e2}' | '\u{180e}' | '\u{2060}'..='\u{206f}' | '\u{fe00}'..='\u{fe0f}' | '\u{fff9}'..='\u{fffb}' | '\u{110bd}' | '\u{110cd}' | '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0001}' | '\u{e0020}'..='\u{e007f}' | '\u{e0100}'..='\u{e01ef}')
}
fn label(text: &str, most: usize) -> bool {
    !text.trim().is_empty() && units(text) <= most && clear(text)
}
/// The address rule of the store: lower-case http or https, a host without
/// user info, and nothing a URL parser would read differently from the text.
fn address(text: &str) -> bool {
    let rest = text
        .strip_prefix("https://")
        .or_else(|| text.strip_prefix("http://"));
    let host = rest.and_then(|rest| rest.split(['/', '?', '#']).next());
    units(text) <= 300
        && clear(text)
        && !text.contains(|c: char| c.is_whitespace() || c == '\\')
        && host.is_some_and(|host| !host.is_empty() && !host.contains('@'))
        && url::Url::parse(text).is_ok_and(|url| {
            url.host().is_some() && url.username().is_empty() && url.password().is_none()
        })
}
fn run_id(text: &str) -> bool {
    let mut bytes = text.bytes();
    text.len() <= 48
        && bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
/// The id of a control as the store keeps it: no run of digits long enough
/// to be a document or a customer number.
fn control_id(text: &str) -> bool {
    let mut bytes = text.bytes();
    let digits = |run: &[u8]| run.iter().all(u8::is_ascii_digit);
    text.len() <= 64
        && bytes.next().is_some_and(|b| b.is_ascii_alphabetic())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
        && !text.as_bytes().windows(4).any(digits)
}
impl Run {
    /// Every bound again: nothing the renderer sends is trusted.
    fn valid(&self) -> bool {
        let target = &self.target;
        // The press rule reads a name as it shows: nothing in it may be
        // unseen.
        let program = |p: &Program| logins::file_name(&p.file) && label(&p.name, 60);
        let event = |e: &Event| {
            ROLES.contains(&e.role.as_str())
                && units(&e.name) <= 40
                && !e.name.chars().any(|c| c.is_control() || unseen(c))
                && e.id.as_deref().is_none_or(control_id)
                && e.address.as_deref().is_none_or(address)
                && e.program.as_ref().is_none_or(program)
        };
        run_id(&self.id)
            && run_id(&self.skill_id)
            && label(&self.name, 60)
            && target.program.as_ref().is_none_or(program)
            && target.address.as_deref().is_none_or(address)
            && match target.kind {
                Kind::Browser => target.address.is_some(),
                Kind::Program => target.program.is_some(),
            }
            && conditions_ok(&self.conditions)
            && (1..=STEPS).contains(&self.steps.len())
            && self
                .steps
                .iter()
                .all(|s| label(&s.label, 140) && s.event.as_ref().is_none_or(event))
    }
}
/// Text as the words of the press rules are looked for in it. Full-width
/// letters, decomposed Hangul and characters nobody sees do not hide a
/// word: what `unseen` names goes first, so that Hangul it split still
/// composes, then NFKC, lower case, and no white space.
fn plain(text: &str) -> String {
    let seen: String = text.chars().filter(|c| !unseen(*c)).collect();
    seen.nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| !c.is_whitespace() && !unseen(*c))
        .collect()
}
/// Whether text already in the form of `plain` holds one of the words.
fn has(plain: &str, words: &[&str]) -> bool {
    words.iter().any(|word| plain.contains(word))
}
fn holds(text: &str, words: &[&str]) -> bool {
    has(&plain(text), words)
}
/// Whether a name could mean changing data.
fn risky(name: &str) -> bool {
    holds(name, &RISKY)
}
/// Whether text holds a word of `ALWAYS_WORDS` whole: read as `plain` reads
/// it, but split wherever a letter or a digit ends.
fn whole(text: &str) -> bool {
    let seen: String = text.chars().filter(|c| !unseen(*c)).collect();
    let read: String = seen.nfkc().flat_map(char::to_lowercase).collect();
    read.split(|c: char| !c.is_alphanumeric())
        .any(|word| ALWAYS_WORDS.contains(&word))
}
/// Whether a name holds a word that sends any control to the user.
fn always(name: &str) -> bool {
    holds(name, &ALWAYS) || whole(name)
}
/// A count or a mark after a caption: 3, (3), [12], 99+, N or new.
fn badge(word: &str) -> bool {
    let word = plain(word);
    let inner = word
        .strip_prefix('(')
        .and_then(|rest| rest.strip_suffix(')'))
        .or_else(|| {
            word.strip_prefix('[')
                .and_then(|rest| rest.strip_suffix(']'))
        })
        .or_else(|| word.strip_suffix('+'))
        .unwrap_or(&word);
    let count = !inner.is_empty() && inner.bytes().all(|b| b.is_ascii_digit());
    count || BADGES.contains(&word.as_str())
}
/// A word in the form of `plain` without the count or the mark glued to its
/// end: 결재함(3), 결재함[12], 결재함99+, 결재함N or 결재함new. N and new
/// count only after a letter that is no Latin one, so that Login and Renew
/// keep their ends, and the word never goes whole.
fn unglued(word: &str) -> &str {
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    let counted = |open: char, close: char| {
        let (head, inner) = word.strip_suffix(close)?.rsplit_once(open)?;
        digits(inner).then_some(head)
    };
    let plus = || {
        let head = word
            .strip_suffix('+')?
            .trim_end_matches(|c: char| c.is_ascii_digit());
        (head.len() + 1 < word.len()).then_some(head)
    };
    let marked = || {
        BADGES.iter().find_map(|mark| {
            let head = word.strip_suffix(mark)?;
            let latin = head.chars().next_back()?.is_ascii_alphabetic();
            (!latin).then_some(head)
        })
    };
    let head = counted('(', ')')
        .or_else(|| counted('[', ']'))
        .or_else(plus)
        .or_else(marked);
    head.filter(|head| !head.is_empty()).unwrap_or(word)
}
/// Whether a name reads as a lookup, by its last word as the name is split
/// on white space, one count or mark after it left out, set apart or glued
/// to it: one that ends like 현황 or 결재함, or is a whole English word such
/// as history. Before a Korean ending an always-ask word counts only right
/// before it, white space aside: 결재 현황 reads as a lookup, 결재 진행 현황
/// does not. Before an English word every risky word must be part of a
/// longer word, the always-ask ones of the word right before it: Payment
/// history reads as a lookup, Send report and Order history do not. A whole
/// word of `ALWAYS_WORDS` counts only as the word right before the last.
fn lookup(name: &str) -> bool {
    let mut words: Vec<&str> = name.split_whitespace().collect();
    let marked = words.len() > 1 && words.last().is_some_and(|word| badge(word));
    if marked {
        words.pop();
    }
    let Some((last, rest)) = words.split_last() else {
        return false;
    };
    let last = plain(last);
    let last = if marked {
        last.as_str()
    } else {
        unglued(&last)
    };
    if rest
        .split_last()
        .is_some_and(|(_, ahead)| ahead.iter().any(|word| whole(word)))
    {
        return false;
    }
    // What comes before the last word, plain, and where each word of it
    // begins.
    let (mut before, mut starts) = (String::new(), vec![]);
    for word in rest {
        starts.push(before.len());
        before.push_str(&plain(word));
    }
    if LOOKUP_WORDS.contains(&last) {
        // A word goes on where a letter of the same word follows.
        let longer = |end: usize| {
            before
                .as_bytes()
                .get(end)
                .is_some_and(u8::is_ascii_lowercase)
                && !starts.contains(&end)
        };
        let order = RISKY.iter().any(|word| {
            let mut found = before.match_indices(word);
            found.any(|(at, _)| !longer(at + word.len()))
        });
        let near = starts.last().copied().unwrap_or_default();
        let far = ALWAYS.iter().any(|word| {
            let mut found = before.match_indices(word);
            found.any(|(at, _)| at < near)
        });
        return !order && !far;
    }
    let Some(end) = LOOKUPS.iter().find(|end| last.ends_with(*end)) else {
        return false;
    };
    before.push_str(&last[..last.len() - end.len()]);
    let right_before = |word: &&str| {
        before
            .strip_suffix(*word)
            .is_some_and(|head| !has(head, &ALWAYS))
    };
    !has(&before, &ALWAYS) || ALWAYS.iter().any(right_before)
}
/// Whether a control runs a search bar, by its role and its name.
fn seeks(role: &str, name: &str) -> bool {
    let name = plain(name);
    matches!(role, "button" | "link") && SEEKS.iter().any(|word| name.ends_with(word))
}
/// A caption of a dialog's button as it is compared: plain, and without the
/// key letter or hint it may end in, as the (Y) of 예(Y), the (&N) of
/// 아니요(&N) or the (Enter) of 확인(Enter).
fn caption(name: &str) -> String {
    let plain = plain(name);
    let hint = |key: &str| {
        let key = key.strip_prefix('&').unwrap_or(key);
        !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric())
    };
    let keyed = plain
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once('('));
    match keyed {
        Some((head, key)) if !head.is_empty() && hint(key) => head.into(),
        _ => plain,
    }
}
/// What becomes of a step.
#[derive(Debug, PartialEq)]
enum Plan {
    /// The run presses the caption.
    Press(String),
    /// The run presses the caption only as the no of a dialog that asks a
    /// question: a button such as 취소 both closes a dialog and holds a
    /// risky word.
    Dismiss(String),
    /// A question of this kind hands the step to the user.
    Ask(&'static str),
}
/// How a press on a control of this role and name is carried out. A name
/// that reads as a lookup, under `lookup`, is pressed. The always-ask words
/// send any other step to the user on any control, the other risky words on
/// a button only. What the dialog around a control says is read when it is
/// pressed, under `held`.
fn classify(role: &str, name: &str) -> Plan {
    let name = click_watch::shown(name);
    if !ROLES[..PRESSED].contains(&role) || name.is_empty() {
        Plan::Ask("manual")
    } else if lookup(&name) {
        Plan::Press(name)
    } else if always(&name) {
        Plan::Ask("risky")
    } else if role != "button" || !risky(&name) {
        Plan::Press(name)
    } else if DISMISSING.contains(&caption(&name).as_str()) {
        Plan::Dismiss(name)
    } else {
        Plan::Ask("risky")
    }
}
/// How much of what a dialog says is read to tell whether it asks, and how
/// much of it a question quotes, in UTF-16 units.
pub(crate) const WORDS: usize = 2000;
const QUOTE: usize = 200;
/// What a driver read of the dialog a control sits in: its words, up to
/// `WORDS`, and the captions of its buttons. Empty outside a dialog.
#[derive(Default, Debug, PartialEq)]
pub(crate) struct Said {
    pub(crate) words: String,
    pub(crate) buttons: Vec<String>,
}
/// Whether a dialog asks the user something: its words ask a question, or
/// it holds a button that says yes beside one that says no, as a dialog
/// does whose words cannot be read (labels a program draws itself, a
/// message in a read-only field).
fn asks(said: &Said) -> bool {
    let with = |captions: &[&str]| {
        let says = |button: &String| captions.contains(&caption(button).as_str());
        said.buttons.iter().any(says)
    };
    holds(&said.words, &ASKING) || (with(&AFFIRMATIVE) && with(&DISMISSING))
}
/// Whether a press on the caption is left to the user by the dialog its
/// control sits in, and what the question then quotes. A dialog that asks
/// is where the user commits: every press in it is the user's but one that
/// says no to it or closes it. `dismiss`: the press is planned as such a no
/// (`Plan::Dismiss`), and is the user's anywhere else.
pub(crate) fn held(said: &Said, name: &str, dismiss: bool) -> Option<String> {
    if asks(said) {
        let no = DISMISSING.contains(&caption(name).as_str());
        (!no).then(|| cdp::cut(&said.words, QUOTE))
    } else {
        dismiss.then(String::new)
    }
}
#[derive(Debug, PartialEq)]
pub(crate) enum Where {
    /// The page the press was recorded on.
    Here,
    /// Another page of the same site.
    Near,
    Away,
}
pub(crate) fn whereabouts(recorded: &str, showing: &str) -> Where {
    let (Ok(recorded), Ok(showing)) = (url::Url::parse(recorded), url::Url::parse(showing)) else {
        return Where::Away;
    };
    if !recorded.origin().is_tuple() || recorded.origin() != showing.origin() {
        Where::Away
    } else if recorded.path() == showing.path() {
        Where::Here
    } else {
        Where::Near
    }
}
/// What the id field of a sign-in form is called in its label, name,
/// placeholder or autocomplete, as `plain` reads them; user stands for
/// username too.
const ACCOUNT: [&str; 8] = [
    "아이디",
    "id",
    "사번",
    "사용자",
    "이메일",
    "user",
    "email",
    "login",
];
/// Words beside a password that tell of an approval or a comment, not of a
/// sign-in.
const REMARK: [&str; 6] = ["의견", "내용", "댓글", "승인", "반려", "결재"];
/// Captions of the control that sends a sign-in form, as `caption` reads
/// them: 로그인, 로그 인, Login, Log in, Sign in.
const SIGN_IN: [&str; 3] = ["로그인", "login", "signin"];
/// What a driver read off a password field and the fields beside it.
#[derive(Default)]
pub(crate) struct Evidence {
    /// Visible password fields where it is: a form that changes a password
    /// has two or three.
    pub(crate) passwords: usize,
    /// A field for the id pairs with it.
    pub(crate) id: bool,
    /// That field is a search box or sits in a search area.
    pub(crate) search: bool,
    /// That field is in the nearest container of a password outside any
    /// form, so that a search box elsewhere on the page never counts.
    pub(crate) near: bool,
    /// The password sits in a dialog or a modal window.
    pub(crate) boxed: bool,
    /// The run has pressed something by itself.
    pub(crate) pressed: bool,
    /// What the id field is called: its label, name, placeholder and
    /// autocomplete.
    pub(crate) called: String,
    /// The form holds a field of several lines, as a form for a comment
    /// does.
    pub(crate) textarea: bool,
    /// What the form says around its fields, its buttons' captions too.
    pub(crate) words: String,
}
/// A sign-in form a run may fill, by the same rule in both drivers: one
/// password, an id field called as an account, no field of several lines
/// and no word of an approval or a comment around it. A password asked for
/// in a dialog that came up after a press of the run's own may be an
/// approval, and goes to the user.
pub(crate) fn sign_in_form(form: &Evidence) -> bool {
    form.passwords == 1
        && form.id
        && !form.search
        && form.near
        && !(form.boxed && form.pressed)
        && !form.textarea
        && holds(&form.called, &ACCOUNT)
        && !holds(&form.words, &REMARK)
}
/// Which of the controls that could send a sign-in form sends it, by their
/// captions: the one that reads as signing in, or a lone 확인. A form with
/// none is filled and left to the user, never sent with Enter, which sends
/// whatever the form's first button does.
pub(crate) fn submit(captions: &[String]) -> Option<usize> {
    let read: Vec<String> = captions
        .iter()
        .map(|c| caption(&click_watch::shown(c)))
        .collect();
    let mut signing = (0..read.len()).filter(|&at| SIGN_IN.contains(&read[at].as_str()));
    match (signing.next(), signing.next(), read.as_slice()) {
        (Some(at), None, _) => Some(at),
        (None, _, [lone]) if lone == "확인" => Some(0),
        _ => None,
    }
}
/// The word a reply carries for a value.
fn word(value: impl Serialize) -> String {
    let value = serde_json::to_value(value).unwrap_or_default();
    value.as_str().unwrap_or_default().to_owned()
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "snake_case")]
enum State {
    #[default]
    Idle,
    Approval,
    Running,
    Asking,
    Done,
    Stopped,
    Failed,
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Reason {
    Finished,
    Stopped,
    Closed,
    Refused,
    Unanswered,
    Lost,
    Account,
    Failed,
    Interrupted,
}
#[derive(Serialize, Clone)]
struct Named {
    id: String,
    name: String,
    kind: Kind,
}
#[derive(Serialize, Clone, Copy)]
struct Line {
    step: Option<usize>,
    status: &'static str,
    detail: &'static str,
}
#[derive(Serialize, Clone)]
struct Question {
    id: u64,
    kind: &'static str,
    step: Option<usize>,
    role: String,
    name: String,
    count: u32,
    text: String,
    choices: Vec<Choice>,
    tried: bool,
}
/// A question as the journal keeps it, with its answer once there is one.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Asked {
    id: u64,
    kind: String,
    step: Option<usize>,
    text: String,
    choices: Vec<Choice>,
    answer: Option<Choice>,
    asked_at: u64,
    answered_at: Option<u64>,
}
/// Lines of a run by their status, also those the log no longer holds.
#[derive(Serialize, Deserialize, Clone, Copy, Default, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct Counts {
    done: u32,
    skipped: u32,
    asked: u32,
    failed: u32,
    unsure: u32,
}
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Table {
    pub(crate) caption: String,
    pub(crate) head: Vec<String>,
    pub(crate) rows: Vec<Vec<String>>,
    /// Rows the driver left out.
    pub(crate) more: u32,
}
/// A field of a page's search bar, under the name a condition gives it:
/// `days` for a date field or lists of years, months and days, `list` or
/// `text`. What a text field holds is never read.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Field {
    pub(crate) name: String,
    pub(crate) kind: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) value: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) options: Vec<String>,
}
const KINDS: [&str; 3] = ["days", "list", "text"];
/// What a target shows. The light form carries title and address alone.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Page {
    pub(crate) title: String,
    pub(crate) address: String,
    pub(crate) headings: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) fields: Vec<Field>,
    pub(crate) tables: Vec<Table>,
    pub(crate) text: String,
    /// Read while the page was still changing: no two reads in a row agreed.
    pub(crate) changing: bool,
    /// Something on the page says it is busy. It only tells when a page is
    /// at rest and is no part of a reply.
    #[serde(skip)]
    pub(crate) busy: bool,
}
#[derive(Serialize, Clone)]
struct Shot {
    step: usize,
    #[serde(flatten)]
    page: Page,
}
#[derive(Serialize, Clone)]
struct Outcome {
    reason: Reason,
    started: u64,
    ended: u64,
    pages: Vec<Shot>,
    sent: u32,
    /// Steps whose press was sent with what it did unknown.
    unsure: Vec<usize>,
    /// For each condition of the run, whether a search bar took it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    met: Vec<bool>,
}
/// The page the pane shows, for its header.
#[derive(Serialize, Clone, Debug, PartialEq)]
struct Header {
    title: String,
    address: String,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    run: Option<Named>,
    index: usize,
    total: usize,
    log: Vec<Line>,
    #[serde(skip_serializing_if = "Option::is_none")]
    question: Option<Question>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Outcome>,
    /// The browser's page is in the workspace now.
    shown: bool,
    /// The renderer wants it in its pane, also while the workspace is
    /// minimised and the page waits out of it.
    docked: bool,
    page: Option<Header>,
    /// The journal's record of the run.
    session: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    logins: Option<logins::Status>,
}
/// Where the browser's page is, and what it shows: title and address of
/// the live top document as the browser has them, while there is one.
#[derive(Default)]
pub(crate) struct View {
    docked: bool,
    shown: bool,
    page: Option<(String, String)>,
}

/// What a driver answers to a call. `open` answers `Done`, `Missing` (the
/// program has no window), `Unreached`, `Gone` or `Failed`; `sign_in` and
/// `dialog` answer `Done`, `Gone` or `Failed`; `step` answers any of the
/// others.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Acted {
    Done,
    /// No control matches.
    Missing,
    /// So many controls match and none can be told apart.
    Several(u32),
    /// The target window must be visible for this, or something covers the
    /// control.
    Hidden,
    /// The call ran out of `STEP` before anything was pressed.
    Late,
    /// The press was sent and what it did is unknown. It is never sent
    /// again.
    Unsure,
    /// Nothing was pressed: the press is the user's, under `held` or by
    /// the caption the control shows. What the dialog says, when it says
    /// anything.
    Guarded(String),
    /// Nothing was looked for: the page is of another site than the step's.
    Away,
    /// The start address did not load.
    Unreached,
    /// The window or the program went away.
    Gone,
    /// The target cannot be driven, for the reason a log detail names.
    Failed(&'static str),
}
/// What came up by itself after opening or after a step.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Notice {
    /// A sign-in form is showing. `entry`: the sign-in information file has
    /// an entry for this place. `tried`: `sign_in` was already called for
    /// this place in this run. `real`: by its fields it is a form a run may
    /// fill, under `sign_in_form`.
    SignIn {
        entry: bool,
        tried: bool,
        real: bool,
    },
    /// A page dialog is open and stays until `dialog` is called. `ask`: it
    /// is a confirm or prompt box, which the user answers; any other kind is
    /// accepted without a question.
    Dialog { ask: bool, text: String },
    /// A file download began. It needs no answer.
    Download,
}
/// One press for a driver to carry out.
pub(crate) struct Act<'a> {
    /// button, link, menu, tab, check or radio.
    pub(crate) role: &'a str,
    /// The caption in the form of `click_watch::shown`, never empty.
    pub(crate) name: &'a str,
    pub(crate) id: Option<&'a str>,
    /// The page the click was recorded on: origin and path.
    pub(crate) address: Option<&'a str>,
    /// Pressed only as the no of a dialog that asks a question: `Plan::Dismiss`.
    pub(crate) dismiss: bool,
    /// How long to look for the control before answering `Missing`.
    pub(crate) find: Duration,
    /// How long the whole call may take before answering `Late`.
    pub(crate) limit: Duration,
}
/// True once the run is over for any reason. A driver asks inside every
/// wait and returns at once when it is.
#[derive(Clone)]
pub(crate) struct Halt(Arc<dyn Fn() -> bool + Send + Sync>);
impl Halt {
    pub(crate) fn halted(&self) -> bool {
        (self.0)()
    }
}
/// A target as the engine drives it. One driver serves one run: the run's
/// own thread makes it, makes every call and drops it, and no two calls
/// overlap. Dropping the driver closes the target.
pub(crate) trait Driver {
    /// Browser: a hidden window at the start address. Program: its window.
    fn open(&mut self) -> Acted;
    /// Goes on in the window of another program. Only the PC driver has
    /// one; it answers like `open`.
    fn switch(&mut self, _program: &Program) -> Acted {
        Acted::Failed("internal")
    }
    fn step(&mut self, act: &Act<'_>) -> Acted;
    /// Puts the conditions into the search bar that the control of `act`
    /// runs, and tells for each whether the bar took it. Nothing is pressed
    /// and nothing outside that bar is written to. A target without search
    /// bars takes none.
    fn conditions(&mut self, _act: &Act<'_>, conditions: &[Condition]) -> Vec<bool> {
        vec![false; conditions.len()]
    }
    /// The role and name of the one control that runs the page's search
    /// bar, when the page has one.
    fn seek(&mut self) -> Option<(&'static str, String)> {
        None
    }
    /// The next thing that came up by itself, until there is none.
    fn notice(&mut self) -> Option<Notice>;
    /// Fills the sign-in form from the entry of this place and submits it,
    /// once, then waits for the outcome. The next `notice` tells it.
    fn sign_in(&mut self) -> Acted;
    /// Accepts or dismisses the open page dialog.
    fn dialog(&mut self, accept: bool) -> Acted;
    /// Waits within `STEP` until the target is at rest by the driver's own
    /// rule. False for a target that cannot tell, whose page is read once
    /// as it is.
    fn rest(&mut self) -> bool;
    /// What the target shows now, whole or in the light form.
    fn page(&mut self, full: bool) -> Option<Page>;
    /// Requests other than GET, HEAD and OPTIONS the pages made so far.
    fn sent(&mut self) -> u32;
}

/// What a run needs from the app around it. Tests put a scripted one in its
/// place.
trait Host: Send + Sync + 'static {
    fn now(&self) -> Instant;
    /// Lets time pass on the run's thread.
    fn pause(&self, time: Duration);
    /// Whether the login a run was started under is still the one in use.
    fn live(&self, generation: u64) -> bool;
    fn guard(&self) -> logins::Guard;
    fn allow(&self, run: &Run, halted: &(dyn Fn() -> bool + Sync)) -> mcp::Allow;
    /// Tells a user who is in another window that a question waits.
    fn call(&self);
    fn driver(&self, target: &Target, halt: Halt) -> Box<dyn Driver>;
    /// Opens the browser at the address in the pane. False when the area
    /// does not fit the workspace.
    fn open(&self, address: &str, area: Viewport) -> bool;
    fn forget(&self);
    /// Puts the browser's page into the pane at the area, or out of sight.
    /// False when the area does not fit the workspace.
    fn dock(&self, area: Option<Viewport>) -> bool;
    fn view(&self) -> View;
    fn logins(&self, edit: bool) -> logins::Status;
    /// The journal of the login a run starts under.
    fn ledger(&self, generation: u64) -> Option<Arc<dyn journal::Ledger>>;
}
/// The folder of the app's data on this PC, or the one a WebView2 data
/// folder of a test gives.
fn root(app: &AppHandle) -> Option<PathBuf> {
    match std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").map(PathBuf::from) {
        Some(dir) if dir.is_absolute() && dir.is_dir() => Some(dir.join(&app.config().identifier)),
        _ => app.path().app_local_data_dir().ok(),
    }
}
struct App(AppHandle);
impl Host for App {
    fn now(&self) -> Instant {
        Instant::now()
    }
    fn pause(&self, time: Duration) {
        thread::sleep(time);
    }
    fn live(&self, generation: u64) -> bool {
        self.0
            .try_state::<Accounts>()
            .is_some_and(|accounts| accounts.generation() == Ok(generation))
    }
    fn guard(&self) -> logins::Guard {
        logins::guard(&self.0)
    }
    fn allow(&self, run: &Run, halted: &(dyn Fn() -> bool + Sync)) -> mcp::Allow {
        let parent = self.0.get_window("workspace").and_then(|w| w.hwnd().ok());
        mcp::Confirmation::allow_run(
            parent.map_or(0, |hwnd| hwnd.0 as isize),
            &run.name,
            &programs(run),
            run.steps.len(),
            run.scheduled,
            halted,
        )
    }
    fn call(&self) {
        if let Some(frame) = self.0.get_window("workspace") {
            let _ = crate::today::attention(&frame);
        }
    }
    fn driver(&self, target: &Target, halt: Halt) -> Box<dyn Driver> {
        match (target.kind, &target.program) {
            (Kind::Program, Some(program)) => {
                uia::driver(&self.0, program, target.address.as_deref(), halt)
            }
            _ => browser::driver(&self.0, target.address.as_deref().unwrap_or_default(), halt),
        }
    }
    fn open(&self, address: &str, area: Viewport) -> bool {
        browser::open(&self.0, address, area)
    }
    fn forget(&self) {
        browser::forget(&self.0)
    }
    fn dock(&self, area: Option<Viewport>) -> bool {
        browser::dock(&self.0, area)
    }
    fn view(&self) -> View {
        browser::view(&self.0)
    }
    fn logins(&self, edit: bool) -> logins::Status {
        if edit {
            logins::open(&self.0)
        } else {
            logins::status(&self.0)
        }
    }
    fn ledger(&self, generation: u64) -> Option<Arc<dyn journal::Ledger>> {
        let accounts = self.0.try_state::<Accounts>()?;
        let account = accounts.schedule_scope(Some(generation)).ok()?;
        let identifier = &self.0.config().identifier;
        Some(Arc::new(journal::File::new(
            &root(&self.0)?,
            identifier,
            &account,
        )))
    }
}

/// What the renderer reads, and what it and the run tell each other.
struct Board {
    state: State,
    index: usize,
    log: VecDeque<Line>,
    question: Option<Question>,
    answer: Option<Choice>,
    /// Why the run must end. The first reason stays.
    halt: Option<Reason>,
    polled: Instant,
    started: u64,
    pages: Vec<Shot>,
    unsure: Vec<usize>,
    /// For each condition of the run, whether a search bar took it.
    met: Vec<bool>,
    result: Option<Outcome>,
    /// Lines logged so far, and of what kind.
    lines: u64,
    counts: Counts,
    /// The questions asked, with their answers.
    asked: VecDeque<Asked>,
    /// Pages read so far.
    shots: u64,
}
impl Board {
    fn new(state: State, polled: Instant, conditions: usize) -> Self {
        Self {
            met: vec![false; conditions],
            state,
            index: 0,
            log: VecDeque::new(),
            question: None,
            answer: None,
            halt: None,
            polled,
            started: stamp(),
            pages: vec![],
            unsure: vec![],
            result: None,
            lines: 0,
            counts: Counts::default(),
            asked: VecDeque::new(),
            shots: 0,
        }
    }
    fn line(&mut self, step: Option<usize>, status: &'static str, detail: &'static str) {
        debug_assert!(STATUSES.contains(&status), "{status}");
        let words: &[&str] = if status == "asked" { &ASKS } else { &DETAILS };
        debug_assert!(detail.is_empty() || words.contains(&detail), "{detail}");
        if self.log.len() == LOG {
            self.log.pop_front();
        }
        self.log.push_back(Line {
            step,
            status,
            detail,
        });
        self.lines += 1;
        let counts = &mut self.counts;
        let count = match status {
            "done" => &mut counts.done,
            "skipped" => &mut counts.skipped,
            "asked" => &mut counts.asked,
            "failed" => &mut counts.failed,
            "unsure" => &mut counts.unsure,
            _ => return,
        };
        *count = count.saturating_add(1);
    }
}
fn stamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}
struct Shared {
    host: Arc<dyn Host>,
    generation: u64,
    board: Mutex<Board>,
    changed: Condvar,
}
impl Shared {
    fn board(&self) -> MutexGuard<'_, Board> {
        self.board.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn change<T>(&self, apply: impl FnOnce(&mut Board) -> T) -> T {
        let out = apply(&mut self.board());
        self.changed.notify_all();
        out
    }
    /// Why the run must end now, if it must: it was told to, its login is
    /// over, or the renderer stopped asking about it.
    fn judge(&self, board: &mut Board) -> Option<Reason> {
        if board.halt.is_none() {
            let silent = self.host.now().saturating_duration_since(board.polled);
            board.halt = if !self.host.live(self.generation) {
                Some(Reason::Account)
            } else {
                (silent > LOST).then_some(Reason::Lost)
            };
        }
        board.halt
    }
    fn halt(&self, reason: Reason) {
        self.change(|board| {
            board.halt.get_or_insert(reason);
        });
    }
    /// Waits a moment for the run to take what it was just told.
    fn settle(&self) {
        let told = |board: &mut Board| {
            board.result.is_none() && (board.answer.is_some() || board.halt.is_some())
        };
        drop(self.changed.wait_timeout_while(self.board(), SETTLE, told));
    }
    fn over(&self) -> bool {
        self.board().result.is_some()
    }
    /// Published once, after the target is closed: from here on another run
    /// may start.
    fn finish(&self, reason: Reason, sent: u32) {
        self.change(|board| {
            if board.result.is_some() {
                return;
            }
            debug_assert!(REASONS.contains(&word(reason).as_str()));
            board.state = match reason {
                Reason::Finished => State::Done,
                Reason::Failed => State::Failed,
                _ => State::Stopped,
            };
            (board.question, board.answer) = (None, None);
            board.result = Some(Outcome {
                reason,
                started: board.started,
                ended: stamp().max(board.started),
                pages: std::mem::take(&mut board.pages),
                sent,
                unsure: std::mem::take(&mut board.unsure),
                met: board.met.clone(),
            });
        });
    }
}

/// A run ends with the reason why, a finished one with nothing.
type Go<T = ()> = Result<T, Reason>;
static QUESTIONS: AtomicU64 = AtomicU64::new(0);
#[derive(Default)]
struct About<'a> {
    role: &'a str,
    name: &'a str,
    count: u32,
    text: &'a str,
    tried: bool,
}
/// Where a page is, as a result or the pane tells it: origin and path of an
/// http or https address, without user info, query or fragment, and nothing
/// for any other address. Only what the run keeps is cut so: a driver goes
/// by the whole address of the live page.
fn place(address: &str) -> String {
    let web = |url: &url::Url| matches!(url.scheme(), "http" | "https");
    let url = url::Url::parse(address).ok().filter(web);
    url.map(|url| url.origin().ascii_serialization() + url.path())
        .unwrap_or_default()
}
/// A page within the bounds of a result, with the sign-in values blacked
/// out before anything is cut, and its address as `place` tells it.
fn fit(guard: &logins::Guard, page: Page) -> Page {
    let cells = |row: Vec<String>| -> Vec<String> {
        let kept = row.iter().take(COLUMNS);
        kept.map(|c| guard.fit(c, 80)).collect()
    };
    let field = |field: Field| Field {
        name: guard.fit(&field.name, 40),
        value: guard.fit(&field.value, 80),
        options: {
            let kept = field.options.iter().take(OPTIONS);
            kept.map(|o| guard.fit(o, 40)).collect()
        },
        kind: field.kind,
    };
    let table = |table: Table| {
        let left = table.rows.len().saturating_sub(ROWS) as u32;
        Table {
            caption: guard.fit(&table.caption, 120),
            head: cells(table.head),
            rows: table.rows.into_iter().take(ROWS).map(cells).collect(),
            more: table.more.saturating_add(left),
        }
    };
    Page {
        title: guard.fit(&page.title, 120),
        address: guard.fit(&place(&page.address), 300),
        headings: page
            .headings
            .iter()
            .take(20)
            .map(|h| guard.fit(h, 120))
            .collect(),
        fields: page
            .fields
            .into_iter()
            .filter(|f| KINDS.contains(&f.kind.as_str()) && !f.name.trim().is_empty())
            .take(FIELDS)
            .map(field)
            .collect(),
        tables: page.tables.into_iter().take(TABLES).map(table).collect(),
        text: guard.fit(&page.text, 4000),
        changing: page.changing,
        busy: page.busy,
    }
}
/// Full reads of a page until it stands still: two reads in a row agree and
/// neither tells of something busy. The last read is kept.
#[derive(Default)]
struct Steady(Option<Page>);
impl Steady {
    /// Takes one read. True once the page stands still.
    fn take(&mut self, read: Page) -> bool {
        let still = !read.busy && self.0.as_ref() == Some(&read);
        self.0 = Some(read);
        still
    }
}
/// The run on its own thread.
struct Job {
    shared: Arc<Shared>,
    halt: Halt,
    /// Whether this run signs in from the sign-in information file.
    sign_in: bool,
    guard: logins::Guard,
    /// Title and address of the target at the last look.
    seen: Option<(String, String)>,
    /// Alerts and downloads let pass within the step, over all its tries.
    passed: usize,
    /// What the search bars on the way are filled with.
    conditions: Vec<Condition>,
    /// The page may be another one, or show other rows, than the conditions
    /// were last searched by.
    fresh: bool,
}
impl Job {
    fn check(&self) -> Go {
        let verdict = self.shared.judge(&mut self.shared.board());
        verdict.map_or(Ok(()), Err)
    }
    fn log(&self, step: Option<usize>, status: &'static str, detail: &'static str) {
        self.shared.change(|board| board.line(step, status, detail));
    }
    /// A driver that lost its target or cannot drive it ends the run.
    fn fine(&self, step: Option<usize>, acted: Acted) -> Go {
        let (detail, reason) = match acted {
            Acted::Gone => ("gone", Reason::Closed),
            Acted::Failed(detail) => (detail, Reason::Failed),
            _ => return Ok(()),
        };
        self.log(step, "failed", detail);
        Err(reason)
    }
    /// Shows a question and waits for its answer. The values of the sign-in
    /// file as it stands by now are blacked out of what the question says.
    fn ask(
        &mut self,
        kind: &'static str,
        step: Option<usize>,
        choices: &[Choice],
        about: About<'_>,
    ) -> Go<Choice> {
        debug_assert!(ASKS.contains(&kind), "{kind}");
        debug_assert!(choices.iter().all(|c| CHOICES.contains(&word(c).as_str())));
        let host = &self.shared.host;
        self.guard.join(host.guard());
        let question = Question {
            id: QUESTIONS.fetch_add(1, Relaxed) + 1,
            kind,
            step,
            role: about.role.into(),
            name: self.guard.fit(about.name, 40),
            count: about.count,
            text: self.guard.fit(about.text, 200),
            choices: choices.to_vec(),
            tried: about.tried,
        };
        host.call();
        let until = host.now() + ANSWER;
        let mut board = self.shared.board();
        board.line(step, "asked", kind);
        if board.asked.len() == LOG {
            board.asked.pop_front();
        }
        // Stamps never go back, also when the clock of the PC does.
        let asked_at = stamp().max(board.started);
        board.asked.push_back(Asked {
            id: question.id,
            kind: kind.into(),
            step,
            text: question.text.clone(),
            choices: question.choices.clone(),
            answer: None,
            asked_at,
            answered_at: None,
        });
        (board.state, board.question, board.answer) = (State::Asking, Some(question), None);
        self.shared.changed.notify_all();
        let choice = loop {
            if let Some(choice) = board.answer.take() {
                break Ok(choice);
            }
            if let Some(reason) = self.shared.judge(&mut board) {
                break Err(reason);
            }
            if host.now() >= until {
                break Err(Reason::Unanswered);
            }
            let waited = self.shared.changed.wait_timeout(board, TICK);
            board = waited.unwrap_or_else(PoisonError::into_inner).0;
        };
        (board.state, board.question) = (State::Running, None);
        self.shared.changed.notify_all();
        choice
    }
    /// Whether the target shows another screen than at the last look.
    fn moved(&mut self, driver: &mut dyn Driver) -> bool {
        let now = driver.page(false).map(|page| (page.title, page.address));
        let moved = now != self.seen;
        self.seen = now;
        moved
    }
    /// The whole page, kept for the result: taken where a person would look,
    /// once the page is at rest. Of more than fit, the early ones and the
    /// last one stay. A page that could not be read is told in the log.
    fn capture(&mut self, driver: &mut dyn Driver, step: usize) {
        let page = if driver.rest() {
            self.steady(driver)
        } else {
            driver.page(true)
        };
        let Some(page) = page else {
            return self.log(Some(step), "info", "unread");
        };
        self.guard.join(self.shared.host.guard());
        let page = fit(&self.guard, page);
        self.shared.change(|board| {
            if board.pages.len() == PAGES {
                board.pages.pop();
            }
            board.pages.push(Shot { step, page });
            board.shots += 1;
        });
    }
    /// Reads the page again and again until it stands still, for at most
    /// `STILL`. A page that never does is kept as last read, marked so: a
    /// table may be missing rows that were still on their way.
    fn steady(&self, driver: &mut dyn Driver) -> Option<Page> {
        let host = &self.shared.host;
        let until = host.now() + STILL;
        let mut reads = Steady::default();
        while let Some(read) = driver.page(true) {
            if reads.take(read) {
                return reads.0;
            }
            if host.now() >= until || self.halt.halted() {
                break;
            }
            host.pause(REREAD);
        }
        let changing = |page: Page| Page {
            changing: true,
            ..page
        };
        reads.0.map(changing)
    }
    /// Clears what came up by itself: a sign-in form, a page dialog, a
    /// download. Automatic sign-in happens at most once here, and only when
    /// the run or the user says so. True when anything came up. Alerts and
    /// downloads count against `QUIET` over every try of a step.
    fn hurdles(&mut self, driver: &mut dyn Driver, step: Option<usize>) -> Go<bool> {
        let (mut any, mut signed, mut cleared) = (false, false, false);
        loop {
            let notice = driver.notice();
            self.check()?;
            // A form that is gone after the run signed in tells that it
            // worked. One the user signed in to tells nothing of the run.
            if cleared && !matches!(notice, Some(Notice::SignIn { .. })) {
                self.log(step, "info", "signed-in");
            }
            let Some(notice) = notice else {
                return Ok(any);
            };
            (any, cleared) = (true, false);
            let passed = match notice {
                Notice::SignIn { entry, tried, real } => {
                    let tried = tried || signed;
                    let offered = entry && real && !tried;
                    let sign = if offered && self.sign_in {
                        true
                    } else {
                        let choices: &[Choice] = if offered {
                            &[Choice::Sign, Choice::Go, Choice::Stop]
                        } else {
                            &[Choice::Go, Choice::Stop]
                        };
                        let about = About {
                            tried,
                            ..Default::default()
                        };
                        self.ask("login", step, choices, about)? == Choice::Sign
                    };
                    if sign {
                        signed = true;
                        let done = driver.sign_in();
                        self.check()?;
                        self.fine(step, done)?;
                        cleared = true;
                    }
                    false
                }
                Notice::Dialog { ask, text } => {
                    let choices = [Choice::Accept, Choice::Dismiss, Choice::Stop];
                    let about = About {
                        text: &text,
                        ..Default::default()
                    };
                    let accept =
                        !ask || self.ask("dialog", step, &choices, about)? == Choice::Accept;
                    let closed = driver.dialog(accept);
                    self.check()?;
                    self.fine(step, closed)?;
                    self.log(step, "info", "dialog");
                    !ask
                }
                Notice::Download => {
                    self.log(step, "info", "download");
                    true
                }
            };
            self.passed += usize::from(passed);
            if self.passed > QUIET {
                self.fine(step, Acted::Failed("alerts"))?;
            }
        }
    }
    /// Puts the run's conditions into the search bar `act` runs. True when
    /// the bar took one of them.
    fn fill(&self, driver: &mut dyn Driver, step: usize, act: &Act<'_>) -> bool {
        let took = driver.conditions(act, &self.conditions);
        let any = took.contains(&true);
        if any {
            self.shared.change(|board| {
                for (met, took) in board.met.iter_mut().zip(took) {
                    *met |= took;
                }
                board.line(Some(step), "info", "filled");
            });
        }
        any
    }
    /// Searches the page by the conditions before it is read, where the
    /// recording only opened it: no step of it pressed the search. Only the
    /// one control that runs the page's own search bar is pressed, and only
    /// once that bar took a condition.
    fn narrow(&mut self, driver: &mut dyn Driver, step: usize) -> Go {
        if self.conditions.is_empty() || !std::mem::take(&mut self.fresh) {
            return Ok(());
        }
        let Some((role, name)) = driver.seek() else {
            return Ok(());
        };
        let act = Act {
            role,
            name: &name,
            id: None,
            address: None,
            dismiss: false,
            find: FIND,
            limit: STEP,
        };
        let pressed = matches!(classify(role, &name), Plan::Press(_))
            && self.fill(driver, step, &act)
            && driver.step(&act) == Acted::Done;
        self.check()?;
        if pressed {
            self.log(Some(step), "info", "searched");
            self.hurdles(driver, Some(step))?;
        }
        Ok(())
    }
    /// Carries out one press. Whenever it cannot, the user decides. A press
    /// that may have gone through is never made again: the user looks.
    fn press(
        &mut self,
        driver: &mut dyn Driver,
        index: usize,
        event: &Event,
        name: &str,
        dismiss: bool,
    ) -> Go {
        let step = Some(index);
        loop {
            self.check()?;
            let find = if self.moved(driver) { FIND_MOVED } else { FIND };
            let act = Act {
                role: &event.role,
                name,
                id: event.id.as_deref(),
                address: event.address.as_deref(),
                dismiss,
                find,
                limit: STEP,
            };
            let filled = !self.conditions.is_empty()
                && seeks(&event.role, name)
                && self.fill(driver, index, &act);
            self.check()?;
            let acted = driver.step(&act);
            self.fresh = !filled;
            if acted == Acted::Unsure {
                // Kept before anything else: the result tells of it also
                // when the run is over by now.
                self.shared.change(|board| {
                    board.unsure.push(index);
                    board.line(step, "unsure", "");
                });
            }
            self.check()?;
            let about = About {
                role: &event.role,
                name: &event.name,
                ..Default::default()
            };
            let (kind, count) = match acted {
                Acted::Done => {
                    self.log(step, "done", "");
                    return Ok(());
                }
                Acted::Unsure => {
                    // What the page showed right after, for the user to tell.
                    self.capture(driver, index);
                    self.ask("unsure", step, &[Choice::Go, Choice::Stop], about)?;
                    return Ok(());
                }
                Acted::Guarded(text) => {
                    let about = About {
                        text: &text,
                        ..about
                    };
                    self.ask("risky", step, &[Choice::Go, Choice::Stop], about)?;
                    self.log(step, "skipped", "");
                    return Ok(());
                }
                Acted::Several(count) => ("several", count),
                Acted::Hidden => ("hidden", 0),
                Acted::Missing => ("missing", 0),
                Acted::Away => ("away", 0),
                Acted::Late => {
                    self.log(step, "failed", "timeout");
                    ("missing", 0)
                }
                Acted::Gone | Acted::Failed(_) => return self.fine(step, acted),
                Acted::Unreached => return self.fine(step, Acted::Failed("internal")),
            };
            // A sign-in form or a page dialog in the way explains it, also
            // a sign-in page of another site.
            if self.hurdles(driver, step)? {
                continue;
            }
            let about = About { count, ..about };
            let choices = [Choice::Retry, Choice::Skip, Choice::Stop];
            if self.ask(kind, step, &choices, about)? == Choice::Skip {
                self.log(step, "skipped", "");
                return Ok(());
            }
        }
    }
    /// Goes to the window of the program a step was recorded in. Without
    /// one, the user opens it and the run looks again, or the step is left
    /// out: then false. `told`: the log says so, which it need not for the
    /// program the run was just opened in.
    fn enter(
        &mut self,
        driver: &mut dyn Driver,
        index: usize,
        program: &Program,
        told: bool,
    ) -> Go<bool> {
        let step = Some(index);
        loop {
            self.check()?;
            match driver.switch(program) {
                Acted::Done => {
                    if told {
                        self.log(step, "info", "switched");
                    }
                    self.hurdles(driver, step)?;
                    return Ok(true);
                }
                Acted::Missing => {
                    let about = About {
                        name: &program.name,
                        ..Default::default()
                    };
                    let choices = [Choice::Retry, Choice::Skip, Choice::Stop];
                    if self.ask("program", step, &choices, about)? == Choice::Skip {
                        self.log(step, "skipped", "");
                        return Ok(false);
                    }
                }
                acted @ (Acted::Gone | Acted::Failed(_)) => {
                    return self.fine(step, acted).map(|()| false)
                }
                _ => return self.fine(step, Acted::Failed("internal")).map(|()| false),
            }
        }
    }
    fn play(&mut self, run: &Run, slot: &mut Option<Box<dyn Driver>>) -> Go {
        let host = self.shared.host.clone();
        let program = run.target.program.as_ref().map_or("", |p| p.name.as_str());
        if run.target.kind == Kind::Program {
            let halt = self.halt.clone();
            let allow = host.allow(run, &move || halt.halted());
            self.check()?;
            match allow {
                mcp::Allow::Yes => {}
                mcp::Allow::No => return Err(Reason::Refused),
                mcp::Allow::Unanswered => return Err(Reason::Unanswered),
            }
            self.shared.change(|board| board.state = State::Running);
        }
        let driver = &mut **slot.insert(host.driver(&run.target, self.halt.clone()));
        loop {
            let opened = driver.open();
            self.check()?;
            // Nothing was pressed yet: trying again opens the place afresh.
            let kind = match opened {
                Acted::Done => break,
                Acted::Missing => "program",
                Acted::Unreached => "start",
                Acted::Gone | Acted::Failed(_) => return self.fine(None, opened),
                _ => return self.fine(None, Acted::Failed("internal")),
            };
            let about = About {
                name: program,
                ..Default::default()
            };
            self.ask(kind, None, &[Choice::Retry, Choice::Stop], about)?;
        }
        self.log(None, "info", "opened");
        self.hurdles(driver, None)?;
        let first = run.target.program.as_ref().map(|p| p.file.to_lowercase());
        let mut place: Option<String> = None;
        for (index, step) in run.steps.iter().enumerate() {
            self.check()?;
            self.shared.change(|board| board.index = index);
            self.passed = 0;
            let Some(event) = &step.event else {
                self.log(Some(index), "note", "");
                self.narrow(driver, index)?;
                self.capture(driver, index);
                continue;
            };
            // A recording of the whole PC moves between programs: each step
            // is carried out where it was recorded, the first one too, whose
            // window may be behind the one the run was started from.
            if let (Kind::Program, Some(program)) = (run.target.kind, &event.program) {
                let file = Some(program.file.to_lowercase());
                if place != file {
                    let told = place.is_some() || first != file;
                    if !self.enter(driver, index, program, told)? {
                        continue;
                    }
                    place = file;
                }
            }
            match classify(&event.role, &event.name) {
                Plan::Press(name) => self.press(driver, index, event, &name, false)?,
                Plan::Dismiss(name) => self.press(driver, index, event, &name, true)?,
                Plan::Ask(kind) => {
                    let about = About {
                        role: &event.role,
                        name: &event.name,
                        ..Default::default()
                    };
                    self.ask(kind, Some(index), &[Choice::Go, Choice::Stop], about)?;
                    self.log(Some(index), "skipped", "");
                }
            }
            self.hurdles(driver, Some(index))?;
        }
        let last = run.steps.len() - 1;
        self.shared.change(|board| board.index = last + 1);
        if run.steps[last].event.is_some() {
            self.narrow(driver, last)?;
            self.capture(driver, last);
        }
        if self.shared.board().met.contains(&false) {
            self.log(None, "info", "unmet");
        }
        Ok(())
    }
    fn work(mut self, run: Run) {
        let mut driver = None;
        let reason = self.play(&run, &mut driver).err();
        let sent = driver.as_mut().map_or(0, |driver| driver.sent());
        drop(driver);
        self.shared.finish(reason.unwrap_or(Reason::Finished), sent);
    }
}
impl Drop for Job {
    /// A run that never got its thread, or whose thread broke, is over too.
    fn drop(&mut self) {
        self.shared.change(|board| {
            if board.result.is_none() {
                board.line(None, "failed", "internal");
            }
        });
        self.shared.finish(Reason::Failed, 0);
    }
}

struct Active {
    named: Named,
    total: usize,
    /// Its record in the journal, while there is one.
    session: Option<String>,
    shared: Arc<Shared>,
}
impl Active {
    /// Starts the run. Its record is in the journal before it opens
    /// anything or asks to be allowed.
    fn begin(run: Run, generation: u64, host: &Arc<dyn Host>) -> Self {
        let state = match run.target.kind {
            Kind::Browser => State::Running,
            Kind::Program => State::Approval,
        };
        let shared = Arc::new(Shared {
            host: host.clone(),
            generation,
            board: Mutex::new(Board::new(state, host.now(), run.conditions.len())),
            changed: Condvar::new(),
        });
        let guard = host.guard();
        let session = host.ledger(generation).map(|ledger| {
            let head = journal::Head::new(&run, &guard);
            let id = head.id.clone();
            journal::begin(&shared, head, ledger);
            id
        });
        let active = Self {
            named: Named {
                id: run.id.clone(),
                name: run.name.clone(),
                kind: run.target.kind,
            },
            total: run.steps.len(),
            session,
            shared: shared.clone(),
        };
        let asked = shared.clone();
        let job = Job {
            halt: Halt(Arc::new(move || asked.judge(&mut asked.board()).is_some())),
            sign_in: run.sign_in,
            guard,
            seen: None,
            passed: 0,
            conditions: run.conditions.clone(),
            fresh: true,
            shared,
        };
        let _ = thread::Builder::new()
            .name("skill-run".into())
            .spawn(move || job.work(run));
        active
    }
    fn reply(&self) -> Reply {
        let board = self.shared.board();
        debug_assert!(STATES.contains(&word(board.state).as_str()));
        Reply {
            state: board.state,
            run: Some(self.named.clone()),
            index: board.index,
            total: self.total,
            log: board.log.iter().copied().collect(),
            question: board.question.clone(),
            result: board.result.clone(),
            session: self.session.clone(),
            ..Default::default()
        }
    }
}
/// The pane's header of a page: its title cleaned and blacked out as page
/// text is, its address as `place` tells it.
fn header(guard: &logins::Guard, title: &str, address: &str) -> Header {
    let shown: String = title
        .chars()
        .filter(|c| !policy::hidden(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let title = shown.split_whitespace().collect::<Vec<_>>().join(" ");
    Header {
        title: guard.fit(&title, 120),
        address: guard.fit(&place(address), 300),
    }
}
#[derive(Default)]
struct Desk {
    run: Option<Active>,
    /// Runs of an earlier login that are still closing their target.
    leaving: Vec<Arc<Shared>>,
}
static ACTIVE: LazyLock<Mutex<Desk>> = LazyLock::new(Mutex::default);

fn serve(
    desk: &mut Desk,
    host: &Arc<dyn Host>,
    generation: u64,
    request: Request,
) -> Result<Reply, String> {
    // A run of an earlier login is over, and this login sees nothing of it.
    if let Some(old) = desk.run.take_if(|run| run.shared.generation != generation) {
        old.shared.halt(Reason::Account);
        desk.leaving.push(old.shared);
    }
    desk.leaving.retain(|shared| !shared.over());
    let now = host.now();
    if let Some(run) = &desk.run {
        run.shared.change(|board| board.polled = now);
    }
    let live = desk.run.as_ref().is_some_and(|run| !run.shared.over());
    let idle = desk.run.is_none() && desk.leaving.is_empty();
    let mut logins = None;
    match request {
        Request::Start { run } => {
            if !run.valid() {
                return Err(FORMAT.into());
            }
            if live || !desk.leaving.is_empty() {
                return Err(BUSY.into());
            }
            desk.run = Some(Active::begin(run, generation, host));
        }
        Request::Poll {} => {}
        Request::Answer { question, choice } => {
            if let Some(run) = &desk.run {
                run.shared.change(|board| {
                    let asked = |q: &Question| q.id == question && q.choices.contains(&choice);
                    if !board.question.as_ref().is_some_and(asked) {
                        return;
                    }
                    let open = |q: &&mut Asked| q.id == question && q.answer.is_none();
                    if let Some(asked) = board.asked.iter_mut().rfind(open) {
                        let at = stamp().max(asked.asked_at);
                        (asked.answer, asked.answered_at) = (Some(choice), Some(at));
                    }
                    if choice == Choice::Stop {
                        board.halt.get_or_insert(Reason::Stopped);
                    } else {
                        board.answer.get_or_insert(choice);
                    }
                });
                run.shared.settle();
            }
        }
        Request::Stop {} => {
            if let Some(run) = &desk.run {
                run.shared.halt(Reason::Stopped);
                run.shared.settle();
            }
        }
        Request::Clear {} => {
            if !live {
                desk.run = None;
            }
        }
        Request::Open { address, area } => {
            if !self::address(&address) {
                return Err(FORMAT.into());
            }
            if !idle {
                return Err(BUSY.into());
            }
            if !host.open(&address, area) {
                return Err(FORMAT.into());
            }
        }
        Request::Dock { area } => {
            if !host.dock(area) {
                return Err(FORMAT.into());
            }
        }
        Request::Forget {} => {
            if !idle {
                return Err(BUSY.into());
            }
            host.forget();
        }
        Request::Logins {} => logins = Some(host.logins(false)),
        Request::LoginsOpen {} => logins = Some(host.logins(true)),
    }
    let mut reply = desk.run.as_ref().map_or_else(Reply::default, Active::reply);
    let view = host.view();
    (reply.docked, reply.shown) = (view.docked, view.shown);
    reply.page = view
        .page
        .map(|(title, address)| header(&host.guard(), &title, &address));
    reply.logins = logins;
    Ok(reply)
}

/// A request outside the shapes above is answered like a run outside its
/// bounds, with nothing of what it carried.
fn parse(request: serde_json::Value) -> Result<Request, String> {
    serde_json::from_value(request).map_err(|_| FORMAT.into())
}
/// Closes the FACTOR browser when the login it belongs to is over: logout
/// or the end of the session.
pub(crate) fn close_browser(app: &AppHandle) {
    shared_with().clear();
    browser::end(app)
}
#[tauri::command(async)]
pub fn skill_run(
    window: Webview,
    generation: u64,
    request: serde_json::Value,
) -> Result<Reply, String> {
    crate::workspace_only(&window)?;
    window
        .state::<Accounts>()
        .schedule_scope(Some(generation))?;
    let request = parse(request)?;
    let host: Arc<dyn Host> = Arc::new(App(window.app_handle().clone()));
    let mut desk = ACTIVE.lock().map_err(|_| "실행 상태 오류")?;
    serve(&mut desk, &host, generation, request)
}
/// A run of the login in use as an AI reads it, for a question the user
/// sends about it: its name and start for the prompt that asks to send it,
/// and the text. `offset`: minutes east of UTC of the PC's clock.
pub(crate) struct Brief {
    pub(crate) name: String,
    pub(crate) when: String,
    pub(crate) pages: usize,
    pub(crate) tables: usize,
    pub(crate) text: String,
}
pub(crate) fn brief(
    app: &AppHandle,
    generation: u64,
    id: &str,
    offset: i32,
    most: usize,
    question: &str,
) -> Result<Brief, String> {
    let accounts = app.state::<Accounts>();
    let account = accounts.schedule_scope(Some(generation))?;
    let root = root(app).ok_or(journal::STORAGE)?;
    let file = journal::File::new(&root, &app.config().identifier, &account);
    let told = file.brief(id, offset.clamp(-14 * 60, 14 * 60), most, question)?;
    Ok(Brief {
        name: told.name,
        when: told.when,
        pages: told.pages,
        tables: told.tables,
        text: told.text,
    })
}
/// A provider's display name can be duplicated or edited. Scope a grant
/// to the saved provider and its exact endpoint, separate from Claude Code.
pub(crate) enum RunRecipient<'a> {
    Claude,
    Api {
        id: &'a str,
        name: &'a str,
        base: &'a str,
    },
}
impl RunRecipient<'_> {
    fn scope(&self) -> String {
        match self {
            Self::Claude => "claude-code".into(),
            Self::Api { id, base, .. } => format!("api:{id}:{base}"),
        }
    }
    fn label(&self) -> String {
        match self {
            Self::Claude => "Claude Code".into(),
            Self::Api { name, base, .. } => format!("{name} · {base}"),
        }
    }
}
/// Conversations whose questions may carry a run's result to an AI, by
/// login, conversation and the AI that reads it. Allowed once in a Windows
/// prompt, for as long as the app runs and the login lasts.
static SHARED: LazyLock<Mutex<VecDeque<(u64, String, String)>>> = LazyLock::new(Mutex::default);
fn shared_with() -> MutexGuard<'static, VecDeque<(u64, String, String)>> {
    SHARED.lock().unwrap_or_else(PoisonError::into_inner)
}
/// The result of run `id` for a question the user sends in conversation
/// `conversation` to `recipient`, once the user allowed that in a Windows prompt;
/// none when the user did not. The prompt names the run, what goes and
/// where; it comes once for a conversation and an AI.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn share(
    window: &Webview,
    generation: u64,
    conversation: &str,
    id: &str,
    offset: i32,
    recipient: RunRecipient<'_>,
    most: usize,
    question: &str,
) -> Result<Option<String>, String> {
    let told = brief(window.app_handle(), generation, id, offset, most, question)?;
    let key = (generation, conversation.to_owned(), recipient.scope());
    if !shared_with().contains(&key) {
        let to = recipient.label();
        let parent = window.window().hwnd().map_err(|_| journal::STORAGE)?.0 as isize;
        let heading = format!("실행 결과를 {to}에 전달");
        let message = format!(
            "자동화: {}\n실행: {}\n전달: 읽은 화면 {}개 · 표 {}개 · 검색 조건\n전송처: {to}\n제외: 로그인 정보 · 화면 영상\n이 대화에서는 다시 묻지 않음",
            told.name, told.when, told.pages, told.tables
        );
        let allow = tauri::async_runtime::spawn_blocking(move || {
            mcp::Confirmation::allow_share(parent, &heading, message)
        })
        .await
        .map_err(|_| journal::STORAGE)?;
        window.state::<Accounts>().schedule_scope(Some(generation))?;
        if allow != mcp::Allow::Yes {
            return Ok(None);
        }
        let mut shared = shared_with();
        if shared.len() >= 64 {
            shared.pop_front();
        }
        shared.push_back(key);
    }
    Ok(Some(told.text))
}
/// The sessions of the login in use: `list`, `read` one, `remove` one.
#[tauri::command(async)]
pub fn run_sessions(
    window: Webview,
    generation: u64,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    let account = accounts.schedule_scope(Some(generation))?;
    let app = window.app_handle();
    let root = root(app).ok_or(journal::STORAGE)?;
    let file = journal::File::new(&root, &app.config().identifier, &account);
    let reply = journal::serve(&file, request, &logins::guard(app))?;
    // The login did not change under the answer.
    accounts.schedule_scope(Some(generation))?;
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::sync::atomic::AtomicBool;

    const ID: &str = "kim.factory";
    const PASSWORD: &str = "Pw!made-up#7";
    const WAIT: Duration = Duration::from_secs(10);

    #[test]
    fn result_grants_follow_provider_and_endpoint_not_display_name() {
        let provider = |id, base| RunRecipient::Api {
            id,
            name: "Claude Code",
            base,
        };
        let one = provider("aaaaaaaa", "https://a.example.invalid");
        let different_id = provider("bbbbbbbb", "https://a.example.invalid");
        let different_base = provider("aaaaaaaa", "https://b.example.invalid");
        assert_ne!(one.scope(), RunRecipient::Claude.scope());
        assert_ne!(one.scope(), different_id.scope());
        assert_ne!(one.scope(), different_base.scope());
        assert!(one.label().contains("https://a.example.invalid"));
    }

    /// What the scripted target shows and answers. A test changes it at any
    /// time, as a person at the target would.
    #[derive(Default)]
    struct Stage {
        open: VecDeque<Acted>,
        step: VecDeque<Acted>,
        /// A sign-in form is showing: whether the file has an entry for it.
        form: Option<bool>,
        tried: bool,
        /// Signing in makes the form go away.
        welcome: bool,
        /// A driver that never tells that sign-in was tried.
        forgetful: bool,
        /// The session ends when a control is next missing.
        lapse: bool,
        dialogs: VecDeque<(bool, String)>,
        /// A page that raises one alert after another.
        nagging: bool,
        /// A page that raises an alert whenever a control is missing.
        alerting: bool,
        /// The form is no sign-in form by its fields.
        odd: bool,
        downloads: usize,
        /// What going to another program answers, in order.
        switch: VecDeque<Acted>,
        /// What comes up after so many presses.
        after: Vec<(usize, Notice)>,
        /// Presses after which the page is another one.
        moves: Vec<usize>,
        presses: usize,
        page: Page,
        /// The target tells when it is at rest, and its page is read until
        /// two reads agree.
        steady: bool,
        /// Full reads before the page is read as it stands.
        reads: VecDeque<Page>,
        /// The page cannot be read whole: its window went away under the
        /// read, or the protocol failed.
        unread: bool,
        sent: u32,
        /// A step that does not return before the run is halted, and what it
        /// answers then: `Late` without one.
        hang: bool,
        cut: Option<Acted>,
        broken: bool,
        /// A target that takes its time to close.
        closing: bool,
        calls: Vec<String>,
        finds: Vec<(Duration, Duration)>,
        /// What the search bars take of the conditions, in order; nothing
        /// when the page has no bar.
        took: Vec<bool>,
        /// The control of the page's own search bar.
        bar: Option<(&'static str, String)>,
    }
    impl Stage {
        fn raise(&mut self, notice: Notice) {
            match notice {
                Notice::SignIn { entry, .. } => self.form = Some(entry),
                Notice::Dialog { ask, text } => self.dialogs.push_back((ask, text)),
                Notice::Download => self.downloads += 1,
            }
        }
    }
    struct Actor {
        stage: Arc<Mutex<Stage>>,
        halt: Halt,
    }
    impl Actor {
        fn stage(&self) -> MutexGuard<'_, Stage> {
            self.stage.lock().unwrap()
        }
    }
    impl Driver for Actor {
        fn open(&mut self) -> Acted {
            let mut stage = self.stage();
            stage.calls.push("open".into());
            stage.open.pop_front().unwrap_or(Acted::Done)
        }
        fn switch(&mut self, program: &Program) -> Acted {
            let mut stage = self.stage();
            stage.calls.push(format!("switch {}", program.file));
            stage.switch.pop_front().unwrap_or(Acted::Done)
        }
        fn step(&mut self, act: &Act<'_>) -> Acted {
            let mut stage = self.stage();
            let id = act.id.unwrap_or("-");
            let address = act.address.unwrap_or("-");
            let dismiss = if act.dismiss { " dismiss" } else { "" };
            let call = format!("step {} {} {id} {address}{dismiss}", act.role, act.name);
            stage.calls.push(call);
            stage.finds.push((act.find, act.limit));
            if stage.hang || stage.broken {
                let (broken, cut) = (stage.broken, stage.cut.clone());
                drop(stage);
                assert!(!broken, "scripted driver fault");
                while !self.halt.halted() {
                    thread::yield_now();
                }
                return cut.unwrap_or(Acted::Late);
            }
            let acted = stage.step.pop_front().unwrap_or(Acted::Done);
            if acted == Acted::Done {
                stage.presses += 1;
                let presses = stage.presses;
                if stage.moves.contains(&presses) {
                    stage.page.address.push_str("/next");
                }
                let (now, later) = std::mem::take(&mut stage.after)
                    .into_iter()
                    .partition(|(at, _)| *at == presses);
                stage.after = later;
                for (_, notice) in now {
                    stage.raise(notice);
                }
            } else if acted == Acted::Missing && std::mem::take(&mut stage.lapse) {
                stage.form = Some(true);
            }
            if acted == Acted::Missing && stage.alerting {
                stage.dialogs.push_back((false, "알림".into()));
            }
            acted
        }
        fn conditions(&mut self, act: &Act<'_>, conditions: &[Condition]) -> Vec<bool> {
            let mut stage = self.stage();
            let call = format!("conditions {} {} {}", act.role, act.name, conditions.len());
            stage.calls.push(call);
            let mut took = stage.took.clone();
            took.resize(conditions.len(), false);
            took
        }
        fn seek(&mut self) -> Option<(&'static str, String)> {
            let mut stage = self.stage();
            stage.calls.push("seek".into());
            stage.bar.clone()
        }
        fn notice(&mut self) -> Option<Notice> {
            let mut stage = self.stage();
            if stage.nagging {
                stage.dialogs.push_back((false, "알림".into()));
            }
            if let Some((ask, text)) = stage.dialogs.front().cloned() {
                return Some(Notice::Dialog { ask, text });
            }
            if stage.downloads > 0 {
                stage.downloads -= 1;
                return Some(Notice::Download);
            }
            let (tried, real) = (stage.tried && !stage.forgetful, !stage.odd);
            stage
                .form
                .map(|entry| Notice::SignIn { entry, tried, real })
        }
        fn sign_in(&mut self) -> Acted {
            let mut stage = self.stage();
            stage.calls.push("sign_in".into());
            stage.tried = true;
            if stage.welcome {
                stage.form = None;
            }
            Acted::Done
        }
        fn dialog(&mut self, accept: bool) -> Acted {
            let mut stage = self.stage();
            stage.calls.push(format!("dialog {accept}"));
            stage.dialogs.pop_front();
            Acted::Done
        }
        fn rest(&mut self) -> bool {
            self.stage().steady
        }
        fn page(&mut self, full: bool) -> Option<Page> {
            let mut stage = self.stage();
            if full {
                stage.calls.push("page".into());
                let read = stage.reads.pop_front();
                let read = read.unwrap_or_else(|| stage.page.clone());
                return (!stage.unread).then_some(read);
            }
            Some(Page {
                title: stage.page.title.clone(),
                address: stage.page.address.clone(),
                ..Default::default()
            })
        }
        fn sent(&mut self) -> u32 {
            self.stage().sent
        }
    }
    impl Drop for Actor {
        fn drop(&mut self) {
            // A scripted fault leaves the stage as it was.
            let stage = || self.stage.lock().unwrap_or_else(PoisonError::into_inner);
            stage().calls.push("close".into());
            while stage().closing {
                thread::yield_now();
            }
        }
    }
    struct Fake {
        clock: Mutex<Instant>,
        live: AtomicBool,
        /// The answer to the allow prompt, once somebody gave one.
        allow: Mutex<Option<mcp::Allow>>,
        prompts: Mutex<Vec<String>>,
        /// (id, password) pairs of the sign-in information file by now.
        pairs: Mutex<Vec<(String, String)>>,
        stage: Arc<Mutex<Stage>>,
        browser: Mutex<Vec<String>>,
        /// The pane's area while the page is docked, and title and address
        /// of the page while there is a browser.
        dock: Mutex<Option<Viewport>>,
        page: Mutex<Option<(String, String)>>,
        book: Arc<Book>,
        /// There is no journal to write to.
        unkept: AtomicBool,
        /// The journal held so many records when a run asked to be allowed
        /// or opened its target.
        opened: Mutex<Vec<usize>>,
        /// How often the user was called to a question.
        called: Mutex<usize>,
    }
    /// A journal in memory: every record it was given, in order. It refuses
    /// so many writes of a record that is over, as a file busy with another
    /// process does.
    #[derive(Default)]
    struct Book(Mutex<Vec<Value>>, Mutex<usize>);
    impl journal::Ledger for Book {
        fn own(&self, _: &str) -> Option<Box<dyn Send>> {
            None
        }
        fn put(&self, record: journal::Record) -> bool {
            let record = json!(record);
            let busy = || {
                let mut left = self.1.lock().unwrap();
                let busy = *left > 0;
                *left = left.saturating_sub(1);
                busy
            };
            if !record["ended"].is_null() && busy() {
                return false;
            }
            self.0.lock().unwrap().push(record);
            true
        }
    }
    impl Fake {
        fn opened(&self) {
            let kept = self.book.0.lock().unwrap().len();
            self.opened.lock().unwrap().push(kept);
        }
    }
    /// The workspace of the scripted host.
    fn fits(area: Viewport) -> bool {
        area.within(tauri::PhysicalSize::new(1280, 832)).is_ok()
    }
    impl Host for Fake {
        fn now(&self) -> Instant {
            *self.clock.lock().unwrap()
        }
        fn pause(&self, time: Duration) {
            *self.clock.lock().unwrap() += time;
        }
        fn live(&self, _: u64) -> bool {
            self.live.load(Relaxed)
        }
        fn guard(&self) -> logins::Guard {
            let pairs = self.pairs.lock().unwrap();
            let pairs: Vec<_> = pairs
                .iter()
                .map(|(id, password)| (id.as_str(), password.as_str()))
                .collect();
            logins::fixture(&pairs)
        }
        fn allow(&self, run: &Run, halted: &(dyn Fn() -> bool + Sync)) -> mcp::Allow {
            let program = run.target.program.as_ref().map_or("", |p| p.name.as_str());
            let steps = run.steps.len();
            let prompt = format!("{} {program} {steps} {}", run.name, run.scheduled);
            self.prompts.lock().unwrap().push(prompt);
            self.opened();
            loop {
                if let Some(allow) = *self.allow.lock().unwrap() {
                    return allow;
                }
                if halted() {
                    return mcp::Allow::No;
                }
                thread::yield_now();
            }
        }
        fn call(&self) {
            *self.called.lock().unwrap() += 1;
        }
        fn driver(&self, _: &Target, halt: Halt) -> Box<dyn Driver> {
            self.opened();
            Box::new(Actor {
                stage: self.stage.clone(),
                halt,
            })
        }
        fn open(&self, address: &str, area: Viewport) -> bool {
            if !fits(area) {
                return false;
            }
            self.browser.lock().unwrap().push(format!("open {address}"));
            *self.page.lock().unwrap() = Some(("".into(), address.into()));
            *self.dock.lock().unwrap() = Some(area);
            true
        }
        fn forget(&self) {
            self.browser.lock().unwrap().push("forget".into());
            (*self.page.lock().unwrap(), *self.dock.lock().unwrap()) = (None, None);
        }
        fn dock(&self, area: Option<Viewport>) -> bool {
            if area.is_some_and(|area| !fits(area)) {
                return false;
            }
            if self.page.lock().unwrap().is_some() {
                let told = area.map_or("none".into(), |a| format!("{} {}", a.left, a.width));
                self.browser.lock().unwrap().push(format!("dock {told}"));
                *self.dock.lock().unwrap() = area;
            }
            true
        }
        fn view(&self) -> View {
            let docked = self.dock.lock().unwrap().is_some();
            View {
                docked,
                shown: docked,
                page: self.page.lock().unwrap().clone(),
            }
        }
        fn logins(&self, edit: bool) -> logins::Status {
            self.browser.lock().unwrap().push(format!("logins {edit}"));
            logins::Status::default()
        }
        fn ledger(&self, _: u64) -> Option<Arc<dyn journal::Ledger>> {
            let book: Arc<dyn journal::Ledger> = self.book.clone();
            (!self.unkept.load(Relaxed)).then_some(book)
        }
    }
    struct Bench {
        desk: Desk,
        fake: Arc<Fake>,
        host: Arc<dyn Host>,
        generation: u64,
        /// The last question this bench saw.
        last: u64,
    }
    impl Bench {
        fn new() -> Self {
            let fake = Arc::new(Fake {
                clock: Mutex::new(Instant::now()),
                live: AtomicBool::new(true),
                allow: Mutex::default(),
                prompts: Mutex::default(),
                pairs: Mutex::new(vec![(ID.into(), PASSWORD.into())]),
                stage: Arc::default(),
                browser: Mutex::default(),
                dock: Mutex::default(),
                page: Mutex::default(),
                book: Arc::default(),
                unkept: AtomicBool::new(false),
                opened: Mutex::default(),
                called: Mutex::default(),
            });
            Self {
                desk: Desk::default(),
                host: fake.clone(),
                fake,
                generation: 7,
                last: 0,
            }
        }
        fn stage(&self) -> MutexGuard<'_, Stage> {
            self.fake.stage.lock().unwrap()
        }
        fn send(&mut self, request: Value) -> Result<Value, String> {
            let request = parse(request)?;
            serve(&mut self.desk, &self.host, self.generation, request).map(|reply| json!(reply))
        }
        fn ok(&mut self, request: Value) -> Value {
            self.send(request).unwrap()
        }
        fn poll(&mut self) -> Value {
            self.ok(json!({"kind": "poll"}))
        }
        fn start(&mut self, run: Value) -> Value {
            self.ok(json!({"kind": "start", "run": run}))
        }
        fn shared(&self) -> Arc<Shared> {
            self.desk.run.as_ref().unwrap().shared.clone()
        }
        /// The records of the journal so far.
        fn records(&self) -> Vec<Value> {
            self.fake.book.0.lock().unwrap().clone()
        }
        /// The last record of the run, once the journal is done with it.
        fn kept(&self) -> Value {
            let began = Instant::now();
            loop {
                let last = self.records().pop().unwrap_or_default();
                if !last["ended"].is_null() {
                    return last;
                }
                assert!(began.elapsed() < WAIT, "the record stays open");
                thread::yield_now();
            }
        }
        /// Waits for the run to get somewhere, without asking about it.
        fn until(&self, there: impl Fn(&Board) -> bool) {
            let shared = self.shared();
            let waited = shared
                .changed
                .wait_timeout_while(shared.board(), WAIT, |board| !there(board));
            let (board, late) = waited.unwrap();
            assert!(!late.timed_out(), "the run stays {:?}", board.state);
        }
        /// The next question, of the kind expected.
        fn asked(&mut self, kind: &str) -> Value {
            let last = self.last;
            self.until(|board| board.question.as_ref().is_some_and(|q| q.id > last));
            let reply = self.poll();
            assert_eq!(reply["state"], "asking");
            assert_eq!(reply["question"]["kind"], kind, "{reply}");
            self.last = reply["question"]["id"].as_u64().unwrap();
            reply["question"].clone()
        }
        fn answer(&mut self, choice: &str) -> Value {
            self.ok(json!({"kind": "answer", "question": self.last, "choice": choice}))
        }
        /// The reply of a run that is over.
        fn over(&mut self) -> Value {
            self.until(|board| board.result.is_some());
            self.poll()
        }
        /// State and reason of a run that is over.
        fn ended(&mut self) -> (String, String) {
            let reply = self.over();
            let word = |value: &Value| value.as_str().unwrap().to_string();
            (word(&reply["state"]), word(&reply["result"]["reason"]))
        }
        fn pass(&self, time: Duration) {
            *self.fake.clock.lock().unwrap() += time;
            if let Some(run) = &self.desk.run {
                run.shared.changed.notify_all();
            }
        }
        /// Waits until the scripted target was called so.
        fn called(&self, call: &str) {
            let began = Instant::now();
            while !self.stage().calls.iter().any(|c| c.starts_with(call)) {
                assert!(began.elapsed() < WAIT, "no call {call}");
                thread::yield_now();
            }
        }
        fn calls(&self, kind: &str) -> Vec<String> {
            let calls = self.stage().calls.clone();
            calls.into_iter().filter(|c| c.starts_with(kind)).collect()
        }
    }
    fn press(role: &str, name: &str) -> Value {
        json!({"label": format!("{name} 누르기"), "event": {"role": role, "name": name}})
    }
    fn note(label: &str) -> Value {
        json!({"label": label})
    }
    fn browser(steps: Vec<Value>) -> Value {
        json!({
            "id": "lms-check", "skillId": "s-lms", "name": "수강 현황 조회", "scheduled": false,
            "signIn": false,
            "target": {"kind": "browser", "address": "https://lms.example.com/courses"},
            "steps": steps,
        })
    }
    fn program(steps: Vec<Value>) -> Value {
        json!({
            "id": "erp-stock", "skillId": "s-erp", "name": "재고 조회", "scheduled": true,
            "signIn": false,
            "target": {"kind": "program", "program": {"file": "erp.exe", "name": "사내 ERP"}},
            "steps": steps,
        })
    }
    fn stopped(reason: &str) -> (String, String) {
        ("stopped".into(), reason.into())
    }
    /// Step, status and detail of every log line.
    fn lines(reply: &Value) -> Vec<String> {
        let line = |l: &Value| {
            let step = l["step"].as_u64().map_or("-".into(), |s| s.to_string());
            let words = [&l["status"], &l["detail"]].map(|w| w.as_str().unwrap());
            format!("{step} {}", words.join(" ")).trim().to_string()
        };
        reply["log"].as_array().unwrap().iter().map(line).collect()
    }

    #[test]
    fn a_browser_run_presses_named_controls_and_reads_the_last_page() {
        let mut bench = Bench::new();
        bench.stage().page = Page {
            title: "수강 현황".into(),
            address: "https://lms.example.com/courses".into(),
            headings: vec!["3주차".into()],
            tables: vec![Table {
                caption: "과목".into(),
                head: vec!["과목".into(), "진도".into()],
                rows: vec![vec!["안전 교육".into(), "80%".into()]],
                more: 0,
            }],
            text: "이번 주 2과목".into(),
            ..Default::default()
        };
        bench.stage().sent = 3;
        let mut link = press("link", "  상세  보기 ");
        link["event"]["id"] = json!("course-detail");
        link["event"]["address"] = json!("https://lms.example.com/courses");
        let started = bench.start(browser(vec![press("button", "조회"), link]));
        assert_eq!(
            started["run"],
            json!({"id": "lms-check", "name": "수강 현황 조회", "kind": "browser"})
        );
        assert_eq!(started["total"], 2);
        let reply = bench.over();
        assert_eq!(reply["state"], "done");
        assert_eq!(reply["index"], 2);
        assert_eq!(lines(&reply), ["- info opened", "0 done", "1 done"]);
        assert!(reply.get("question").is_none() && reply.get("logins").is_none());
        let result = &reply["result"];
        assert_eq!(result["reason"], "finished");
        assert_eq!(result["sent"], 3);
        assert_eq!(result["unsure"], json!([]));
        assert!(result["started"].as_u64().unwrap() > 1_600_000_000_000);
        assert!(result["ended"].as_u64() >= result["started"].as_u64());
        assert_eq!(
            result["pages"],
            json!([{
                "step": 1, "title": "수강 현황", "address": "https://lms.example.com/courses",
                "headings": ["3주차"], "text": "이번 주 2과목", "changing": false,
                "tables": [{"caption": "과목", "head": ["과목", "진도"],
                    "rows": [["안전 교육", "80%"]], "more": 0}],
            }])
        );
        assert_eq!(
            bench.calls(""),
            [
                "open",
                "step button 조회 - -",
                "step link 상세 보기 course-detail https://lms.example.com/courses",
                "page",
                "close"
            ]
        );
        assert!(bench.fake.prompts.lock().unwrap().is_empty());
        // The result stays until it is cleared.
        assert_eq!(bench.poll()["state"], "done");
        assert_eq!(bench.poll()["session"], started["session"]);
        assert_eq!(bench.ok(json!({"kind": "clear"})), idle());
    }
    /// The reply while no run is going on and no browser is open.
    fn idle() -> Value {
        json!({
            "state": "idle", "index": 0, "total": 0, "log": [], "shown": false, "docked": false,
            "page": null, "session": null,
        })
    }

    #[test]
    fn pages_are_read_where_a_person_would_look() {
        let mut bench = Bench::new();
        let steps = vec![note("대상 확인"), press("tab", "주간"), note("결과 확인")];
        bench.start(browser(steps));
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            ["- info opened", "0 note", "1 done", "2 note"]
        );
        let steps = |reply: &Value| -> Vec<u64> {
            let pages = reply["result"]["pages"].as_array().unwrap();
            pages.iter().map(|p| p["step"].as_u64().unwrap()).collect()
        };
        assert_eq!(steps(&reply), [0, 2]);
        // Of more than eight, the early ones and the last one stay.
        let mut many: Vec<Value> = (0..10).map(|_| note("확인")).collect();
        many.push(press("button", "조회"));
        bench.start(browser(many));
        assert_eq!(steps(&bench.over()), [0, 1, 2, 3, 4, 5, 6, 10]);
    }

    #[test]
    fn the_search_bar_takes_the_conditions_right_before_its_search() {
        let conditions = json!([
            {"kind": "days", "from": "2026-12-18", "to": "2026-12-18"},
            {"kind": "field", "name": "작업자", "value": "박가상"},
        ]);
        let mut bench = Bench::new();
        bench.stage().took = vec![true, false];
        let mut run = browser(vec![
            press("menu", "작업일보현황"),
            press("link", "검색"),
            note("결과 확인"),
        ]);
        run["conditions"] = conditions.clone();
        bench.start(run);
        let reply = bench.over();
        // Only the press of a search control is filled before: a menu is
        // pressed as it is.
        assert_eq!(
            bench.calls("step").len() + bench.calls("conditions").len(),
            3
        );
        let calls = bench.stage().calls.clone();
        let at = |call: &str| calls.iter().position(|c| c.starts_with(call)).unwrap();
        assert!(at("step menu 작업일보현황") < at("conditions link 검색 2"));
        assert!(at("conditions link 검색 2") < at("step link 검색"));
        // The page was searched by them: it is not searched again.
        assert!(bench.calls("seek").is_empty());
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 done",
                "1 info filled",
                "1 done",
                "2 note",
                "- info unmet"
            ]
        );
        assert_eq!(reply["result"]["met"], json!([true, false]));
        let kept = bench.kept();
        assert_eq!(kept["conditions"], conditions);
        assert_eq!(kept["met"], json!([true, false]));

        // A page that the recording only opened is searched by them before
        // it is read, by its own search control alone.
        let mut bench = Bench::new();
        bench.stage().took = vec![true, true];
        bench.stage().bar = Some(("button", "조회".into()));
        let mut run = browser(vec![press("menu", "월별 생산현황"), note("결과 확인")]);
        run["conditions"] = conditions.clone();
        bench.start(run);
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 done",
                "1 note",
                "1 info filled",
                "1 info searched"
            ]
        );
        assert_eq!(bench.calls("step button 조회").len(), 1);
        assert_eq!(reply["result"]["met"], json!([true, true]));

        // Nothing is filled or looked for without conditions; a bar that
        // takes none is not searched; a search control whose name could
        // change data is never pressed by itself.
        for (bar, took) in [
            (None, vec![]),
            (Some(("button", "조회".to_string())), vec![false, false]),
            (Some(("button", "조회 삭제".to_string())), vec![true, true]),
        ] {
            let mut bench = Bench::new();
            bench.stage().bar = bar.clone();
            bench.stage().took = took.clone();
            let mut run = browser(vec![note("확인")]);
            if !took.is_empty() {
                run["conditions"] = conditions.clone();
            }
            bench.start(run);
            let reply = bench.over();
            assert!(bench.calls("step").is_empty(), "{bar:?}");
            if took.is_empty() {
                assert!(bench.calls("seek").is_empty());
                assert_eq!(reply["result"].get("met"), None);
            }
        }
    }

    #[test]
    fn a_step_that_could_change_data_or_is_no_press_waits_for_the_user() {
        let mut bench = Bench::new();
        bench.start(browser(vec![
            press("button", "임시 저장"),
            press("edit", "품목"),
            press("button", ""),
            press("item", ""),
            press("button", "조회"),
        ]));
        let question = bench.asked("risky");
        assert_eq!(
            question,
            json!({
                "id": bench.last, "kind": "risky", "step": 0, "role": "button",
                "name": "임시 저장", "count": 0, "text": "", "choices": ["go", "stop"],
                "tried": false,
            })
        );
        assert_eq!(bench.poll()["index"], 0);
        bench.answer("go");
        for (step, role) in [(1, "edit"), (2, "button"), (3, "item")] {
            let question = bench.asked("manual");
            assert_eq!(question["step"], step);
            assert_eq!(question["role"], role);
            assert_eq!(question["choices"], json!(["go", "stop"]));
            bench.answer("go");
        }
        let reply = bench.over();
        assert_eq!(reply["state"], "done");
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 asked risky",
                "0 skipped",
                "1 asked manual",
                "1 skipped",
                "2 asked manual",
                "2 skipped",
                "3 asked manual",
                "3 skipped",
                "4 done"
            ]
        );
        // Nothing but the one plain press reached the target.
        assert_eq!(bench.calls("step"), ["step button 조회 - -"]);

        bench.start(browser(vec![press("button", "삭제")]));
        bench.asked("risky");
        let reply = bench.answer("stop");
        assert_eq!(reply["state"], "stopped");
        assert_eq!(reply["result"]["reason"], "stopped");
        assert_eq!(reply["index"], 0);
        assert!(reply.get("question").is_none());
    }

    #[test]
    fn a_control_that_cannot_be_pressed_is_asked_about() {
        let mut bench = Bench::new();
        bench.stage().step = VecDeque::from([
            Acted::Missing,
            Acted::Missing,
            Acted::Done,
            Acted::Several(3),
            Acted::Hidden,
            Acted::Done,
            Acted::Late,
        ]);
        let steps = ["조회", "상세", "닫기", "목록"].map(|name| press("button", name));
        bench.start(browser(steps.to_vec()));
        let question = bench.asked("missing");
        assert_eq!(question["choices"], json!(["retry", "skip", "stop"]));
        assert_eq!(question["step"], 0);
        assert_eq!(question["name"], "조회");
        bench.answer("retry");
        bench.asked("missing");
        bench.answer("retry");
        let question = bench.asked("several");
        assert_eq!(question["step"], 1);
        assert_eq!(question["count"], 3);
        bench.answer("skip");
        let question = bench.asked("hidden");
        assert_eq!(question["choices"], json!(["retry", "skip", "stop"]));
        bench.answer("retry");
        assert_eq!(bench.asked("missing")["step"], 3);
        bench.answer("skip");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 asked missing",
                "0 asked missing",
                "0 done",
                "1 asked several",
                "1 skipped",
                "2 asked hidden",
                "2 done",
                "3 failed timeout",
                "3 asked missing",
                "3 skipped"
            ]
        );
        assert_eq!(reply["result"]["reason"], "finished");
    }

    #[test]
    fn a_press_that_may_have_gone_through_is_never_made_again() {
        let mut bench = Bench::new();
        bench.stage().page = Page {
            title: "출고".into(),
            text: "처리되었습니다".into(),
            ..Default::default()
        };
        bench.stage().step.push_back(Acted::Unsure);
        bench.start(browser(vec![
            press("button", "출고 처리"),
            press("button", "목록"),
        ]));
        let question = bench.asked("unsure");
        assert_eq!(question["choices"], json!(["go", "stop"]));
        assert_eq!(
            (&question["step"], &question["name"]),
            (&json!(0), &json!("출고 처리"))
        );
        // Neither pressing again nor passing it by is on offer.
        for choice in ["retry", "skip"] {
            assert_eq!(
                bench.answer(choice)["question"]["id"],
                bench.last,
                "{choice}"
            );
        }
        bench.answer("go");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            ["- info opened", "0 unsure", "0 asked unsure", "1 done"]
        );
        let result = &reply["result"];
        assert_eq!(
            (&result["reason"], &result["unsure"]),
            (&json!("finished"), &json!([0]))
        );
        // The page right after it is kept for the user to tell.
        assert_eq!(result["pages"][0]["step"], 0);
        assert_eq!(result["pages"][0]["text"], "처리되었습니다");
        assert_eq!(
            bench.calls("step"),
            ["step button 출고 처리 - -", "step button 목록 - -"]
        );

        bench.stage().step.push_back(Acted::Unsure);
        bench.start(browser(vec![press("button", "출고 처리")]));
        bench.asked("unsure");
        let reply = bench.answer("stop");
        assert_eq!(reply["result"]["reason"], "stopped");
        assert_eq!(reply["result"]["unsure"], json!([0]));

        // A press left open when the run was stopped under it is told too.
        let mut bench = Bench::new();
        (bench.stage().hang, bench.stage().cut) = (true, Some(Acted::Unsure));
        bench.start(browser(vec![note("확인"), press("button", "출고 처리")]));
        bench.called("step");
        let reply = bench.ok(json!({"kind": "stop"}));
        assert_eq!(reply["result"]["reason"], "stopped");
        assert_eq!(reply["result"]["unsure"], json!([1]));
        assert_eq!(lines(&reply), ["- info opened", "0 note", "1 unsure"]);
    }

    #[test]
    fn the_yes_of_a_dialog_that_asks_a_question_is_left_to_the_user() {
        let mut bench = Bench::new();
        let said = format!("선택한 3건을 삭제할까요? 담당 {ID}");
        bench.stage().step.push_back(Acted::Guarded(said));
        bench.start(browser(vec![
            press("button", "예"),
            press("button", "조회"),
        ]));
        let question = bench.asked("risky");
        assert_eq!(question["text"], "선택한 3건을 삭제할까요? 담당 ■■■■");
        assert_eq!(question["choices"], json!(["go", "stop"]));
        assert_eq!(
            (&question["role"], &question["name"]),
            (&json!("button"), &json!("예"))
        );
        bench.answer("go");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            ["- info opened", "0 asked risky", "0 skipped", "1 done"]
        );
        assert_eq!(bench.calls("step").len(), 2);
    }

    #[test]
    fn a_no_that_holds_a_risky_word_waits_for_the_dialog_it_sits_in() {
        let mut bench = Bench::new();
        // The driver presses the first as the no of a dialog that asks, and
        // holds the second back: it sits in no such dialog.
        bench.stage().step = VecDeque::from([Acted::Done, Acted::Guarded(String::new())]);
        bench.start(browser(vec![
            press("button", "취소"),
            press("button", "Cancel"),
            press("link", "취소"),
        ]));
        let question = bench.asked("risky");
        assert_eq!(
            (&question["step"], &question["role"], &question["name"]),
            (&json!(1), &json!("button"), &json!("Cancel"))
        );
        assert_eq!(question["text"], "");
        assert_eq!(question["choices"], json!(["go", "stop"]));
        bench.answer("go");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 done",
                "1 asked risky",
                "1 skipped",
                "2 done"
            ]
        );
        // A link closes nothing: it is pressed as any link is.
        assert_eq!(
            bench.calls("step"),
            [
                "step button 취소 - - dismiss",
                "step button Cancel - - dismiss",
                "step link 취소 - -"
            ]
        );
    }

    #[test]
    fn a_page_of_another_site_is_left_until_the_user_brings_it_back() {
        let mut bench = Bench::new();
        bench.stage().step = VecDeque::from([Acted::Away, Acted::Away]);
        bench.start(browser(vec![
            press("button", "조회"),
            press("link", "상세"),
        ]));
        let question = bench.asked("away");
        assert_eq!(question["choices"], json!(["retry", "skip", "stop"]));
        assert_eq!(question["step"], 0);
        bench.answer("retry");
        bench.asked("away");
        bench.answer("skip");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 asked away",
                "0 asked away",
                "0 skipped",
                "1 done"
            ]
        );
    }

    #[test]
    fn a_start_address_that_does_not_load_is_opened_again() {
        let mut bench = Bench::new();
        bench.stage().open = VecDeque::from([Acted::Unreached, Acted::Unreached]);
        bench.start(browser(vec![press("button", "조회")]));
        let question = bench.asked("start");
        assert_eq!(question["choices"], json!(["retry", "stop"]));
        assert_eq!(
            (&question["step"], &question["name"]),
            (&Value::Null, &json!(""))
        );
        bench.answer("retry");
        bench.asked("start");
        bench.answer("retry");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            ["- asked start", "- asked start", "- info opened", "0 done"]
        );
        assert_eq!(bench.calls("open").len(), 3);

        bench.stage().open.push_back(Acted::Unreached);
        bench.start(browser(vec![press("button", "조회")]));
        bench.asked("start");
        bench.answer("stop");
        assert_eq!(bench.ended(), stopped("stopped"));
        assert_eq!(bench.calls("step").len(), 1);
    }

    #[test]
    fn the_result_is_read_once_the_page_stands_still() {
        let read = |text: &str, busy: bool| Page {
            title: "현황".into(),
            text: text.into(),
            busy,
            ..Default::default()
        };
        let mut bench = Bench::new();
        bench.stage().steady = true;
        bench.stage().reads = VecDeque::from([
            read("1건", false),
            read("2건", true),
            read("2건", true),
            read("2건", false),
            read("2건", false),
            read("3건", false),
        ]);
        bench.start(browser(vec![note("확인")]));
        let reply = bench.over();
        let page = &reply["result"]["pages"][0];
        assert_eq!(
            (&page["text"], &page["changing"]),
            (&json!("2건"), &json!(false))
        );
        assert!(page.get("busy").is_none());
        assert_eq!(bench.calls("page").len(), 5);

        // A page that never stands still, or stays busy, is kept as last
        // read: two reads half a second apart for five seconds.
        for busy in [false, true] {
            let mut bench = Bench::new();
            bench.stage().steady = true;
            let text = |n: usize| {
                if busy {
                    "같음".into()
                } else {
                    format!("{n}건")
                }
            };
            bench.stage().reads = (0..30).map(|n| read(&text(n), busy)).collect();
            bench.start(browser(vec![note("확인")]));
            let reply = bench.over();
            let page = &reply["result"]["pages"][0];
            assert_eq!(page["text"], text(10));
            assert_eq!(page["changing"], true);
            assert_eq!(bench.calls("page").len(), 11);
        }
    }

    #[test]
    fn a_page_stands_still_when_two_reads_in_a_row_agree_and_none_is_busy() {
        let read = |text: &str, busy: bool| Page {
            text: text.into(),
            busy,
            ..Default::default()
        };
        let mut reads = Steady::default();
        assert!(!reads.take(read("1", false)));
        assert!(!reads.take(read("2", false)));
        assert!(reads.take(read("2", false)));
        let mut reads = Steady::default();
        assert!(!reads.take(read("2", true)));
        assert!(!reads.take(read("2", true)));
        assert!(!reads.take(read("2", false)));
        assert!(reads.take(read("2", false)));
        assert_eq!(reads.0, Some(read("2", false)));
    }

    #[test]
    fn only_a_real_sign_in_form_is_filled() {
        let mut bench = Bench::new();
        (bench.stage().form, bench.stage().odd) = (Some(true), true);
        let mut run = browser(vec![press("button", "조회")]);
        run["signIn"] = json!(true);
        bench.start(run);
        let question = bench.asked("login");
        assert_eq!(question["choices"], json!(["go", "stop"]));
        assert_eq!(question["tried"], false);
        bench.answer("sign");
        assert_eq!(bench.poll()["question"]["id"], bench.last);
        bench.stage().form = None;
        bench.answer("go");
        assert_eq!(bench.over()["state"], "done");
        assert!(bench.calls("sign_in").is_empty());

        let form = || Evidence {
            passwords: 1,
            id: true,
            near: true,
            called: "아이디".into(),
            words: "아이디 비밀번호 로그인".into(),
            ..Default::default()
        };
        assert!(sign_in_form(&form()));
        // A dialog before any press of the run's, or a press with none.
        assert!(sign_in_form(&Evidence {
            boxed: true,
            ..form()
        }));
        assert!(sign_in_form(&Evidence {
            pressed: true,
            ..form()
        }));
        for odd in [
            Evidence {
                passwords: 0,
                ..form()
            },
            // A form that changes a password.
            Evidence {
                passwords: 2,
                ..form()
            },
            // A password alone, as an approval asks for.
            Evidence {
                id: false,
                ..form()
            },
            Evidence {
                search: true,
                ..form()
            },
            Evidence {
                near: false,
                ..form()
            },
            Evidence {
                boxed: true,
                pressed: true,
                ..form()
            },
            // An id field not called as an account, a field of several
            // lines, the words of an approval or a comment around it.
            Evidence {
                called: "검색어".into(),
                ..form()
            },
            Evidence {
                textarea: true,
                ..form()
            },
            Evidence {
                words: "결재 의견 결재 암호 승인".into(),
                ..form()
            },
            Evidence {
                words: "댓글 내용 등록".into(),
                ..form()
            },
        ] {
            assert!(!sign_in_form(&odd));
        }
        // The control that sends it: the one that reads as signing in, or
        // a lone 확인; never a guess among others.
        let sent = |captions: &[&str]| {
            let captions: Vec<String> = captions.iter().map(|c| c.to_string()).collect();
            submit(&captions)
        };
        assert_eq!(sent(&["로그인"]), Some(0));
        assert_eq!(sent(&["회원가입", "Log In"]), Some(1));
        assert_eq!(sent(&["🔒 로그 인", "비밀번호 찾기"]), Some(0));
        assert_eq!(sent(&["SIGN IN"]), Some(0));
        assert_eq!(sent(&["확인"]), Some(0));
        assert_eq!(sent(&["확인(O)"]), Some(0));
        for captions in [
            &["확인", "취소"][..],
            &["로그인", "Login"],
            &["로그인하기"],
            &["OK"],
            &["승인"],
            &[],
        ] {
            assert_eq!(sent(captions), None, "{captions:?}");
        }
    }

    #[test]
    fn a_press_recorded_on_a_page_stays_on_the_site_of_that_page() {
        let recorded = "https://lms.example.com/orders";
        for showing in [
            "https://lms.example.com/orders",
            "https://lms.example.com/orders?page=2#top",
            "https://LMS.example.com:443/orders",
        ] {
            assert_eq!(whereabouts(recorded, showing), Where::Here, "{showing}");
        }
        for showing in [
            "https://lms.example.com/",
            "https://lms.example.com/orders/7",
        ] {
            assert_eq!(whereabouts(recorded, showing), Where::Near, "{showing}");
        }
        for showing in [
            "https://sso.example.net/orders",
            "http://lms.example.com/orders",
            "https://lms.example.com:8443/orders",
            "chrome-error://chromewebdata/",
            "about:blank",
            "",
        ] {
            assert_eq!(whereabouts(recorded, showing), Where::Away, "{showing}");
        }
        assert_eq!(whereabouts("about:blank", "about:blank"), Where::Away);
    }

    #[test]
    fn the_words_of_a_reply_are_pinned_where_the_renderer_reads_them() {
        for list in [&ASKS[..], &STATUSES, &DETAILS, &REASONS, &STATES, &CHOICES] {
            let set: std::collections::HashSet<_> = list.iter().collect();
            assert_eq!(set.len(), list.len(), "{list:?}");
        }
        let reasons = [
            Reason::Finished,
            Reason::Stopped,
            Reason::Closed,
            Reason::Refused,
            Reason::Unanswered,
            Reason::Lost,
            Reason::Account,
            Reason::Failed,
            Reason::Interrupted,
        ];
        assert_eq!(reasons.map(word), REASONS);
        let states = [
            State::Idle,
            State::Approval,
            State::Running,
            State::Asking,
            State::Done,
            State::Stopped,
            State::Failed,
        ];
        assert_eq!(states.map(word), STATES);
        for choice in CHOICES {
            let parsed: Choice = serde_json::from_value(json!(choice)).unwrap();
            assert_eq!(word(parsed), choice);
        }
        // Every word is one the run says: it stands in the code outside the
        // lists and the tests.
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/src/");
        let code: String = ["skill_run.rs", "skill_run/browser.rs", "skill_run/uia.rs"]
            .map(|file| {
                let text = std::fs::read_to_string(format!("{folder}{file}")).unwrap();
                let code = text.split("#[cfg(test)]").next().unwrap().to_string();
                code.split("const CHOICES").last().unwrap().to_string()
            })
            .concat();
        for word in ASKS.iter().chain(&STATUSES).chain(&DETAILS) {
            assert!(code.contains(&format!("\"{word}\"")), "{word}");
        }
    }

    #[test]
    fn a_target_that_goes_away_or_breaks_ends_the_run() {
        for (acted, state, reason, line) in [
            (Acted::Gone, "stopped", "closed", "0 failed gone"),
            (
                Acted::Failed("protocol"),
                "failed",
                "failed",
                "0 failed protocol",
            ),
            (Acted::Unreached, "failed", "failed", "0 failed internal"),
        ] {
            let mut bench = Bench::new();
            bench.stage().step.push_back(acted);
            bench.start(browser(vec![press("button", "조회"), note("확인")]));
            let reply = bench.over();
            assert_eq!(reply["state"], state);
            assert_eq!(reply["result"]["reason"], reason);
            assert_eq!(lines(&reply), ["- info opened", line]);
            assert_eq!(reply["index"], 0);
            assert_eq!(bench.calls("").last().unwrap(), "close");
        }
        // Each way a target cannot be driven has its own detail.
        for (acted, state, reason, line) in [
            (Acted::Gone, "stopped", "closed", "- failed gone"),
            (
                Acted::Failed("window"),
                "failed",
                "failed",
                "- failed window",
            ),
            (
                Acted::Failed("protocol"),
                "failed",
                "failed",
                "- failed protocol",
            ),
            (Acted::Failed("uia"), "failed", "failed", "- failed uia"),
            (
                Acted::Failed("elevated"),
                "failed",
                "failed",
                "- failed elevated",
            ),
            (Acted::Hidden, "failed", "failed", "- failed internal"),
            (Acted::Unsure, "failed", "failed", "- failed internal"),
        ] {
            let mut bench = Bench::new();
            bench.stage().open.push_back(acted);
            bench.start(browser(vec![note("확인")]));
            let reply = bench.over();
            assert_eq!(reply["state"], state);
            assert_eq!(reply["result"]["reason"], reason);
            assert_eq!(lines(&reply), [line]);
            assert_eq!(reply["result"]["pages"], json!([]));
        }
    }

    #[test]
    fn a_driver_that_breaks_down_leaves_a_failed_run_and_room_for_the_next() {
        let mut bench = Bench::new();
        bench.stage().broken = true;
        bench.start(browser(vec![press("button", "조회")]));
        let reply = bench.over();
        assert_eq!(reply["state"], "failed");
        assert_eq!(reply["result"]["reason"], "failed");
        assert_eq!(lines(&reply), ["- info opened", "- failed internal"]);
        assert_eq!(bench.calls("close").len(), 1);
        bench.stage().broken = false;
        bench.start(browser(vec![press("button", "조회")]));
        assert_eq!(bench.over()["state"], "done");
    }

    #[test]
    fn a_program_run_starts_only_when_the_prompt_allows_it() {
        let mut bench = Bench::new();
        let started = bench.start(program(vec![press("menu", "재고"), note("확인")]));
        assert_eq!(started["state"], "approval");
        assert_eq!(started["run"]["kind"], "program");
        assert_eq!(bench.poll()["state"], "approval");
        assert!(bench.calls("").is_empty());
        *bench.fake.allow.lock().unwrap() = Some(mcp::Allow::Yes);
        let reply = bench.over();
        assert_eq!(reply["state"], "done");
        assert_eq!(lines(&reply), ["- info opened", "0 done", "1 note"]);
        let prompts = bench.fake.prompts.lock().unwrap().clone();
        assert_eq!(prompts, ["재고 조회 사내 ERP 2 true"]);

        for (allow, reason) in [
            (mcp::Allow::No, "refused"),
            (mcp::Allow::Unanswered, "unanswered"),
        ] {
            let mut bench = Bench::new();
            *bench.fake.allow.lock().unwrap() = Some(allow);
            bench.start(program(vec![press("menu", "재고")]));
            let reply = bench.over();
            assert_eq!(reply["state"], "stopped");
            assert_eq!(reply["result"]["reason"], reason);
            assert_eq!(reply["log"], json!([]));
            assert!(bench.calls("").is_empty());
        }
    }

    #[test]
    fn a_run_over_the_whole_pc_goes_to_each_program_in_turn() {
        let at = |mut step: Value, file: &str, name: &str| {
            step["event"]["program"] = json!({"file": file, "name": name});
            step
        };
        let steps = vec![
            at(press("menu", "재고"), "erp.exe", "사내 ERP"),
            at(press("button", "조회"), "ERP.EXE", "사내 ERP"),
            at(press("tab", "발주"), "EXCEL.EXE", "Microsoft Excel"),
            press("link", "상세"),
            at(press("menu", "재고"), "erp.exe", "사내 ERP"),
        ];
        let asked: Run = serde_json::from_value(program(steps.clone())).unwrap();
        assert!(asked.valid());
        assert_eq!(programs(&asked), "사내 ERP · Microsoft Excel");
        let mut bench = Bench::new();
        *bench.fake.allow.lock().unwrap() = Some(mcp::Allow::Yes);
        bench.start(program(steps));
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 done",
                "1 done",
                "2 info switched",
                "2 done",
                "3 done",
                "4 info switched",
                "4 done"
            ]
        );
        // The first step brings its window forward too, which is no news. A
        // step without a program stays where the one before it was.
        assert_eq!(
            bench.calls("switch"),
            ["switch erp.exe", "switch EXCEL.EXE", "switch erp.exe"]
        );
        assert_eq!(*bench.fake.called.lock().unwrap(), 0);
        // A recording of one window leaves the window where it is.
        let mut bench = Bench::new();
        *bench.fake.allow.lock().unwrap() = Some(mcp::Allow::Yes);
        bench.start(program(vec![press("menu", "재고")]));
        bench.over();
        assert!(bench.calls("switch").is_empty());
    }

    #[test]
    fn a_program_closed_on_the_way_is_asked_for_or_left_out() {
        let mut step = press("button", "조회");
        step["event"]["program"] = json!({"file": "EXCEL.EXE", "name": "Microsoft Excel"});
        let steps = vec![press("menu", "재고"), step.clone(), step];
        let mut bench = Bench::new();
        *bench.fake.allow.lock().unwrap() = Some(mcp::Allow::Yes);
        bench.stage().switch = VecDeque::from([Acted::Missing, Acted::Missing, Acted::Done]);
        bench.start(program(steps));
        let question = bench.asked("program");
        assert_eq!(question["name"], "Microsoft Excel");
        assert_eq!(question["step"], 1);
        assert_eq!(question["choices"], json!(["retry", "skip", "stop"]));
        bench.answer("retry");
        bench.asked("program");
        bench.answer("skip");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 done",
                "1 asked program",
                "1 asked program",
                "1 skipped",
                "2 info switched",
                "2 done"
            ]
        );
        // Each question calls the user, whose window may be another one.
        assert_eq!(*bench.fake.called.lock().unwrap(), 2);
        // A program that cannot be driven ends the run.
        let mut step = press("button", "조회");
        step["event"]["program"] = json!({"file": "EXCEL.EXE", "name": "Microsoft Excel"});
        let mut bench = Bench::new();
        *bench.fake.allow.lock().unwrap() = Some(mcp::Allow::Yes);
        bench.stage().switch = VecDeque::from([Acted::Failed("elevated")]);
        bench.start(program(vec![step]));
        let reply = bench.over();
        assert_eq!(reply["result"]["reason"], "failed");
        assert_eq!(lines(&reply), ["- info opened", "0 failed elevated"]);
    }

    #[test]
    fn a_program_without_a_window_is_looked_for_again() {
        let mut bench = Bench::new();
        *bench.fake.allow.lock().unwrap() = Some(mcp::Allow::Yes);
        bench.stage().open = VecDeque::from([Acted::Missing, Acted::Missing]);
        bench.start(program(vec![press("menu", "재고")]));
        let question = bench.asked("program");
        assert_eq!(question["choices"], json!(["retry", "stop"]));
        assert_eq!(question["step"], Value::Null);
        assert_eq!(question["name"], "사내 ERP");
        bench.answer("skip");
        assert_eq!(bench.poll()["question"]["id"], bench.last);
        bench.answer("retry");
        bench.asked("program");
        bench.answer("retry");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- asked program",
                "- asked program",
                "- info opened",
                "0 done"
            ]
        );
    }

    #[test]
    fn a_page_dialog_is_answered_by_the_user_and_an_alert_by_itself() {
        let mut bench = Bench::new();
        let dialog = |ask: bool, text: &str| Notice::Dialog {
            ask,
            text: text.into(),
        };
        bench.stage().after = vec![
            (1, dialog(true, "목록을 새로 읽을까요?")),
            (2, dialog(true, "창을 닫을까요?")),
            (3, dialog(false, "조회 완료")),
            (3, Notice::Download),
        ];
        let steps = ["새로 고침", "닫기", "엑셀"].map(|name| press("button", name));
        bench.start(browser(steps.to_vec()));
        let question = bench.asked("dialog");
        assert_eq!(question["text"], "목록을 새로 읽을까요?");
        assert_eq!(question["choices"], json!(["accept", "dismiss", "stop"]));
        assert_eq!(question["step"], 0);
        assert_eq!(question["name"], "");
        bench.answer("accept");
        assert_eq!(bench.asked("dialog")["step"], 1);
        bench.answer("dismiss");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "0 done",
                "0 asked dialog",
                "0 info dialog",
                "1 done",
                "1 asked dialog",
                "1 info dialog",
                "2 done",
                "2 info dialog",
                "2 info download"
            ]
        );
        assert_eq!(
            bench.calls("dialog"),
            ["dialog true", "dialog false", "dialog true"]
        );

        let mut bench = Bench::new();
        bench.stage().nagging = true;
        bench.start(browser(vec![press("button", "조회")]));
        let reply = bench.over();
        assert_eq!(reply["state"], "failed");
        assert_eq!(reply["result"]["reason"], "failed");
        assert_eq!(lines(&reply).last().unwrap(), "- failed alerts");
    }

    #[test]
    fn alerts_count_over_every_try_of_a_step() {
        // A page that raises an alert each time the control is looked for:
        // one at a time, but more than a step lets pass in all.
        let mut bench = Bench::new();
        bench.stage().alerting = true;
        bench.stage().step = VecDeque::from(vec![Acted::Missing; 30]);
        bench.start(browser(vec![press("button", "조회")]));
        let reply = bench.over();
        assert_eq!(reply["result"]["reason"], "failed");
        assert_eq!(lines(&reply).last().unwrap(), "0 failed alerts");
        assert_eq!(bench.calls("step").len(), QUIET + 1);
        // The next step counts afresh.
        let mut bench = Bench::new();
        bench.stage().alerting = true;
        let missing = vec![Acted::Missing; 12];
        let steps = [&missing[..], &[Acted::Done], &missing[..]].concat();
        bench.stage().step = VecDeque::from(steps);
        bench.start(browser(vec![
            press("button", "조회"),
            press("button", "다음"),
        ]));
        assert_eq!(bench.over()["result"]["reason"], "finished");
    }

    #[test]
    fn stamps_never_go_back_with_the_clock() {
        let mut bench = Bench::new();
        bench.start(browser(vec![press("button", "저장")]));
        bench.asked("risky");
        // The clock of the PC went back after the question came up.
        let ahead = stamp() + 3_600_000;
        let shared = bench.shared();
        shared.board().asked.back_mut().unwrap().asked_at = ahead;
        bench.answer("go");
        let question = &bench.kept()["questions"][0];
        assert_eq!(question["askedAt"], ahead);
        assert_eq!(question["answeredAt"], ahead);
    }

    #[test]
    fn the_end_of_a_run_is_written_also_when_the_file_is_busy_at_first() {
        let mut bench = Bench::new();
        *bench.fake.book.1.lock().unwrap() = 2;
        bench.start(browser(vec![press("button", "조회")]));
        assert_eq!(bench.kept()["reason"], "finished");
        assert_eq!(*bench.fake.book.1.lock().unwrap(), 0);
    }

    #[test]
    fn the_browser_closes_with_the_login_it_belongs_to() {
        let source = concat!(env!("CARGO_MANIFEST_DIR"), "/src/factor_auth.rs");
        let source = std::fs::read_to_string(source).unwrap();
        let end = source.split_once("async fn end(").unwrap().1;
        let end = end.split_once("\n}").unwrap().0;
        assert!(end.contains("crate::skill_run::close_browser(window.app_handle());"));
    }

    fn signing(sign_in: bool, entry: bool, welcome: bool) -> Bench {
        let mut bench = Bench::new();
        bench.stage().form = Some(entry);
        bench.stage().welcome = welcome;
        let mut run = browser(vec![press("button", "조회")]);
        run["signIn"] = json!(sign_in);
        bench.start(run);
        bench
    }

    #[test]
    fn a_run_that_signs_in_does_it_once_from_the_entry_of_the_place() {
        let mut bench = signing(true, true, true);
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            ["- info opened", "- info signed-in", "0 done"]
        );
        assert_eq!(
            bench.calls("")[..3],
            ["open", "sign_in", "step button 조회 - -"]
        );
        assert_eq!(bench.calls("sign_in").len(), 1);
    }

    #[test]
    fn a_run_that_does_not_sign_in_asks_and_types_nothing() {
        let mut bench = signing(false, true, true);
        let question = bench.asked("login");
        assert_eq!(question["choices"], json!(["sign", "go", "stop"]));
        assert_eq!(question["step"], Value::Null);
        assert_eq!(question["tried"], false);
        // Going on with the form still there asks again.
        bench.answer("go");
        assert_eq!(bench.asked("login")["tried"], false);
        // The user signs in: the run did not, and says nothing of it.
        bench.stage().form = None;
        bench.answer("go");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            ["- info opened", "- asked login", "- asked login", "0 done"]
        );
        assert!(bench.calls("sign_in").is_empty());
    }

    #[test]
    fn the_user_may_have_a_run_sign_in_where_an_entry_exists() {
        let mut bench = signing(false, true, true);
        bench.asked("login");
        bench.answer("sign");
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            [
                "- info opened",
                "- asked login",
                "- info signed-in",
                "0 done"
            ]
        );
        assert_eq!(bench.calls("sign_in").len(), 1);

        // Without an entry nothing signs in, whatever is said.
        for sign_in in [false, true] {
            let mut bench = signing(sign_in, false, true);
            let question = bench.asked("login");
            assert_eq!(question["choices"], json!(["go", "stop"]));
            assert_eq!(question["tried"], false);
            bench.answer("sign");
            assert_eq!(bench.poll()["question"]["id"], bench.last);
            bench.stage().form = None;
            bench.answer("go");
            assert_eq!(bench.over()["state"], "done");
            assert!(bench.calls("sign_in").is_empty());
        }
    }

    #[test]
    fn a_sign_in_that_did_not_work_is_never_tried_again() {
        for forgetful in [false, true] {
            let mut bench = signing(true, true, false);
            bench.stage().forgetful = forgetful;
            let question = bench.asked("login");
            assert_eq!(question["choices"], json!(["go", "stop"]));
            assert_eq!(question["tried"], true);
            bench.answer("sign");
            assert_eq!(bench.poll()["question"]["id"], bench.last);
            assert_eq!(bench.calls("sign_in").len(), 1);
            if forgetful {
                continue;
            }
            // The form is still there after the user went on, and later too.
            bench.answer("go");
            assert_eq!(bench.asked("login")["tried"], true);
            let again = Notice::SignIn {
                entry: true,
                tried: false,
                real: true,
            };
            bench.stage().after = vec![(1, again)];
            bench.stage().form = None;
            bench.answer("go");
            let question = bench.asked("login");
            assert_eq!(question["step"], 0);
            assert_eq!(question["tried"], true);
            assert_eq!(question["choices"], json!(["go", "stop"]));
            assert_eq!(bench.calls("sign_in").len(), 1);
        }
    }

    #[test]
    fn a_session_that_ended_is_signed_in_again_before_asking_about_the_control() {
        let mut bench = Bench::new();
        bench.stage().step.push_back(Acted::Missing);
        bench.stage().lapse = true;
        bench.stage().welcome = true;
        let mut run = browser(vec![press("button", "조회")]);
        run["signIn"] = json!(true);
        bench.start(run);
        let reply = bench.over();
        assert_eq!(
            lines(&reply),
            ["- info opened", "0 info signed-in", "0 done"]
        );
        let calls = [
            "open",
            "step button 조회 - -",
            "sign_in",
            "step button 조회 - -",
        ];
        assert_eq!(bench.calls("")[..4], calls);
    }

    #[test]
    fn only_an_answer_to_the_open_question_with_one_of_its_choices_counts() {
        let mut bench = Bench::new();
        bench.start(browser(vec![
            press("button", "저장"),
            press("edit", "수량"),
        ]));
        let first = bench.asked("risky")["id"].as_u64().unwrap();
        for (question, choice) in [
            (first + 1000, "go"),
            (0, "go"),
            (first, "retry"),
            (first, "skip"),
            (first, "accept"),
            (first, "sign"),
        ] {
            let answer = json!({"kind": "answer", "question": question, "choice": choice});
            assert_eq!(bench.ok(answer)["question"]["id"], first, "{choice}");
        }
        bench.answer("go");
        bench.asked("manual");
        assert!(bench.last > first);
        // An answer to the question before changes nothing.
        let reply = bench.ok(json!({"kind": "answer", "question": first, "choice": "stop"}));
        assert_eq!(reply["state"], "asking");
        assert_eq!(reply["question"]["id"], bench.last);
        bench.answer("stop");
        assert_eq!(bench.ended(), stopped("stopped"));
        // Nor does one after the run.
        assert_eq!(bench.answer("go")["state"], "stopped");
        bench.ok(json!({"kind": "clear"}));
        assert_eq!(bench.answer("go")["state"], "idle");
    }

    #[test]
    fn stop_ends_a_run_in_every_state() {
        let mut bench = Bench::new();
        let stop = json!({"kind": "stop"});
        assert_eq!(bench.ok(stop.clone())["state"], "idle");

        bench.start(program(vec![press("menu", "재고")]));
        let reply = bench.ok(stop.clone());
        assert_eq!(reply["state"], "stopped");
        assert_eq!(reply["result"]["reason"], "stopped");
        assert!(bench.calls("").is_empty());

        bench.stage().hang = true;
        bench.start(browser(vec![press("button", "조회")]));
        bench.called("step");
        assert_eq!(bench.poll()["state"], "running");
        bench.stage().sent = 2;
        let reply = bench.ok(stop.clone());
        assert_eq!(reply["state"], "stopped");
        assert_eq!(reply["result"]["reason"], "stopped");
        assert_eq!(reply["result"]["sent"], 2);
        assert_eq!(lines(&reply), ["- info opened"]);
        assert_eq!(bench.calls("").last().unwrap(), "close");
        bench.stage().hang = false;

        bench.start(browser(vec![press("edit", "수량")]));
        bench.asked("manual");
        let reply = bench.ok(stop.clone());
        assert_eq!(reply["state"], "stopped");
        assert_eq!(reply["result"]["reason"], "stopped");
        assert!(reply.get("question").is_none());

        bench.start(browser(vec![note("확인")]));
        bench.over();
        let reply = bench.ok(stop);
        assert_eq!(reply["state"], "done");
        assert_eq!(reply["result"]["reason"], "finished");
    }

    #[test]
    fn a_run_nobody_asks_about_is_lost() {
        let mut bench = Bench::new();
        bench.start(browser(vec![press("edit", "수량")]));
        bench.asked("manual");
        for _ in 0..4 {
            bench.pass(Duration::from_secs(15));
            assert_eq!(bench.poll()["state"], "asking");
        }
        bench.pass(Duration::from_secs(20));
        assert_eq!(bench.poll()["state"], "asking");
        bench.pass(Duration::from_secs(21));
        assert_eq!(bench.ended(), stopped("lost"));

        // During the allow prompt, which is taken back.
        bench.start(program(vec![press("menu", "재고")]));
        bench.pass(Duration::from_secs(21));
        assert_eq!(bench.ended(), stopped("lost"));
        assert!(bench.calls("step").is_empty());

        // During a step, which the driver is told to leave.
        bench.stage().hang = true;
        bench.start(browser(vec![press("button", "조회")]));
        bench.called("step");
        bench.pass(Duration::from_secs(21));
        assert_eq!(bench.ended(), stopped("lost"));
    }

    #[test]
    fn a_question_nobody_answers_ends_the_run_after_half_an_hour() {
        let mut bench = Bench::new();
        bench.start(browser(vec![press("button", "저장")]));
        bench.asked("risky");
        for _ in 0..119 {
            bench.pass(Duration::from_secs(15));
            assert_eq!(bench.poll()["state"], "asking");
        }
        bench.pass(Duration::from_secs(15));
        let reply = bench.over();
        assert_eq!(reply["state"], "stopped");
        assert_eq!(reply["result"]["reason"], "unanswered");
        assert_eq!(lines(&reply), ["- info opened", "0 asked risky"]);
    }

    #[test]
    fn a_run_ends_with_its_login_and_the_next_login_sees_nothing_of_it() {
        let mut bench = Bench::new();
        bench.start(browser(vec![press("edit", "수량")]));
        bench.asked("manual");
        bench.fake.live.store(false, Relaxed);
        bench.pass(Duration::ZERO);
        assert_eq!(bench.ended(), stopped("account"));

        let mut bench = Bench::new();
        bench.stage().closing = true;
        bench.start(browser(vec![press("edit", "수량")]));
        bench.asked("manual");
        let old = bench.shared();
        bench.generation += 1;
        assert_eq!(bench.poll(), idle());
        bench.called("close");
        // The old target is still closing: its window is not free yet.
        let run = browser(vec![note("확인")]);
        let start = json!({"kind": "start", "run": run});
        assert_eq!(bench.send(start.clone()), Err(BUSY.into()));
        assert_eq!(bench.send(json!({"kind": "forget"})), Err(BUSY.into()));
        bench.stage().closing = false;
        let closed = old
            .changed
            .wait_timeout_while(old.board(), WAIT, |board| board.result.is_none());
        let reason = closed.unwrap().0.result.as_ref().map(|r| r.reason);
        assert_eq!(reason, Some(Reason::Account));
        bench.ok(start);
        assert_eq!(bench.over()["state"], "done");
    }

    #[test]
    fn one_run_at_a_time_and_the_browser_only_between_runs() {
        let mut bench = Bench::new();
        let start = json!({"kind": "start", "run": browser(vec![press("edit", "수량")])});
        let area = json!({"left": 800, "top": 48, "width": 480, "height": 700});
        let address = "https://lms.example.com/login";
        let open = json!({"kind": "open", "address": address, "area": area});
        let forget = json!({"kind": "forget"});
        bench.ok(start.clone());
        bench.asked("manual");
        for busy in [&start, &open, &forget] {
            assert_eq!(bench.send(busy.clone()), Err(BUSY.into()));
        }
        // A run that is going on is not cleared away, and its page may be
        // docked at any time.
        assert_eq!(bench.ok(json!({"kind": "clear"}))["state"], "asking");
        let docked = bench.ok(json!({"kind": "dock", "area": area}));
        assert_eq!(docked["state"], "asking");
        bench.answer("go");
        bench.over();
        // A run that is over makes room for the next, not for the browser.
        assert_eq!(bench.send(open.clone()), Err(BUSY.into()));
        bench.ok(start);
        bench.asked("manual");
        bench.answer("stop");
        bench.over();
        bench.ok(json!({"kind": "clear"}));
        // The browser opens in the pane.
        let reply = bench.ok(open);
        assert_eq!(reply["state"], "idle");
        assert_eq!(
            (&reply["docked"], &reply["shown"]),
            (&json!(true), &json!(true))
        );
        assert_eq!(reply["page"], json!({"title": "", "address": address}));
        bench.ok(forget);
        let browser = bench.fake.browser.lock().unwrap().clone();
        assert_eq!(browser, [format!("open {address}"), "forget".into()]);
        assert_eq!(bench.poll(), idle());
        let narrow = json!({"left": 800, "top": 48, "width": 79, "height": 700});
        for (bad, area) in [
            ("ftp://lms.example.com", &area),
            ("https://kim:pw@lms.example.com/", &area),
            ("lms.example.com", &area),
            (address, &narrow),
        ] {
            let open = json!({"kind": "open", "address": bad, "area": area});
            assert_eq!(bench.send(open), Err(FORMAT.into()));
        }
        assert_eq!(bench.fake.browser.lock().unwrap().len(), 2);
    }

    #[test]
    fn the_pane_shows_the_browser_where_and_while_the_renderer_says() {
        let mut bench = Bench::new();
        let dock = |area: Value| json!({"kind": "dock", "area": area});
        let area = |left: u32, top: u32, width: u32, height: u32| json!({"left": left, "top": top, "width": width, "height": height});
        // Without a browser there is nothing to dock.
        let reply = bench.ok(dock(area(800, 48, 480, 700)));
        assert_eq!(reply, idle());
        let title = format!("  {ID} 님의\u{200b} 수강\n현황 ");
        let address = "https://lms.example.com/users/KIM.FACTORY/courses?key=Pw%21made-up%237#top";
        *bench.fake.page.lock().unwrap() = Some((title, address.into()));
        let reply = bench.ok(dock(area(800, 48, 480, 700)));
        assert_eq!(
            (&reply["docked"], &reply["shown"]),
            (&json!(true), &json!(true))
        );
        // The header tells the page as page text is told: without what
        // nobody sees, the sign-in values blacked out, the address without
        // its query.
        assert_eq!(
            reply["page"],
            json!({"title": "■■■■ 님의 수강 현황", "address": "https://lms.example.com/users/■■■■/courses"})
        );
        // A changed area moves the page; none takes it out of sight.
        bench.ok(dock(area(700, 48, 580, 700)));
        let reply = bench.ok(json!({"kind": "dock", "area": null}));
        assert_eq!(
            (&reply["docked"], &reply["shown"]),
            (&json!(false), &json!(false))
        );
        assert_eq!(reply["page"]["title"], "■■■■ 님의 수강 현황");
        bench.ok(json!({"kind": "dock"}));
        let told = bench.fake.browser.lock().unwrap().clone();
        assert_eq!(
            told,
            ["dock 800 480", "dock 700 580", "dock none", "dock none"]
        );
        // An area under the trusted header, or too small once it is cut to
        // the workspace, docks nothing; neither does one of another shape.
        for bad in [
            area(800, 23, 480, 700),
            area(800, 48, 79, 700),
            area(800, 48, 480, 59),
            area(1201, 48, 480, 700),
            area(800, 790, 480, 700),
            json!({"left": -1, "top": 48, "width": 480, "height": 700}),
            json!({"left": 8.5, "top": 48, "width": 480, "height": 700}),
            json!({"left": 800, "top": 48, "width": 480}),
            json!({"left": 800, "top": 48, "width": 480, "height": 700, "zoom": 1}),
            json!("right"),
        ] {
            assert_eq!(bench.send(dock(bad.clone())), Err(FORMAT.into()), "{bad}");
        }
        assert_eq!(bench.fake.browser.lock().unwrap().len(), 4);
        // A page that is no web page has no address to tell; a long title
        // is cut at its bound.
        let guard = logins::fixture(&[]);
        for address in [
            "about:blank",
            "data:text/html,kim.factory",
            "chrome-error://chromewebdata/",
            "",
        ] {
            assert_eq!(header(&guard, "제목", address).address, "", "{address}");
        }
        let long = header(&guard, &"가".repeat(130), "http://10.0.0.7:8080/a?b#c");
        assert_eq!(long.title.encode_utf16().count(), 120);
        assert_eq!(long.address, "http://10.0.0.7:8080/a");
    }

    #[test]
    fn a_page_that_cannot_be_read_is_told_in_the_log() {
        for steady in [false, true] {
            let mut bench = Bench::new();
            (bench.stage().unread, bench.stage().steady) = (true, steady);
            bench.start(browser(vec![note("확인"), press("button", "조회")]));
            let reply = bench.over();
            assert_eq!(
                lines(&reply),
                [
                    "- info opened",
                    "0 note",
                    "0 info unread",
                    "1 done",
                    "1 info unread"
                ]
            );
            assert_eq!(reply["result"]["reason"], "finished");
            assert_eq!(reply["result"]["pages"], json!([]));
        }
    }

    #[test]
    fn every_run_is_kept_in_the_journal_from_before_it_opens_anything() {
        let mut bench = Bench::new();
        bench.stage().page = Page {
            title: "재고".into(),
            text: "12건".into(),
            ..Default::default()
        };
        let mut run = program(vec![
            press("menu", "재고"),
            press("edit", "수량"),
            note("확인"),
        ]);
        (run["skillId"], run["name"]) = (json!("s-a"), json!(format!("{ID} 재고 조회")));
        let started = bench.start(run);
        let session = started["session"].as_str().unwrap().to_string();
        assert!(session.len() == 16 && session.bytes().all(|b| b.is_ascii_hexdigit()));
        let first = bench.records()[0].clone();
        assert_eq!(
            first,
            json!({
                "id": session, "automationId": "erp-stock", "skillId": "s-a",
                "name": "■■■■ 재고 조회", "kind": "program", "scheduled": true,
                "started": first["started"], "ended": null, "reason": null,
                "counts": {"done": 0, "skipped": 0, "asked": 0, "failed": 0, "unsure": 0},
                "interrupted": false, "labels": ["재고 누르기", "수량 누르기", "확인"],
                "log": [], "questions": [], "pages": [], "sent": 0, "unsure": [],
            })
        );
        *bench.fake.allow.lock().unwrap() = Some(mcp::Allow::Yes);
        // A question is written at once, whatever the time.
        let question = bench.asked("manual");
        let began = Instant::now();
        let asking = loop {
            let last = bench.records().pop().unwrap();
            if last["questions"] != json!([]) {
                break last;
            }
            assert!(began.elapsed() < WAIT, "the question was not written");
            thread::yield_now();
        };
        let asked = &asking["questions"][0];
        assert_eq!(
            (
                &asked["id"],
                &asked["kind"],
                &asked["step"],
                &asked["answer"]
            ),
            (&question["id"], &json!("manual"), &json!(1), &Value::Null)
        );
        assert_eq!(asked["choices"], json!(["go", "stop"]));
        bench.answer("go");
        let kept = bench.kept();
        // The allow prompt and the program came after the first record.
        assert_eq!(*bench.fake.opened.lock().unwrap(), [1, 1]);
        // Other changes wait for a second to pass: three records in all.
        assert_eq!(bench.records().len(), 3);
        let reply = bench.poll();
        assert_eq!(reply["session"], json!(session));
        assert_eq!(kept["ended"], reply["result"]["ended"]);
        assert_eq!(kept["reason"], "finished");
        assert_eq!(kept["log"], reply["log"]);
        assert_eq!(
            kept["counts"],
            json!({"done": 1, "skipped": 1, "asked": 1, "failed": 0, "unsure": 0})
        );
        let answered = &kept["questions"][0];
        assert_eq!(answered["answer"], "go");
        assert!(answered["answeredAt"].as_u64() >= answered["askedAt"].as_u64());
        assert_eq!(
            kept["pages"],
            json!([{"step": 2, "page": {
                "title": "재고", "address": "", "headings": [], "tables": [], "text": "12건",
                "changing": false,
            }}])
        );
        assert!(!kept.to_string().to_lowercase().contains(ID));

        // A record that changes on, apart from questions, is written once
        // a second has passed.
        let mut bench = Bench::new();
        bench.stage().hang = true;
        bench.start(browser(vec![press("button", "조회")]));
        bench.called("step");
        assert_eq!(bench.records().len(), 1);
        bench.pass(journal::EVERY);
        let began = Instant::now();
        while bench.records().len() < 2 {
            assert!(began.elapsed() < WAIT, "the change was not written");
            thread::yield_now();
        }
        assert_eq!(
            lines(&json!({"log": bench.records()[1]["log"]})),
            ["- info opened"]
        );
        let reply = bench.ok(json!({"kind": "stop"}));
        assert_eq!(bench.kept()["reason"], "stopped");
        assert_eq!(reply["session"], bench.records()[0]["id"]);

        // Without a journal to write to, the run goes on all the same and
        // tells of no record.
        let mut bench = Bench::new();
        bench.fake.unkept.store(true, Relaxed);
        let started = bench.start(browser(vec![note("확인")]));
        assert_eq!(started["session"], Value::Null);
        assert_eq!(bench.over()["result"]["reason"], "finished");
        assert!(bench.records().is_empty());
    }

    #[test]
    fn the_sign_in_file_is_reported_in_any_state() {
        let mut bench = Bench::new();
        let missing = json!({"state": "missing", "line": 0, "entries": []});
        assert_eq!(bench.ok(json!({"kind": "logins"}))["logins"], missing);
        bench.start(browser(vec![press("edit", "수량")]));
        bench.asked("manual");
        let reply = bench.ok(json!({"kind": "logins_open"}));
        assert_eq!(reply["state"], "asking");
        assert_eq!(reply["logins"], missing);
        let asked = bench.fake.browser.lock().unwrap().clone();
        assert_eq!(asked, ["logins false", "logins true"]);
        assert!(bench.poll().get("logins").is_none());
    }

    /// A program run with one value put at, or with a null taken from, a path.
    fn with(path: &[&str], value: Value) -> Value {
        let mut run = program(vec![press("button", "조회")]);
        run["target"]["address"] = json!("https://erp.example.com/stock");
        let (last, front) = path.split_last().unwrap();
        let mut at = &mut run;
        for key in front {
            at = match key.parse::<usize>() {
                Ok(index) => &mut at[index],
                Err(_) => &mut at[*key],
            };
        }
        if value.is_null() {
            at.as_object_mut().unwrap().remove(*last);
        } else {
            at[*last] = value;
        }
        run
    }
    fn event(key: &str, value: Value) -> Value {
        with(&["steps", "0", "event", key], value)
    }
    fn long(length: usize) -> String {
        "가".repeat(length)
    }

    #[test]
    fn a_run_at_its_bounds_is_taken() {
        let page = |length: usize| format!("https://erp.example.com/{}", "a".repeat(length));
        for run in [
            with(&["id"], json!(format!("a{}z", "9-".repeat(23)))),
            with(
                &["skillId"],
                json!("s-1b9d6bcd-bbfd-4b2d-9bdd-2b0d7b3dcb6d"),
            ),
            with(&["name"], json!(long(60))),
            with(&["target", "address"], Value::Null),
            with(&["target", "address"], json!(page(276))),
            with(&["target", "program", "file"], json!(long(64))),
            with(&["target", "program", "name"], json!(long(60))),
            with(&["steps", "0", "label"], json!(long(140))),
            event("name", json!("")),
            event("name", json!(long(40))),
            event("id", json!(format!("B{}", "t_.:-123".repeat(7)))),
            event("address", json!("http://10.0.0.7:8080/stock")),
            browser((0..50).map(|_| note("확인")).collect()),
        ] {
            let taken = parse(json!({"kind": "start", "run": run})).is_ok_and(|r| match r {
                Request::Start { run } => run.valid(),
                _ => false,
            });
            assert!(taken, "{run}");
        }
    }

    #[test]
    fn a_run_outside_its_bounds_is_refused() {
        let mut bench = Bench::new();
        let page = |length: usize| format!("https://erp.example.com/{}", "a".repeat(length));
        let steps = |n: usize| -> Value { (0..n).map(|_| note("확인")).collect() };
        let mut nowhere = browser(vec![note("확인")]);
        nowhere["target"] = json!({"kind": "browser"});
        for run in [
            with(&["id"], json!("")),
            with(&["id"], json!("Erp")),
            with(&["id"], json!("1erp")),
            with(&["id"], json!("erp_stock")),
            with(&["id"], json!("a".repeat(49))),
            with(&["skillId"], Value::Null),
            with(&["skillId"], json!("")),
            with(&["skillId"], json!("S-a")),
            with(&["skillId"], json!("s_a")),
            with(&["skillId"], json!(7)),
            with(&["skillId"], json!("a".repeat(49))),
            with(&["skill_id"], json!("s-a")),
            with(&["name"], json!("")),
            with(&["name"], json!("   ")),
            with(&["name"], json!(long(61))),
            with(&["name"], json!("재고\n조회")),
            with(&["name"], json!("재고\u{200b}조회")),
            with(&["name"], json!(7)),
            with(&["scheduled"], Value::Null),
            with(&["scheduled"], json!("yes")),
            with(&["signIn"], Value::Null),
            with(&["signIn"], json!(1)),
            with(&["sign_in"], json!(true)),
            with(&["password"], json!("made-up")),
            with(&["conditions"], json!({"kind": "days"})),
            with(
                &["conditions"],
                json!([{"kind": "days", "from": "2026-12-18"}]),
            ),
            with(
                &["conditions"],
                json!([{"kind": "days", "from": "2026-12-18", "to": "2026-12-17"}]),
            ),
            with(
                &["conditions"],
                json!([{"kind": "days", "from": "2026-02-30", "to": "2026-03-01"}]),
            ),
            with(
                &["conditions"],
                json!([{"kind": "field", "name": "작업자", "value": "박\n가상"}]),
            ),
            with(
                &["conditions"],
                json!([{"kind": "field", "name": long(41), "value": "박가상"}]),
            ),
            with(
                &["conditions"],
                json!([{"kind": "field", "name": "작업자", "value": "박가상", "sql": "x"}]),
            ),
            with(
                &["conditions"],
                json!([
                    {"kind": "field", "name": "작업자", "value": "박가상"},
                    {"kind": "field", "name": "작업 자", "value": "김가상"},
                ]),
            ),
            with(
                &["conditions"],
                json!([
                    {"kind": "days", "from": "2026-12-18", "to": "2026-12-18"},
                    {"kind": "days", "from": "2026-12-17", "to": "2026-12-17"},
                ]),
            ),
            with(
                &["conditions"],
                json!((0..7)
                    .map(|n| json!({"kind": "field", "name": format!("항목{n}"), "value": "1"}))
                    .collect::<Vec<_>>()),
            ),
            with(&["target", "kind"], json!("desktop")),
            with(&["target", "kind"], Value::Null),
            with(&["target", "program"], Value::Null),
            with(&["target", "window"], json!(1)),
            with(&["target", "program", "path"], json!("C:\\erp")),
            with(&["target", "program", "file"], json!("")),
            with(&["target", "program", "file"], json!("C:\\erp\\erp.exe")),
            with(&["target", "program", "file"], json!("bin/erp.exe")),
            with(&["target", "program", "file"], json!(long(65))),
            with(&["target", "program", "name"], json!(" ")),
            with(&["target", "program", "name"], json!(long(61))),
            with(&["target", "address"], json!("ftp://erp.example.com/")),
            with(&["target", "address"], json!("javascript:alert(1)")),
            with(&["target", "address"], json!("HTTPS://erp.example.com/")),
            with(&["target", "address"], json!("//erp.example.com/")),
            with(&["target", "address"], json!("https:///stock")),
            with(
                &["target", "address"],
                json!("https://kim@erp.example.com/"),
            ),
            with(
                &["target", "address"],
                json!("https://kim:pw@erp.example.com/"),
            ),
            with(&["target", "address"], json!("https://erp.example.com/a b")),
            with(
                &["target", "address"],
                json!("https://erp.example.com\\stock"),
            ),
            with(
                &["target", "address"],
                json!("https://erp.example.com/\u{202e}"),
            ),
            with(&["target", "address"], json!(page(277))),
            with(&["steps"], steps(0)),
            with(&["steps"], steps(51)),
            with(&["steps"], Value::Null),
            with(&["steps", "0", "label"], json!("")),
            with(&["steps", "0", "label"], json!(long(141))),
            with(&["steps", "0", "action"], json!("조회")),
            nowhere,
            event("hint", json!("조회")),
            event("role", json!("slider")),
            event("role", json!("Button")),
            event("role", Value::Null),
            event("name", Value::Null),
            event("name", json!(long(41))),
            event("name", json!("조회\t")),
            // Nothing in a name may be unseen: the press rule reads it.
            event("name", json!("삭\u{ad}제")),
            event("name", json!("승\u{fe0f}인")),
            event("name", json!("결\u{e0041}재")),
            event("name", json!("Sa\u{34f}ve")),
            event("id", json!("1btn")),
            event("id", json!("btn search")),
            event("id", json!("btn1234")),
            event("id", json!("b".repeat(65))),
            event("id", json!("")),
            event("address", json!("erp.example.com/stock")),
        ] {
            let sent = bench.send(json!({"kind": "start", "run": run}));
            assert_eq!(sent, Err(FORMAT.into()), "{run}");
        }
        for request in [
            json!({}),
            json!({"kind": "run"}),
            json!({"kind": "poll", "run": 1}),
            json!({"kind": "start"}),
            json!({"kind": "answer", "question": 1}),
            json!({"kind": "answer", "question": 1, "choice": "yes"}),
            json!({"kind": "answer", "question": "1", "choice": "go"}),
            json!({"kind": "answer", "question": -1, "choice": "go"}),
            json!({"kind": "open"}),
            json!({"kind": "open", "address": "https://lms.example.com/"}),
            json!({"kind": "show"}),
            json!({"kind": "dock", "area": {}}),
            json!({"kind": "loginsOpen"}),
            json!("poll"),
        ] {
            assert_eq!(bench.send(request.clone()), Err(FORMAT.into()), "{request}");
        }
        assert_eq!(bench.poll()["state"], "idle");
        assert!(bench.calls("").is_empty());
    }

    #[test]
    fn the_log_keeps_its_latest_lines() {
        let mut bench = Bench::new();
        let script = |n: usize| {
            if n % 3 == 2 {
                Acted::Done
            } else {
                Acted::Missing
            }
        };
        bench.stage().step = (0..150).map(script).collect();
        let steps = (0..50).map(|_| press("button", "조회")).collect();
        bench.start(browser(steps));
        for _ in 0..100 {
            bench.asked("missing");
            bench.answer("retry");
        }
        let reply = bench.over();
        let lines = lines(&reply);
        assert_eq!(lines.len(), 120);
        assert_eq!(lines[0], "10 asked missing");
        assert_eq!(lines[119], "49 done");
        assert_eq!(reply["total"], 50);
    }

    #[test]
    fn what_a_target_shows_is_cut_to_the_bounds_of_a_result() {
        let mut bench = Bench::new();
        let table = Table {
            caption: long(200),
            head: vec![long(81); COLUMNS + 1],
            rows: vec![vec![long(81); COLUMNS + 1]; ROWS + 1],
            more: 54,
        };
        let field = Field {
            name: long(50),
            kind: "list".into(),
            value: long(100),
            options: vec![long(50); 130],
        };
        let mut fields = vec![field; 14];
        fields[0].kind = "password".into();
        bench.stage().page = Page {
            title: format!("{}😀", long(119)),
            address: format!("https://lms.example.com/{}", "a".repeat(400)),
            headings: vec![long(200); 30],
            fields,
            tables: vec![table; TABLES + 1],
            text: long(5000),
            ..Default::default()
        };
        // Two pages: how many are kept is told by the test of where pages
        // are read.
        bench.start(browser(vec![note("확인"), note("확인")]));
        let reply = bench.over();
        let pages = reply["result"]["pages"].as_array().unwrap();
        assert_eq!(pages.len(), 2);
        let units = |text: &Value| text.as_str().unwrap().encode_utf16().count();
        for page in pages {
            // A pair of units that does not fit whole is left out.
            assert_eq!(page["title"], long(119));
            assert_eq!(units(&page["address"]), 300);
            assert_eq!(units(&page["text"]), 4000);
            let headings = page["headings"].as_array().unwrap();
            assert_eq!(headings.len(), 20);
            assert!(headings.iter().all(|h| units(h) == 120));
            // A field of a kind no bar has is left out.
            let fields = page["fields"].as_array().unwrap();
            assert_eq!(fields.len(), FIELDS);
            for field in fields {
                assert_eq!((units(&field["name"]), units(&field["value"])), (40, 80));
                let options = field["options"].as_array().unwrap();
                assert_eq!(options.len(), OPTIONS);
                assert!(options.iter().all(|o| units(o) == 40));
            }
            let tables = page["tables"].as_array().unwrap();
            assert_eq!(tables.len(), TABLES);
            for table in tables {
                assert_eq!(units(&table["caption"]), 120);
                assert_eq!(table["more"], 55);
                let head = table["head"].as_array().unwrap();
                assert_eq!(head.len(), COLUMNS);
                assert!(head.iter().all(|h| units(h) == 80));
                let rows = table["rows"].as_array().unwrap();
                assert_eq!(rows.len(), ROWS);
                for row in rows {
                    let cells = row.as_array().unwrap();
                    assert_eq!(cells.len(), COLUMNS);
                    assert!(cells.iter().all(|c| units(c) == 80));
                }
            }
        }
    }

    #[test]
    fn sign_in_values_never_reach_a_reply() {
        let mut bench = Bench::new();
        let coded = "Pw%21made-up%237";
        let cut = format!("{}{}", long(72), &PASSWORD[..8]);
        bench.stage().page = Page {
            title: format!("{ID} 님의 수강 현황"),
            address: format!("https://lms.example.com/courses?user=KIM.FACTORY&key={coded}"),
            headings: vec![format!("담당 {ID}"), "3주차".into()],
            tables: vec![Table {
                caption: format!("{PASSWORD} 과목"),
                head: vec!["과목".into(), ID.to_uppercase()],
                rows: vec![
                    vec!["안전 교육".into(), PASSWORD.into()],
                    vec![cut, coded.into()],
                ],
                more: 0,
            }],
            text: format!("아이디 {ID} 비밀번호 {PASSWORD} late.user"),
            ..Default::default()
        };
        let dialog = Notice::Dialog {
            ask: true,
            text: format!("{ID} 계정의 암호 {PASSWORD} 저장?"),
        };
        bench.stage().after = vec![(1, dialog)];
        bench.stage().step = VecDeque::from([Acted::Done, Acted::Missing]);
        bench.start(browser(vec![
            note("확인"),
            press("button", "조회"),
            press("button", "Kim.Factory 님"),
            note("확인"),
        ]));
        let question = bench.asked("dialog");
        assert_eq!(question["text"], "■■■■ 계정의 암호 ■■■■ 저장?");
        // The user fills the file in while the run waits.
        let late = ("late.user".into(), "late-pass".into());
        bench.fake.pairs.lock().unwrap().push(late);
        bench.answer("accept");
        assert_eq!(bench.asked("missing")["name"], "■■■■ 님");
        let asking = bench.poll().to_string();
        bench.answer("skip");
        let reply = bench.over();
        let pages = &reply["result"]["pages"];
        assert_eq!(pages[0]["title"], "■■■■ 님의 수강 현황");
        assert_eq!(pages[0]["address"], "https://lms.example.com/courses");
        assert_eq!(pages[0]["headings"], json!(["담당 ■■■■", "3주차"]));
        let table = &pages[0]["tables"][0];
        assert_eq!(table["caption"], "■■■■ 과목");
        assert_eq!(table["head"], json!(["과목", "■■■■"]));
        assert_eq!(table["rows"][0], json!(["안전 교육", "■■■■"]));
        // A cell cut inside the password keeps none of it.
        assert_eq!(
            table["rows"][1],
            json!([format!("{}■■■■", long(72)), "■■■■"])
        );
        assert_eq!(pages[0]["text"], "아이디 ■■■■ 비밀번호 ■■■■ late.user");
        assert_eq!(pages[1]["text"], "아이디 ■■■■ 비밀번호 ■■■■ ■■■■");
        for text in [asking, reply.to_string()] {
            let lower = text.to_lowercase();
            assert!(text.contains("■■■■"));
            for value in [ID, "pw!made", "pw%21made", "late-pass"] {
                assert!(!lower.contains(value), "{value}");
            }
        }
    }

    #[test]
    fn a_kept_page_tells_origin_and_path_and_the_run_goes_by_the_whole_address() {
        let mut bench = Bench::new();
        bench.stage().page = Page {
            title: "수강 현황".into(),
            address: format!(
                "https://{ID}:pw@lms.example.com/users/KIM.FACTORY/courses?page=1&key=Pw%21made-up%237"
            ),
            text: "3과목".into(),
            ..Default::default()
        };
        // The first press moves the page on by its query alone.
        bench.stage().moves = vec![1];
        bench.start(browser(vec![
            press("button", "조회"),
            press("button", "다음"),
            note("확인"),
        ]));
        let reply = bench.over();
        // The live page is told apart by its whole address: the second
        // press is looked for as on another screen.
        let finds = bench.stage().finds.clone();
        let seconds: Vec<u64> = finds.iter().map(|(find, _)| find.as_secs()).collect();
        assert_eq!(seconds, [10, 10]);
        // What the result and the journal keep has neither the query nor
        // the user info, and the sign-in id of the path is blacked out.
        let kept = "https://lms.example.com/users/■■■■/courses";
        assert_eq!(reply["result"]["pages"][0]["address"], kept);
        assert_eq!(bench.kept()["pages"][0]["page"]["address"], kept);
        for text in [
            reply.to_string(),
            bench.records().last().unwrap().to_string(),
        ] {
            for part in ["page=1", "next", "key=", "%21", ":pw@", "kim.factory"] {
                assert!(!text.to_lowercase().contains(part), "{part} {text}");
            }
        }
        // An address of another kind tells nothing; the bound is the one
        // of a result.
        for (address, told) in [
            (
                "https://lms.example.com/a/b?c=1#d",
                "https://lms.example.com/a/b",
            ),
            ("HTTP://LMS.Example.COM", "http://lms.example.com/"),
            (
                "https://user:pw@10.0.0.7:8443/x;y?z",
                "https://10.0.0.7:8443/x;y",
            ),
            (
                "https://intra.example.com/결재/목록?id=7",
                "https://intra.example.com/%EA%B2%B0%EC%9E%AC/%EB%AA%A9%EB%A1%9D",
            ),
            ("https://한국.example/a#b", "https://xn--3e0b707e.example/a"),
            ("about:blank", ""),
            ("data:text/html,kim.factory", ""),
            ("chrome-error://chromewebdata/", ""),
            ("file:///C:/a.html", ""),
            ("javascript:alert(1)", ""),
            ("", ""),
        ] {
            assert_eq!(place(address), told, "{address}");
        }
        let guard = logins::fixture(&[]);
        let page = Page {
            address: format!("https://lms.example.com/{}?q=1", "a".repeat(400)),
            ..Default::default()
        };
        let address = fit(&guard, page).address;
        assert_eq!(units(&address), 300);
        assert!(!address.contains('?'));
    }

    #[test]
    fn a_control_is_looked_for_longer_on_another_screen() {
        let mut bench = Bench::new();
        bench.stage().moves = vec![2];
        bench.stage().step = VecDeque::from([Acted::Done, Acted::Done, Acted::Missing]);
        let steps = ["조회", "다음", "상세", "닫기"].map(|name| press("button", name));
        bench.start(browser(steps.to_vec()));
        bench.asked("missing");
        bench.answer("retry");
        bench.over();
        let finds = bench.stage().finds.clone();
        let seconds: Vec<u64> = finds.iter().map(|(find, _)| find.as_secs()).collect();
        assert_eq!(seconds, [10, 5, 10, 5, 5]);
        assert!(finds.iter().all(|(_, limit)| limit.as_secs() == 20));
    }

    /// What becomes of a step, in a word: `press`, `dismiss` (pressed only
    /// as the no of a dialog that asks), or the kind of question.
    fn plan(role: &str, name: &str) -> String {
        match classify(role, name) {
            Plan::Press(name) => format!("press {name}"),
            Plan::Dismiss(name) => format!("dismiss {name}"),
            Plan::Ask(kind) => kind.into(),
        }
    }
    /// What a dialog that says so, with buttons so captioned, comes to.
    fn said(words: &str, buttons: &[&str]) -> Said {
        Said {
            words: words.into(),
            buttons: buttons.iter().map(|b| b.to_string()).collect(),
        }
    }

    #[test]
    fn the_word_lists_are_the_renderer_s_in_the_same_order() {
        let rule = "저장, 삭제, 등록, 수정, 승인, 결재, 반려, 전송, 발송, 제출, 상신, 발주, 주문, \
            결제, 확정, 적용, 취소, 마감, 업로드, 초기화, 로그아웃, save, delete, remove, submit, \
            send, approve, reject, pay, order, confirm, apply, update, upload, cancel, reset, \
            signout, logout";
        assert_eq!(rule.split(", ").collect::<Vec<_>>(), RISKY);
        let always =
            "결재, 승인, 반려, 삭제, 결제, 전송, 발송, approv, reject, delet, remov, pay, send";
        assert_eq!(always.split(", ").collect::<Vec<_>>(), ALWAYS);
        assert_eq!(ALWAYS_WORDS, ["paid", "sent"]);
        let asking = "?, 습니까, 합니까, 까요, 겠어요, areyousure, doyouwant";
        assert_eq!(asking.split(", ").collect::<Vec<_>>(), ASKING);
        assert_eq!(
            LOOKUPS,
            ["현황", "조회", "내역", "목록", "이력", "검색", "함"]
        );
        let english = "history, list, status, search, inbox, log, logs, report, reports, view";
        assert_eq!(english.split(", ").collect::<Vec<_>>(), LOOKUP_WORDS);
        assert_eq!(BADGES, ["n", "new"]);
        let source = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/skills/automation.ts");
        let source = std::fs::read_to_string(source).unwrap();
        let listed = |name: &str| -> Vec<String> {
            let head = format!("export const {name} = [");
            let list = source
                .split_once(&head)
                .unwrap_or_else(|| panic!("{head}"))
                .1;
            let list = list.split_once(']').unwrap().0;
            list.split('"')
                .skip(1)
                .step_by(2)
                .map(String::from)
                .collect()
        };
        let lists: [(&str, &[&str]); 10] = [
            ("seekWords", &SEEKS),
            ("riskyWords", &RISKY),
            ("alwaysWords", &ALWAYS),
            ("alwaysWholeWords", &ALWAYS_WORDS),
            ("lookupEnds", &LOOKUPS),
            ("lookupWords", &LOOKUP_WORDS),
            ("badgeWords", &BADGES),
            ("questionWords", &ASKING),
            ("yesCaptions", &AFFIRMATIVE),
            ("noCaptions", &DISMISSING),
        ];
        for (name, words) in lists {
            assert_eq!(listed(name), words, "{name}");
            // A word is kept the way text is compared, or it never matches.
            for word in words {
                assert_eq!(plain(word), *word, "{name}: {word}");
            }
        }
        // An always-ask stem begins a risky word, and a caption says yes or
        // no, never both. No lookup word holds a risky word or is a mark.
        assert!(ALWAYS
            .iter()
            .all(|stem| RISKY.iter().any(|word| word.starts_with(stem))));
        assert!(AFFIRMATIVE.iter().all(|word| !DISMISSING.contains(word)));
        for end in LOOKUPS.iter().chain(&LOOKUP_WORDS) {
            assert!(!risky(end) && !badge(end), "{end}");
        }
    }

    #[test]
    fn risky_words_send_a_button_to_the_user_and_no_other_control() {
        assert_eq!(
            ROLES[..PRESSED],
            ["button", "link", "menu", "tab", "check", "radio"]
        );
        for role in &ROLES[..PRESSED] {
            assert_eq!(plan(role, " 주간  현황 "), "press 주간 현황");
            assert_eq!(plan(role, ""), "manual");
            assert_eq!(plan(role, "\u{25b6}"), "manual");
        }
        for role in &ROLES[PRESSED..] {
            assert_eq!(plan(role, "조회"), "manual");
            assert_eq!(plan(role, "저장"), "manual");
        }
        for name in [
            "발주 등록",
            "임시 저 장",
            "SAVE",
            "Log Out",
            "\u{25b6} 수정",
            "Sign  out",
            "초 기 화",
            "Submit",
            "Re-Order",
        ] {
            assert_eq!(plan("button", name), "risky", "{name}");
            // On a menu, a tab, a link, a check or a radio they are pressed.
            for role in ["link", "menu", "tab", "check", "radio"] {
                let shown = click_watch::shown(name);
                assert_eq!(plan(role, name), format!("press {shown}"), "{role} {name}");
            }
        }
        for name in [
            "조회",
            "검색",
            "다음",
            "Search",
            "닫기",
            "엑셀",
            "출고 처리",
        ] {
            assert_eq!(plan("button", name), format!("press {name}"));
        }
    }

    #[test]
    fn a_name_that_reads_as_a_lookup_is_pressed_whatever_its_words() {
        for (role, name) in [
            ("menu", "발주 현황"),
            ("button", "발주 현황"),
            ("button", "발주 조회"),
            ("button", "주문내역조회"),
            ("menu", "결재함"),
            ("menu", "반려함"),
            ("tab", "결재 현황"),
            ("link", "삭제 이력"),
            ("button", "전송 목록"),
            ("button", "결제 내역"),
            ("button", "발주 등록 현황"),
            ("menu", "Send 이력"),
            ("button", "Order 조회"),
        ] {
            assert_eq!(plan(role, name), format!("press {name}"), "{role} {name}");
        }
        // The last word as the name is split on white space, the whole name
        // when it has none.
        for name in [
            "발주 현황",
            "결재함",
            "보관함",
            "결재\u{3000}현황",
            "결재\u{200b}현황",
            "Payment history",
        ] {
            assert!(lookup(name), "{name:?}");
        }
        for name in [
            "결재 현황표",
            "현황 결재",
            "현황 삭제",
            "",
            " ",
            "history 결재",
        ] {
            assert!(!lookup(name), "{name:?}");
        }
    }

    #[test]
    fn an_always_ask_word_is_looked_up_only_right_before_the_lookup_word() {
        // The word is what is looked up: right before the ending, white
        // space aside.
        for name in [
            "결재 현황",
            "삭제 내역",
            "승인 목록",
            "결재함",
            "반려함",
            "일괄 결재 현황",
            "결 재 현황",
            "결재현황",
            "전송\u{3000}이력",
            "Send 이력",
            "발주 결재 현황",
        ] {
            assert!(lookup(name), "{name:?}");
        }
        // Anything between makes it no lookup, and so does another
        // always-ask word further ahead.
        for name in [
            "삭제 후 조회",
            "승인 처리 결과 조회",
            "결재 진행 현황",
            "결재진행현황",
            "결재 진행현황",
            "승인 문서 검색",
            "결재 내역 조회",
            "결재삭제 현황",
            "삭제 결재 현황",
            "Send 후 이력",
        ] {
            assert!(!lookup(name), "{name:?}");
            for role in &ROLES[..PRESSED] {
                assert_eq!(plan(role, name), "risky", "{role} {name}");
            }
        }
        // A name without an always-ask word keeps to the ending alone.
        for name in ["발주 등록 후 조회", "저장 처리 결과 조회", "수정 진행 현황"]
        {
            assert!(lookup(name), "{name:?}");
            assert_eq!(plan("button", name), format!("press {name}"));
        }
    }

    #[test]
    fn a_count_or_a_mark_after_the_last_word_is_left_out() {
        for name in [
            "결재함 (3)",
            "결재함 [12]",
            "결재함 3",
            "결재함 N",
            "결재함 n",
            "결재함 new",
            "결재함 NEW",
            "결재함 （３）",
            "결재함 ［１２］",
            "결재 현황 99",
            "Approval inbox (3)",
            "발주 현황 \u{200b}N",
            "결재함 99+",
            // Glued to the last word as well.
            "결재함(3)",
            "결재함[12]",
            "결재함99+",
            "결재함N",
            "결재함new",
            "반려함NEW",
            "결재함（３）",
            "결재 현황(3)",
        ] {
            assert!(lookup(name), "{name:?}");
            assert_eq!(plan("menu", name), format!("press {name}"), "{name}");
        }
        // One mark only, a whole word only, and never the name itself.
        for name in [
            "결재함 3 N",
            "결재함 (3",
            "결재함 3)",
            "결재함 (x)",
            "결재함 ()",
            "결재함 3건",
            "결재함 news",
            "(3)",
            "N",
            "결재 진행 현황 (3)",
            "결재함(3) N",
            "결재함3",
            "결재함(3건)",
        ] {
            assert!(!lookup(name), "{name:?}");
        }
        // A letter of the word itself is never taken for N, nor is the
        // whole word a mark.
        for (word, left) in [
            ("결재함(3)", "결재함"),
            ("결재함[12]", "결재함"),
            ("결재함99+", "결재함"),
            ("결재함n", "결재함"),
            ("결재함new", "결재함"),
            ("login", "login"),
            ("renew", "renew"),
            ("결재함3", "결재함3"),
            ("결재함(3", "결재함(3"),
            ("c++", "c++"),
            ("(3)", "(3)"),
            ("99+", "99+"),
            ("n", "n"),
        ] {
            assert_eq!(unglued(word), left, "{word}");
        }
        for (word, mark) in [
            ("3", true),
            ("(12)", true),
            ("[0]", true),
            ("Ｎ", true),
            ("New", true),
            ("3.5", false),
            ("-3", false),
            ("(3]", false),
            ("no", false),
            ("", false),
            ("99+", true),
            ("+", false),
            ("3+3", false),
        ] {
            assert_eq!(badge(word), mark, "{word:?}");
        }
    }

    #[test]
    fn english_lookup_words_are_the_whole_last_word() {
        for name in [
            "Payment history",
            "Approval inbox",
            "Sales report",
            "Monthly reports",
            "Stock list",
            "Shipping status",
            "Audit log",
            "Error logs",
            "Detail view",
            "Search",
            "INBOX",
            "Saved view",
            "Submitted reports",
            "Deleted log",
            "Approver list",
            "Payment status",
            "Pending approvals list",
            "Sent log",
        ] {
            assert!(lookup(name), "{name:?}");
            for role in &ROLES[..PRESSED] {
                assert_eq!(plan(role, name), format!("press {name}"), "{role} {name}");
            }
        }
        // Matched whole and on the last word only.
        for name in [
            "Histories",
            "Overview",
            "Dialog",
            "Payment history page",
            "Blacklist",
        ] {
            assert!(!lookup(name), "{name:?}");
        }
        // A risky word of its own before an English lookup word gives an
        // order: it is asked about as any name holding it.
        for name in [
            "Approve all",
            "Send report",
            "Delete log",
            "Remove view",
            "Pay status",
            "Resend report",
            "Delete payment history",
            "Deleted payment history",
            "결제 내역 history",
            "Approval request list",
            "Sent items log",
        ] {
            assert!(!lookup(name), "{name:?}");
            for role in &ROLES[..PRESSED] {
                assert_eq!(plan(role, name), "risky", "{role} {name}");
            }
        }
        // Without an always-ask word such a name is asked about on a button
        // only, as before.
        for name in [
            "Order history",
            "Submit report",
            "Update status",
            "Update order status",
            "Save view",
            "Upload log",
            "Log out history",
            "Sub mit report",
            "저장 report",
        ] {
            assert!(!lookup(name), "{name:?}");
            assert_eq!(plan("button", name), "risky", "{name}");
            assert_eq!(plan("link", name), format!("press {name}"), "{name}");
        }
    }

    #[test]
    fn the_always_ask_words_send_any_control_to_the_user() {
        for role in &ROLES[..PRESSED] {
            for name in [
                "결재 상신",
                "일괄 승인",
                "삭제",
                "반려",
                "결제하기",
                "전송",
                "메일 발송",
                "Approve all",
                "Reject",
                "Delete",
                "Remove",
                "Pay",
                "Send",
                // English stems inside a word, and two words whole.
                "Approval",
                "Approving",
                "Deleting",
                "Removal",
                "Mark as paid",
                "Sent",
                "Re-sent",
                "ＰＡＩＤ",
            ] {
                assert_eq!(plan(role, name), "risky", "{role} {name}");
            }
            for name in ["Present", "Prepaid card", "Consent", "Sentence", "Unpaid"] {
                assert_eq!(plan(role, name), format!("press {name}"), "{role} {name}");
            }
        }
        assert_eq!(plan("menu", "일괄 승인"), "risky");
        assert_eq!(plan("link", "삭제"), "risky");
        assert_eq!(plan("menu", "결재함"), "press 결재함");
        assert_eq!(plan("tab", "결재 현황"), "press 결재 현황");
    }

    #[test]
    fn a_button_that_closes_a_dialog_with_a_risky_word_waits_for_the_dialog() {
        for name in ["취소", "Cancel", "취소(C)", "CANCEL", "취 소"] {
            assert_eq!(plan("button", name), format!("dismiss {name}"), "{name}");
        }
        // A whole caption only, and on a button only.
        assert_eq!(plan("button", "주문 취소"), "risky");
        assert_eq!(plan("button", "결재 취소"), "risky");
        assert_eq!(plan("link", "취소"), "press 취소");
        // A no without a risky word is pressed as any button is.
        for name in ["닫기", "아니오", "아니요(N)", "No", "Close"] {
            assert_eq!(plan("button", name), format!("press {name}"), "{name}");
        }
        // The key letter Windows gives a caption is no part of it.
        for (name, plain) in [
            ("예(Y)", "예"),
            ("아니요(&N)", "아니요"),
            ("확인 (O)", "확인"),
            ("OK", "ok"),
            ("Ｙｅｓ", "yes"),
            ("(Y)", "(y)"),
            ("예(가)", "예(가)"),
            ("계속(CC)", "계속"),
            ("확인(Enter)", "확인"),
            ("확인 (A)", "확인"),
            ("Cancel (Esc)", "cancel"),
            ("확인(10)", "확인"),
            ("계속(C+C)", "계속(c+c)"),
        ] {
            assert_eq!(caption(name), plain, "{name}");
        }
    }

    #[test]
    fn every_press_but_the_no_of_a_dialog_that_asks_is_held() {
        let asked = said("출고 확정 출고 처리하시겠습니까?", &[]);
        let quoted = Some(asked.words.clone());
        // Its yes and any other caption, whatever the dialog speaks of:
        // Korean and English, the key letter or hint of a message box.
        for name in [
            "확인",
            "예",
            "네",
            "계속",
            "진행",
            "예(Y)",
            "계속하기",
            "진행 하기",
            "OK",
            "Okay",
            "Yes",
            "Continue",
            "Proceed",
            "확인(Enter)",
            "확인 요청",
            "보관",
            "Print",
            "출고",
        ] {
            assert_eq!(held(&asked, name, false), quoted, "{name}");
        }
        // Its no is pressed, also one held back as a risky word elsewhere.
        for name in [
            "취소",
            "닫기",
            "아니오",
            "아니요(N)",
            "No",
            "Close",
            "Cancel (Esc)",
        ] {
            assert_eq!(held(&asked, name, false), None, "{name}");
            assert_eq!(held(&asked, name, true), None, "{name}");
        }
        // What makes the words a question: a question mark anywhere, a
        // Korean ending, an English phrase.
        for words in [
            "출고 처리하시겠습니까",
            "조회를 계속할까요",
            "삭제합니까",
            "다음 단계를 진행할까요",
            "변경 사항이 있습니다. 계속하시겠습니까",
            "메일을 보내시겠습니까",
            "선택한 항목을 지우시겠습니까",
            "화면을 나가시겠습니까",
            "그대로 진행하겠습니까",
            "지울까요",
            "삭제하시겠어요",
            "Delete 3 rows? This cannot be undone.",
            "선택한 3건을 지울까요？",
            "Are you sure you want to leave this page",
            "ARE  YOU SURE",
            "Do you want to save the changes",
            "출고 처리\u{200b}하시겠습니까",
            "출고 처리하시겠습\u{ad}니까",
        ] {
            let quoted = Some(words.to_string());
            assert_eq!(held(&said(words, &[]), "OK", false), quoted, "{words}");
            assert_eq!(held(&said(words, &[]), "Cancel", true), None, "{words}");
        }
        // Words that ask nothing hold no press back.
        for words in [
            "저장되었습니다",
            "출고 처리합니다",
            "Saved",
            "3 rows deleted.",
            "",
        ] {
            assert_eq!(held(&said(words, &[]), "확인", false), None, "{words}");
            assert_eq!(held(&said(words, &[]), "OK", false), None, "{words}");
        }
        // A dialog with a yes beside a no asks, also when its words cannot
        // be read; one with a yes or a no alone does not.
        for buttons in [
            &["예", "아니요"][..],
            &["확인(O)", "취소"],
            &["OK", "Cancel", "도움말"],
        ] {
            assert_eq!(held(&said("", buttons), "확인", false), Some(String::new()));
            assert_eq!(held(&said("", buttons), "취소", true), None);
        }
        for buttons in [&["확인"][..], &["닫기"], &["저장", "취소"], &[]] {
            assert_eq!(held(&said("저장되었습니다", buttons), "확인", false), None);
        }
        // The whole of what was read decides; the question quotes its
        // first 200 units.
        let long = format!("{}할까요?", "가".repeat(1000));
        let quoted = held(&said(&long, &[]), "확인", false).unwrap();
        assert_eq!(quoted, "가".repeat(200));
        // A no held back as a risky word goes to the user outside such a
        // dialog, with nothing to quote.
        for words in ["", "저장되었습니다", "Saved"] {
            let outside = said(words, &["확인"]);
            assert_eq!(held(&outside, "취소", true), Some(String::new()), "{words}");
        }
    }

    #[test]
    fn nothing_a_person_cannot_see_hides_a_word() {
        // Full-width letters, decomposed Hangul, zero-width and direction
        // characters.
        for text in [
            "ＳＡＶＥ",
            "Ｄｅｌｅｔｅ",
            "\u{110c}\u{1165}\u{110c}\u{1161}\u{11bc}",
            "임시 저\u{200b}장",
            "삭\u{202e}제",
            "결\u{2066}재\u{2069}",
            "확\u{3000}정",
            "\u{feff}log\u{00a0}out",
            // Format characters, the grapheme joiner, tag characters and
            // variation selectors; Hangul they split composes again.
            "삭\u{ad}제",
            "Sa\u{34f}ve",
            "결\u{e0041}\u{e007f}재",
            "승\u{fe0f}인",
            "삭\u{e0100}제",
            "결\u{180e}재",
            "\u{1109}\u{ad}\u{1161}\u{11a8}\u{110c}\u{1166}",
        ] {
            assert!(risky(text), "{text:?}");
        }
        for text in [
            "조회",
            "ｓｅａｒｃｈ",
            "\u{110c}\u{1169}\u{1112}\u{116c}",
            "닫기",
        ] {
            assert!(!risky(text), "{text:?}");
        }
        assert_eq!(plan("menu", "일괄 승\u{200d}인"), "risky");
        assert_eq!(plan("link", "Ｄｅｌｅｔｅ"), "risky");
        assert_eq!(plan("link", "결재\u{ad}함"), "press 결재\u{ad}함");
        assert_eq!(plan("link", "Pa\u{ad}id"), "risky");
        for c in [
            "\u{ad}", "\u{34f}", "\u{600}", "\u{2064}", "\u{206f}", "\u{fe00}", "\u{fff9}",
        ] {
            assert!(c.chars().all(unseen), "{c:?}");
        }
        for c in [
            "\u{110bd}",
            "\u{13430}",
            "\u{1bca3}",
            "\u{1d173}",
            "\u{e0001}",
            "\u{e01ef}",
        ] {
            assert!(c.chars().all(unseen), "{c:?}");
        }
        for c in ['a', '가', ' ', '\u{1100}', '\u{e0002}', '\u{2010}'] {
            assert!(!unseen(c), "{c:?}");
        }
        assert_eq!(
            plan("button", "\u{1107}\u{1161}\u{11af}\u{110c}\u{116e} 현황"),
            "press \u{1107}\u{1161}\u{11af}\u{110c}\u{116e} 현황"
        );
    }

    #[test]
    fn no_capability_reaches_the_browser_window() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities");
        let mut files = 0;
        for entry in std::fs::read_dir(folder).unwrap() {
            let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
            let capability: Value = serde_json::from_str(&text).unwrap();
            let labels = |key: &str| -> Vec<String> {
                let list = capability[key].as_array().cloned().unwrap_or_default();
                let label = |l: &Value| l.as_str().unwrap().to_string();
                list.iter().map(label).collect()
            };
            // A capability reaches a webview by its label or by its window.
            assert!(labels("windows").is_empty(), "{text}");
            let webviews = labels("webviews");
            assert!(!webviews.is_empty(), "{text}");
            for label in &webviews {
                assert!(
                    label != "browser" && !label.contains(['*', '?', '[']),
                    "{label}"
                );
            }
            // A page docked in the workspace window is still no workspace
            // page: what runs and journals reaches that page alone.
            for command in ["allow-skill-run", "allow-run-sessions"] {
                let granted = text.contains(command);
                assert_eq!(granted, webviews == ["workspace"], "{command} {text}");
            }
            files += 1;
        }
        assert!(files >= 2);
    }
}

//! The journal of runs: each run of a login is a session of 업무 대화, kept
//! sealed on this PC, the latest twenty of a login in one file. The engine
//! writes a run's record from its start, before anything is opened, until
//! its end. A record holds what the run's board held: text read from a page
//! or a program has the sign-in values blacked out by then, and the names
//! the run document brought are blacked out here. Each run holds a lock of
//! its own while its record is written, which goes with its process: a
//! record without an end whose lock is free, and that no run of this
//! process writes, is one whose process went away. It is told as
//! interrupted.
use super::{
    conditions_ok, label, run_id, stamp, Asked, Board, Condition, Counts, Field, Kind, Line, Page,
    Reason, Run, Shared, Shot, State, Table, ASKS, COLUMNS, DETAILS, FIELDS, KINDS, LOG, OPTIONS,
    PAGES, ROWS, STATUSES, STEPS, TABLES, TICK,
};
use crate::{logins, today};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

pub(super) const STORAGE: &str = "RUNS_STORAGE";
const FORMAT: &str = "RUNS_FORMAT";
const MISSING: &str = "RUNS_MISSING";
const BUSY: &str = "RUNS_BUSY";
const RUNS: usize = 60;
/// Questions and answers kept under one run, and the bounds of one.
const TALK: usize = 40;
const QUESTION: usize = 4000;
const ANSWER: usize = 16_000;
/// The sealed file, and the records as written with room for the seal.
const LIMIT: usize = 4 * 1024 * 1024;
const ROOM: usize = LIMIT - 64 * 1024;
/// One record's share: four always fit.
const SHARE: usize = ROOM / 4;
/// How often a run's record is written at most while nothing asks for it
/// at once.
pub(super) const EVERY: Duration = Duration::from_secs(1);
/// How long a change waits for the file while another FACTOR process has
/// it, and how often it looks again.
const BUSY_FOR: Duration = Duration::from_secs(1);
const AGAIN: Duration = Duration::from_millis(50);
/// Tries after the first at writing the end of a run.
const TRIES: usize = 3;
/// ERROR_SHARING_VIOLATION: another handle holds the file.
const SHARED: i32 = 32;
/// The access a run's lock is opened with, and the flag that removes it
/// when its handle closes.
const DELETE: u32 = 0x0001_0000;
const WRITE: u32 = 0x4000_0000;
const DELETE_ON_CLOSE: u32 = 0x0400_0000;

/// A log line as the journal keeps it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct Note {
    step: Option<usize>,
    status: String,
    detail: String,
}
impl From<&Line> for Note {
    fn from(line: &Line) -> Self {
        Self {
            step: line.step,
            status: line.status.into(),
            detail: line.detail.into(),
        }
    }
}
/// A page read for the result, with the step it was read at.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct Kept {
    step: usize,
    page: Page,
}
/// A question the user sent in the conversation of an automation after
/// this run, with the answer it got there and who gave it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Said {
    id: String,
    at: u64,
    question: String,
    answer: String,
    by: String,
}
/// One run as the journal keeps it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Record {
    id: String,
    automation_id: String,
    skill_id: String,
    name: String,
    kind: Kind,
    scheduled: bool,
    started: u64,
    ended: Option<u64>,
    reason: Option<Reason>,
    counts: Counts,
    interrupted: bool,
    labels: Vec<String>,
    log: Vec<Note>,
    questions: Vec<Asked>,
    pages: Vec<Kept>,
    /// Known once the run is over.
    sent: u32,
    unsure: Vec<usize>,
    /// What the run looked for, and for each whether a search bar took it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    conditions: Vec<Condition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    met: Vec<bool>,
    /// The conversation that followed it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    talk: Vec<Said>,
}
/// The file as written.
#[derive(Serialize)]
struct Stored<'a> {
    v: u8,
    runs: &'a [Record],
}
/// The file as read: each record is taken on its own.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Loaded {
    v: u8,
    runs: Vec<Value>,
}

/// What a record holds beside the board: the run as it started, its names
/// blacked out.
pub(super) struct Head {
    pub(super) id: String,
    automation: String,
    skill: String,
    name: String,
    kind: Kind,
    scheduled: bool,
    labels: Vec<String>,
    conditions: Vec<Condition>,
}
impl Head {
    pub(super) fn new(run: &Run, guard: &logins::Guard) -> Self {
        let random = getrandom::u64().unwrap_or_else(|_| stamp().rotate_left(17));
        Self {
            id: format!("{random:016x}"),
            automation: run.id.clone(),
            skill: run.skill_id.clone(),
            name: guard.fit(&run.name, 60),
            kind: run.target.kind,
            scheduled: run.scheduled,
            labels: run.steps.iter().map(|s| guard.fit(&s.label, 140)).collect(),
            conditions: run.conditions.iter().map(|c| c.kept(guard)).collect(),
        }
    }
}
/// The record of a run as its board stands.
fn record(head: &Head, board: &Board) -> Record {
    let result = board.result.as_ref();
    let pages = result.map_or(&board.pages, |result| &result.pages);
    let kept = |shot: &Shot| Kept {
        step: shot.step,
        page: shot.page.clone(),
    };
    Record {
        id: head.id.clone(),
        automation_id: head.automation.clone(),
        skill_id: head.skill.clone(),
        name: head.name.clone(),
        kind: head.kind,
        scheduled: head.scheduled,
        started: board.started,
        ended: result.map(|result| result.ended),
        reason: result.map(|result| result.reason),
        counts: board.counts,
        interrupted: false,
        labels: head.labels.clone(),
        log: board.log.iter().map(Note::from).collect(),
        questions: board.asked.iter().cloned().collect(),
        pages: pages.iter().map(kept).collect(),
        sent: result.map_or(0, |result| result.sent),
        unsure: result
            .map_or(&board.unsure, |result| &result.unsure)
            .clone(),
        conditions: head.conditions.clone(),
        met: board.met.clone(),
        talk: vec![],
    }
}
/// What the record of a run is made of changes with any of these.
#[derive(Clone, Copy, PartialEq)]
struct Mark {
    question: Option<u64>,
    state: State,
    index: usize,
    lines: u64,
    shots: u64,
    answered: usize,
    over: bool,
}
fn mark(board: &Board) -> Mark {
    Mark {
        question: board.question.as_ref().map(|q| q.id),
        state: board.state,
        index: board.index,
        lines: board.lines,
        shots: board.shots,
        answered: board.asked.iter().filter(|q| q.answer.is_some()).count(),
        over: board.result.is_some(),
    }
}

/// Where the records of a login go. Tests keep them in memory.
pub(super) trait Ledger: Send + Sync {
    /// The lock that tells other FACTOR processes a run's record is still
    /// being written, held for as long as the value lives. None when it
    /// cannot be had: the run then counts as going on in this process
    /// alone.
    fn own(&self, id: &str) -> Option<Box<dyn Send>>;
    /// Writes the record in place of the one with its id. False when the
    /// write failed, which is the journal's to tell, never the run's.
    fn put(&self, record: Record) -> bool;
}
/// Runs of this process whose record is still being written.
static LIVE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);
fn live() -> MutexGuard<'static, HashSet<String>> {
    LIVE.lock().unwrap_or_else(PoisonError::into_inner)
}
/// Takes a run's record over from its start: the first one now, before the
/// run opens anything, then every change on a thread of its own.
pub(super) fn begin(shared: &Arc<Shared>, head: Head, ledger: Arc<dyn Ledger>) {
    live().insert(head.id.clone());
    // Taken before the first record is there, so that no other process
    // sees it without its owner.
    let owner = ledger.own(&head.id);
    let (first, kept) = {
        let board = shared.board();
        (record(&head, &board), mark(&board))
    };
    ledger.put(first);
    let shared = shared.clone();
    let id = head.id.clone();
    let kept = thread::Builder::new()
        .name("skill-journal".into())
        .spawn(move || {
            keep(&shared, &head, &*ledger, kept);
            drop(owner);
            live().remove(&head.id);
        });
    if kept.is_err() {
        live().remove(&id);
    }
}
/// Writes the record whenever the board changes: at once when a question
/// comes up or the run is over, otherwise at most once in `EVERY`. Ends
/// with the final record, tried again while the file is busy: a record
/// left without its end reads as interrupted once its owner lets go.
fn keep(shared: &Shared, head: &Head, ledger: &dyn Ledger, mut kept: Mark) {
    let host = &shared.host;
    let mut at = host.now();
    let mut board = shared.board();
    loop {
        let now = mark(&board);
        if now != kept {
            let asked = now.question.is_some() && now.question != kept.question;
            if asked || now.over || host.now() >= at + EVERY {
                let record = record(head, &board);
                drop(board);
                if now.over {
                    let mut tries = 0;
                    while !ledger.put(record.clone()) && tries < TRIES {
                        tries += 1;
                        thread::sleep(AGAIN);
                    }
                    return;
                }
                ledger.put(record);
                (kept, at) = (now, host.now());
                board = shared.board();
                continue;
            }
        }
        let waited = shared.changed.wait_timeout(board, TICK);
        board = waited.unwrap_or_else(PoisonError::into_inner).0;
    }
}

/// The text cut and blacked out by the run: within these bounds.
fn bounded(page: &Page) -> bool {
    let fits = |text: &str, most: usize| text.encode_utf16().count() <= most;
    let all = |texts: &[String], count: usize, most: usize| {
        texts.len() <= count && texts.iter().all(|t| fits(t, most))
    };
    let table = |t: &Table| {
        fits(&t.caption, 120)
            && all(&t.head, COLUMNS, 80)
            && t.rows.len() <= ROWS
            && t.rows.iter().all(|row| all(row, COLUMNS, 80))
    };
    let field = |f: &Field| {
        label(&f.name, 40)
            && KINDS.contains(&f.kind.as_str())
            && fits(&f.value, 80)
            && all(&f.options, OPTIONS, 40)
    };
    fits(&page.title, 120)
        && fits(&page.address, 300)
        && all(&page.headings, 20, 120)
        && page.fields.len() <= FIELDS
        && page.fields.iter().all(field)
        && page.tables.len() <= TABLES
        && page.tables.iter().all(table)
        && fits(&page.text, 4000)
}
/// Every bound again on a record read back: the file is not trusted.
fn sound(run: &Record) -> bool {
    let fresh =
        |id: &str| id.len() == 16 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let steps = run.labels.len();
    let step = |at: Option<usize>| at.is_none_or(|at| at < steps);
    let note = |note: &Note| {
        let words = if note.status == "asked" {
            &ASKS[..]
        } else {
            &DETAILS[..]
        };
        step(note.step)
            && STATUSES.contains(&note.status.as_str())
            && (note.detail.is_empty() || words.contains(&note.detail.as_str()))
    };
    let asked = |q: &Asked| {
        ASKS.contains(&q.kind.as_str())
            && step(q.step)
            && q.text.encode_utf16().count() <= 200
            && q.answer.is_none_or(|answer| q.choices.contains(&answer))
            && q.answer.is_some() == q.answered_at.is_some()
            && q.answered_at.is_none_or(|at| at >= q.asked_at)
    };
    let ended = match (run.ended, run.reason, run.interrupted) {
        (None, None, false) | (None, Some(Reason::Interrupted), true) => true,
        (Some(at), Some(reason), false) => at >= run.started && reason != Reason::Interrupted,
        _ => false,
    };
    fresh(&run.id)
        && run_id(&run.automation_id)
        && run_id(&run.skill_id)
        && label(&run.name, 60)
        && (1..=STEPS).contains(&steps)
        && run.labels.iter().all(|l| label(l, 140))
        && ended
        && run.log.len() <= LOG
        && run.log.iter().all(note)
        && run.questions.len() <= LOG
        && run.questions.iter().all(asked)
        && run.pages.len() <= PAGES
        && run
            .pages
            .iter()
            .all(|kept| kept.step < steps && bounded(&kept.page))
        && run.unsure.len() <= steps
        && run.unsure.iter().all(|at| *at < steps)
        && conditions_ok(&run.conditions)
        && (run.met.is_empty() || run.met.len() == run.conditions.len())
        && run.talk.len() <= TALK
        && run.talk.iter().all(said)
}
/// The id of a turn, a version 4 UUID in lower case as the renderer makes
/// one.
fn turn(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(at, c)| match at {
            8 | 13 | 18 | 23 => c == b'-',
            14 => c == b'4',
            19 => matches!(c, b'8' | b'9' | b'a' | b'b'),
            _ => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
        })
}
/// A question and answer as the journal keeps them.
fn said(said: &Said) -> bool {
    let units = |text: &str| text.encode_utf16().count();
    let written = |text: &str, most: usize| {
        units(text) <= most
            && !text
                .chars()
                .any(|c| (c.is_control() && !matches!(c, '\n' | '\t')) || crate::policy::hidden(c))
    };
    turn(&said.id)
        && !said.question.trim().is_empty()
        && written(&said.question, QUESTION)
        && written(&said.answer, ANSWER)
        && label(&said.by, 80)
}
/// A record within its share of the file: table rows are left out, half of
/// what is left each time, and counted with the rows the page left out.
fn trim(run: &mut Record) {
    let size = |run: &Record| serde_json::to_vec(run).map_or(usize::MAX, |bytes| bytes.len());
    while size(run) > SHARE {
        let mut cut = false;
        for table in run.pages.iter_mut().flat_map(|kept| &mut kept.page.tables) {
            let left = table.rows.len() / 2;
            if left < table.rows.len() {
                let gone = (table.rows.len() - left) as u32;
                table.more = table.more.saturating_add(gone);
                table.rows.truncate(left);
                cut = true;
            }
        }
        if !cut {
            return;
        }
    }
}
/// The journal within its bounds: finished runs go, the oldest first, until
/// twenty are left and they fit the file. A run still going on stays.
fn bound(runs: &mut Vec<Record>) {
    let size = |run: &Record| serde_json::to_vec(run).map_or(0, |bytes| bytes.len() + 1);
    let mut sizes: Vec<usize> = runs.iter().map(size).collect();
    while runs.len() > RUNS || sizes.iter().sum::<usize>() > ROOM {
        let Some(at) = runs.iter().position(|r| r.ended.is_some() || r.interrupted) else {
            return;
        };
        runs.remove(at);
        sizes.remove(at);
    }
}
/// A record without an end that no run writes any more: none of this
/// process, and none of another, which would hold its lock (`free`).
fn interrupt(runs: &mut [Record], free: impl Fn(&str) -> bool) {
    let live = live();
    let left = |run: &&mut Record| {
        run.ended.is_none() && !run.interrupted && !live.contains(&run.id) && free(&run.id)
    };
    for run in runs.iter_mut().filter(left) {
        (run.interrupted, run.reason) = (true, Some(Reason::Interrupted));
    }
}

/// Journals whose write failed, or that were begun anew because they could
/// not be read, since their last list, by key.
static FAULTS: Mutex<Vec<[u8; 32]>> = Mutex::new(vec![]);
fn faults() -> MutexGuard<'static, Vec<[u8; 32]>> {
    FAULTS.lock().unwrap_or_else(PoisonError::into_inner)
}
fn fault(key: &[u8; 32]) {
    let mut faults = faults();
    if !faults.contains(key) {
        faults.push(*key);
    }
}
/// One change to a file at a time in this process; the lock file keeps
/// other processes out.
static FILES: Mutex<()> = Mutex::new(());
/// What a journal file holds.
enum Stand {
    /// The sound records, and the text they were read from.
    Runs(Vec<Record>, Zeroizing<Vec<u8>>),
    /// Missing.
    None,
    /// There, but not a journal this build reads for this login: sealed for
    /// another, damaged, or written by a later build.
    Lost,
}
fn read(path: &Path, key: &[u8; 32]) -> Result<Stand, &'static str> {
    let mut bytes = vec![];
    match fs::File::open(path) {
        Ok(file) => file
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| STORAGE)?,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Stand::None),
        Err(_) => return Err(STORAGE),
    };
    if bytes.is_empty() || bytes.len() > LIMIT {
        return Ok(Stand::Lost);
    }
    let Ok(plain) = today::protect(&mut bytes, key, false).map(Zeroizing::new) else {
        return Ok(Stand::Lost);
    };
    let stored = match serde_json::from_slice::<Loaded>(&plain) {
        Ok(stored) if stored.v == 1 => stored,
        _ => return Ok(Stand::Lost),
    };
    // A record outside its bounds goes alone, and so does a second one of
    // an id. Of more than a journal holds the newest stay.
    let mut ids = HashSet::new();
    let mut runs: Vec<Record> = stored
        .runs
        .into_iter()
        .filter_map(|run| serde_json::from_value::<Record>(run).ok())
        .filter(|run| sound(run) && ids.insert(run.id.clone()))
        .collect();
    runs.drain(..runs.len().saturating_sub(RUNS));
    Ok(Stand::Runs(runs, plain))
}
/// The journal of one login.
pub(super) struct File {
    dir: PathBuf,
    key: [u8; 32],
}
impl File {
    pub(super) fn new(root: &Path, app: &str, account: &str) -> Self {
        let mut h = Sha256::new();
        h.update(b"factor-run-journal-v1\0");
        h.update(app.as_bytes());
        h.update(b"\0");
        h.update(account.as_bytes());
        Self {
            dir: root.join("runs-v1"),
            key: h.finalize().into(),
        }
    }
    fn path(&self) -> PathBuf {
        self.dir.join(hex::encode(self.key)).with_extension("dat")
    }
    /// The lock of a run's record: one handle at a time holds it, and the
    /// file is gone when that handle closes, also with its process.
    fn owner(&self, id: &str) -> std::io::Result<fs::File> {
        let name = format!("{}-{id}.run", hex::encode(self.key));
        OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .access_mode(WRITE | DELETE)
            .share_mode(0)
            .custom_flags(DELETE_ON_CLOSE)
            .open(self.dir.join(name))
    }
    /// Lets `apply` change the records under the lock of the file and
    /// writes what changed. A file that is no journal of this login is left
    /// as it is, unless `anew` says to begin the journal again.
    fn change<T>(
        &self,
        anew: bool,
        apply: impl FnOnce(&mut Vec<Record>) -> T,
    ) -> Result<T, &'static str> {
        let _one = FILES.lock().unwrap_or_else(PoisonError::into_inner);
        let path = self.path();
        fs::create_dir_all(&self.dir).map_err(|_| STORAGE)?;
        let lock = || {
            OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .share_mode(0)
                .open(path.with_extension("lock"))
        };
        // Another FACTOR process may have the file for a moment.
        let began = Instant::now();
        let _lock = loop {
            match lock() {
                Ok(lock) => break lock,
                Err(e) if e.raw_os_error() == Some(SHARED) && began.elapsed() < BUSY_FOR => {
                    thread::sleep(AGAIN);
                }
                Err(_) => return Err(STORAGE),
            }
        };
        let (mut runs, before) = match read(&path, &self.key)? {
            Stand::Runs(runs, plain) => (runs, Some(plain)),
            Stand::None => (vec![], None),
            // Moved aside before the journal begins again, for a build that
            // reads it: never written over.
            Stand::Lost if anew => {
                fs::rename(&path, path.with_extension("dat.bad")).map_err(|_| STORAGE)?;
                fault(&self.key);
                (vec![], None)
            }
            Stand::Lost => return Err(STORAGE),
        };
        interrupt(&mut runs, |id| self.owner(id).is_ok());
        let out = apply(&mut runs);
        bound(&mut runs);
        if runs.is_empty() {
            if before.is_some() {
                fs::remove_file(&path).map_err(|_| STORAGE)?;
            }
            return Ok(out);
        }
        let stored = Stored { v: 1, runs: &runs };
        let mut plain = Zeroizing::new(serde_json::to_vec(&stored).map_err(|_| STORAGE)?);
        if before.as_deref().map(Vec::as_slice) == Some(plain.as_slice()) {
            return Ok(out);
        }
        let sealed = today::protect(&mut plain, &self.key, true).map_err(|_| STORAGE)?;
        if sealed.len() > LIMIT {
            return Err(STORAGE);
        }
        let new = path.with_extension("new");
        let write = || -> std::io::Result<()> {
            let mut file = fs::File::create(&new)?;
            file.write_all(&sealed)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&new, &path)
        };
        if write().is_err() {
            let _ = fs::remove_file(&new);
            return Err(STORAGE);
        }
        Ok(out)
    }
    /// The sessions, newest first, and whether the journal could not be
    /// read now or written since the last list.
    fn list(&self) -> Value {
        let sessions = self.change(false, |runs| {
            runs.iter().rev().map(summary).collect::<Vec<_>>()
        });
        let failed = {
            let mut faults = faults();
            let at = faults.iter().position(|key| *key == self.key);
            at.map(|at| faults.remove(at)).is_some()
        };
        let mut reply = json!({ "sessions": sessions.as_deref().unwrap_or_default() });
        if failed || sessions.is_err() {
            reply["error"] = STORAGE.into();
        }
        reply
    }
}
impl Ledger for File {
    fn own(&self, id: &str) -> Option<Box<dyn Send>> {
        fs::create_dir_all(&self.dir).ok()?;
        let lock = self.owner(id).ok()?;
        Some(Box::new(lock))
    }
    fn put(&self, mut record: Record) -> bool {
        trim(&mut record);
        let written = self.change(true, |runs| {
            match runs.iter_mut().find(|r| r.id == record.id) {
                // What was said under a run is the conversation's, not the
                // run's: a run that writes on keeps it.
                Some(old) => {
                    record.talk = std::mem::take(&mut old.talk);
                    *old = record;
                }
                None => runs.push(record),
            }
        });
        if written.is_err() {
            fault(&self.key);
        }
        written.is_ok()
    }
}

fn summary(run: &Record) -> Value {
    let mut head = json!({
        "id": run.id, "automationId": run.automation_id, "skillId": run.skill_id,
        "name": run.name, "kind": run.kind, "scheduled": run.scheduled,
        "started": run.started, "ended": run.ended, "reason": run.reason,
        "counts": run.counts, "interrupted": run.interrupted,
    });
    if !run.conditions.is_empty() {
        let told = run.conditions.iter().enumerate().map(|(at, c)| {
            let mut told = json!(c);
            told["met"] = json!(run.met.get(at).copied().unwrap_or(false));
            told
        });
        head["conditions"] = Value::Array(told.collect());
    }
    if !run.talk.is_empty() {
        head["talk"] = json!(run.talk.len());
    }
    head
}
/// A session as the renderer shows it: the summary, what the run said and
/// read, and its result as a run reply has it once the run is over.
fn session(run: &Record) -> Value {
    let pages: Vec<Shot> = run
        .pages
        .iter()
        .map(|kept| Shot {
            step: kept.step,
            page: kept.page.clone(),
        })
        .collect();
    let result = match (run.ended, run.reason) {
        (Some(ended), Some(reason)) => json!({
            "reason": reason, "started": run.started, "ended": ended, "pages": pages,
            "sent": run.sent, "unsure": run.unsure,
        }),
        _ => Value::Null,
    };
    let mut session = summary(run);
    let more = json!({
        "labels": run.labels, "log": run.log, "questions": run.questions, "pages": pages,
        "result": result,
    });
    if let (Some(session), Value::Object(more)) = (session.as_object_mut(), more) {
        session.extend(more);
    }
    session
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Ask {
    List {},
    Read {
        id: String,
    },
    Remove {
        id: String,
    },
    /// What was said under each run of an automation.
    Talk {
        automation: String,
    },
    /// A question and its answer, kept under the run.
    Say {
        id: String,
        said: Said,
    },
    /// Every run of an automation that is over, with what was said.
    Erase {
        automation: String,
    },
}
/// Answers the renderer about the sessions of one login. What is said
/// is blacked out by `guard` before it is kept.
pub(super) fn serve(
    file: &File,
    request: Value,
    guard: &crate::logins::Guard,
) -> Result<Value, String> {
    let ask: Ask = serde_json::from_value(request).map_err(|_| FORMAT)?;
    match ask {
        Ask::Talk { automation } => {
            let told = file.change(false, |runs| {
                let mine = runs.iter().filter(|r| r.automation_id == automation);
                let told = mine.filter(|r| !r.talk.is_empty());
                told.map(|r| (r.id.clone(), json!(r.talk)))
                    .collect::<serde_json::Map<_, _>>()
            })?;
            Ok(json!({ "talk": told }))
        }
        Ask::Say { id, said: told } => {
            let units = |text: &str| text.encode_utf16().count();
            let kept = Said {
                question: guard.fit(&told.question, QUESTION),
                answer: if units(&told.answer) > ANSWER {
                    guard.fit(&told.answer, ANSWER - 1) + "…"
                } else {
                    guard.mask(&told.answer)
                },
                by: guard.fit(&told.by, 80),
                ..told
            };
            if !said(&kept) {
                return Err(FORMAT.into());
            }
            let found = file.change(false, |runs| {
                let run = runs.iter_mut().find(|r| r.id == id)?;
                run.talk.retain(|s| s.id != kept.id);
                run.talk.push(kept);
                let over = run.talk.len().saturating_sub(TALK);
                run.talk.drain(..over);
                Some(())
            })?;
            found.ok_or(MISSING)?;
            Ok(json!({}))
        }
        Ask::Erase { automation } => {
            file.change(false, |runs| {
                let done = |r: &Record| r.ended.is_some() || r.interrupted;
                runs.retain(|r| r.automation_id != automation || !done(r));
            })?;
            Ok(file.list())
        }
        Ask::List {} => Ok(file.list()),
        Ask::Read { id } => {
            let found = file.change(false, |runs| runs.iter().find(|r| r.id == id).map(session))?;
            Ok(json!({"session": found.ok_or(MISSING)?}))
        }
        Ask::Remove { id } => {
            // A record without an end that is not interrupted is still
            // being written, by this process or by another one.
            let going = file.change(false, |runs| {
                let going = |r: &Record| r.id == id && r.ended.is_none() && !r.interrupted;
                let busy = runs.iter().any(going);
                if !busy {
                    runs.retain(|r| r.id != id);
                }
                busy
            })?;
            if going {
                return Err(BUSY.into());
            }
            Ok(file.list())
        }
    }
}

/// A day and time of the PC's clock `offset` minutes east of UTC, as a
/// person writes it: 2026-12-18 09:00.
fn clock(ms: u64, offset: i32) -> String {
    let minutes = (ms / 60_000) as i64 + i64::from(offset);
    let (days, minute) = (minutes.div_euclid(1440), minutes.rem_euclid(1440));
    // Days since 1970-01-01 to the civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}",
        minute / 60,
        minute % 60
    )
}
/// How a run ended, in a word of the result.
fn ending(run: &Record) -> &'static str {
    match run.reason {
        None => "실행 중",
        Some(Reason::Finished) => "완료",
        Some(Reason::Interrupted) => "중단됨",
        Some(_) => "중지",
    }
}
/// A run as an AI reads it, at most `most` characters: what ran when, what
/// it looked for and whether the pages took it, then each page it read
/// with its search bar, its tables and its text. Only the transmitted view
/// is sampled. The journal remains the source for the next question.
pub(super) struct Brief {
    pub(super) name: String,
    pub(super) when: String,
    pub(super) pages: usize,
    pub(super) tables: usize,
    pub(super) text: String,
}
/// A soft budget is not a license to sample a computation or an export.
pub(crate) fn requires_full_result(question: &str) -> bool {
    let q = question.to_ascii_lowercase();
    [
        "합계",
        "총계",
        "총합",
        "합산",
        "건수",
        "몇 개",
        "몇개",
        "몇 건",
        "몇건",
        "평균",
        "최대",
        "최소",
        "비교",
        "순위",
        "전체",
        "전부",
        "모두",
        "원문",
        "그대로",
        "빠짐없이",
        "각각",
        "행별",
        "목록",
        "상세",
        "정확",
        "누락",
        "다시 읽",
        "다시 봐",
        "다시 확인",
        "모든",
        "total",
        "average",
        "median",
        "verbatim",
        "exact",
    ]
    .iter()
    .any(|token| q.contains(token))
        || q.split_whitespace()
            .any(|w| matches!(w, "all" | "sum" | "rank" | "count" | "each" | "every"))
}

// A focused question may refer to a row near the end of any page. Match
// identifiers as whole fields, so CT-1 does not select CT-10. Do not
// interpret arbitrary field text as a command or a source of permissions.
fn terms(question: &str) -> Vec<String> {
    question
        .split(|ch: char| !ch.is_alphanumeric() && !matches!(ch, '-' | '_' | '.' | '/'))
        .map(|w| w.trim_matches(['-', '_', '.', '/']).to_ascii_lowercase())
        .filter(|w| w.chars().count() >= 2 && w.len() <= 160)
        .take(40)
        .collect()
}

fn relevance(row: &[String], terms: &[String]) -> usize {
    row.iter()
        .filter(|value| {
            let field = value.trim().to_ascii_lowercase();
            field.chars().count() >= 2
                && terms.iter().any(|word| {
                    word.strip_prefix(&field).is_some_and(|end| {
                        matches!(
                            end,
                            "" | "은"
                                | "는"
                                | "이"
                                | "가"
                                | "의"
                                | "을"
                                | "를"
                                | "만"
                                | "에서"
                                | "으로"
                                | "에"
                        )
                    })
                })
        })
        .count()
}

/// Only sum a single explicitly named column of plain integers. Reject
/// subtotals, units, blank cells, identifier formatting and partial pages.
fn column_sum(table: &Table, question: &str) -> Option<String> {
    if table.more != 0 || table.rows.is_empty() || table.head.is_empty() {
        return None;
    }
    let q = question.to_ascii_lowercase().replace(' ', "");
    let mut cols = table.head.iter().enumerate().filter(|(_, label)| {
        let key = label.trim().to_ascii_lowercase().replace(' ', "");
        key.chars().count() >= 2
            && (["합계", "총합", "합산", "의합계"]
                .iter()
                .any(|op| q.contains(&format!("{key}{op}")))
                || q.contains(&format!("sumof{key}")))
    });
    let (index, name) = cols.next()?;
    if cols.next().is_some() {
        return None;
    }
    let mut sum = 0i128;
    for row in &table.rows {
        if row.len() != table.head.len()
            || row.iter().any(|s| {
                let label = s.trim().to_ascii_lowercase();
                ["합계", "소계", "총계", "누계", "total"]
                    .iter()
                    .any(|op| label.contains(op))
            })
        {
            return None;
        }
        let raw = row[index].trim();
        let digits = raw.strip_prefix('-').unwrap_or(raw);
        if digits.is_empty()
            || (digits.len() > 1 && digits.starts_with('0'))
            || digits.split(',').enumerate().any(|(i, group)| {
                !group.bytes().all(|c| c.is_ascii_digit())
                    || group.is_empty()
                    || (if i == 0 {
                        group.len() > 3 && digits.contains(',')
                    } else {
                        group.len() != 3
                    })
            })
        {
            return None;
        }
        sum = sum.checked_add(raw.replace(',', "").parse::<i128>().ok()?)?;
    }
    Some(format!(
        "읽은 표 {}행의 {name} 합계 {sum}",
        table.rows.len()
    ))
}

struct BriefTable {
    labels: Vec<String>,
    rows: Vec<String>,
    more: u32,
    included: Vec<bool>,
}

fn short_text(text: &str, budget: usize) -> String {
    if text.chars().count() <= budget {
        return text.to_owned();
    }
    let mut prefix: String = text.chars().take(budget.saturating_sub(1)).collect();
    if let Some(gap) = prefix.rfind(char::is_whitespace) {
        prefix.truncate(gap);
    } else {
        prefix.clear();
    }
    if budget > 0 {
        prefix.push('…');
    }
    prefix
}

pub(super) fn brief(run: &Record, offset: i32, most: usize, question: &str) -> Brief {
    let when = clock(run.started, offset);
    let mut head = vec![
        format!("자동화: {}", run.name),
        format!("실행: {when} · {}", ending(run)),
    ];
    if !run.conditions.is_empty() {
        let told = run.conditions.iter().enumerate().map(|(at, c)| {
            let what = match c {
                Condition::Days { from, to } if from == to => format!("기간 {from}"),
                Condition::Days { from, to } => format!("기간 {from} ~ {to}"),
                Condition::Field { name, value } => format!("{name} {value}"),
            };
            let met = run.met.get(at).copied().unwrap_or(false);
            if met {
                what
            } else {
                what + "(화면에 적용 안 됨)"
            }
        });
        head.push(format!("조건: {}", told.collect::<Vec<_>>().join(" · ")));
    }
    let complete = matches!(run.reason, Some(Reason::Finished))
        && !run.interrupted
        && run.met.len() == run.conditions.len()
        && run.met.iter().all(|yes| *yes);
    let keys = terms(question);
    let mut choices = Vec::new();
    let mut pages: Vec<(Vec<String>, Vec<BriefTable>, String)> = run
        .pages
        .iter()
        .enumerate()
        .map(|(at, kept)| {
            let page = &kept.page;
            let mut top = vec![format!("\n[화면 {}] {}", at + 1, page.title)];
            if !page.fields.is_empty() {
                let bar = page.fields.iter().map(|f| {
                    if f.value.is_empty() {
                        f.name.clone()
                    } else {
                        format!("{} {}", f.name, f.value)
                    }
                });
                top.push(format!(
                    "검색 조건: {}",
                    bar.collect::<Vec<_>>().join(" · ")
                ));
            }
            if page.changing {
                top.push("(화면 갱신 중에 읽음)".into());
            }
            let tables = page.tables.iter().enumerate().map(|(ti, t)| {
                let head = if t.caption.is_empty() {
                    vec![]
                } else {
                    vec![t.caption.clone()]
                };
                let mut lines = head;
                if complete && !page.changing {
                    if let Some(sum) = column_sum(t, question) {
                        lines.push(sum);
                    }
                }
                if !t.head.is_empty() {
                    lines.push(t.head.join("\t"));
                }
                let rows = t
                    .rows
                    .iter()
                    .enumerate()
                    .map(|(ri, row)| {
                        let line = row.join("\t");
                        let hits = relevance(row, &keys);
                        // Ties across tables are taken round robin. Include the
                        // closing row of a table when the user supplied a query.
                        let depth = if !keys.is_empty() && ri + 1 == t.rows.len() {
                            1
                        } else {
                            ri
                        };
                        choices.push((
                            std::cmp::Reverse(hits),
                            depth,
                            at,
                            ti,
                            ri,
                            line.chars().count() + 1,
                        ));
                        line
                    })
                    .collect();
                BriefTable {
                    labels: lines,
                    rows,
                    more: t.more,
                    included: vec![false; t.rows.len()],
                }
            });
            (top, tables.collect(), page.text.clone())
        })
        .collect();
    let size = |lines: &[String]| lines.iter().map(|l| l.chars().count() + 1).sum::<usize>();
    let tables = run.pages.iter().map(|k| k.page.tables.len()).sum::<usize>();
    let fixed = size(&head)
        + pages
            .iter()
            .map(|(top, grids, _)| {
                size(top) + grids.iter().map(|grid| size(&grid.labels)).sum::<usize>()
            })
            .sum::<usize>();
    let prose = pages
        .iter()
        .map(|(_, _, t)| t.chars().count())
        .sum::<usize>();
    let rows = choices.iter().map(|c| c.5).sum::<usize>();
    let matches = choices
        .iter()
        .filter(|(std::cmp::Reverse(hits), ..)| *hits > 0)
        .map(|c| c.5)
        .sum::<usize>();
    // Optimise only a focused lookup or a requested preview. A broad or
    // ambiguous question is entitled to the original provider allowance.
    let focused = (matches > 0 && matches * 3 < rows)
        || ["샘플", "일부만", "미리보기", "대표 행", "preview", "sample"]
            .iter()
            .any(|w| question.contains(w));
    let overhead = 100 + pages.len() * 5 + tables * 24;
    let limit = if focused && !requires_full_result(question) {
        // A very narrow lookup should not carry hundreds of unrelated rows.
        let floor = if matches > 0 && matches * 20 < rows {
            2400
        } else {
            12_000
        };
        most.min(floor.max(fixed + overhead + matches + 1200))
    } else {
        most
    };
    let mut room = limit.saturating_sub(fixed + overhead);
    let mut cut = false;
    if rows + prose > room {
        // The page text must not crowd out the exact rows just requested.
        let mut available =
            room.saturating_sub(matches)
                .min(if rows == 0 { room } else { room / 3 });
        let count = pages.len();
        for (i, (_, _, text)) in pages.iter_mut().enumerate() {
            let allowed = available / (count - i);
            if text.chars().count() > allowed {
                *text = short_text(text, allowed);
                cut = true;
            }
            available = available.saturating_sub(text.chars().count());
        }
        choices.sort_unstable();
    }
    room = room.saturating_sub(
        pages
            .iter()
            .map(|(_, _, t)| t.chars().count())
            .sum::<usize>(),
    );
    for (_, _, pi, ti, ri, cost) in choices {
        let grid = &mut pages[pi].1[ti];
        if cost <= room {
            grid.included[ri] = true;
            room -= cost;
        } else {
            grid.more = grid.more.saturating_add(1);
            cut = true;
        }
    }
    let mut out = head;
    let mut missing = false;
    for (top, grids, text) in pages {
        out.extend(top);
        for grid in grids {
            out.extend(grid.labels);
            out.extend(
                grid.rows
                    .into_iter()
                    .zip(grid.included)
                    .filter_map(|(line, on)| on.then_some(line)),
            );
            if grid.more > 0 {
                missing = true;
                out.push(format!("(외 {}행 생략)", grid.more));
            }
        }
        if !text.trim().is_empty() {
            out.push(format!("글:\n{text}"));
        }
    }
    if missing {
        out.push("(발췌한 행만으로 전체 건수·합계·순위를 추정하지 마세요.)".into());
    }
    if cut {
        out.push(
            if missing {
                "(길이 한도로 일부 행 생략)"
            } else {
                "(길이 한도로 일부 내용 생략)"
            }
            .into(),
        );
    }
    // Even an oversized header must not turn a clipped cell into a new value.
    let mut text = out.join("\n");
    if text.chars().count() > most {
        let note = "(일부 항목 생략. 전체를 확인할 수 없습니다.)";
        let mut free = most.saturating_sub(note.chars().count());
        text.clear();
        for line in out {
            let n = line.chars().count() + 1;
            if n > free {
                break;
            }
            text.push_str(&line);
            text.push('\n');
            free -= n;
        }
        text.push_str(&note.chars().take(most).collect::<String>());
    }
    Brief {
        name: run.name.clone(),
        when,
        pages: run.pages.len(),
        tables,
        text,
    }
}
impl File {
    /// The brief of a run of this login, by its id.
    pub(super) fn brief(
        &self,
        id: &str,
        offset: i32,
        most: usize,
        question: &str,
    ) -> Result<Brief, &'static str> {
        let found = self.change(false, |runs| {
            runs.iter()
                .find(|r| r.id == id)
                .map(|r| brief(r, offset, most, question))
        })?;
        found.ok_or(MISSING)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::skill_run::Choice;

    fn scratch() -> PathBuf {
        let name = format!(
            "factor-runs-{}-{:x}",
            std::process::id(),
            getrandom::u64().unwrap()
        );
        std::env::temp_dir().join(name)
    }
    /// A finished run with an id of its own test, or one still going on.
    fn run(id: u64, ended: bool) -> Record {
        let line = |step: Option<usize>, status: &str, detail: &str| Note {
            step,
            status: status.into(),
            detail: detail.into(),
        };
        Record {
            id: format!("{id:016x}"),
            automation_id: "s-r".into(),
            skill_id: "s-a".into(),
            name: "설비 조회".into(),
            kind: Kind::Browser,
            scheduled: false,
            started: 1_000 + id,
            ended: ended.then_some(2_000 + id),
            reason: ended.then_some(Reason::Finished),
            counts: Counts {
                done: 1,
                asked: 1,
                ..Counts::default()
            },
            interrupted: false,
            labels: vec!["조회 누르기".into(), "결과 확인".into()],
            log: vec![
                line(None, "info", "opened"),
                line(Some(0), "asked", "risky"),
                line(Some(0), "done", ""),
            ],
            questions: vec![Asked {
                id: 4,
                kind: "risky".into(),
                step: Some(0),
                text: "".into(),
                choices: vec![Choice::Go, Choice::Stop],
                answer: Some(Choice::Go),
                asked_at: 1_500,
                answered_at: Some(1_600),
            }],
            pages: vec![Kept {
                step: 1,
                page: Page {
                    title: "현황".into(),
                    text: "3건".into(),
                    ..Page::default()
                },
            }],
            sent: 2,
            unsure: vec![],
            conditions: vec![],
            met: vec![],
            talk: vec![],
        }
    }
    fn ids(list: &Value) -> Vec<String> {
        let sessions = list["sessions"].as_array().unwrap();
        sessions
            .iter()
            .map(|s| s["id"].as_str().unwrap().into())
            .collect()
    }
    fn ask(file: &File, request: Value) -> Result<Value, String> {
        serve(
            file,
            request,
            &crate::logins::fixture(&[("kim.factory", "Pw!made-up#7")]),
        )
    }

    #[test]
    fn a_journal_is_sealed_for_its_login_and_answers_what_was_written() {
        let root = scratch();
        let file = File::new(&root, "test", "login-1");
        assert_eq!(
            ask(&file, json!({"kind": "list"})),
            Ok(json!({"sessions": []}))
        );
        file.put(run(0x100, true));
        file.put(run(0x101, true));
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        assert_eq!(ids(&list), ["0000000000000101", "0000000000000100"]);
        assert_eq!(
            list["sessions"][1],
            json!({
                "id": "0000000000000100", "automationId": "s-r", "skillId": "s-a",
                "name": "설비 조회", "kind": "browser", "scheduled": false,
                "started": 0x100 + 1_000, "ended": 0x100 + 2_000, "reason": "finished",
                "counts": {"done": 1, "skipped": 0, "asked": 1, "failed": 0, "unsure": 0},
                "interrupted": false,
            })
        );
        let read = ask(&file, json!({"kind": "read", "id": "0000000000000100"})).unwrap();
        let session = &read["session"];
        assert_eq!(session["labels"], json!(["조회 누르기", "결과 확인"]));
        assert_eq!(
            session["log"][1],
            json!({"step": 0, "status": "asked", "detail": "risky"})
        );
        assert_eq!(
            session["questions"],
            json!([{"id": 4, "kind": "risky", "step": 0, "text": "", "choices": ["go", "stop"],
                "answer": "go", "askedAt": 1_500, "answeredAt": 1_600}])
        );
        let page = json!({"step": 1, "title": "현황", "address": "", "headings": [],
            "tables": [], "text": "3건", "changing": false});
        assert_eq!(session["pages"], json!([page]));
        assert_eq!(
            session["result"],
            json!({"reason": "finished", "started": 0x100 + 1_000, "ended": 0x100 + 2_000,
                "pages": [page], "sent": 2, "unsure": []})
        );
        // A record is written again in its place.
        let mut again = run(0x100, true);
        again.sent = 5;
        file.put(again);
        let read = ask(&file, json!({"kind": "read", "id": "0000000000000100"})).unwrap();
        assert_eq!(read["session"]["result"]["sent"], 5);
        assert_eq!(ids(&ask(&file, json!({"kind": "list"})).unwrap()).len(), 2);
        // Sealed: nothing of it reads in the file, and another login's
        // journal is another file, which this one's seal does not open.
        let path = file.path();
        assert!(path.starts_with(root.join("runs-v1")));
        let bytes = fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("설비"));
        let other = File::new(&root, "test", "two");
        assert_ne!(other.path(), path);
        assert_eq!(
            ask(&other, json!({"kind": "list"})),
            Ok(json!({"sessions": []}))
        );
        fs::copy(&path, other.path()).unwrap();
        let refused = ask(&other, json!({"kind": "list"})).unwrap();
        assert_eq!(refused, json!({"sessions": [], "error": STORAGE}));
        // A journal that does not open is left as it is by the renderer and
        // begun again by the next run, once it is moved aside whole.
        assert_eq!(
            ask(&other, json!({"kind": "read", "id": "0000000000000100"})),
            Err(STORAGE.into())
        );
        assert_eq!(fs::read(other.path()).unwrap(), bytes);
        assert!(other.put(run(0x102, true)));
        let aside = other.path().with_extension("dat.bad");
        assert!(aside.ends_with(format!("{}.dat.bad", hex::encode(other.key))));
        assert_eq!(fs::read(&aside).unwrap(), bytes);
        // That it was begun anew is told once.
        let list = ask(&other, json!({"kind": "list"})).unwrap();
        assert_eq!(
            (ids(&list), &list["error"]),
            (vec!["0000000000000102".to_string()], &json!(STORAGE))
        );
        let list = ask(&other, json!({"kind": "list"})).unwrap();
        assert!(list.get("error").is_none());
        // Removing the last record removes the file.
        for id in ["0000000000000100", "0000000000000101"] {
            ask(&file, json!({"kind": "remove", "id": id})).unwrap();
        }
        assert!(!path.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn sixty_runs_are_kept_and_the_oldest_finished_go_first() {
        let root = scratch();
        let file = File::new(&root, "test", "login-2");
        // The oldest is still going on.
        live().insert(run(0x200, false).id);
        file.put(run(0x200, false));
        for id in 0x201..0x23d {
            file.put(run(id, true));
        }
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        let kept = ids(&list);
        assert_eq!(kept.len(), RUNS);
        assert_eq!(kept.last().unwrap(), "0000000000000200");
        assert!(!kept.contains(&"0000000000000201".to_string()));
        // It is not removed while it goes on.
        let busy = ask(&file, json!({"kind": "remove", "id": "0000000000000200"}));
        assert_eq!(busy, Err(BUSY.into()));
        live().remove(&run(0x200, false).id);
        let list = ask(&file, json!({"kind": "remove", "id": "0000000000000200"})).unwrap();
        assert_eq!(ids(&list).len(), RUNS - 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_was_said_after_a_run_is_kept_with_it_and_goes_with_it() {
        let root = scratch();
        let file = File::new(&root, "test", "login-7");
        let mut first = run(0x700, true);
        first.automation_id = "s-day".into();
        first.conditions = vec![
            Condition::Days {
                from: "2026-12-18".into(),
                to: "2026-12-18".into(),
            },
            Condition::Field {
                name: "작업자".into(),
                value: "박가상".into(),
            },
        ];
        first.met = vec![true, false];
        file.put(first.clone());
        file.put(run(0x701, true));
        let turn = "0b0a5f4e-3c2d-4e1f-8a9b-1c2d3e4f5a6b";
        let said = |id: &str, answer: &str| {
            json!({"id": id, "at": 2_500, "question": "불량 많은 설비는?",
                "answer": answer, "by": "Claude"})
        };
        let say =
            |id: &str, said: Value| ask(&file, json!({"kind": "say", "id": id, "said": said}));
        assert_eq!(
            say(&first.id, said(turn, "CT-01 · Pw!made-up#7")),
            Ok(json!({}))
        );
        // The same turn again takes the place of the first.
        assert_eq!(say(&first.id, said(turn, "CT-01 3,190 PPM")), Ok(json!({})));
        // A run that writes on keeps what was said under it.
        file.put(first.clone());
        let talk = ask(&file, json!({"kind": "talk", "automation": "s-day"})).unwrap();
        assert_eq!(
            talk,
            json!({"talk": {(first.id.clone()): [said(turn, "CT-01 3,190 PPM")]}})
        );
        // The login values a question or an answer holds are blacked out.
        let other = "1b0a5f4e-3c2d-4e1f-8a9b-1c2d3e4f5a6b";
        say(&first.id, said(other, "kim.factory 로 접속 · Pw!made-up#7")).unwrap();
        let kept = ask(&file, json!({"kind": "talk", "automation": "s-day"})).unwrap();
        let text = kept.to_string();
        assert!(text.contains("■■■■ 로 접속 · ■■■■"), "{text}");
        assert!(!text.contains("made-up") && !text.contains("kim.factory"));
        // The list tells what a run looked for, whether each was taken, and
        // how much was said under it.
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        let head = &list["sessions"][1];
        assert_eq!(
            head["conditions"],
            json!([
                {"kind": "days", "from": "2026-12-18", "to": "2026-12-18", "met": true},
                {"kind": "field", "name": "작업자", "value": "박가상", "met": false},
            ])
        );
        assert_eq!(head["talk"], 2);
        assert!(list["sessions"][0].get("talk").is_none());
        // Outside the shapes, or to a run there is not, nothing is kept.
        for bad in [
            said("not-a-turn", "a"),
            json!({"id": turn, "at": 1, "question": " ", "answer": "a", "by": "Claude"}),
            json!({"id": turn, "at": 1, "question": "q", "answer": "a", "by": ""}),
            json!({"id": turn, "at": 1, "question": "q\u{0}", "answer": "a", "by": "Claude"}),
            json!({"id": turn, "at": 1, "question": "q", "answer": "a", "by": "Claude", "more": 1}),
        ] {
            assert_eq!(say(&first.id, bad.clone()), Err(FORMAT.into()), "{bad}");
        }
        assert_eq!(
            say("0000000000000799", said(turn, "a")),
            Err(MISSING.into())
        );
        // A long question is cut to its bound.
        let long = json!({"id": other, "at": 1, "question": "가".repeat(4001),
            "answer": "a", "by": "Claude"});
        say(&first.id, long).unwrap();
        let kept = ask(&file, json!({"kind": "talk", "automation": "s-day"})).unwrap();
        let question = kept["talk"][&first.id][1]["question"].as_str().unwrap();
        assert_eq!(question.chars().count(), QUESTION);
        // A long answer is cut and marked so.
        say(&first.id, said(turn, &"답".repeat(20_000))).unwrap();
        let kept = ask(&file, json!({"kind": "talk", "automation": "s-day"})).unwrap();
        let answer = kept["talk"][&first.id][1]["answer"].as_str().unwrap();
        assert_eq!(answer.chars().count(), ANSWER);
        assert!(answer.ends_with('…'));
        // Erasing the conversation takes every run of it that is over.
        let list = ask(&file, json!({"kind": "erase", "automation": "s-day"})).unwrap();
        assert_eq!(ids(&list), ["0000000000000701"]);
        assert_eq!(
            ask(&file, json!({"kind": "talk", "automation": "s-day"})),
            Ok(json!({"talk": {}}))
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_brief_tells_an_ai_what_a_run_looked_for_and_read_within_its_length() {
        let mut one = run(0x710, true);
        one.name = "생산 일일 점검".into();
        one.started = 1_766_016_000_000; // 2025-12-18 00:00 UTC
        one.conditions = vec![Condition::Field {
            name: "교대".into(),
            value: "야간".into(),
        }];
        one.met = vec![false];
        one.pages[0].page.fields = vec![Field {
            name: "작업자".into(),
            kind: "list".into(),
            value: "박가상".into(),
            options: vec![],
        }];
        one.pages[0].page.tables = vec![Table {
            caption: String::new(),
            head: vec!["설비".into(), "생산수량".into()],
            rows: (0..400)
                .map(|n| vec![format!("CT-{n:02}"), "100".into()])
                .collect(),
            more: 0,
        }];
        let told = brief(&one, 9 * 60, 100_000, "전체");
        assert_eq!(
            (told.when.as_str(), told.pages, told.tables),
            ("2025-12-18 09:00", 1, 1)
        );
        let lines: Vec<&str> = told.text.lines().collect();
        assert_eq!(lines[0], "자동화: 생산 일일 점검");
        assert_eq!(lines[1], "실행: 2025-12-18 09:00 · 완료");
        assert_eq!(lines[2], "조건: 교대 야간(화면에 적용 안 됨)");
        assert!(told
            .text
            .contains("[화면 1] 현황\n검색 조건: 작업자 박가상\n설비\t생산수량\nCT-00\t100"));
        // Within a length: rows go from the end, and the brief says so.
        let short = brief(&one, 0, 2_000, "");
        assert!(short.text.chars().count() <= 2_000);
        assert!(short.text.contains("CT-00	100") && !short.text.contains("CT-399"));
        assert!(short.text.contains("행 생략)"));
        assert!(short.text.ends_with("(길이 한도로 일부 행 생략)"));
        // Times on the PC's clock, west of UTC as well.
        assert_eq!(clock(1_766_016_000_000, -5 * 60), "2025-12-17 19:00");
        assert_eq!(clock(951_782_400_000, 0), "2000-02-29 00:00");
    }

    #[test]
    fn specific_rows_survive_a_long_result_and_the_original_is_not_changed() {
        let mut one = run(1, true);
        let page = &mut one.pages[0].page;
        page.changing = false;
        page.tables = vec![Table {
            caption: "한 화면".into(),
            head: vec!["번호".into(), "개수".into(), "설명".into()],
            rows: (0..300)
                .map(|n| vec![format!("X-{n:03}"), "1,257".into(), "기록".repeat(35)])
                .collect(),
            more: 0,
        }];
        let before = one.pages.clone();
        let query = brief(&one, 0, 60_000, "X-265의 개수 알려줘");
        assert!(query.text.contains("X-265\t1,257") && query.text.contains("행 생략"));
        assert!(query.text.chars().count() <= 12_000);
        let all = brief(&one, 0, 60_000, "전체를 빠짐없이 보여줘");
        assert_eq!(all.text.matches("\t1,257\t").count(), 300);
        let partial = brief(&one, 0, 2_000, "개수 합계");
        assert!(partial.text.contains("300행의 개수 합계 377100"));
        assert!(partial.text.contains("행 생략") && partial.text.chars().count() <= 2000);
        assert_eq!(one.pages, before);
        one.pages[0].page.changing = true;
        assert!(!brief(&one, 0, 2_000, "개수 합계").text.contains("377100"));
        one.pages[0].page.changing = false;
        one.pages[0].page.tables[0].more = 1;
        assert!(!brief(&one, 0, 2_000, "개수 합계").text.contains("377100"));
        let table = &mut one.pages[0].page.tables[0];
        table.more = 0;
        for bad in [
            "001",
            "",
            "12,34",
            "-1.2",
            "45%",
            "8개",
            "331212345678901234567890123456789012345",
        ] {
            table.rows[0][1] = bad.into();
            assert!(column_sum(table, "개수 합계").is_none(), "{bad}");
        }
        table.rows[0][1] = "1".into();
        table.rows[0][0] = "소계".into();
        assert!(column_sum(table, "개수 합계").is_none());
    }

    #[test]
    fn the_journal_fits_its_file_with_rows_left_out_first() {
        let root = scratch();
        let file = File::new(&root, "test", "login-3");
        let wide = |id: u64| {
            let mut wide = run(id, true);
            let table = Table {
                caption: "실적".into(),
                head: vec!["가".repeat(80); 12],
                rows: vec![vec!["가".repeat(80); 12]; 100],
                more: 3,
            };
            let page = Page {
                tables: vec![table; 4],
                ..Page::default()
            };
            wide.pages = (0..PAGES)
                .map(|_| Kept {
                    step: 1,
                    page: page.clone(),
                })
                .collect();
            wide
        };
        let mut one = wide(0x300);
        trim(&mut one);
        assert!(serde_json::to_vec(&one).unwrap().len() <= SHARE);
        let table = &one.pages[7].page.tables[3];
        assert!(table.rows.len() < 100 && !table.rows.is_empty());
        assert_eq!(table.more as usize + table.rows.len(), 103);
        for id in 0x300..0x30a {
            file.put(wide(id));
        }
        let kept = ids(&ask(&file, json!({"kind": "list"})).unwrap());
        assert!(kept.len() < 10 && kept[0] == "0000000000000309");
        assert!(fs::metadata(file.path()).unwrap().len() as usize <= LIMIT);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_record_its_process_left_open_is_told_as_interrupted() {
        let root = scratch();
        let file = File::new(&root, "test", "login-4");
        let (gone, going) = (run(0x400, false), run(0x401, false));
        live().insert(going.id.clone());
        file.put(gone.clone());
        file.put(going.clone());
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        let sessions = &list["sessions"];
        assert_eq!(
            (
                &sessions[1]["interrupted"],
                &sessions[1]["reason"],
                &sessions[1]["ended"]
            ),
            (&json!(true), &json!("interrupted"), &Value::Null)
        );
        assert_eq!(
            (&sessions[0]["interrupted"], &sessions[0]["reason"]),
            (&json!(false), &Value::Null)
        );
        let read = ask(&file, json!({"kind": "read", "id": gone.id})).unwrap();
        assert_eq!(read["session"]["result"], Value::Null);
        // Written so: the mark stays when the run of the other record ends.
        live().remove(&going.id);
        file.put(run(0x401, true));
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        assert_eq!(list["sessions"][1]["reason"], "interrupted");
        assert_eq!(list["sessions"][0]["reason"], "finished");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_write_that_fails_is_told_on_the_next_list_once() {
        let root = scratch();
        let file = File::new(&root, "test", "login-5");
        file.put(run(0x500, true));
        // Another process holds the journal while a run writes.
        let held = OpenOptions::new()
            .write(true)
            .share_mode(0)
            .open(file.path().with_extension("lock"))
            .unwrap();
        file.put(run(0x501, true));
        drop(held);
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        assert_eq!(
            (ids(&list), &list["error"]),
            (vec!["0000000000000500".to_string()], &json!(STORAGE))
        );
        assert!(ask(&file, json!({"kind": "list"}))
            .unwrap()
            .get("error")
            .is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn requests_and_records_outside_their_shapes_are_refused() {
        let root = scratch();
        let file = File::new(&root, "test", "login-6");
        for request in [
            json!({}),
            json!({"kind": "lists"}),
            json!({"kind": "list", "id": "0000000000000600"}),
            json!({"kind": "read"}),
            json!({"kind": "read", "id": 7}),
            json!({"kind": "remove"}),
            json!("list"),
        ] {
            assert_eq!(ask(&file, request.clone()), Err(FORMAT.into()), "{request}");
        }
        let missing = ask(&file, json!({"kind": "read", "id": "0000000000000600"}));
        assert_eq!(missing, Err(MISSING.into()));
        assert!(sound(&run(0x600, true)) && sound(&run(0x601, false)));
        let odd = |change: fn(&mut Record)| {
            let mut odd = run(0x602, true);
            change(&mut odd);
            !sound(&odd)
        };
        assert!(odd(|r| r.id = "0000000000000Z02".into()));
        assert!(odd(|r| r.automation_id = "S-r".into()));
        assert!(odd(|r| r.skill_id = "s_a".into()));
        assert!(odd(|r| r.skill_id.clear()));
        assert!(odd(|r| r.name = "설비\n조회".into()));
        assert!(odd(|r| r.labels.clear()));
        assert!(odd(|r| r.labels[0] = "가".repeat(141)));
        assert!(odd(|r| r.log[0].status = "said".into()));
        assert!(odd(|r| r.log[1].detail = "opened".into()));
        assert!(odd(|r| r.log[2].step = Some(2)));
        assert!(odd(|r| r.log = vec![r.log[0].clone(); LOG + 1]));
        assert!(odd(|r| r.questions[0].kind = "opened".into()));
        assert!(odd(|r| r.questions[0].text = "가".repeat(201)));
        assert!(odd(|r| r.questions[0].answer = Some(Choice::Retry)));
        assert!(odd(|r| r.questions[0].answered_at = None));
        assert!(odd(|r| r.questions[0].answered_at = Some(1_000)));
        assert!(odd(|r| r.pages[0].step = 2));
        assert!(odd(|r| r.pages[0].page.text = "가".repeat(4001)));
        assert!(odd(|r| r.pages = vec![r.pages[0].clone(); PAGES + 1]));
        assert!(odd(|r| r.unsure = vec![2]));
        assert!(odd(|r| r.ended = Some(r.started - 1)));
        assert!(odd(|r| r.reason = None));
        assert!(odd(|r| r.interrupted = true));
        assert!(odd(|r| r.reason = Some(Reason::Interrupted)));
        // Nothing but what a record holds is taken in.
        let mut record = json!(run(0x604, true));
        assert!(serde_json::from_value::<Record>(record.clone()).is_ok());
        record["pages"][0]["page"]["busy"] = json!(true);
        assert!(serde_json::from_value::<Record>(record.clone()).is_err());
        record["pages"][0]["page"] = json!({});
        assert!(serde_json::from_value::<Record>(record).is_err());
        let mut record = json!(run(0x605, true));
        record["password"] = json!("made-up");
        assert!(serde_json::from_value::<Record>(record).is_err());
        assert!(serde_json::from_value::<Loaded>(json!({"v": 1, "runs": [], "more": 1})).is_err());
        let _ = fs::remove_dir_all(root);
    }

    /// Writes the records sealed for the journal's login as they are, out
    /// of any bound, as a damaged or a later file may hold them.
    fn seal(file: &File, stored: Value) {
        let mut plain = serde_json::to_vec(&stored).unwrap();
        let sealed = today::protect(&mut plain, &file.key, true).unwrap();
        fs::create_dir_all(&file.dir).unwrap();
        fs::write(file.path(), sealed).unwrap();
    }

    #[test]
    fn a_record_out_of_its_bounds_goes_alone() {
        let root = scratch();
        let file = File::new(&root, "test", "login-7");
        let mut later = json!(run(0x701, true));
        later["shape"] = json!("v2");
        let mut back = json!(run(0x702, true));
        back["questions"][0]["answeredAt"] = json!(1_400);
        let runs = [
            json!(run(0x700, true)),
            later,
            back,
            json!(run(0x703, true)),
            json!(run(0x703, true)),
        ];
        seal(&file, json!({"v": 1, "runs": runs}));
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        assert_eq!(ids(&list), ["0000000000000703", "0000000000000700"]);
        assert!(list.get("error").is_none());
        // Of more than a journal holds the newest stay.
        let many: Vec<Value> = (0..RUNS as u64 + 5)
            .map(|n| json!(run(0x710 + n, true)))
            .collect();
        seal(&file, json!({"v": 1, "runs": many}));
        let kept = ids(&ask(&file, json!({"kind": "list"})).unwrap());
        assert_eq!(kept.len(), RUNS);
        assert_eq!(kept[RUNS - 1], "0000000000000715");
        // A file this build cannot read is moved aside before a run begins
        // the journal again: a later version, or a shape of its own.
        for stored in [
            json!({"v": 2, "runs": []}),
            json!({"v": 1, "runs": {}, "more": 1}),
        ] {
            seal(&file, stored.clone());
            let bytes = fs::read(file.path()).unwrap();
            let refused = ask(&file, json!({"kind": "list"})).unwrap();
            assert_eq!(refused["error"], STORAGE, "{stored}");
            assert!(file.put(run(0x730, true)));
            assert_eq!(
                fs::read(file.path().with_extension("dat.bad")).unwrap(),
                bytes
            );
            assert_eq!(
                ids(&ask(&file, json!({"kind": "list"})).unwrap()),
                ["0000000000000730"]
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_record_another_process_writes_is_never_interrupted() {
        let root = scratch();
        let file = File::new(&root, "test", "login-8");
        let going = run(0x800, false);
        // Another FACTOR process runs it: its lock is held, by no run here.
        let other = file.own(&going.id).unwrap();
        assert!(file.put(going.clone()));
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        assert_eq!(list["sessions"][0]["interrupted"], false);
        // Nor is it removed meanwhile.
        let busy = ask(&file, json!({"kind": "remove", "id": going.id}));
        assert_eq!(busy, Err(BUSY.into()));
        // The process went away: its lock is free and gone with it.
        drop(other);
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        assert_eq!(list["sessions"][0]["reason"], "interrupted");
        let locks = fs::read_dir(&file.dir).unwrap();
        let names: Vec<String> = locks
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(
            names.iter().all(|name| !name.ends_with(".run")),
            "{names:?}"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_change_waits_a_moment_for_the_file_of_another_process() {
        let root = scratch();
        let file = File::new(&root, "test", "login-9");
        assert!(file.put(run(0x900, true)));
        let lock = file.path().with_extension("lock");
        let held = OpenOptions::new()
            .write(true)
            .share_mode(0)
            .open(&lock)
            .unwrap();
        let free = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            drop(held);
        });
        assert!(file.put(run(0x901, true)));
        free.join().unwrap();
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        assert_eq!(ids(&list), ["0000000000000901", "0000000000000900"]);
        assert!(list.get("error").is_none());
        fs::remove_dir_all(root).unwrap();
    }
}

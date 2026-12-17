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
    label, run_id, stamp, Asked, Board, Counts, Kind, Line, Page, Reason, Run, Shared, Shot, State,
    Table, ASKS, DETAILS, LOG, PAGES, STATUSES, STEPS, TICK,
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
const RUNS: usize = 20;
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
            && all(&t.head, 12, 80)
            && t.rows.len() <= 100
            && t.rows.iter().all(|row| all(row, 12, 80))
    };
    fits(&page.title, 120)
        && fits(&page.address, 300)
        && all(&page.headings, 20, 120)
        && page.tables.len() <= 4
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
                Some(old) => *old = record,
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
    json!({
        "id": run.id, "automationId": run.automation_id, "skillId": run.skill_id,
        "name": run.name, "kind": run.kind, "scheduled": run.scheduled,
        "started": run.started, "ended": run.ended, "reason": run.reason,
        "counts": run.counts, "interrupted": run.interrupted,
    })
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
    Read { id: String },
    Remove { id: String },
}
/// Answers the renderer about the sessions of one login.
pub(super) fn serve(file: &File, request: Value) -> Result<Value, String> {
    let ask: Ask = serde_json::from_value(request).map_err(|_| FORMAT)?;
    match ask {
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
        serve(file, request)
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
    fn twenty_runs_are_kept_and_the_oldest_finished_go_first() {
        let root = scratch();
        let file = File::new(&root, "test", "login-2");
        // The oldest is still going on.
        live().insert(run(0x200, false).id);
        file.put(run(0x200, false));
        for id in 0x201..0x215 {
            file.put(run(id, true));
        }
        let list = ask(&file, json!({"kind": "list"})).unwrap();
        let kept = ids(&list);
        assert_eq!(kept.len(), 20);
        assert_eq!(kept.last().unwrap(), "0000000000000200");
        assert!(!kept.contains(&"0000000000000201".to_string()));
        // It is not removed while it goes on.
        let busy = ask(&file, json!({"kind": "remove", "id": "0000000000000200"}));
        assert_eq!(busy, Err(BUSY.into()));
        live().remove(&run(0x200, false).id);
        let list = ask(&file, json!({"kind": "remove", "id": "0000000000000200"})).unwrap();
        assert_eq!(ids(&list).len(), 19);
        fs::remove_dir_all(root).unwrap();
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
        let many: Vec<Value> = (0..25).map(|n| json!(run(0x710 + n, true))).collect();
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

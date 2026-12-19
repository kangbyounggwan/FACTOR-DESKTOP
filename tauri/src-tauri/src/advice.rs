//! 메티스라이브. Local clicks stay local. An explicit request may send
//! just the selected text to the chosen provider. No screen access.
mod card;
mod factor;
mod opinion;
mod read;
pub(crate) mod rules;

use crate::{
    agent_link::{Adviser, Asked},
    click_watch::{self, Program},
    factor_auth::Accounts,
    logins::{self, Guard},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering::Relaxed},
        mpsc, Arc, LazyLock, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Webview};
use windows::core::{BOOL, PCWSTR};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    System::{
        Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
        LibraryLoader::GetModuleHandleW,
        Threading::GetCurrentProcessId,
    },
    UI::WindowsAndMessaging::{
        CallNextHookEx, EnumWindows, GetAncestor, GetWindowLongPtrW, GetWindowTextLengthW,
        GetWindowThreadProcessId, IsWindowVisible, MsgWaitForMultipleObjectsEx, PeekMessageW,
        SetWindowsHookExW, UnhookWindowsHookEx, WindowFromPoint, GA_ROOT, GWL_EXSTYLE, HC_ACTION,
        MSG, MSLLHOOKSTRUCT, MWMO_INPUTAVAILABLE, PM_REMOVE, QS_ALLINPUT, WH_MOUSE_LL,
        WM_LBUTTONDOWN, WM_LBUTTONUP, WM_RBUTTONDOWN, WS_EX_TOOLWINDOW,
    },
};
use zeroize::Zeroizing;

const APPS: usize = 20;
const DOMAINS: usize = 10;
const CHECK: usize = 8000;
/// A press that moved this far before it let go is a drag.
const DRAG: i32 = 8;
/// The same card for the same window is not shown again this soon.
const AGAIN: Duration = Duration::from_secs(120);

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Start {
        apps: Vec<String>,
        domains: Vec<String>,
        always: bool,
        /// Model chosen separately for this account in Metis settings.
        #[serde(default)]
        opinion: bool,
        #[serde(default)]
        model: String,
    },
    Stop {},
    Status {},
    Apps {},
    Check {
        text: String,
        domains: Vec<String>,
        #[serde(default)]
        model: Option<String>,
    },
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    watching: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    settings_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    apps: Option<Vec<Program>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<rules::Review>,
    #[serde(skip_serializing_if = "Option::is_none")]
    opinion: Option<card::Opinion>,
    /// This login connected its Claude Code.
    claude: bool,
}

// Bind opt-in to the verified issuer + subject without exposing the
// account ID or reusing the identifier of the schedules store.
fn settings_key(scope: &str) -> String {
    hex::encode(Sha256::digest(format!("factor-advice-v1\0{scope}")))
}

/// What a watch looks for: the allowed programs by executable file name,
/// the company's domains, whether every result is shown, and who is asked
/// for an opinion when the user wants one.
#[derive(Clone, Default)]
struct Config {
    apps: Vec<String>,
    rules: rules::Rules,
    always: bool,
    adviser: Option<Arc<Reviewer>>,
    revision: Arc<()>,
}
/// An executable's file name as the allow list keeps it, lowercased.
fn app_name(raw: &str) -> Option<String> {
    let name = raw.trim();
    let ok = !name.is_empty()
        && name.chars().count() <= 64
        && name.to_ascii_lowercase().ends_with(".exe")
        && name.len() > 4
        && !name
            .chars()
            .any(|c| c.is_control() || "\\/:*?\"<>|".contains(c));
    ok.then(|| name.to_lowercase())
}
/// A company domain as the rules compare it: lowercase letters, digits,
/// dashes and dots, with at least one dot.
fn domain_name(raw: &str) -> Option<String> {
    let name = raw.trim().trim_start_matches("www.").to_ascii_lowercase();
    let ok = name.len() <= 100
        && name.contains('.')
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.contains("..")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
    ok.then_some(name)
}
fn domains(raw: &[String]) -> Result<Vec<String>, String> {
    if raw.len() > DOMAINS {
        return Err("회사 도메인은 10개까지".into());
    }
    let mut out: Vec<String> = vec![];
    for one in raw {
        let name = domain_name(one).ok_or("회사 도메인 형식 확인 · 예: example.com")?;
        if !out.contains(&name) {
            out.push(name);
        }
    }
    Ok(out)
}
impl Config {
    fn of(apps: &[String], domain_list: &[String], always: bool) -> Result<Self, String> {
        if apps.len() > APPS {
            return Err("허용한 앱은 20개까지".into());
        }
        let mut names: Vec<String> = vec![];
        for app in apps {
            let name = app_name(app).ok_or("앱 실행 파일 이름 확인 · 예: OUTLOOK.EXE")?;
            if !names.contains(&name) {
                names.push(name);
            }
        }
        Ok(Self {
            apps: names,
            rules: rules::Rules {
                domains: domains(domain_list)?,
            },
            always,
            adviser: None,
            revision: Arc::new(()),
        })
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Press {
    Down,
    Up,
    Right,
}
#[derive(Clone, Copy, Debug)]
struct Mouse {
    press: Press,
    pt: POINT,
}
thread_local! {
    // Set and read by the hook thread alone, so the callback takes no lock.
    static SINK: RefCell<Option<mpsc::SyncSender<Mouse>>> = const { RefCell::new(None) };
}
unsafe extern "system" fn on_mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let press = match wparam.0 as u32 {
        WM_LBUTTONDOWN => Some(Press::Down),
        WM_LBUTTONUP => Some(Press::Up),
        WM_RBUTTONDOWN => Some(Press::Right),
        _ => None,
    };
    if let (true, Some(press)) = (code == HC_ACTION as i32, press) {
        // SAFETY: with HC_ACTION a WH_MOUSE_LL hook receives a pointer to a
        // MSLLHOOKSTRUCT that stays valid until this call returns.
        let pt = unsafe { (*(lparam.0 as *const MSLLHOOKSTRUCT)).pt };
        let _ = SINK.try_with(|sink| {
            if let Ok(sink) = sink.try_borrow() {
                if let Some(queue) = sink.as_ref() {
                    let _ = queue.try_send(Mouse { press, pt });
                }
            }
        });
    }
    // SAFETY: passes this call's own arguments to the next hook unchanged.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}
fn hook(queue: mpsc::SyncSender<Mouse>, quit: Arc<AtomicBool>) -> Option<JoinHandle<()>> {
    let (ready, installed) = mpsc::sync_channel(1);
    let flag = quit.clone();
    let thread = thread::Builder::new()
        .name("advice-hook".into())
        .spawn(move || {
            // SAFETY: a null name yields this executable's module, which
            // outlives the hook. on_mouse matches HOOKPROC.
            let hook = unsafe {
                let module = GetModuleHandleW(PCWSTR::null()).ok().map(Into::into);
                SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), module, 0)
            };
            let Ok(hook) = hook else {
                let _ = ready.send(false);
                return;
            };
            SINK.with(|sink| *sink.borrow_mut() = Some(queue));
            let _ = ready.send(true);
            let mut message = MSG::default();
            while !flag.load(Relaxed) {
                // SAFETY: no handles are waited on and `message` is a valid
                // MSG. The system delivers hook calls inside these two.
                unsafe {
                    MsgWaitForMultipleObjectsEx(None, 100, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
                    while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {}
                }
            }
            // SAFETY: `hook` was installed above by this thread and is
            // removed exactly once.
            let _ = unsafe { UnhookWindowsHookEx(hook) };
            SINK.with(|sink| sink.borrow_mut().take());
        })
        .ok()?;
    if installed.recv_timeout(Duration::from_secs(2)) == Ok(true) {
        return Some(thread);
    }
    quit.store(true, Relaxed);
    let _ = thread.join();
    None
}

/// Identify the window together with its process. Windows can reuse a HWND.
fn top_window(pt: POINT) -> Option<(HWND, u32)> {
    // SAFETY: handle queries only. Null and stale handles give null or zero.
    let (root, process) = unsafe {
        let root = GetAncestor(WindowFromPoint(pt), GA_ROOT);
        let mut process = 0u32;
        GetWindowThreadProcessId(root, Some(&mut process));
        (root, process)
    };
    // SAFETY: returns this process's id.
    if root.is_invalid() || process == 0 || process == unsafe { GetCurrentProcessId() } {
        return None;
    }
    Some((root, process))
}
fn allowed(
    config: &Config,
    root: HWND,
    process: u32,
    known: &mut HashMap<(isize, u32), Option<Program>>,
) -> Option<Program> {
    if known.len() > 64 {
        known.clear();
    }
    let program = known
        .entry((root.0 as isize, process))
        .or_insert_with(|| click_watch::owner(root))
        .clone()?;
    config
        .apps
        .contains(&program.file.to_lowercase())
        .then_some(program)
}
/// What was read, with login values blacked out and every text cut.
fn masked(guard: &Guard, mut seen: rules::Seen) -> rules::Seen {
    seen.name = guard.fit(&seen.name, 200);
    seen.link = seen.link.map(|link| guard.fit(&link, 600));
    seen.selection = guard.fit(&seen.selection, 4000);
    seen.document = guard.fit(&seen.document, 6000);
    seen.title = guard.fit(&seen.title, 200);
    seen.labels = seen
        .labels
        .iter()
        .map(|label| guard.fit(label, 120))
        .collect();
    seen
}
/// What makes a card the same card: the window, what was found, and the
/// text selected, the link opened or the step pressed. Clicks elsewhere in
/// the same mail give the same card, which is not shown twice.
fn key(seen: &rules::Seen, review: &rules::Review) -> String {
    let found: Vec<&str> = review.findings.iter().map(|f| f.rule).collect();
    let what = if seen.drag {
        seen.selection.clone()
    } else {
        let step = found.iter().any(|rule| rule.starts_with("action_"));
        format!(
            "{}\u{1}{}",
            seen.link.as_deref().unwrap_or_default(),
            if step { seen.name.as_str() } else { "" }
        )
    };
    // The duplicate cache never retains selected text, titles or links.
    let mut digest = Sha256::new();
    for part in [seen.title.as_str(), &what, &found.join(",")] {
        digest.update(part.as_bytes());
        digest.update([0]);
    }
    hex::encode(digest.finalize())
}

// A choice is closed over the verified session. No implicit switch to a
// second provider on failure. Both tickets cancel on drop.
enum Reviewer {
    Factor(AppHandle, u64),
    Claude(Arc<Adviser>),
}
#[derive(Default)]
struct Ticket {
    _factor: Option<factor::Ticket>,
    _claude: Option<Asked>,
}
impl Reviewer {
    fn of(window: &Webview, generation: u64, model: &str) -> Option<Arc<Self>> {
        match model {
            "factor" => Some(Arc::new(Self::Factor(
                window.app_handle().clone(),
                generation,
            ))),
            "" => None,
            _ => {
                Adviser::of(window, generation, model).map(|a| Arc::new(Self::Claude(Arc::new(a))))
            }
        }
    }
    fn label(&self) -> &'static str {
        match self {
            Self::Factor(..) => "FACTOR",
            Self::Claude(_) => "Claude Code",
        }
    }
    fn connected(&self) -> bool {
        match self {
            Self::Factor(app, generation) => app
                .try_state::<Accounts>()
                .is_some_and(|a| a.generation() == Ok(*generation)),
            Self::Claude(a) => a.connected(),
        }
    }
    fn ask(
        &self,
        selection: Zeroizing<String>,
        done: impl FnOnce(Result<String, String>) + Send + 'static,
    ) -> Ticket {
        match self {
            Self::Factor(app, generation) => Ticket {
                _factor: Some(factor::ask(app.clone(), *generation, selection, done)),
                ..Ticket::default()
            },
            Self::Claude(agent) => {
                let question = Adviser::selection(&selection);
                Ticket {
                    _claude: Some(agent.ask(question, done)),
                    ..Ticket::default()
                }
            }
        }
    }
}

/// Text for the current card only, released on hide, revoke, or logout.
struct Open {
    turn: u64,
    revision: Arc<()>,
    asks: Option<(Arc<Reviewer>, Zeroizing<String>)>,
    asked: Option<Ticket>,
}

type Live = Box<dyn Fn() -> bool + Send>;
struct Work {
    app: AppHandle,
    config: Arc<Mutex<Config>>,
    quit: Arc<AtomicBool>,
    presses: mpsc::Receiver<Mouse>,
    live: Live,
    guard: Guard,
}
impl Work {
    fn current(&self, revision: &Arc<()>) -> bool {
        !self.quit.load(Relaxed)
            && (self.live)()
            && self
                .config
                .lock()
                .is_ok_and(|c| Arc::ptr_eq(&c.revision, revision))
    }
    fn permits(&self, program: &Program) -> bool {
        !self.quit.load(Relaxed)
            && (self.live)()
            && self
                .config
                .lock()
                .is_ok_and(|config| config.apps.contains(&program.file.to_lowercase()))
    }
}
fn work(job: Work) {
    // SAFETY: COM for UI Automation on this thread alone; uninitialised
    // below only when this call succeeded.
    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
    let reader = read::Reader::open();
    let mut card = card::Card::find(&job.app);
    let mut known = HashMap::new();
    let mut recent: Vec<(String, Instant)> = vec![];
    let (tell, told) = mpsc::channel::<(u64, Result<String, String>)>();
    let (mut turn, mut open) = (0u64, None::<Open>);
    let (mut down, mut swallow, mut pending_row) = (None::<Mouse>, false, None::<u64>);
    let mut checked = Instant::now();
    while !job.quit.load(Relaxed) {
        let now = Instant::now();
        if now.duration_since(checked) >= Duration::from_secs(1) {
            checked = now;
            if !(job.live)() {
                break;
            }
        }
        if card.expired(now) || open.as_ref().is_some_and(|o| !job.current(&o.revision)) {
            card.hide(&job.app);
            open = None;
        }
        for (asked, answer) in told.try_iter() {
            if open
                .as_ref()
                .is_some_and(|o| o.turn == asked && job.current(&o.revision))
            {
                card.answer(&job.app, answer);
            }
        }
        let first = match job.presses.recv_timeout(Duration::from_millis(150)) {
            Ok(first) => first,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        // Presses that queued up while the last review ran: only the newest
        // gesture is read.
        let mut gesture: Option<(Mouse, Mouse)> = None;
        for mouse in std::iter::once(first).chain(job.presses.try_iter()) {
            match mouse.press {
                Press::Down | Press::Right => {
                    let on_card = card.contains(mouse.pt);
                    pending_row = None;
                    if on_card && mouse.press == Press::Down && card.on_row(mouse.pt) {
                        pending_row = open
                            .as_ref()
                            .filter(|o| job.current(&o.revision) && card.asks(Instant::now()))
                            .map(|o| o.turn);
                        (swallow, down) = (true, None);
                        continue;
                    }
                    if card.visible() && (on_card || !card.pinned()) {
                        // A press on the card closes it and goes no further.
                        card.hide(&job.app);
                        open = None;
                        if on_card {
                            swallow = mouse.press == Press::Down;
                            down = None;
                            continue;
                        }
                    }
                    down = (mouse.press == Press::Down).then_some(mouse);
                }
                Press::Up => {
                    if std::mem::take(&mut swallow) {
                        // A full click on the rendered button of this same card.
                        if let Some(id) = pending_row.take() {
                            if let Some(open) = open.as_mut().filter(|o| {
                                o.turn == id
                                    && card.asks(Instant::now())
                                    && card.on_row(mouse.pt)
                                    && job.current(&o.revision)
                            }) {
                                if let Some((adviser, question)) = open.asks.take() {
                                    let (asked, tell) = (open.turn, tell.clone());
                                    open.asked = Some(adviser.ask(question, move |answer| {
                                        let _ = tell.send((asked, answer));
                                    }));
                                    card.tell(&job.app, card::Opinion::Asking);
                                }
                            }
                        }
                        continue;
                    }
                    if let Some(start) = down.take() {
                        gesture = Some((start, mouse));
                    }
                }
            }
        }
        let (Some((start, end)), Some(reader)) = (gesture, reader.as_ref()) else {
            continue;
        };
        let config = job.config.lock().map(|c| c.clone()).unwrap_or_default();
        let Some((root, process)) = top_window(end.pt) else {
            continue;
        };
        let Some(program) = allowed(&config, root, process, &mut known) else {
            continue;
        };
        let drag = (end.pt.x - start.pt.x)
            .abs()
            .max((end.pt.y - start.pt.y).abs())
            >= DRAG;
        if drag && top_window(start.pt) != Some((root, process)) {
            continue;
        }
        // The program updates its selection and its reading pane first.
        thread::sleep(Duration::from_millis(if drag { 60 } else { 250 }));
        if !job.permits(&program) || top_window(end.pt) != Some((root, process)) {
            continue;
        }
        let Some(seen) = reader.read(end.pt, drag, root) else {
            continue;
        };
        let seen = masked(&job.guard, seen);
        let review = rules::review(&seen, &config.rules);
        let asks = config
            .adviser
            .as_ref()
            .filter(|a| a.connected())
            .and_then(|a| opinion::question(&seen).map(|text| (a.clone(), text)));
        if (!rules::worth(&review, &seen, config.always) && asks.is_none())
            || !job.current(&config.revision)
            || !job.permits(&program)
            || top_window(end.pt) != Some((root, process))
        {
            continue;
        }
        let now = Instant::now();
        recent.retain(|(_, at)| now.duration_since(*at) < AGAIN);
        let key = key(&seen, &review);
        if recent.iter().any(|(k, _)| *k == key) {
            continue;
        }
        recent.push((key, now));
        turn += 1;
        let row = asks.as_ref().map(|(a, _)| a.label());
        open = Some(Open {
            turn,
            revision: config.revision,
            asks,
            asked: None,
        });
        card.show(&job.app, end.pt, review, &program.name, row);
    }
    drop(open);
    card.hide(&job.app);
    job.quit.store(true, Relaxed);
    drop(reader);
    if com {
        // SAFETY: balances the successful CoInitializeEx above, after the
        // reader that used COM is gone.
        unsafe { CoUninitialize() };
    }
}

/// What the card shows for an answer, or for none.
fn said(answer: Result<String, String>, review: &mut rules::Review) -> card::Opinion {
    match answer {
        Ok(text) => match opinion::Decision::parse(&text) {
            Some(decision) => {
                decision.apply(review);
                card::Opinion::Answer {
                    lines: decision.opinion(),
                }
            }
            None => card::Opinion::Failed {
                why: opinion::failure(""),
            },
        },
        Err(code) => card::Opinion::Failed {
            why: opinion::failure(&code),
        },
    }
}

async fn trial(
    window: &Webview,
    generation: u64,
    model: &str,
    seen: &rules::Seen,
    review: &mut rules::Review,
) -> card::Opinion {
    let Some(text) = opinion::question(seen) else {
        return card::Opinion::Failed {
            why: "민감한 정보가 있거나 범위를 벗어나 PC에서만 검토했습니다.",
        };
    };
    let Some(adviser) = Reviewer::of(window, generation, model).filter(|a| a.connected()) else {
        return card::Opinion::Failed {
            why: "선택한 모델의 연결을 확인해 주세요. 글을 보내지 않았습니다.",
        };
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    let _ticket = adviser.ask(text, move |r| {
        let _ = tx.send(r);
    });
    let result = tokio::time::timeout(Duration::from_secs(95), rx).await;
    match result {
        Ok(Ok(answer)) => said(answer, review),
        _ => card::Opinion::Failed {
            why: "모델 응답을 받지 못해 PC 결과만 표시합니다.",
        },
    }
}

struct Watcher {
    generation: u64,
    config: Arc<Mutex<Config>>,
    quit: Arc<AtomicBool>,
    hook: JoinHandle<()>,
    worker: JoinHandle<()>,
}
impl Watcher {
    fn begin(app: &AppHandle, generation: u64, config: Config, live: Live) -> Option<Self> {
        let quit = Arc::new(AtomicBool::new(false));
        let (queue, presses) = mpsc::sync_channel(64);
        let hook = hook(queue, quit.clone())?;
        let config = Arc::new(Mutex::new(config));
        let job = Work {
            app: app.clone(),
            config: config.clone(),
            quit: quit.clone(),
            presses,
            live,
            guard: logins::guard(app),
        };
        let worker = thread::Builder::new()
            .name("advice-read".into())
            .spawn(move || work(job));
        let Ok(worker) = worker else {
            quit.store(true, Relaxed);
            let _ = hook.join();
            return None;
        };
        Some(Self {
            generation,
            config,
            quit,
            hook,
            worker,
        })
    }
    fn alive(&self) -> bool {
        !self.quit.load(Relaxed) && !self.worker.is_finished()
    }
    fn end(self) {
        self.quit.store(true, Relaxed);
        let _ = self.hook.join();
        let _ = self.worker.join();
    }
}
static ACTIVE: LazyLock<Mutex<Option<Watcher>>> = LazyLock::new(Mutex::default);

fn watching(generation: u64) -> bool {
    ACTIVE.lock().is_ok_and(|active| {
        active
            .as_ref()
            .is_some_and(|w| w.generation == generation && w.alive())
    })
}
fn start(app: &AppHandle, generation: u64, config: Config, live: Live) -> Result<bool, String> {
    let mut active = ACTIVE.lock().map_err(|_| "메티스라이브 상태 오류")?;
    if !live() {
        return Err("로그인 상태를 확인해 주세요.".into());
    }
    if let Some(w) = active
        .as_ref()
        .filter(|w| w.generation == generation && w.alive())
    {
        *w.config.lock().map_err(|_| "메티스라이브 상태 오류")? = config;
        return Ok(true);
    }
    if let Some(old) = active.take() {
        old.end();
    }
    if config.apps.is_empty() {
        card::close(app);
        return Ok(false);
    }
    card::ensure(app).ok_or("메티스라이브 카드를 만들지 못했습니다.")?;
    *active = Watcher::begin(app, generation, config, live);
    Ok(active.is_some())
}
/// Ends the watch and closes its card. Called on 끄기 and when the
/// workspace window goes, so no hidden card keeps FACTOR running.
pub(crate) fn stop(app: &AppHandle) {
    if let Ok(mut active) = ACTIVE.lock() {
        if let Some(old) = active.take() {
            old.end();
        }
    }
    card::close(app);
}

/// The programs with a window open now, other than FACTOR, each once.
fn open_apps() -> Vec<Program> {
    unsafe extern "system" fn each(window: HWND, found: LPARAM) -> BOOL {
        // SAFETY: `found` is the Vec passed by open_apps below, alive for
        // the whole enumeration.
        let found = unsafe { &mut *(found.0 as *mut Vec<HWND>) };
        // SAFETY: handle queries only.
        let shown = unsafe {
            IsWindowVisible(window).as_bool()
                && GetWindowTextLengthW(window) > 0
                && GetWindowLongPtrW(window, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 == 0
        };
        if shown && found.len() < 400 {
            found.push(window);
        }
        BOOL::from(true)
    }
    let mut windows: Vec<HWND> = vec![];
    // SAFETY: the callback only reads its windows and writes the Vec, which
    // outlives the call.
    let _ = unsafe { EnumWindows(Some(each), LPARAM(&raw mut windows as isize)) };
    // SAFETY: returns this process's id.
    let own = unsafe { GetCurrentProcessId() };
    let mut out: Vec<Program> = vec![];
    for window in windows {
        let mut process = 0u32;
        // SAFETY: handle query only.
        unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
        if process == 0 || process == own {
            continue;
        }
        if let Some(program) = click_watch::owner(window) {
            if !out
                .iter()
                .any(|p| p.file.eq_ignore_ascii_case(&program.file))
            {
                out.push(program);
            }
        }
        if out.len() >= 40 {
            break;
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// 설정 › 메티스라이브. Cloud builds only, from the workspace window, under
/// the login in use.
#[tauri::command]
pub async fn advice_watch(
    window: Webview,
    generation: u64,
    request: Request,
) -> Result<Reply, String> {
    let profile = crate::profile(&window)?;
    if profile.track != "cloud" {
        return Err("이 버전에서는 메티스라이브를 쓸 수 없습니다.".into());
    }
    let scope = window
        .state::<Accounts>()
        .schedule_scope(Some(generation))?;
    let app = window.app_handle().clone();
    let claude = Adviser::of(&window, generation, "").is_some_and(|a| {
        if matches!(&request, Request::Apps {}) ||
            matches!(&request, Request::Start { opinion:true, model,.. } if model!="factor" && !a.connected()) ||
            matches!(&request, Request::Check { model:Some(model),.. } if model!="factor") {a.refresh();}
        a.connected()
    });
    match request {
        Request::Start {
            apps,
            domains,
            always,
            opinion,
            model,
        } => {
            let mut config = Config::of(&apps, &domains, always)?;
            if opinion {
                config.adviser = Reviewer::of(&window, generation, &model);
            }
            let accounts = app.clone();
            let live: Live = Box::new(move || {
                accounts
                    .try_state::<Accounts>()
                    .is_some_and(|a| a.generation() == Ok(generation))
            });
            Ok(Reply {
                watching: start(&app, generation, config, live)?,
                claude,
                ..Reply::default()
            })
        }
        Request::Stop {} => {
            stop(&app);
            Ok(Reply {
                claude,
                ..Reply::default()
            })
        }
        Request::Status {} => Ok(Reply {
            watching: watching(generation),
            settings_key: Some(settings_key(&scope)),
            claude,
            ..Reply::default()
        }),
        Request::Apps {} => Ok(Reply {
            watching: watching(generation),
            apps: Some(open_apps()),
            claude,
            ..Reply::default()
        }),
        Request::Check {
            text,
            domains,
            model,
        } => {
            let rules = rules::Rules {
                domains: self::domains(&domains)?,
            };
            let guard = logins::guard(&app);
            let seen = rules::Seen {
                drag: true,
                selection: guard.fit(&text, CHECK),
                ..rules::Seen::default()
            };
            let mut review = rules::review(&seen, &rules);
            let opinion = match model {
                Some(ref model) => {
                    Some(trial(&window, generation, model, &seen, &mut review).await)
                }
                None => None,
            };
            window
                .state::<Accounts>()
                .schedule_scope(Some(generation))?;
            Ok(Reply {
                watching: watching(generation),
                review: Some(review),
                opinion,
                claude,
                ..Reply::default()
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advice_opt_in_belongs_to_one_account() {
        let key = settings_key("issuer-and-user-a");
        assert_eq!(key, settings_key("issuer-and-user-a"));
        assert_ne!(key, settings_key("issuer-and-user-b"));
        assert_eq!(key.len(), 64);
        assert!(key.bytes().all(|b| b.is_ascii_hexdigit()));
    }

    #[test]
    fn the_allow_list_takes_executable_file_names_only() {
        assert_eq!(app_name(" OUTLOOK.EXE "), Some("outlook.exe".into()));
        assert_eq!(app_name("msedge.exe"), Some("msedge.exe".into()));
        for bad in [
            "",
            ".exe",
            "outlook",
            "C:\\Program Files\\outlook.exe",
            "../a.exe",
            "a\u{7}.exe",
            "notes.txt",
        ] {
            assert_eq!(app_name(bad), None, "{bad:?}");
        }
        let many: Vec<String> = (0..21).map(|i| format!("a{i}.exe")).collect();
        assert!(Config::of(&many, &[], false).is_err());
        let config = Config::of(
            &[
                "Outlook.exe".into(),
                "OUTLOOK.EXE".into(),
                "chrome.exe".into(),
            ],
            &["www.Example.com".into(), "example.com".into()],
            true,
        )
        .unwrap();
        assert_eq!(config.apps, vec!["outlook.exe", "chrome.exe"]);
        assert_eq!(config.rules.domains, vec!["example.com"]);
        assert!(config.always);
    }

    #[test]
    fn an_answer_is_shown_as_lines_and_a_failure_as_what_to_do() {
        let mut review = rules::review(&rules::Seen::default(), &rules::Rules::default());
        let ok = serde_json::json!({"intent":"notice","signals":[],"reason":"안내문","check":"표현 확인","next":"전화 확인"});
        assert!(
            matches!(said(Ok(ok.to_string()),&mut review),card::Opinion::Answer{lines} if lines.len()==3)
        );
        for none in [Ok(" \n".into()), Err("AGENT_CHAT_BROKEN".into())] {
            assert!(matches!(
                said(none, &mut review),
                card::Opinion::Failed { .. }
            ));
        }
        // An older page sends neither word and gets no row.
        let start = serde_json::json!({"kind":"start","apps":[],"domains":[],"always":false});
        assert!(matches!(
            serde_json::from_value(start).unwrap(),
            Request::Start { opinion: false, model, .. } if model.is_empty()
        ));
    }

    #[test]
    fn the_text_reviewer_never_accepts_media() {
        for key in ["png", "image", "audio", "video", "screenshot", "frame"] {
            let unknown = serde_json::json!({"kind":key, "model":"factor"});
            let mut check = serde_json::json!({"kind":"check", "text":"확인", "domains":[]});
            check[key] = serde_json::json!("not allowed");
            assert!(serde_json::from_value::<Request>(unknown).is_err());
            assert!(serde_json::from_value::<Request>(check).is_err());
        }
    }

    #[test]
    fn company_domains_are_plain_host_names() {
        assert_eq!(domain_name("Example.co.kr"), Some("example.co.kr".into()));
        for bad in [
            "seohan",
            "http://example.com",
            "a..com",
            ".example.com",
            "서한.com",
            "a b.com",
        ] {
            assert_eq!(domain_name(bad), None, "{bad:?}");
        }
        assert!(domains(&vec!["a.com".to_string(); 11]).is_err());
    }

    #[test]
    fn masking_blacks_out_login_values_in_everything_read() {
        let guard = logins::fixture(&[("worker01", "S3cret-pass!")]);
        let seen = masked(
            &guard,
            rules::Seen {
                drag: true,
                name: "worker01".into(),
                selection: "id worker01 pw S3cret-pass! 입니다".into(),
                labels: vec!["S3cret-pass!".into()],
                ..rules::Seen::default()
            },
        );
        for text in [&seen.name, &seen.selection, &seen.labels[0]] {
            assert!(
                !text.contains("worker01") && !text.contains("S3cret-pass!"),
                "{text}"
            );
        }
    }

    #[test]
    fn the_same_card_for_the_same_place_is_one_card() {
        let seen = rules::Seen {
            title: "메일".into(),
            role: "link".into(),
            name: "공지".into(),
            link: Some("https://x.example/a".into()),
            ..rules::Seen::default()
        };
        let review = rules::review(&seen, &rules::Rules::default());
        let other = rules::Seen {
            link: Some("https://y.example/b".into()),
            ..rules::Seen {
                title: "메일".into(),
                role: "link",
                name: "공지".into(),
                ..rules::Seen::default()
            }
        };
        assert_eq!(key(&seen, &review), key(&seen, &review));
        assert_ne!(key(&seen, &review), key(&other, &review));
        // Two clicks on different text of one mail with the same finding.
        let body = |name: &str| rules::Seen {
            title: "견적 요청 - 메일".into(),
            role: "text",
            name: name.into(),
            document: "결제 계좌가 변경되었습니다".into(),
            ..rules::Seen::default()
        };
        let found = rules::review(&body("첫 줄"), &rules::Rules::default());
        assert_eq!(found.findings[0].rule, "account_change");
        assert_eq!(key(&body("첫 줄"), &found), key(&body("둘째 줄"), &found));
    }
}

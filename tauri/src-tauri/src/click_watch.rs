//! Click labels for a work recording. Between `start` and `stop` a low-level
//! mouse hook reports where a button went down, and UI Automation names the
//! control under that point, gives its automation id and, for a control on a
//! web page, the address of that page. A watch covers the one window being
//! recorded and says which program owns it, or the whole PC: every window of
//! the other programs but the shell's, each press with its program. Typed values,
//! keystrokes, selections and the clipboard are never read. Nothing is
//! written to disk and undrained events die with the watcher. The watcher
//! ends itself when its window closes, its time is used up, nobody drains it
//! or the login it was started under is over.
use crate::{
    factor_auth::Accounts,
    logins::{self, Guard},
    policy, skills,
};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    ffi::c_void,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering::Relaxed},
        mpsc, Arc, LazyLock, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{Manager, Webview};
use windows::core::{w, BOOL, BSTR, PCWSTR, PWSTR};
use windows::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
    System::{
        Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
        LibraryLoader::GetModuleHandleW,
        Threading::{
            GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
    UI::{
        Accessibility::{
            CUIAutomation8, IUIAutomation2, IUIAutomationCacheRequest, IUIAutomationElement,
            IUIAutomationTreeWalker, IUIAutomationValuePattern, UIA_AutomationIdPropertyId,
            UIA_ButtonControlTypeId, UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId,
            UIA_ControlTypePropertyId, UIA_CustomControlTypeId, UIA_DataItemControlTypeId,
            UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_GroupControlTypeId,
            UIA_HeaderItemControlTypeId, UIA_HyperlinkControlTypeId, UIA_ImageControlTypeId,
            UIA_ListItemControlTypeId, UIA_MenuItemControlTypeId, UIA_PaneControlTypeId,
            UIA_RadioButtonControlTypeId, UIA_SpinnerControlTypeId, UIA_SplitButtonControlTypeId,
            UIA_TabItemControlTypeId, UIA_TextControlTypeId, UIA_TreeItemControlTypeId,
            UIA_ValuePatternId, UIA_WindowControlTypeId, UIA_CONTROLTYPE_ID,
        },
        WindowsAndMessaging::{
            CallNextHookEx, GetAncestor, GetClassNameW, GetForegroundWindow, GetWindow,
            GetWindowLongPtrW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsWindow,
            IsWindowVisible, MsgWaitForMultipleObjectsEx, PeekMessageW, SetWindowsHookExW,
            UnhookWindowsHookEx, WindowFromPoint, GA_ROOT, GWL_EXSTYLE, GWL_STYLE, GW_OWNER,
            HC_ACTION, MSG, MSLLHOOKSTRUCT, MWMO_INPUTAVAILABLE, PM_REMOVE, QS_ALLINPUT,
            WH_MOUSE_LL, WM_LBUTTONDOWN, WM_RBUTTONDOWN, WS_CAPTION, WS_CHILD, WS_EX_APPWINDOW,
            WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
        },
    },
};

const QUEUE: usize = 200;
// Text limits are UTF-16 units, the unit the renderer checks them in.
const NAME: usize = 40;
const HINT: usize = 24;
const TITLE: usize = 80;
const FILE: usize = 64;
const PRODUCT: usize = 60;
const SILENCE: Duration = Duration::from_secs(6);
const LIMIT: Duration = Duration::from_secs(11 * 60);
const ALLOWED: Duration = Duration::from_secs(3 * 11 * 60);
const POLL: Duration = Duration::from_millis(500);
const UIA_WAIT: u32 = 500;
// Deeper than any page measured. A walk that does not end by then gives no
// address.
const HOPS: usize = 64;
const STARTS: usize = 16;
const WINDOW: Duration = Duration::from_secs(10 * 60);
const SPARE: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Start { source: String },
    Drain {},
    Pause {},
    Resume {},
    Stop {},
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    watching: bool,
    events: Vec<Event>,
    /// The owner of the recorded window, in the first drain of a watch.
    #[serde(skip_serializing_if = "Option::is_none")]
    program: Option<Program>,
}
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Program {
    pub(crate) file: String,
    pub(crate) name: String,
}
#[derive(Serialize, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    Click {
        age_ms: u64,
        role: &'static str,
        name: String,
        hint: String,
        x: Option<f64>,
        y: Option<f64>,
        button: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        address: Option<String>,
        /// The program pressed in, when the whole PC is watched.
        #[serde(skip_serializing_if = "Option::is_none")]
        program: Option<Program>,
    },
    Screen {
        age_ms: u64,
        name: String,
    },
}

/// Chromium labels a captured window track `window:<HWND>:<n>`.
fn handle(source: &str) -> Option<isize> {
    let mut parts = source.strip_prefix("window:")?.split(':');
    let (id, index) = (parts.next()?, parts.next()?);
    let digits = |s: &str| !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit());
    if parts.next().is_some() || !digits(id) || !digits(index) {
        return None;
    }
    id.parse().ok().filter(|h| *h != 0)
}
fn squeeze(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}
/// A mail address, a link or a file path.
fn located(text: &str) -> bool {
    let drive =
        |w: &[u8]| w[0].is_ascii_alphabetic() && w[1] == b':' && matches!(w[2], b'\\' | b'/');
    text.contains(['@', '＠'])
        || text.contains("://")
        || text.contains("\\\\")
        || text.as_bytes().windows(3).any(drive)
}
/// A letter or digit drawn as a mark: a modifier, letterlike, enclosed or
/// dingbat form. On its own it is an icon, such as ⓘ, and not a caption.
fn emblem(c: char) -> bool {
    matches!(c, '\u{2b0}'..='\u{2ff}' | '\u{2100}'..='\u{214f}' | '\u{2460}'..='\u{24ff}' | '\u{2776}'..='\u{2793}' | '\u{3200}'..='\u{32ff}' | '\u{1f100}'..='\u{1f1ff}')
}
/// A glyph drawn as an icon beside a caption, such as the three bars in front
/// of a menu name. Private-use characters are icon-font glyphs.
fn icon(c: char) -> bool {
    matches!(c, '\u{2190}'..='\u{21ff}' | '\u{2261}' | '\u{22ee}'..='\u{22f1}' | '\u{2300}'..='\u{23ff}' | '\u{25a0}'..='\u{25ff}' | '\u{2600}'..='\u{2775}' | '\u{2794}'..='\u{27bf}' | '\u{2900}'..='\u{297f}' | '\u{2b00}'..='\u{2bff}' | '\u{e000}'..='\u{f8ff}' | '\u{fe00}'..='\u{fe0f}' | '\u{1f000}'..='\u{1f0ff}' | '\u{1f200}'..='\u{1faff}' | '\u{f0000}'..='\u{10ffff}')
}
/// A caption as it reads: runs of white space joined, an icon in front of or
/// behind it left out. Replaying a step compares captions in this form.
pub(crate) fn shown(raw: &str) -> String {
    squeeze(raw)
        .trim_matches(|c: char| icon(c) || c.is_whitespace())
        .to_string()
}
/// A control label fit to show and store. Text that looks like personal or
/// business data becomes empty; it is never shortened into a fragment. So
/// does text with no letter and no digit, which is an icon glyph or a mark.
/// An icon in front of or behind the caption is left out of it.
fn label(raw: &str, max: usize) -> String {
    let text = shown(raw);
    let (mut run, mut longest, mut digits) = (0, 0, 0);
    for c in text.chars() {
        if c.is_numeric() {
            run += 1;
            digits += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }
    if text.encode_utf16().count() > max
        || !text.chars().any(|c| c.is_alphanumeric() && !emblem(c))
        || raw
            .chars()
            .any(|c| policy::hidden(c) || (c.is_control() && !c.is_whitespace()))
        || located(&text)
        || longest >= 4
        || digits >= 6
    {
        return String::new();
    }
    text
}
/// A window title fit to show as a screen header. One that carries a mail
/// address, a link or a file path becomes empty; a long one is cut.
fn title(raw: &str) -> String {
    let shown: String = raw
        .chars()
        .filter(|c| !policy::hidden(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let text = squeeze(&shown);
    if located(&text) {
        return String::new();
    }
    let mut units = 0;
    let cut: String = text
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= TITLE
        })
        .collect();
    cut.trim_end().into()
}
/// An automation id fit to keep, under the rule of the store.
fn ident(raw: &str) -> Option<String> {
    skills::ident(raw).then(|| raw.into())
}
/// The address of a page as it is recorded: scheme, host, port and path of an
/// http or https page. A query and a fragment are not sent. An address with
/// user info, of another scheme or longer than the store takes is left out.
fn page(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw).ok()?;
    let open = matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none();
    let text = url.origin().ascii_serialization() + url.path();
    (open && skills::address(&text)).then_some(text)
}
/// A program as it is recorded: the file name of its executable and the
/// description in its version resource. Where that is missing or too long
/// the file name without its extension stands in.
fn program(path: &str, description: &str) -> Option<Program> {
    let file = path.rsplit(['\\', '/']).next().unwrap_or_default();
    let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
    let fits = |text: &str, most: usize| {
        !text.trim().is_empty()
            && text.encode_utf16().count() <= most
            && !text.chars().any(|c| c.is_control() || policy::hidden(c))
    };
    let name = [squeeze(description), stem.into()]
        .into_iter()
        .find(|name| fits(name, PRODUCT))?;
    (fits(file, FILE) && !file.contains(':')).then(|| Program {
        file: file.into(),
        name,
    })
}
/// Text that spells a sign-in id or a password of the logins file is dropped
/// whole, like other private text.
fn unheld(guard: &Guard, text: String) -> String {
    if guard.holds(&text) {
        String::new()
    } else {
        text
    }
}
fn role(control: UIA_CONTROLTYPE_ID) -> &'static str {
    const ROLES: [(UIA_CONTROLTYPE_ID, &str); 15] = [
        (UIA_ButtonControlTypeId, "button"),
        (UIA_SplitButtonControlTypeId, "button"),
        (UIA_HyperlinkControlTypeId, "link"),
        (UIA_MenuItemControlTypeId, "menu"),
        (UIA_TabItemControlTypeId, "tab"),
        (UIA_CheckBoxControlTypeId, "check"),
        (UIA_RadioButtonControlTypeId, "radio"),
        (UIA_ComboBoxControlTypeId, "combo"),
        (UIA_EditControlTypeId, "edit"),
        (UIA_SpinnerControlTypeId, "edit"),
        (UIA_TreeItemControlTypeId, "tree"),
        (UIA_HeaderItemControlTypeId, "header"),
        (UIA_ListItemControlTypeId, "item"),
        (UIA_DataItemControlTypeId, "item"),
        (UIA_TextControlTypeId, "text"),
    ];
    if control == UIA_ImageControlTypeId {
        return "text";
    }
    ROLES
        .iter()
        .find(|(id, _)| *id == control)
        .map_or("other", |(_, name)| name)
}
#[derive(Debug, PartialEq)]
struct Label {
    role: &'static str,
    name: String,
    hint: String,
    id: Option<String>,
    address: Option<String>,
}
impl Label {
    fn cleared(self, guard: &Guard) -> Self {
        Self {
            role: self.role,
            name: unheld(guard, self.name),
            hint: unheld(guard, self.hint),
            id: self.id.filter(|id| !guard.holds(id)),
            address: self.address.filter(|address| !guard.holds(address)),
        }
    }
}
/// `name` may become a step without review, so only controls that carry a
/// caption get one. Row and plain text is often a vendor or a person: it is
/// passed as `hint` for the reviewer to choose. Containers give nothing.
fn outcome(control: UIA_CONTROLTYPE_ID, secret: bool, raw: &str) -> Label {
    let role = if secret { "password" } else { role(control) };
    let (name, hint) = match role {
        "password" | "other" => (String::new(), String::new()),
        "item" | "text" => (String::new(), label(raw, HINT)),
        _ => (label(raw, NAME), String::new()),
    };
    Label {
        role,
        name,
        hint,
        id: None,
        address: None,
    }
}
fn ratio(frame: RECT, pt: POINT) -> Option<(f64, f64)> {
    let (width, height) = (frame.right - frame.left, frame.bottom - frame.top);
    if width <= 0 || height <= 0 {
        return None;
    }
    let part = |at: i32, size: i32| (f64::from(at) / f64::from(size) * 10000.0).round() / 10000.0;
    let (x, y) = (
        part(pt.x - frame.left, width),
        part(pt.y - frame.top, height),
    );
    ((0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y)).then_some((x, y))
}

enum Seen {
    Click {
        found: Label,
        place: Option<(f64, f64)>,
        right: bool,
        program: Option<Program>,
    },
    Screen(String),
}
#[derive(Default)]
struct Buffer(VecDeque<(Instant, Seen)>);
impl Buffer {
    fn push(&mut self, at: Instant, seen: Seen) {
        if self.0.len() >= QUEUE {
            self.0.pop_front();
        }
        self.0.push_back((at, seen));
    }
    fn drain(&mut self, now: Instant) -> Vec<Event> {
        self.0
            .drain(..)
            .map(|(at, seen)| {
                let age_ms = now.saturating_duration_since(at).as_millis() as u64;
                match seen {
                    Seen::Click {
                        found,
                        place,
                        right,
                        program,
                    } => Event::Click {
                        age_ms,
                        role: found.role,
                        name: found.name,
                        hint: found.hint,
                        x: place.map(|p| p.0),
                        y: place.map(|p| p.1),
                        button: if right { "right" } else { "left" },
                        id: found.id,
                        address: found.address,
                        program,
                    },
                    Seen::Screen(name) => Event::Screen { age_ms, name },
                }
            })
            .collect()
    }
}

/// The source of a watch over the whole PC.
const DESKTOP: &str = "desktop";
/// The recorded window and the UI thread that made it, or the whole PC,
/// which has neither.
#[derive(Clone, Copy)]
struct Scope {
    window: isize,
    thread: u32,
}
impl Scope {
    const WHOLE: Self = Self {
        window: 0,
        thread: 0,
    };
    fn whole(self) -> bool {
        self.window == 0
    }
    fn hwnd(self) -> HWND {
        HWND(self.window as *mut c_void)
    }
}
/// Unpaused watch time counted against one window, and when it last grew.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Used {
    target: isize,
    watched: Duration,
    seen: Instant,
}
/// What the renderer may ask of this process, whoever is logged in. Any
/// `WINDOW` admits at most `STARTS` start requests, and one for a window
/// that cannot be watched counts too. One watcher runs for `LIMIT`, a little
/// longer than a recording. The watch time of one window adds up over its
/// watchers to `ALLOWED`, so three recordings in a row are watched in full.
/// It comes back while that window is not watched, `LIMIT` of it in each
/// `WINDOW`, and a start needs `SPARE` of it left.
#[derive(Default)]
struct Budget {
    starts: VecDeque<Instant>,
    used: Vec<Used>,
}
impl Budget {
    fn admit(&mut self, now: Instant) -> bool {
        let old = |at: &Instant| now.saturating_duration_since(*at) >= WINDOW;
        while self.starts.front().is_some_and(old) {
            self.starts.pop_front();
        }
        let room = self.starts.len() < STARTS;
        if room {
            self.starts.push_back(now);
        }
        room
    }
    /// The watch time already counted against `target` when a watcher starts.
    fn carry(&mut self, target: isize, now: Instant) -> Option<Duration> {
        let (whole, span) = (LIMIT.as_secs() as u32, WINDOW.as_secs() as u32);
        let left = |u: &Used| {
            let back = now.saturating_duration_since(u.seen) * whole / span;
            u.watched.saturating_sub(back)
        };
        self.used.retain(|u| !left(u).is_zero());
        let spent = self.used.iter().find(|u| u.target == target).map(left);
        Some(spent.unwrap_or_default()).filter(|spent| *spent + SPARE <= ALLOWED)
    }
    fn note(&mut self, used: Used) {
        self.used.retain(|u| u.target != used.target);
        self.used.push(used);
    }
}
/// How long one watcher may run on a window with `carried` counted already.
fn term(carried: Duration) -> Duration {
    LIMIT.min(ALLOWED.saturating_sub(carried))
}

// A watcher is open while its hook may be installed. Closed, it has stopped
// collecting and keeps what it resolved for one drain. Ended, it has nothing.
const OPEN: u8 = 0;
const CLOSED: u8 = 1;
const ENDED: u8 = 2;
struct Log {
    events: Buffer,
    drained: Instant,
    watched: Duration,
    seen: Instant,
}
struct Shared {
    scope: Scope,
    phase: AtomicU8,
    paused: AtomicBool,
    log: Mutex<Log>,
}
impl Shared {
    fn new(scope: Scope, carried: Duration) -> Self {
        let now = Instant::now();
        Self {
            scope,
            phase: AtomicU8::new(OPEN),
            paused: AtomicBool::new(false),
            log: Mutex::new(Log {
                events: Buffer::default(),
                drained: now,
                watched: carried,
                seen: now,
            }),
        }
    }
    fn open(&self) -> bool {
        self.phase.load(Relaxed) == OPEN
    }
    fn push(&self, at: Instant, seen: Seen) {
        if let Ok(mut log) = self.log.lock() {
            if self.open() {
                log.events.push(at, seen);
            }
        }
    }
    fn drain(&self, now: Instant) -> Vec<Event> {
        self.log.lock().map_or_else(
            |_| vec![],
            |mut log| {
                log.drained = now;
                log.events.drain(now)
            },
        )
    }
    fn silent(&self, now: Instant) -> Duration {
        self.log.lock().map_or(SILENCE * 2, |log| {
            now.saturating_duration_since(log.drained)
        })
    }
    fn spend(&self, watched: Duration, now: Instant) {
        if let Ok(mut log) = self.log.lock() {
            (log.watched, log.seen) = (watched, now);
        }
    }
    fn used(&self) -> Used {
        let (watched, seen) = self
            .log
            .lock()
            .map_or((ALLOWED, Instant::now()), |log| (log.watched, log.seen));
        Used {
            target: self.scope.window,
            watched,
            seen,
        }
    }
    fn close(&self) {
        let _ = self.phase.compare_exchange(OPEN, CLOSED, Relaxed, Relaxed);
    }
    fn end(&self) {
        self.phase.store(ENDED, Relaxed);
        if let Ok(mut log) = self.log.lock() {
            log.events.0.clear();
        }
    }
}

#[derive(Clone, Copy)]
struct Press {
    x: i32,
    y: i32,
    at: Instant,
    right: bool,
}
thread_local! {
    // Set and read by the hook thread alone, so the callback takes no lock.
    static SINK: RefCell<Option<mpsc::SyncSender<Press>>> = const { RefCell::new(None) };
}
unsafe extern "system" fn on_mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let message = wparam.0 as u32;
    if code == HC_ACTION as i32 && (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN) {
        // SAFETY: with HC_ACTION a WH_MOUSE_LL hook receives a pointer to a
        // MSLLHOOKSTRUCT that stays valid until this call returns.
        let pt = unsafe { (*(lparam.0 as *const MSLLHOOKSTRUCT)).pt };
        let press = Press {
            x: pt.x,
            y: pt.y,
            at: Instant::now(),
            right: message == WM_RBUTTONDOWN,
        };
        let _ = SINK.try_with(|sink| {
            if let Ok(sink) = sink.try_borrow() {
                if let Some(queue) = sink.as_ref() {
                    let _ = queue.try_send(press);
                }
            }
        });
    }
    // SAFETY: passes this call's own arguments to the next hook unchanged.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

struct Hook {
    quit: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}
impl Hook {
    fn install(queue: mpsc::SyncSender<Press>, shared: Arc<Shared>) -> Option<Self> {
        let quit = Arc::new(AtomicBool::new(false));
        let flag = quit.clone();
        let (ready, installed) = mpsc::sync_channel(1);
        let thread = thread::Builder::new()
            .name("click-hook".into())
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
                while !flag.load(Relaxed) && shared.open() {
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
            return Some(Self { quit, thread });
        }
        quit.store(true, Relaxed);
        let _ = thread.join();
        None
    }
    fn remove(self) {
        self.quit.store(true, Relaxed);
        let _ = self.thread.join();
    }
}

fn bare(control: UIA_CONTROLTYPE_ID) -> bool {
    [
        UIA_TextControlTypeId,
        UIA_ImageControlTypeId,
        UIA_GroupControlTypeId,
        UIA_CustomControlTypeId,
    ]
    .contains(&control)
}
fn edge(control: UIA_CONTROLTYPE_ID) -> bool {
    [
        UIA_DocumentControlTypeId,
        UIA_WindowControlTypeId,
        UIA_PaneControlTypeId,
    ]
    .contains(&control)
}
struct Lens {
    automation: IUIAutomation2,
    walker: IUIAutomationTreeWalker,
    /// Control type and automation id, fetched with each step up the tree.
    cache: IUIAutomationCacheRequest,
}
impl Lens {
    /// The caller has initialised COM on this thread and drops the lens
    /// before it uninitialises COM.
    fn open(window: HWND) -> Option<Self> {
        // SAFETY: plain COM calls on interfaces created here; every failure
        // is returned as None.
        unsafe {
            let automation: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
            automation.SetConnectionTimeout(UIA_WAIT).ok()?;
            automation.SetTransactionTimeout(UIA_WAIT).ok()?;
            let walker = automation.ControlViewWalker().ok()?;
            let cache = automation.CreateCacheRequest().ok()?;
            cache.AddProperty(UIA_ControlTypePropertyId).ok()?;
            cache.AddProperty(UIA_AutomationIdPropertyId).ok()?;
            // One query now lets the target build its tree before the first click.
            let _ = automation
                .ElementFromHandle(window)
                .and_then(|root| root.CurrentControlType());
            Some(Self {
                automation,
                walker,
                cache,
            })
        }
    }
    /// Control type, password flag and caption. Text ranges and selections
    /// are never requested, and no Value but the address of a page.
    fn facts(element: &IUIAutomationElement) -> (UIA_CONTROLTYPE_ID, bool, String) {
        // SAFETY: property reads on an element this thread obtained. A failed
        // password check keeps the role but drops the caption.
        unsafe {
            let control = element
                .CurrentControlType()
                .unwrap_or(UIA_CONTROLTYPE_ID(0));
            let Ok(secret) = element.CurrentIsPassword() else {
                return (control, false, String::new());
            };
            let name = element.CurrentName().map(|s| s.to_string());
            (control, secret.as_bool(), name.unwrap_or_default())
        }
    }
    /// The outermost web document above a control, the control included: a
    /// page and not a frame inside it. An error is a walk that did not get
    /// to the top of the tree, in time or at all.
    fn document(
        &self,
        from: &IUIAutomationElement,
        control: UIA_CONTROLTYPE_ID,
        until: Instant,
    ) -> Result<Option<IUIAutomationElement>, ()> {
        let root = |id: windows::core::Result<BSTR>| id.is_ok_and(|id| id == "RootWebArea");
        // SAFETY: reads of the accessibility tree on elements this thread
        // obtained, each bounded by the timeouts set in open().
        unsafe {
            let web = control == UIA_DocumentControlTypeId && root(from.CurrentAutomationId());
            let mut document = web.then(|| from.clone());
            let mut at = from.clone();
            for _ in 0..HOPS {
                if Instant::now() >= until {
                    break;
                }
                let parent = match self.walker.GetParentElementBuildCache(&at, &self.cache) {
                    Ok(parent) => parent,
                    // No element and no failure: this was the top.
                    Err(end) if end.code().is_ok() => return Ok(document),
                    Err(_) => break,
                };
                let kind = parent.CachedControlType();
                if kind == Ok(UIA_DocumentControlTypeId) && root(parent.CachedAutomationId()) {
                    document = Some(parent.clone());
                }
                at = parent;
            }
        }
        Err(())
    }
    /// The address of the page a control is on: the Value of that document,
    /// the only Value this watcher reads. The address bar is no source, it
    /// leaves the scheme out.
    fn address(
        &self,
        from: &IUIAutomationElement,
        control: UIA_CONTROLTYPE_ID,
        until: Instant,
    ) -> Option<String> {
        let document = self.document(from, control, until).ok()??;
        // SAFETY: a pattern read on an element this thread obtained.
        let value = unsafe {
            let held: IUIAutomationValuePattern =
                document.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
            held.CurrentValue().ok()?
        };
        page(&value.to_string())
    }
    fn read(&self, pt: POINT) -> Label {
        // The id and the address are extras. They get what is left of one
        // call's wait, so a program that answers slowly gives the label alone.
        let until = Instant::now() + Duration::from_millis(UIA_WAIT.into());
        // SAFETY: these calls only read the accessibility tree and are
        // bounded by the timeouts set in open().
        let Ok(hit) = (unsafe { self.automation.ElementFromPoint(pt) }) else {
            return outcome(UIA_CONTROLTYPE_ID(0), false, "");
        };
        let (mut control, mut secret, mut name) = Self::facts(&hit);
        let mut labelled = hit.clone();
        if !secret && bare(control) {
            let mut child = hit;
            for _ in 0..3 {
                let Ok(parent) = (unsafe { self.walker.GetParentElement(&child) }) else {
                    break;
                };
                let (kind, hidden, text) = Self::facts(&parent);
                if hidden || !matches!(role(kind), "text" | "other") {
                    (control, secret, name) = (kind, hidden, text);
                    labelled = parent;
                    break;
                }
                if edge(kind) {
                    break;
                }
                child = parent;
            }
        }
        let mut found = outcome(control, secret, &name);
        if !matches!(found.role, "password" | "other") && Instant::now() < until {
            let id = unsafe { labelled.CurrentAutomationId() };
            found.id = id.ok().and_then(|id| ident(&id.to_string()));
        }
        found.address = self.address(&labelled, control, until);
        found
    }
}

/// An existing, visible top-level window of another process, or the whole
/// PC.
fn target(source: &str) -> Option<Scope> {
    if source == DESKTOP {
        return Some(Scope::WHOLE);
    }
    let id = handle(source)?;
    let window = HWND(id as *mut c_void);
    let mut process = 0u32;
    // SAFETY: these only query a window handle. A stale or foreign value
    // makes them fail, which is the rejected case.
    unsafe {
        let top = IsWindow(Some(window)).as_bool()
            && IsWindowVisible(window).as_bool()
            && GetAncestor(window, GA_ROOT) == window
            && GetWindowLongPtrW(window, GWL_STYLE) as u32 & WS_CHILD.0 == 0;
        let thread = GetWindowThreadProcessId(window, Some(&mut process));
        if !top || thread == 0 {
            return None;
        }
        (process != 0 && process != GetCurrentProcessId()).then_some(Scope { window: id, thread })
    }
}
/// Plain facts about the top-level window under a press.
#[derive(Clone, Copy)]
struct Under {
    /// It is the recorded window, or its owner chain reaches that window.
    owned: bool,
    /// Its owner chain passes a window on screen that is neither the
    /// recorded window nor an owner of it.
    foreign: bool,
    /// It has no owner.
    lone: bool,
    /// It was made by the UI thread of the recorded window.
    thread: bool,
    style: u32,
    ex: u32,
}
/// A press counts on the recorded window, on a window it owns, and on a
/// drop-down its UI thread opened: a popup, or a combo list, which is a
/// child of the desktop, that has no caption, system menu or sizing frame,
/// gets no taskbar button and is not owned by another window on screen.
/// Explorer's taskbar and desktop share the process of a folder window but
/// not its thread. The menus of a second browser window share the thread
/// but are owned by that window. A borderless application window has a
/// taskbar button or a system menu.
fn belongs(hit: Under) -> bool {
    if hit.owned {
        return true;
    }
    let has = |bits: u32| hit.style & bits != 0;
    let dropdown = has(WS_POPUP.0 | WS_CHILD.0)
        && hit.style & WS_CAPTION.0 != WS_CAPTION.0
        && !has(WS_SYSMENU.0 | WS_THICKFRAME.0);
    let hidden = WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0;
    let listed = hit.ex & WS_EX_APPWINDOW.0 != 0 || (hit.lone && hit.ex & hidden == 0);
    hit.thread && !hit.foreign && dropdown && !listed
}
fn on_screen(window: HWND) -> bool {
    let mut frame = RECT::default();
    // SAFETY: handle queries only; `frame` is a valid RECT.
    unsafe {
        IsWindowVisible(window).as_bool()
            && GetWindowRect(window, &mut frame).is_ok()
            && frame.right > frame.left
            && frame.bottom > frame.top
    }
}
/// The window and its owners, nearest first.
fn owners(window: HWND) -> Vec<HWND> {
    let mut chain = vec![window];
    for at in 0..8 {
        // SAFETY: handle query only. A window without owner gives an error.
        let Ok(next) = (unsafe { GetWindow(chain[at], GW_OWNER) }) else {
            break;
        };
        chain.push(next);
    }
    chain
}
fn under(scope: Scope, pt: POINT) -> Option<Under> {
    let target = scope.hwnd();
    // SAFETY: handle queries only. Null and stale handles give null or zero.
    unsafe {
        let root = GetAncestor(WindowFromPoint(pt), GA_ROOT);
        if root.is_invalid() {
            return None;
        }
        let (chain, kin) = (owners(root), owners(target));
        let owned = chain.contains(&target);
        let foreign = chain[1..].iter().any(|w| !kin.contains(w) && on_screen(*w));
        Some(Under {
            owned,
            foreign,
            lone: chain.len() == 1,
            thread: GetWindowThreadProcessId(root, None) == scope.thread,
            style: GetWindowLongPtrW(root, GWL_STYLE) as u32,
            ex: GetWindowLongPtrW(root, GWL_EXSTYLE) as u32,
        })
    }
}
fn inside(scope: Scope, pt: POINT) -> bool {
    under(scope, pt).is_some_and(belongs)
}
/// Whether a window is the shell's: the taskbar, the desktop, the start
/// menu, search and notifications, the task view and the Alt+Tab list. A
/// press there changes the program, which the next press tells by itself.
fn shell(class: &str) -> bool {
    matches!(
        class,
        "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "NotifyIconOverflowWindow"
            | "TopLevelWindowForOverflowXamlIsland"
            | "Progman"
            | "WorkerW"
            | "Windows.UI.Core.CoreWindow"
            | "XamlExplorerHostIslandWindow"
            | "MultitaskingViewFrame"
            | "ForegroundStaging"
            | "TaskListThumbnailWnd"
            | "TaskSwitcherWnd"
    )
}
fn class_of(window: HWND) -> String {
    let mut text = [0u16; 256];
    // SAFETY: the buffer length is passed with the slice.
    let length = unsafe { GetClassNameW(window, &mut text) };
    String::from_utf16_lossy(&text[..length.clamp(0, 256) as usize])
}
/// Whether a top-level window is another program's and not the shell's.
fn foreign(root: HWND) -> bool {
    let mut process = 0u32;
    // SAFETY: handle queries only; stale handles give zero.
    let own = unsafe {
        GetWindowThreadProcessId(root, Some(&mut process));
        GetCurrentProcessId()
    };
    !root.is_invalid() && process != 0 && process != own && !shell(&class_of(root))
}
/// The programs of the windows pressed in so far: the version resource of an
/// executable is read once and not with every press.
#[derive(Default)]
struct Owners(HashMap<isize, Option<Program>>);
impl Owners {
    /// The top-level window a point is in and its program, when the whole PC
    /// is watched. Windows a browser engine opens by itself, such as the bar
    /// that says a screen is shared, belong to no program of the user's.
    fn pressed(&mut self, pt: POINT) -> Option<(HWND, Program)> {
        // SAFETY: handle queries only. Null and stale handles give null.
        let root = unsafe { GetAncestor(WindowFromPoint(pt), GA_ROOT) };
        if !foreign(root) {
            return None;
        }
        if self.0.len() >= 256 {
            self.0.clear();
        }
        let program = self
            .0
            .entry(root.0 as isize)
            .or_insert_with(|| owner(root))
            .clone()?;
        (!program.file.eq_ignore_ascii_case("msedgewebview2.exe")).then_some((root, program))
    }
}
fn place(window: HWND, pt: POINT) -> Option<(f64, f64)> {
    let mut frame = RECT::default();
    // SAFETY: `frame` is a RECT and the size passed is the size of a RECT.
    let known = unsafe {
        DwmGetWindowAttribute(
            window,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&raw mut frame).cast(),
            size_of::<RECT>() as u32,
        )
        .is_ok()
            || GetWindowRect(window, &mut frame).is_ok()
    };
    if known {
        ratio(frame, pt)
    } else {
        None
    }
}
pub(crate) fn caption(window: HWND) -> String {
    let mut text = [0u16; 512];
    // SAFETY: the buffer length is passed with the slice. Reading another
    // process's title does not send it a message.
    let length = unsafe { GetWindowTextW(window, &mut text) };
    String::from_utf16_lossy(&text[..length.clamp(0, 512) as usize])
}
// The version API is behind a `windows` feature this crate leaves off.
windows::core::link!("version.dll" "system" fn GetFileVersionInfoSizeW(file: PCWSTR, handle: *mut u32) -> u32);
windows::core::link!("version.dll" "system" fn GetFileVersionInfoW(file: PCWSTR, handle: u32, size: u32, data: *mut c_void) -> BOOL);
windows::core::link!("version.dll" "system" fn VerQueryValueW(block: *const c_void, key: PCWSTR, value: *mut *mut c_void, units: *mut u32) -> BOOL);
/// The FileDescription of an executable, in the first language its version
/// resource lists. `path` ends in a NUL.
fn described(path: &[u16]) -> String {
    let file = PCWSTR(path.as_ptr());
    let (mut at, mut units) = (std::ptr::null_mut::<c_void>(), 0u32);
    // SAFETY: the block is as large as the size asked for and aligned for
    // the UTF-16 text in it. VerQueryValueW points into the block and sets
    // the length that is read from there, while the block is alive.
    unsafe {
        let size = GetFileVersionInfoSizeW(file, std::ptr::null_mut());
        if size == 0 || size > 1 << 20 {
            return String::new();
        }
        let mut block = vec![0u16; size.div_ceil(2) as usize];
        let data = block.as_mut_ptr().cast::<c_void>();
        let listed = GetFileVersionInfoW(file, 0, size, data).as_bool()
            && VerQueryValueW(data, w!("\\VarFileInfo\\Translation"), &mut at, &mut units)
                .as_bool();
        if !listed || at.is_null() || units < 4 {
            return String::new();
        }
        let [language, codepage] = *at.cast::<[u16; 2]>();
        let key = format!("\\StringFileInfo\\{language:04x}{codepage:04x}\\FileDescription\0");
        let key: Vec<u16> = key.encode_utf16().collect();
        if !VerQueryValueW(data, PCWSTR(key.as_ptr()), &mut at, &mut units).as_bool()
            || at.is_null()
        {
            return String::new();
        }
        let text = std::slice::from_raw_parts(at.cast::<u16>(), units as usize);
        String::from_utf16_lossy(text).replace('\0', "")
    }
}
/// The program that owns a window.
pub(crate) fn owner(window: HWND) -> Option<Program> {
    let (mut process, mut path, mut units) = (0u32, [0u16; 1024], 1024u32);
    // SAFETY: handle queries. The buffer length is passed along and the
    // process handle is closed before the result is looked at.
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut process));
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok()?;
        let read = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut units,
        );
        let _ = CloseHandle(handle);
        read.ok()?;
    }
    // The system wrote `units` and a NUL behind them.
    let units = (units as usize).min(path.len() - 1);
    program(
        &String::from_utf16_lossy(&path[..units]),
        &described(&path[..=units]),
    )
}

/// Tells whether the login a watcher was started under is still the one
/// in use. The watcher asks by itself, since no request arrives after a
/// logout.
type Live = Box<dyn Fn() -> bool + Send>;
#[derive(Debug, PartialEq)]
enum Ending {
    /// The window closed or the time is used up. The press that closed the
    /// window is among the resolved events, so they wait for one drain.
    Keep,
    /// The login is over or nobody drains. Nothing may be read any more.
    Drop,
}
fn ending(gone: bool, spent: bool, silence: Duration, live: bool) -> Option<Ending> {
    if !live || silence > SILENCE {
        Some(Ending::Drop)
    } else if gone || spent {
        Some(Ending::Keep)
    } else {
        None
    }
}

fn resolve(
    shared: Arc<Shared>,
    presses: mpsc::Receiver<Press>,
    carried: Duration,
    live: Live,
    guard: Guard,
) {
    // SAFETY: balanced by CoUninitialize below on this thread, after the
    // block that owns every COM interface has ended.
    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
    {
        let window = shared.scope.hwnd();
        let lens = if com { Lens::open(window) } else { None };
        let (mut shown, mut polled) = (String::new(), None::<Instant>);
        let mut owners = Owners::default();
        let (mut watched, mut last) = (Duration::ZERO, Instant::now());
        while shared.open() {
            let now = Instant::now();
            let paused = shared.paused.load(Relaxed);
            if !paused {
                watched += now.saturating_duration_since(last);
                shared.spend(carried + watched, now);
            }
            last = now;
            let tick = polled.is_none_or(|at| now.saturating_duration_since(at) >= POLL);
            if tick {
                polled = Some(now);
            }
            // SAFETY: handle query only.
            let gone = !shared.scope.whole() && !unsafe { IsWindow(Some(window)) }.as_bool();
            let spent = watched > term(carried);
            match ending(gone, spent, shared.silent(now), !tick || live()) {
                Some(Ending::Keep) => shared.close(),
                Some(Ending::Drop) => shared.end(),
                None => {}
            }
            if !shared.open() {
                break;
            }
            if tick && !paused {
                let name = if shared.scope.whole() {
                    // The window in front, of any program but FACTOR and the
                    // shell; another one keeps the last title.
                    // SAFETY: handle query only.
                    let front = unsafe { GetForegroundWindow() };
                    let name = if foreign(front) {
                        unheld(&guard, title(&caption(front)))
                    } else {
                        String::new()
                    };
                    if name.is_empty() {
                        shown.clone()
                    } else {
                        name
                    }
                } else {
                    unheld(&guard, title(&caption(window)))
                };
                if name != shown {
                    shown.clone_from(&name);
                    shared.push(now, Seen::Screen(name));
                }
            }
            match presses.recv_timeout(Duration::from_millis(100)) {
                Ok(press) if !shared.paused.load(Relaxed) => {
                    let pt = POINT {
                        x: press.x,
                        y: press.y,
                    };
                    let hit = if shared.scope.whole() {
                        owners
                            .pressed(pt)
                            .map(|(root, program)| (root, Some(program)))
                    } else {
                        inside(shared.scope, pt).then_some((window, None))
                    };
                    if let Some((root, program)) = hit {
                        // The window pressed in names the screen before the
                        // press, also when it was behind another one.
                        if program.is_some() {
                            let name = unheld(&guard, title(&caption(root)));
                            if !name.is_empty() && name != shown {
                                shown.clone_from(&name);
                                shared.push(press.at, Seen::Screen(name));
                            }
                        }
                        let found = lens.as_ref().map_or_else(
                            || outcome(UIA_CONTROLTYPE_ID(0), false, ""),
                            |lens| lens.read(pt),
                        );
                        let seen = Seen::Click {
                            found: found.cleared(&guard),
                            place: place(root, pt),
                            right: press.right,
                            program,
                        };
                        shared.push(press.at, seen);
                    }
                }
                Ok(_) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    }
    if com {
        // SAFETY: pairs with the successful CoInitializeEx above.
        unsafe { CoUninitialize() }
    }
    // The last events of a closed watcher wait for a drain, but not longer
    // than any other event may stay unread.
    while shared.phase.load(Relaxed) == CLOSED {
        thread::sleep(Duration::from_millis(100));
        if !live() || shared.silent(Instant::now()) > SILENCE {
            shared.end();
        }
    }
}

struct Watch {
    generation: u64,
    shared: Arc<Shared>,
    presses: mpsc::SyncSender<Press>,
    hook: Option<Hook>,
    names: Option<JoinHandle<()>>,
    /// Told once, with the first drain.
    program: Option<Program>,
}
impl Watch {
    fn begin(
        scope: Scope,
        generation: u64,
        carried: Duration,
        live: Live,
        guard: Guard,
    ) -> Option<Self> {
        let shared = Arc::new(Shared::new(scope, carried));
        let (presses, queue) = mpsc::sync_channel(64);
        let hook = Hook::install(presses.clone(), shared.clone())?;
        let worker = shared.clone();
        let names = thread::Builder::new()
            .name("click-names".into())
            .spawn(move || resolve(worker, queue, carried, live, guard));
        let Ok(names) = names else {
            shared.end();
            hook.remove();
            return None;
        };
        Some(Self {
            generation,
            shared,
            presses,
            hook: Some(hook),
            names: Some(names),
            program: if scope.whole() {
                None
            } else {
                owner(scope.hwnd())
            },
        })
    }
    /// No hook stays installed while paused.
    fn pause(&mut self) {
        self.shared.paused.store(true, Relaxed);
        if let Some(hook) = self.hook.take() {
            hook.remove();
        }
    }
    fn resume(&mut self) -> bool {
        if self.hook.is_none() {
            self.hook = Hook::install(self.presses.clone(), self.shared.clone());
        }
        if self.hook.is_some() {
            self.shared.paused.store(false, Relaxed);
        }
        self.hook.is_some()
    }
    fn end(mut self) -> Used {
        self.shared.end();
        if let Some(hook) = self.hook.take() {
            hook.remove();
        }
        if let Some(names) = self.names.take() {
            let _ = names.join();
        }
        self.shared.used()
    }
}

#[derive(Default)]
struct Desk {
    watch: Option<Watch>,
    budget: Budget,
}
impl Desk {
    fn end(&mut self) {
        if let Some(old) = self.watch.take() {
            let used = old.end();
            self.budget.note(used);
        }
    }
}
static ACTIVE: LazyLock<Mutex<Desk>> = LazyLock::new(Mutex::default);

fn serve(
    desk: &mut Desk,
    generation: u64,
    request: Request,
    now: Instant,
    live: impl Fn() -> bool + Send + 'static,
    guard: Guard,
) -> Reply {
    // A watcher of an earlier login, or one with nothing left, goes first.
    let stale = desk
        .watch
        .as_ref()
        .is_some_and(|w| w.generation != generation || w.shared.phase.load(Relaxed) == ENDED);
    if stale || matches!(request, Request::Start { .. } | Request::Stop {}) {
        desk.end();
    }
    match request {
        Request::Start { source } => {
            if desk.budget.admit(now) {
                let spot = target(&source)
                    .and_then(|scope| Some((scope, desk.budget.carry(scope.window, now)?)));
                if let Some((scope, carried)) = spot {
                    desk.watch = Watch::begin(scope, generation, carried, Box::new(live), guard);
                }
            }
        }
        Request::Drain {} => {
            if let Some(watch) = desk.watch.as_mut() {
                // Read before the events, so none is left behind by a
                // watcher that closes in between.
                let watching = watch.shared.open();
                let events = watch.shared.drain(now);
                let program = watch.program.take();
                if !watching {
                    desk.end();
                }
                return Reply {
                    watching,
                    events,
                    program,
                };
            }
        }
        Request::Pause {} => {
            if let Some(watch) = desk.watch.as_mut().filter(|w| w.shared.open()) {
                watch.pause();
            }
        }
        Request::Resume {} => {
            let open = desk.watch.as_mut().filter(|w| w.shared.open());
            if open.is_some_and(|watch| !watch.resume()) {
                desk.end();
            }
        }
        Request::Stop {} => {}
    }
    Reply {
        watching: desk.watch.as_ref().is_some_and(|w| w.shared.open()),
        ..Reply::default()
    }
}

/// A recording goes on without click data when the window cannot be
/// watched, so `start` reports that as `watching: false`, not as an error.
#[tauri::command(async)]
pub fn skill_watch(window: Webview, generation: u64, request: Request) -> Result<Reply, String> {
    crate::workspace_only(&window)?;
    window
        .state::<Accounts>()
        .schedule_scope(Some(generation))?;
    let app = window.app_handle().clone();
    let live = move || {
        app.try_state::<Accounts>()
            .is_some_and(|accounts| accounts.generation() == Ok(generation))
    };
    // What the logins file holds when a watch starts stays out of that
    // watch's labels and titles.
    let guard = match request {
        Request::Start { .. } => logins::guard(window.app_handle()),
        _ => Guard::default(),
    };
    let mut desk = ACTIVE.lock().map_err(|_| "기록 상태 오류")?;
    Ok(serve(
        &mut desk,
        generation,
        request,
        Instant::now(),
        live,
        guard,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MIN: Duration = Duration::from_secs(60);
    fn units(text: &str) -> usize {
        text.encode_utf16().count()
    }
    /// A watcher without hook or threads, as `serve` holds it.
    fn idle(window: isize, generation: u64) -> Watch {
        Watch {
            generation,
            shared: Arc::new(Shared::new(Scope { window, thread: 1 }, Duration::ZERO)),
            presses: mpsc::sync_channel(1).0,
            hook: None,
            names: None,
            program: None,
        }
    }

    #[test]
    fn the_whole_pc_is_watched_without_the_shell_and_each_press_names_its_program() {
        assert!(target(DESKTOP).is_some_and(Scope::whole));
        assert!(!Scope {
            window: 1,
            thread: 1
        }
        .whole());
        for class in [
            "Shell_TrayWnd",
            "Progman",
            "WorkerW",
            "Windows.UI.Core.CoreWindow",
            "XamlExplorerHostIslandWindow",
        ] {
            assert!(shell(class), "{class}");
        }
        for class in [
            "XLMAIN",
            "Chrome_WidgetWin_1",
            "ApplicationFrameWindow",
            "CabinetWClass",
            "rctrl_renwnd32",
            "#32768",
        ] {
            assert!(!shell(class), "{class}");
        }
        let at = Instant::now();
        let mut buffer = Buffer::default();
        let press = |program: Option<Program>| Seen::Click {
            found: outcome(UIA_ButtonControlTypeId, false, "저장"),
            place: None,
            right: false,
            program,
        };
        buffer.push(
            at,
            press(program("C:\\Office\\EXCEL.EXE", "Microsoft Excel")),
        );
        buffer.push(at, press(None));
        let events: Vec<_> = buffer
            .drain(at)
            .iter()
            .map(|event| serde_json::to_value(event).unwrap())
            .collect();
        assert_eq!(
            events[0]["program"],
            serde_json::json!({"file": "EXCEL.EXE", "name": "Microsoft Excel"})
        );
        // A watch of one window tells its program once, not with each press.
        assert!(events[1].get("program").is_none());
    }

    #[test]
    fn only_a_captured_window_label_names_a_target() {
        assert_eq!(handle("window:396654:1"), Some(396654));
        assert_eq!(handle("window:7:0"), Some(7));
        for bad in [
            "",
            "window:",
            "window:12",
            "window::1",
            "window:12:",
            "window:0:1",
            "window:12:1:9",
            "window:-5:1",
            "window:+5:1",
            "window:1a:1",
            "window:12:x",
            " window:12:1",
            "window:12:1 ",
            "Window:12:1",
            "screen:0:0",
            "web-contents-media-stream://12:1",
            "window:99999999999999999999:1",
            "window:123456789012345678901:1",
        ] {
            assert_eq!(handle(bad), None, "{bad}");
        }
        assert!(target("window:1:0").is_none());
    }

    #[test]
    fn captions_that_look_like_data_are_dropped_whole() {
        assert_eq!(label("조회", NAME), "조회");
        assert_eq!(label("  설비 \t 상세\r\n", NAME), "설비 상세");
        assert_eq!(label("3월 12일 실적", NAME), "3월 12일 실적");
        assert_eq!(units(&label(&"가".repeat(40), NAME)), 40);
        for private in [
            "가".repeat(41),
            "kim@example.invalid".into(),
            "담당＠구매".into(),
            "https://erp.example.invalid/po".into(),
            "C:\\Users\\kim\\견적.xlsx".into(),
            "d:/share/po".into(),
            "\\\\files\\구매".into(),
            "발주 20261216".into(),
            "PO-1234".into(),
            "010-12-34 56".into(),
            "１２３４".into(),
            "٠١٠١٢٣٤٥٦٧٨".into(),
            "발주 ۱۲۳۴۵۶".into(),
            "PO-𝟏𝟐𝟑𝟒𝟓".into(),
            "주문 ①②③④".into(),
            "조\u{200b}회".into(),
            "조회\u{202e}".into(),
            "조\u{7}회".into(),
        ] {
            assert_eq!(label(&private, NAME), "", "{private}");
        }
        assert_eq!(label("한빛정밀", HINT), "한빛정밀");
        assert_eq!(label(&"나".repeat(25), HINT), "");
    }

    #[test]
    fn caption_and_title_lengths_are_utf16_units() {
        // One emoji is one character and two units. It sits inside the text:
        // at an edge it would be left out as an icon.
        let long = format!("{}😀가", "가".repeat(38));
        assert_eq!((long.chars().count(), units(&long)), (40, 41));
        assert_eq!(label(&long, NAME), "");
        let fits = format!("{}😀가", "가".repeat(37));
        assert_eq!(label(&fits, NAME), fits);
        assert_eq!(label(&format!("{}😀나", "나".repeat(22)), HINT), "");
        assert_eq!(units(&label(&format!("{}😀나", "나".repeat(21)), HINT)), 24);

        let cut = title(&format!("{}😀다", "다".repeat(79)));
        assert_eq!(cut, "다".repeat(79));
        let whole = format!("{}😀", "다".repeat(78));
        assert_eq!(title(&whole), whole);
        assert_eq!(units(&title(&"😀".repeat(60))), TITLE);
        assert_eq!(units(&title(&"다".repeat(200))), TITLE);
    }

    #[test]
    fn captions_without_a_letter_or_digit_are_dropped() {
        for glyph in [
            "\u{2630}",
            "\u{e5d2}",
            "\u{f0c9} \u{e5d2}",
            "\u{f0001}",
            "🔍",
            "…",
            "...",
            ">>",
            "▼",
            "+",
            "×",
            " - ",
            "",
            // Unicode files these under letters or numbers.
            "ℹ",
            "ℹ\u{fe0f}",
            "ⓘ",
            "ⓧ",
            "Ⓧ",
            "🅰",
            "㊀",
            "①",
            "❶",
            "ˇ",
        ] {
            assert_eq!(label(glyph, NAME), "", "{glyph:?}");
            assert_eq!(label(glyph, HINT), "", "{glyph:?}");
        }
        let button = outcome(UIA_ButtonControlTypeId, false, "\u{2630}");
        assert_eq!((button.role, button.name.as_str()), ("button", ""));
        assert_eq!(outcome(UIA_TextControlTypeId, false, "\u{e5d2}").hint, "");
        for kept in [
            "조회",
            "Save",
            "발주 등록(F5)",
            "PO 등록",
            "엑셀 내보내기...",
            "< 이전",
            "2",
            "ㄱ",
            "㈜한빛",
            "① 조회",
            "ⓘ 도움말",
        ] {
            assert_eq!(label(kept, NAME), kept);
        }
        // An icon beside the caption is not part of the name.
        for (raw, caption) in [
            ("☰ 메뉴", "메뉴"),
            ("\u{2630} 공정기술 대시보드", "공정기술 대시보드"),
            ("\u{e5d2}모니터링", "모니터링"),
            ("다음 ▶", "다음"),
            ("⚙\u{fe0f} 설정", "설정"),
            ("🔍 검색", "검색"),
            ("입고 → 검사", "입고 → 검사"),
        ] {
            assert_eq!(label(raw, NAME), caption, "{raw:?}");
        }
    }

    #[test]
    fn titles_lose_hidden_characters_and_stay_short() {
        assert_eq!(
            title("발주 등록 - FACTOR MES - 개인 - Microsoft\u{200b} Edge"),
            "발주 등록 - FACTOR MES - 개인 - Microsoft Edge"
        );
        assert_eq!(title(" 설비\u{0}상세\t\n목록 "), "설비 상세 목록");
        assert_eq!(title(&"다".repeat(200)).chars().count(), TITLE);
        assert_eq!(title(""), "");
        // Digits stay: a title is shown as a screen header and is not a step.
        assert_eq!(title("발주 20261216 - ERP"), "발주 20261216 - ERP");
    }

    #[test]
    fn titles_with_an_address_a_link_or_a_path_are_dropped() {
        for private in [
            "받은 편지함 - kim@example.invalid - Outlook".to_owned(),
            "담당＠구매 - 메일".into(),
            "kim\u{200b}@example.invalid".into(),
            "https://erp.example.invalid/po - 브라우저".into(),
            "ftp:\u{200b}//files.example.invalid".into(),
            "C:\\Users\\kim\\견적.xlsx - Excel".into(),
            "d:/share/po".into(),
            "\\\\files\\구매\\발주.xlsx".into(),
            format!("{} kim@example.invalid", "다".repeat(90)),
        ] {
            assert_eq!(title(&private), "", "{private}");
        }
        assert_eq!(title("견적.xlsx - Excel"), "견적.xlsx - Excel");
        assert_eq!(title("비율 3:2 설정"), "비율 3:2 설정");
    }

    #[test]
    fn roles_decide_whether_text_is_a_name_or_only_a_hint() {
        let named = |control, raw| outcome(control, false, raw);
        for (control, role) in [
            (UIA_ButtonControlTypeId, "button"),
            (UIA_SplitButtonControlTypeId, "button"),
            (UIA_HyperlinkControlTypeId, "link"),
            (UIA_MenuItemControlTypeId, "menu"),
            (UIA_TabItemControlTypeId, "tab"),
            (UIA_CheckBoxControlTypeId, "check"),
            (UIA_RadioButtonControlTypeId, "radio"),
            (UIA_ComboBoxControlTypeId, "combo"),
            (UIA_EditControlTypeId, "edit"),
            (UIA_SpinnerControlTypeId, "edit"),
            (UIA_TreeItemControlTypeId, "tree"),
            (UIA_HeaderItemControlTypeId, "header"),
        ] {
            let found = named(control, "설비명");
            assert_eq!(
                (found.role, found.name.as_str(), found.hint.as_str()),
                (role, "설비명", "")
            );
        }
        for (control, role) in [
            (UIA_ListItemControlTypeId, "item"),
            (UIA_DataItemControlTypeId, "item"),
            (UIA_TextControlTypeId, "text"),
            (UIA_ImageControlTypeId, "text"),
        ] {
            let found = named(control, "한빛정밀");
            assert_eq!(
                (found.role, found.name.as_str(), found.hint.as_str()),
                (role, "", "한빛정밀")
            );
        }
        for control in [
            UIA_DocumentControlTypeId,
            UIA_PaneControlTypeId,
            UIA_WindowControlTypeId,
            UIA_GroupControlTypeId,
            UIA_CustomControlTypeId,
            UIA_CONTROLTYPE_ID(0),
        ] {
            let found = named(control, "발주 등록 - FACTOR MES");
            assert_eq!(
                (found.role, found.name.as_str(), found.hint.as_str()),
                ("other", "", "")
            );
        }
        let secret = outcome(UIA_EditControlTypeId, true, "비밀번호");
        assert_eq!(
            (secret.role, secret.name.as_str(), secret.hint.as_str()),
            ("password", "", "")
        );
        assert_eq!(named(UIA_EditControlTypeId, "kim@example.invalid").name, "");
        assert!(bare(UIA_TextControlTypeId) && bare(UIA_GroupControlTypeId));
        assert!(!bare(UIA_ButtonControlTypeId) && edge(UIA_DocumentControlTypeId));
    }

    #[test]
    fn positions_are_fractions_of_the_window_frame() {
        let frame = RECT {
            left: 100,
            top: 50,
            right: 1100,
            bottom: 550,
        };
        let at = |x, y| ratio(frame, POINT { x, y });
        assert_eq!(at(100, 50), Some((0.0, 0.0)));
        assert_eq!(at(350, 300), Some((0.25, 0.5)));
        assert_eq!(at(1100, 550), Some((1.0, 1.0)));
        assert_eq!(at(433, 217), Some((0.333, 0.334)));
        assert_eq!(at(99, 300), None);
        assert_eq!(at(350, 551), None);
        assert_eq!(ratio(RECT::default(), POINT { x: 0, y: 0 }), None);
    }

    // Style values are the ones read from real windows on Windows 11.
    #[test]
    fn a_press_counts_only_where_the_recorded_window_opened_it() {
        let menu = Under {
            owned: false,
            foreign: false,
            lone: true,
            thread: true,
            style: 0x9480_0000,
            ex: 0x0000_0189,
        };
        // A #32768 menu, a combo list and a drop-down under a hidden owner.
        assert!(belongs(menu));
        let list = Under {
            style: 0x5480_8041,
            ex: 0x0000_0088,
            ..menu
        };
        assert!(belongs(list));
        let toolkit = Under {
            lone: false,
            style: 0x9600_0000,
            ex: 0x0001_0008,
            ..menu
        };
        assert!(belongs(toolkit));
        // The recorded window and what it owns count whatever they look like.
        let frame = Under {
            owned: true,
            foreign: true,
            lone: false,
            thread: false,
            style: 0x14CF_0000,
            ex: 0x0000_0100,
        };
        assert!(belongs(frame));

        // Recording a File Explorer window: the taskbar and the desktop are
        // caption-less popups of explorer.exe on other threads.
        let taskbar = Under {
            thread: false,
            style: 0x9600_0000,
            ex: 0x0000_0088,
            ..menu
        };
        let desktop = Under {
            ex: 0x0020_0080,
            ..taskbar
        };
        assert!(!belongs(taskbar) && !belongs(desktop));
        assert!(!belongs(Under {
            thread: false,
            ..menu
        }));
        // Another folder window, even on the same thread.
        let folder = Under {
            style: 0x14CF_0000,
            ex: 0x0000_0100,
            ..menu
        };
        assert!(!belongs(folder));
        // A menu of a second browser window: same thread, owned by that window.
        let other = Under {
            foreign: true,
            ..toolkit
        };
        assert!(!belongs(other));
        // Borderless application windows: a messenger chat window, the same
        // with a hidden owner, and a plain popup that has a taskbar button.
        let chat = Under {
            style: 0x960F_0000,
            ex: 0x0004_0100,
            ..menu
        };
        assert!(!belongs(chat));
        assert!(!belongs(Under {
            lone: false,
            ex: 0x0000_0080,
            ..chat
        }));
        assert!(!belongs(Under {
            ex: 0,
            style: 0x9600_0000,
            ..menu
        }));
        assert!(!belongs(Under {
            ex: 0x0004_0080,
            ..toolkit
        }));
        assert!(!belongs(Under {
            style: 0x9604_0000,
            ..menu
        }));
        // A borderless window that is neither a popup nor a child.
        assert!(!belongs(Under {
            style: 0x1601_0000,
            ..toolkit
        }));
    }

    #[test]
    fn the_buffer_keeps_the_newest_two_hundred_and_ages_on_drain() {
        let start = Instant::now();
        let mut buffer = Buffer::default();
        for i in 0..QUEUE + 5 {
            buffer.push(start, Seen::Screen(i.to_string()));
        }
        buffer.push(
            start + Duration::from_millis(400),
            Seen::Click {
                found: outcome(UIA_ButtonControlTypeId, false, "조회"),
                place: Some((0.25, 0.5)),
                right: true,
                program: None,
            },
        );
        let events = buffer.drain(start + Duration::from_millis(1500));
        assert_eq!(events.len(), QUEUE);
        assert_eq!(
            events[0],
            Event::Screen {
                age_ms: 1500,
                name: "6".into()
            }
        );
        assert_eq!(
            json!(events[QUEUE - 1]),
            json!({"kind":"click","ageMs":1100,"role":"button","name":"조회","hint":"","x":0.25,"y":0.5,"button":"right"})
        );
        assert_eq!(
            json!(events[1]),
            json!({"kind":"screen","ageMs":1500,"name":"7"})
        );
        assert!(buffer.drain(start).is_empty());
        buffer.push(start + Duration::from_secs(9), Seen::Screen("늦음".into()));
        assert_eq!(
            buffer.drain(start),
            [Event::Screen {
                age_ms: 0,
                name: "늦음".into()
            }]
        );
    }

    #[test]
    fn requests_are_a_closed_set_and_nothing_watches_without_a_window() {
        let parse = |raw| serde_json::from_value::<Request>(raw);
        assert!(matches!(
            parse(json!({"kind":"start","source":"window:1:0"})),
            Ok(Request::Start { .. })
        ));
        for kind in ["drain", "pause", "resume", "stop"] {
            assert!(parse(json!({ "kind": kind })).is_ok(), "{kind}");
        }
        for bad in [
            json!({"kind":"start"}),
            json!({"kind":"start","source":"window:1:0","hwnd":1}),
            json!({"kind":"drain","source":"window:1:0"}),
            json!({"kind":"keys"}),
            json!({"kind":"Start","source":"window:1:0"}),
            json!("drain"),
        ] {
            assert!(parse(bad.clone()).is_err(), "{bad}");
        }
        let mut desk = Desk::default();
        for request in [
            Request::Start {
                source: "window:1:0".into(),
            },
            Request::Start {
                source: "screen:0:0".into(),
            },
            Request::Drain {},
            Request::Pause {},
            Request::Resume {},
            Request::Stop {},
        ] {
            let reply = serve(
                &mut desk,
                1,
                request,
                Instant::now(),
                || true,
                Guard::default(),
            );
            assert!(!reply.watching && reply.events.is_empty() && desk.watch.is_none());
        }
        assert_eq!(
            json!(Reply::default()),
            json!({"watching":false,"events":[]})
        );
    }

    #[test]
    fn start_requests_are_counted_even_when_refused() {
        let t0 = Instant::now();
        let start = || Request::Start {
            source: "window:1:0".into(),
        };
        // A handle that names no window still uses up the budget.
        let mut desk = Desk::default();
        for i in 0..40 {
            let at = t0 + Duration::from_secs(i);
            assert!(!serve(&mut desk, 1, start(), at, || true, Guard::default()).watching);
            assert!(
                !serve(
                    &mut desk,
                    1,
                    Request::Drain {},
                    at,
                    || true,
                    Guard::default()
                )
                .watching
            );
        }
        assert_eq!(desk.budget.starts.len(), STARTS);

        let mut budget = Budget::default();
        for i in 0..STARTS as u64 {
            assert!(budget.admit(t0 + Duration::from_secs(i)), "{i}");
        }
        // Requests over the budget are refused and do not extend it.
        for late in [16, 300, 599] {
            assert!(!budget.admit(t0 + Duration::from_secs(late)), "{late}");
        }
        assert_eq!(budget.starts.len(), STARTS);
        // Ten minutes after the first start one place is free again.
        assert!(budget.admit(t0 + WINDOW));
        assert!(!budget.admit(t0 + WINDOW));
        assert!(budget.admit(t0 + WINDOW + Duration::from_secs(1)));
        assert!(!budget.admit(t0 + WINDOW + Duration::from_secs(1)));
        // Sixteen more once every earlier one is ten minutes old.
        let later = t0 + WINDOW * 3;
        assert_eq!((0..40).filter(|_| budget.admit(later)).count(), STARTS);
    }

    #[test]
    fn watch_time_on_one_window_adds_up_across_starts() {
        let t0 = Instant::now();
        let used = |target, watched| Used {
            target,
            watched,
            seen: t0,
        };
        let mut budget = Budget::default();
        assert_eq!(budget.carry(7, t0), Some(Duration::ZERO));
        // A restart at once goes on from where the last watcher stopped.
        budget.note(used(7, MIN * 6));
        assert_eq!(budget.carry(7, t0), Some(MIN * 6));
        assert_eq!(budget.carry(8, t0), Some(Duration::ZERO));
        // Unwatched, the window earns 11 minutes back in 10.
        assert_eq!(budget.carry(7, t0 + MIN * 5), Some(MIN / 2));
        assert_eq!(budget.used.len(), 1);
        assert_eq!(budget.carry(7, t0 + MIN * 6), Some(Duration::ZERO));
        assert!(budget.used.is_empty());

        // Used up: no start until a minute of watch time is back.
        let over = Duration::from_millis(80);
        budget.note(used(7, ALLOWED + over));
        assert_eq!(budget.carry(7, t0), None);
        assert_eq!(budget.carry(7, t0 + Duration::from_secs(50)), None);
        assert_eq!(
            budget.carry(7, t0 + MIN),
            Some(ALLOWED - Duration::from_secs(66) + over)
        );
        assert_eq!(budget.carry(8, t0), Some(Duration::ZERO));
        assert_eq!(budget.carry(7, t0 + WINDOW), Some(LIMIT * 2 + over));
        assert_eq!(budget.carry(7, t0 + WINDOW * 3), Some(over));
        assert_eq!(budget.carry(7, t0 + WINDOW * 3 + MIN), Some(Duration::ZERO));
        // A later watcher of the same window replaces the entry.
        budget.note(used(7, MIN * 3));
        budget.note(used(9, MIN));
        budget.note(used(7, MIN * 4));
        assert_eq!(budget.used.len(), 2);
        assert_eq!(budget.carry(7, t0), Some(MIN * 4));

        // The watcher itself reports the time it started from plus its own.
        let shared = Shared::new(
            Scope {
                window: 7,
                thread: 1,
            },
            MIN * 4,
        );
        assert_eq!(shared.used().watched, MIN * 4);
        shared.spend(MIN * 5, t0);
        assert_eq!(shared.used(), used(7, MIN * 5));
    }

    /// One recording of window 7 from `at` for `length`, the way the renderer
    /// runs it: a watcher that ends early is started again at once. Gives
    /// the time its clicks were collected for.
    fn take(budget: &mut Budget, at: Instant, length: Duration) -> Duration {
        let mut done = Duration::ZERO;
        while done < length {
            let Some(carried) = budget.carry(7, at + done) else {
                break;
            };
            let ran = (length - done).min(term(carried));
            done += ran;
            budget.note(Used {
                target: 7,
                watched: carried + ran,
                seen: at + done,
            });
        }
        done
    }

    #[test]
    fn retakes_of_one_window_are_watched_to_their_end() {
        let t0 = Instant::now();
        // The renderer ends a recording after ten minutes.
        let full = MIN * 10;
        assert_eq!(term(Duration::ZERO), LIMIT);
        assert_eq!(term(ALLOWED - MIN), MIN);
        assert_eq!(term(ALLOWED + MIN), Duration::ZERO);

        // Takes of these minutes, each `gap` seconds after the one before.
        let run = |minutes: &[u32], gap: u64| {
            let (mut budget, mut at) = (Budget::default(), t0);
            let mut watched = vec![];
            for length in minutes.iter().map(|m| MIN * *m) {
                watched.push(take(&mut budget, at, length));
                at += length + Duration::from_secs(gap);
            }
            watched
        };
        let whole = |minutes: &[u32]| minutes.iter().map(|m| MIN * *m).collect::<Vec<_>>();
        for (minutes, gap) in [
            (&[10, 10, 10][..], 30),
            (&[2, 10], 5),
            (&[4, 8], 20),
            (&[6, 6, 6], 20),
            (&[3, 3, 3, 3, 3], 30),
        ] {
            assert_eq!(run(minutes, gap), whole(minutes), "{minutes:?}");
        }
        // A fourth full take right away ends where the window's time does.
        assert_eq!(run(&[10; 4], 30)[3], Duration::from_secs(279));
        // Started again the moment it ends, a watcher gets three terms.
        let mut budget = Budget::default();
        assert_eq!(take(&mut budget, t0, MIN * 90), ALLOWED);
        assert_eq!(budget.carry(7, t0 + ALLOWED), None);
        assert_eq!(
            budget.carry(7, t0 + ALLOWED + Duration::from_secs(54)),
            None
        );
        assert_eq!(
            term(budget.carry(7, t0 + ALLOWED + MIN).unwrap()),
            MIN + Duration::from_secs(6)
        );
        assert_eq!(take(&mut Budget::default(), t0, full), full);
    }

    #[test]
    fn a_watcher_that_ends_itself_keeps_events_only_for_a_reader() {
        let calm = Duration::from_secs(1);
        assert_eq!(ending(false, false, calm, true), None);
        assert_eq!(ending(false, false, SILENCE, true), None);
        // The window closed, or the watch time is used up.
        assert_eq!(ending(true, false, calm, true), Some(Ending::Keep));
        assert_eq!(ending(false, true, calm, true), Some(Ending::Keep));
        // Nobody drains.
        let silent = SILENCE + Duration::from_millis(1);
        assert_eq!(ending(false, false, silent, true), Some(Ending::Drop));
        assert_eq!(ending(true, false, silent, true), Some(Ending::Drop));
        // The login the watcher was started under is over.
        assert_eq!(ending(false, false, calm, false), Some(Ending::Drop));
        assert_eq!(ending(true, true, calm, false), Some(Ending::Drop));
    }

    #[test]
    fn a_closed_watcher_gives_its_last_events_to_one_drain() {
        let at = Instant::now();
        let closed = || {
            let watch = idle(7, 3);
            watch.shared.push(at, Seen::Screen("발주 등록".into()));
            let found = outcome(UIA_ButtonControlTypeId, false, "저장");
            watch.shared.push(
                at,
                Seen::Click {
                    found,
                    place: None,
                    right: false,
                    program: None,
                },
            );
            watch.shared.close();
            // Nothing is collected once the hook is gone.
            watch.shared.push(at, Seen::Screen("늦음".into()));
            Desk {
                watch: Some(watch),
                ..Desk::default()
            }
        };
        let mut desk = closed();
        // Pause and resume leave it alone and never bring the hook back.
        for request in [Request::Pause {}, Request::Resume {}] {
            let reply = serve(&mut desk, 3, request, at, || true, Guard::default());
            assert!(!reply.watching && reply.events.is_empty());
            assert!(desk.watch.as_ref().is_some_and(|w| w.hook.is_none()));
        }
        let last = serve(
            &mut desk,
            3,
            Request::Drain {},
            at,
            || true,
            Guard::default(),
        );
        assert!(!last.watching);
        assert_eq!(
            json!(last.events),
            json!([
                {"kind":"screen","ageMs":0,"name":"발주 등록"},
                {"kind":"click","ageMs":0,"role":"button","name":"저장","hint":"","x":null,"y":null,"button":"left"}
            ])
        );
        assert!(desk.watch.is_none());
        assert_eq!(desk.budget.used[0].target, 7);
        let again = serve(
            &mut desk,
            3,
            Request::Drain {},
            at,
            || true,
            Guard::default(),
        );
        assert!(!again.watching && again.events.is_empty());

        // Another login, a stop or a new start get nothing.
        for (generation, request) in [
            (4, Request::Drain {}),
            (3, Request::Stop {}),
            (
                3,
                Request::Start {
                    source: "window:1:0".into(),
                },
            ),
        ] {
            let mut desk = closed();
            let reply = serve(
                &mut desk,
                generation,
                request,
                at,
                || true,
                Guard::default(),
            );
            assert!(!reply.watching && reply.events.is_empty() && desk.watch.is_none());
        }
        // So does a drain that comes after the watcher dropped them.
        let mut desk = closed();
        desk.watch.as_ref().unwrap().shared.end();
        let reply = serve(
            &mut desk,
            3,
            Request::Drain {},
            at,
            || true,
            Guard::default(),
        );
        assert!(!reply.watching && reply.events.is_empty() && desk.watch.is_none());

        // An open watcher answers a drain as before.
        let mut desk = Desk {
            watch: Some(idle(7, 3)),
            ..Desk::default()
        };
        desk.watch
            .as_ref()
            .unwrap()
            .shared
            .push(at, Seen::Screen("조회".into()));
        let reply = serve(
            &mut desk,
            3,
            Request::Drain {},
            at,
            || true,
            Guard::default(),
        );
        assert!(reply.watching && reply.events.len() == 1 && desk.watch.is_some());
    }

    #[test]
    fn only_a_plain_identifier_is_kept_as_an_id() {
        let longest = "a".repeat(64);
        for kept in [
            "btn-query",
            "a",
            "Tab_b",
            "ctl00.Main:Grid-123",
            "RootWebArea",
            longest.as_str(),
        ] {
            assert_eq!(ident(kept).as_deref(), Some(kept));
        }
        for dropped in [
            "",
            "9row",
            "_row",
            "-row",
            ":r1a:",
            "row 1",
            "row/1",
            "행1",
            "btnＡ",
            "row1234",
            "ember20261216",
            "kim@example.invalid",
            "{f81d4fae-7dec}",
            &"a".repeat(65),
        ] {
            assert_eq!(ident(dropped), None, "{dropped}");
        }
    }

    #[test]
    fn a_page_address_is_sent_as_origin_and_path_only() {
        for (raw, sent) in [
            (
                "https://mes.example.invalid/equipment/list",
                "https://mes.example.invalid/equipment/list",
            ),
            ("http://127.0.0.1:54396/p1", "http://127.0.0.1:54396/p1"),
            (
                "https://mes.example.invalid",
                "https://mes.example.invalid/",
            ),
            // A query and a fragment are not sent, whatever they hold.
            (
                "https://mes.example.invalid/po?id=20261216&token=made-up#row-7",
                "https://mes.example.invalid/po",
            ),
            (
                "http://mes.example.invalid:8080/#/orders/7",
                "http://mes.example.invalid:8080/",
            ),
            (
                "HTTPS://MES.Example.invalid:443/Po",
                "https://mes.example.invalid/Po",
            ),
            (
                "https://mes.example.invalid/발주 목록",
                "https://mes.example.invalid/%EB%B0%9C%EC%A3%BC%20%EB%AA%A9%EB%A1%9D",
            ),
        ] {
            assert_eq!(page(raw).as_deref(), Some(sent), "{raw}");
            assert!(skills::address(sent));
        }
        let long = |path: usize| format!("https://mes.example.invalid/{}", "a".repeat(path));
        assert_eq!(page(&long(272)).map(|sent| units(&sent)), Some(300));
        let asked = format!("{}?q={}", long(272), "b".repeat(4000));
        assert_eq!(page(&asked), Some(long(272)));
        for left_out in [
            long(273),
            "https://kim:made-up@mes.example.invalid/po".into(),
            "https://kim@mes.example.invalid/po".into(),
            "ftp://files.example.invalid/po".into(),
            "file:///C:/Users/kim/po.html".into(),
            "chrome://settings/".into(),
            "edge://newtab/".into(),
            "about:blank".into(),
            "data:text/html,<p>po</p>".into(),
            "javascript:void(0)".into(),
            "blob:https://mes.example.invalid/1b9d".into(),
            "chrome-extension://abcdefgh/popup.html".into(),
            // What the address bar shows.
            "mes.example.invalid/po".into(),
            "127.0.0.1:54396/p1".into(),
            "설비 조회".into(),
            String::new(),
        ] {
            assert_eq!(page(&left_out), None, "{left_out}");
        }
    }

    #[test]
    fn a_program_is_a_file_name_and_a_product_name_within_limits() {
        let named = |path: &str, description: &str| {
            program(path, description).map(|found| (found.file, found.name))
        };
        let pair = |file: &str, name: &str| Some((file.to_string(), name.to_string()));
        assert_eq!(
            named(
                "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
                "Google Chrome"
            ),
            pair("chrome.exe", "Google Chrome")
        );
        assert_eq!(
            named("D:/tools/EXCEL.EXE", " Microsoft \t Excel "),
            pair("EXCEL.EXE", "Microsoft Excel")
        );
        // Without a usable description the file name stands in.
        assert_eq!(named("C:\\ERP\\erp.exe", ""), pair("erp.exe", "erp"));
        assert_eq!(named("C:\\ERP\\erp", " "), pair("erp", "erp"));
        let product = "가".repeat(PRODUCT);
        assert_eq!(
            named("C:\\ERP\\erp.exe", &product),
            pair("erp.exe", &product)
        );
        for unfit in [
            format!("{product}가"),
            "ERP\u{202e}exe".into(),
            "ERP\u{7}".into(),
        ] {
            assert_eq!(named("C:\\ERP\\erp.exe", &unfit), pair("erp.exe", "erp"));
        }
        let file = |stem: usize| format!("{}.exe", "a".repeat(stem));
        assert_eq!(
            named(&format!("C:\\ERP\\{}", file(60)), "ERP"),
            pair(&file(60), "ERP")
        );
        assert_eq!(named(&format!("C:\\ERP\\{}", file(61)), "ERP"), None);
        // A file name that fits can be too long to stand in for the product.
        assert_eq!(named(&"b".repeat(FILE), ""), None);
        for nameless in ["C:\\ERP\\", "", "erp.exe:stream", ".exe"] {
            assert_eq!(named(nameless, ""), None, "{nameless}");
        }
        assert_eq!(named("C:\\ERP\\", "ERP"), None);
    }

    #[test]
    fn text_that_spells_a_sign_in_value_is_dropped() {
        let guard = logins::fixture(&[("kim.minsu", "Made-Up#Pass")]);
        let mut found = outcome(UIA_ButtonControlTypeId, false, "Kim.Minsu 님 로그아웃");
        assert_eq!(found.name, "Kim.Minsu 님 로그아웃");
        found.id = Some("menu-kim.minsu".into());
        found.address = Some("https://mes.example.invalid/u/kim.minsu".into());
        assert_eq!(
            found.cleared(&guard),
            outcome(UIA_ButtonControlTypeId, false, "")
        );
        let row = outcome(UIA_ListItemControlTypeId, false, "kim.minsu");
        assert_eq!(row.hint, "kim.minsu");
        assert_eq!(
            row.cleared(&guard),
            outcome(UIA_ListItemControlTypeId, false, "")
        );
        // A password counts in its own letter case, also percent-encoded.
        let mut typed = outcome(UIA_TextControlTypeId, false, "Made-Up#Pass");
        typed.address = Some("https://mes.example.invalid/Made-Up%23Pass".into());
        assert_eq!(
            typed.cleared(&guard),
            outcome(UIA_TextControlTypeId, false, "")
        );
        assert_eq!(unheld(&guard, title("kim.minsu - 사내 포털")), "");

        let mut kept = outcome(UIA_ButtonControlTypeId, false, "조회");
        kept.id = Some("btn-query".into());
        kept.address = Some("https://mes.example.invalid/made-up%23pass".into());
        let same = kept.cleared(&guard);
        assert_eq!(
            (
                same.name.as_str(),
                same.id.as_deref(),
                same.address.is_some()
            ),
            ("조회", Some("btn-query"), true)
        );
        assert_eq!(unheld(&guard, title("발주 등록 - ERP")), "발주 등록 - ERP");
        // No file, or one that is refused, holds nothing.
        assert_eq!(unheld(&Guard::default(), "kim.minsu".into()), "kim.minsu");
    }

    #[test]
    fn a_press_tells_its_control_and_page_and_a_watch_its_program_once() {
        let at = Instant::now();
        let mut watch = idle(7, 3);
        watch.program = program("C:\\Program Files\\Chrome\\chrome.exe", "Google Chrome");
        let mut found = outcome(UIA_ButtonControlTypeId, false, "조회");
        found.id = ident("btn-query");
        found.address = page("https://mes.example.invalid/equipment?line=2");
        watch.shared.push(
            at,
            Seen::Click {
                found,
                place: Some((0.25, 0.5)),
                right: false,
                program: None,
            },
        );
        let mut desk = Desk {
            watch: Some(watch),
            ..Desk::default()
        };
        for request in [Request::Pause {}, Request::Resume {}] {
            let reply = serve(&mut desk, 3, request, at, || true, Guard::default());
            assert!(reply.program.is_none());
        }
        let first = serve(
            &mut desk,
            3,
            Request::Drain {},
            at,
            || true,
            Guard::default(),
        );
        assert_eq!(
            json!(first),
            json!({"watching":true,"events":[
                {"kind":"click","ageMs":0,"role":"button","name":"조회","hint":"","x":0.25,"y":0.5,"button":"left",
                 "id":"btn-query","address":"https://mes.example.invalid/equipment"}
            ],"program":{"file":"chrome.exe","name":"Google Chrome"}})
        );
        let next = serve(
            &mut desk,
            3,
            Request::Drain {},
            at,
            || true,
            Guard::default(),
        );
        assert_eq!(json!(next), json!({"watching":true,"events":[]}));
        // The store takes every role this watcher names.
        for control in [
            UIA_ButtonControlTypeId,
            UIA_HyperlinkControlTypeId,
            UIA_MenuItemControlTypeId,
            UIA_TabItemControlTypeId,
            UIA_CheckBoxControlTypeId,
            UIA_RadioButtonControlTypeId,
            UIA_ComboBoxControlTypeId,
            UIA_EditControlTypeId,
            UIA_TreeItemControlTypeId,
            UIA_HeaderItemControlTypeId,
            UIA_ListItemControlTypeId,
            UIA_TextControlTypeId,
            UIA_PaneControlTypeId,
        ] {
            assert!(skills::ROLES.contains(&role(control)));
        }
        assert!(skills::ROLES.contains(&outcome(UIA_EditControlTypeId, true, "").role));
    }

    // A window this test makes and never shows. No press is watched, and
    // above that window the walk meets only the root of the desktop.
    #[test]
    fn a_window_of_this_test_has_a_program_and_no_page_above_it() {
        use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow};
        let (made, window) = mpsc::channel();
        let (done, quit) = mpsc::channel::<()>();
        let pump = thread::spawn(move || {
            // SAFETY: a window of a system class that this thread makes,
            // answers for and destroys.
            unsafe {
                let window = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    w!("STATIC"),
                    w!("factor-click-watch-test"),
                    WS_POPUP,
                    0,
                    0,
                    8,
                    8,
                    None,
                    None,
                    None,
                    None,
                )
                .expect("window");
                made.send(window.0 as isize).unwrap();
                let mut message = MSG::default();
                while quit.try_recv() == Err(mpsc::TryRecvError::Empty) {
                    MsgWaitForMultipleObjectsEx(None, 20, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
                    while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {}
                }
                let _ = DestroyWindow(window);
            }
        });
        let window = HWND(window.recv().unwrap() as *mut c_void);
        let found = owner(window);
        // SAFETY: COM is initialised and released on this test thread.
        let walked = unsafe {
            assert!(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
            let walked = Lens::open(window).and_then(|lens| {
                let element = lens.automation.ElementFromHandle(window).ok()?;
                let control = element.CurrentControlType().ok()?;
                let until = Instant::now() + Duration::from_secs(3);
                let above = lens.document(&element, control, until);
                Some((
                    above.map(|page| page.is_some()),
                    lens.address(&element, control, until),
                ))
            });
            CoUninitialize();
            walked
        };
        done.send(()).unwrap();
        pump.join().unwrap();

        let own = std::env::current_exe().unwrap();
        let found = found.expect("program");
        assert_eq!(found.file, own.file_name().unwrap().to_string_lossy());
        assert!(!found.name.trim().is_empty() && units(&found.name) <= PRODUCT);
        // A session without UI Automation has nothing to walk. With it the
        // walk ends at the top of the tree and finds no web document.
        if let Some(walked) = walked {
            assert_eq!(walked, (Ok(false), None));
        }
    }

    // Installs the real hook for about ten seconds on the taskbar window.
    // No input is injected and no caption is printed.
    #[test]
    #[ignore = "touches the desktop session; run by hand"]
    fn a_live_watcher_starts_pauses_resumes_and_stops() {
        use windows::core::w;
        use windows::Win32::UI::WindowsAndMessaging::FindWindowW;
        // SAFETY: looks up a window by class name.
        let bar = unsafe { FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) }.expect("taskbar");
        let start = || Request::Start {
            source: format!("window:{}:0", bar.0 as isize),
        };
        let hooked = |desk: &Desk| {
            let hook = desk.watch.as_ref().and_then(|w| w.hook.as_ref());
            hook.is_some_and(|hook| !hook.thread.is_finished())
        };
        let mut desk = Desk::default();
        assert!(
            serve(
                &mut desk,
                4,
                start(),
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        thread::sleep(Duration::from_millis(700));
        let first = serve(
            &mut desk,
            4,
            Request::Drain {},
            Instant::now(),
            || true,
            Guard::default(),
        );
        assert!(first.watching);
        assert!(first.events.iter().all(|e| match e {
            Event::Click { age_ms, .. } | Event::Screen { age_ms, .. } => *age_ms < 2000,
        }));
        assert!(
            serve(
                &mut desk,
                4,
                Request::Pause {},
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        assert!(desk.watch.as_ref().is_some_and(|w| w.hook.is_none()));
        assert!(
            serve(
                &mut desk,
                4,
                Request::Resume {},
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        assert!(hooked(&desk));
        // Another login cannot read or keep this watcher.
        assert!(
            !serve(
                &mut desk,
                5,
                Request::Drain {},
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        assert!(desk.watch.is_none());
        // Its time on this window is carried into the next start.
        let spent = desk.budget.used[0];
        assert_eq!(spent.target, bar.0 as isize);
        assert!(spent.watched > Duration::from_millis(500) && spent.watched < MIN);

        // A closed watcher removes the hook at once and keeps its events
        // for one drain.
        assert!(
            serve(
                &mut desk,
                5,
                start(),
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        let shared = desk.watch.as_ref().unwrap().shared.clone();
        thread::sleep(Duration::from_millis(300));
        shared.push(Instant::now(), Seen::Screen("닫기".into()));
        shared.close();
        thread::sleep(Duration::from_millis(400));
        assert!(!hooked(&desk));
        let last = serve(
            &mut desk,
            5,
            Request::Drain {},
            Instant::now(),
            || true,
            Guard::default(),
        );
        assert!(!last.watching && desk.watch.is_none());
        assert!(matches!(last.events.last(), Some(Event::Screen { name, .. }) if name == "닫기"));

        // The watcher stops by itself when its login is over.
        let login = Arc::new(AtomicBool::new(true));
        let current = login.clone();
        let live = move || current.load(Relaxed);
        assert!(
            serve(
                &mut desk,
                5,
                start(),
                Instant::now(),
                live,
                Guard::default()
            )
            .watching
        );
        let shared = desk.watch.as_ref().unwrap().shared.clone();
        thread::sleep(Duration::from_millis(300));
        assert!(shared.open() && hooked(&desk));
        login.store(false, Relaxed);
        thread::sleep(POLL + Duration::from_millis(400));
        assert_eq!(shared.phase.load(Relaxed), ENDED);
        assert!(!hooked(&desk));
        assert!(
            !serve(
                &mut desk,
                5,
                Request::Drain {},
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        assert!(desk.watch.is_none());

        assert!(
            serve(
                &mut desk,
                5,
                start(),
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        let shared = desk.watch.as_ref().unwrap().shared.clone();
        let frame = {
            let mut frame = RECT::default();
            // SAFETY: `frame` is a valid RECT.
            unsafe { GetWindowRect(bar, &mut frame) }.unwrap();
            frame
        };
        let middle = POINT {
            x: (frame.left + frame.right) / 2,
            y: (frame.top + frame.bottom) / 2,
        };
        assert!(place(bar, middle).is_some());
        // When nothing covers the taskbar there, the press is inside for
        // this watcher and outside for a window of another thread, which
        // is what an Explorer folder window is to the taskbar.
        let scope = shared.scope;
        if under(scope, middle).is_some_and(|hit| hit.owned) {
            assert!(inside(scope, middle));
            let folder = Scope {
                window: scope.window + 1,
                thread: scope.thread + 1,
            };
            let hit = under(folder, middle).expect("taskbar");
            assert!(!hit.owned && !hit.foreign && hit.lone && !hit.thread);
            assert!(hit.style & WS_CAPTION.0 != WS_CAPTION.0 && hit.style & WS_POPUP.0 != 0);
            assert!(!inside(folder, middle));
            // The same with a real folder window, when one is open.
            // SAFETY: looks up a window by class name.
            let folder = unsafe { FindWindowW(w!("CabinetWClass"), PCWSTR::null()) };
            let folder = folder
                .ok()
                .map(|window| format!("window:{}:0", window.0 as isize));
            if let Some(folder) = folder.and_then(|source| target(&source)) {
                assert!(!inside(folder, middle));
                eprintln!("checked against an open folder window");
            }
        }
        // SAFETY: COM is initialised and released on this test thread.
        unsafe {
            assert!(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
            {
                let lens = Lens::open(bar).expect("automation");
                let started = Instant::now();
                let found = lens.read(middle);
                assert!(started.elapsed() < Duration::from_secs(3));
                assert!(units(&found.name) <= NAME && units(&found.hint) <= HINT);
            }
            CoUninitialize();
        }
        // Without a drain the watcher removes itself.
        thread::sleep(SILENCE + Duration::from_millis(900));
        assert_eq!(shared.phase.load(Relaxed), ENDED);
        assert!(
            !serve(
                &mut desk,
                5,
                Request::Drain {},
                Instant::now(),
                || true,
                Guard::default()
            )
            .watching
        );
        assert!(desk.watch.is_none());
        assert_eq!(desk.budget.starts.len(), 4);
    }
}

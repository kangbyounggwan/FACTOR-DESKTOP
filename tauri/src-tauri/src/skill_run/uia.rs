//! A program on this PC, driven through UI Automation once the user has
//! allowed the run. A press is the default action of one named control: it
//! reaches the program as a click, with no pointer or key input and without
//! bringing its window to the front. Nothing is typed but a sign-in from the
//! logins file, set as the value of the two fields themselves, which alone
//! may bring the window forward. A run through several programs puts the
//! window of the next one before the others, since a covered page takes no
//! press, and leaves the focus where it is. The program is the user's own:
//! its window is never moved or closed, controls are read only to find the
//! one to press and what the dialog around it says, and nothing but the
//! window title and such a dialog's words is handed on.
use super::{
    cdp::line, classify, held, sign_in_form, submit, whereabouts, Act, Acted, Driver, Evidence,
    Halt, Notice, Page, Plan, Program, Said, Where, WORDS,
};
use crate::{
    click_watch,
    logins::{self, At, Login},
    policy,
};
use std::{
    collections::{HashMap, HashSet},
    ffi::c_void,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::AppHandle;
use windows::core::{AgileReference, BOOL, BSTR, PWSTR};
use windows::Win32::{
    Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED},
    System::{
        Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
        Threading::{
            GetCurrentProcess, GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW,
            PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        },
        Variant::VARIANT,
    },
    UI::{
        Accessibility::{
            CUIAutomation8, IUIAutomation2, IUIAutomationCacheRequest, IUIAutomationCondition,
            IUIAutomationElement, IUIAutomationLegacyIAccessiblePattern, IUIAutomationTreeWalker,
            IUIAutomationValuePattern, TreeScope_Descendants, UIA_AriaPropertiesPropertyId,
            UIA_AriaRolePropertyId, UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId,
            UIA_ButtonControlTypeId, UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId,
            UIA_ControlTypePropertyId, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
            UIA_FrameworkIdPropertyId, UIA_HelpTextPropertyId, UIA_HyperlinkControlTypeId,
            UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId,
            UIA_LegacyIAccessiblePatternId, UIA_ListControlTypeId, UIA_MenuBarControlTypeId,
            UIA_MenuItemControlTypeId, UIA_NamePropertyId, UIA_NativeWindowHandlePropertyId,
            UIA_PaneControlTypeId, UIA_RadioButtonControlTypeId, UIA_SpinnerControlTypeId,
            UIA_SplitButtonControlTypeId, UIA_TabItemControlTypeId, UIA_TextControlTypeId,
            UIA_TitleBarControlTypeId, UIA_ValuePatternId, UIA_WindowControlTypeId,
            UIA_CONTROLTYPE_ID, UIA_PROPERTY_ID,
        },
        WindowsAndMessaging::{
            EnumChildWindows, EnumWindows, GetClassNameW, GetDlgCtrlID, GetWindow,
            GetWindowLongPtrW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
            IsWindow, IsWindowVisible, SetWindowPos, ShowWindowAsync, GWL_EXSTYLE, GWL_STYLE,
            GW_OWNER, HWND_NOTOPMOST, HWND_TOPMOST, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOSIZE, SW_SHOWNOACTIVATE, WS_DISABLED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        },
    },
};
use zeroize::{Zeroize, Zeroizing};

/// How long one question to the program may stay unanswered. A page of
/// eighteen thousand controls answers a search in half a second.
const CONNECT: u32 = 1000;
const TRANSACT: u32 = 3000;
/// The time between two looks at the program, and between two looks at the
/// halt while waiting.
const LOOK: Duration = Duration::from_millis(150);
const WAIT: Duration = Duration::from_millis(50);
/// A browser builds its tree at the first question, which may come back
/// empty, and has it this long after.
const BUILD: Duration = Duration::from_millis(700);
/// A press that opens a dialog answers only when that dialog closes. Past
/// this time it counts as carried out and is never sent twice.
const PRESS: Duration = Duration::from_secs(2);
/// After a press the windows of the program are given this long without a
/// change, and no longer than `SETTLE` in all.
const CALM: Duration = Duration::from_millis(300);
const SETTLE: Duration = Duration::from_millis(1500);
/// What a call keeps of its limit for its last question, press and settling.
const SPARE: Duration = Duration::from_secs(7);
/// "Several" and "must be visible" are answered once they have held this
/// long: a screen that is still changing shows them in passing.
const STEADY: Duration = Duration::from_secs(1);
/// How long a press recorded on one page waits for that page while another
/// page of the same site is showing.
const ARRIVE: Duration = Duration::from_secs(3);
/// How long a sign-in is given to take the form away.
const SIGNED: Duration = Duration::from_secs(10);
/// Deeper than any page measured.
const HOPS: usize = 64;
/// Up to this many like-named controls are looked at one by one.
const FEW: usize = 8;
/// "Not enabled": what a browser answers a press with while its page is not
/// on screen. Nothing was pressed.
const SHUT: u32 = 0x8004_0200;
/// "Element not available": the control went away before the press reached
/// it.
const LOST: u32 = 0x8004_0201;
/// The marker of a default button among the states of a control.
const DEFAULT: u32 = 0x100;
/// ES_MULTILINE: an edit window of several lines.
const MULTILINE: u32 = 0x4;
/// For these the system may stand in with a click of the real pointer or
/// with keystrokes, which would go to whatever the user is working in. That
/// was not measured, since a test of it would do just that.
const POINTED: [&str; 5] = [
    "systabcontrol32",
    "toolbarwindow32",
    "syslistview32",
    "sysheader32",
    "#32768",
];
/// Controls whose captions name them rather than say anything: buttons,
/// links, fields and lists, with all inside them.
const CONTROLS: [UIA_CONTROLTYPE_ID; 9] = [
    UIA_ButtonControlTypeId,
    UIA_SplitButtonControlTypeId,
    UIA_HyperlinkControlTypeId,
    UIA_EditControlTypeId,
    UIA_CheckBoxControlTypeId,
    UIA_RadioButtonControlTypeId,
    UIA_ComboBoxControlTypeId,
    UIA_ListControlTypeId,
    UIA_SpinnerControlTypeId,
];
/// How many items of a dialog are looked at for what it says, and how many
/// of its buttons are read by caption.
const ITEMS: usize = 200;
const BUTTONS: usize = 20;

fn kinds(role: &str) -> &'static [UIA_CONTROLTYPE_ID] {
    match role {
        "button" => &[UIA_ButtonControlTypeId, UIA_SplitButtonControlTypeId],
        "link" => &[UIA_HyperlinkControlTypeId],
        "menu" => &[UIA_MenuItemControlTypeId],
        "tab" => &[UIA_TabItemControlTypeId],
        "check" => &[UIA_CheckBoxControlTypeId],
        "radio" => &[UIA_RadioButtonControlTypeId],
        _ => &[],
    }
}
/// A caption as it is compared: the way it reads, without case.
fn plain(name: &str) -> String {
    click_watch::shown(name).to_lowercase()
}
/// What tells one control from another.
struct Mark {
    kind: UIA_CONTROLTYPE_ID,
    name: String,
    id: String,
}
/// The controls a step means: those of the role whose caption reads as
/// recorded, and of several the one that carries the recorded id, when
/// exactly one does. An id alone never stands for a caption that changed:
/// the control may do something else by now.
fn meant(marks: &[Mark], role: &str, name: &str, id: Option<&str>) -> Vec<usize> {
    let (kinds, wanted) = (kinds(role), plain(name));
    let fits = |mark: &Mark| kinds.contains(&mark.kind) && plain(&mark.name) == wanted;
    let found: Vec<usize> = (0..marks.len()).filter(|at| fits(&marks[*at])).collect();
    let carries = |at: &&usize| id.is_some_and(|id| marks[**at].id == id);
    match found.iter().filter(carries).collect::<Vec<_>>()[..] {
        [one] => vec![*one],
        _ => found,
    }
}
#[derive(Debug, PartialEq)]
enum Verdict {
    One,
    Several(u32),
    Hidden,
    Missing,
}
/// What the controls a step means come to. `ready`: enabled, on screen and
/// free to press. `unseen`: one is off screen where showing the window would
/// bring it back. `shut`: a browser window whose page is not drawn.
fn verdict(ready: usize, unseen: bool, shut: bool) -> Verdict {
    match ready {
        0 if unseen || shut => Verdict::Hidden,
        0 => Verdict::Missing,
        1 => Verdict::One,
        many => Verdict::Several(many as u32),
    }
}
/// Facts about one control that decide whether a press may be sent to it.
struct Facts {
    password: bool,
    /// No framework of its own answers for it, so the system stands in.
    bare: bool,
    /// It is part of the window frame: the title bar or the menu bar.
    frame: bool,
    /// The class of the window that holds it, when that could be told.
    host: Option<String>,
}
fn refused(facts: &Facts) -> bool {
    let pointed = |class: &String| {
        let class = class.to_lowercase();
        POINTED.iter().any(|name| class.contains(name))
    };
    facts.password || (facts.bare && (facts.frame || facts.host.as_ref().is_none_or(pointed)))
}
/// A file or print dialog of the system: a dialog that holds the shell's
/// file view, or the printer list beside its properties button. `parts` are
/// class and control id of the windows inside.
fn sealed(class: &str, parts: &[(String, i32)]) -> bool {
    let has = |name: &str, id: Option<i32>| {
        let fits = |(class, at): &(String, i32)| {
            class.eq_ignore_ascii_case(name) && id.is_none_or(|id| id == *at)
        };
        parts.iter().any(fits)
    };
    class == "#32770"
        && (has("DUIViewWndClassName", None)
            || has("SHELLDLL_DefView", None)
            || (has("ComboBox", Some(0x473)) && has("Button", Some(0x401))))
}
/// Plain facts about a top-level window.
#[derive(Clone, Copy)]
struct Top {
    shown: bool,
    /// It belongs to the process of the target.
    process: bool,
    /// It is the target, or its owner chain ends where the target's does.
    kin: bool,
    /// It takes input: a window is disabled while its dialog is open.
    taking: bool,
    sealed: bool,
}
/// Whether a run acts in a window.
fn within(top: &Top) -> bool {
    top.shown && top.process && top.kin && top.taking && !top.sealed
}
/// A process that is not elevated must not drive one that is, and one whose
/// standing cannot be read is taken for elevated.
fn drivable(own: bool, target: Option<bool>) -> bool {
    own || target == Some(false)
}
/// Where a sign-in form signs in.
#[derive(Debug, PartialEq)]
enum Spot {
    /// A web page, by its top-level origin.
    Page(String),
    Program,
}
impl Spot {
    fn at<'a>(&'a self, file: &'a str) -> At<'a> {
        match self {
            Spot::Page(origin) => At::Origin(origin),
            Spot::Program => At::Program(file),
        }
    }
    /// What a place is remembered by once a sign-in was tried there.
    fn key(&self) -> &str {
        match self {
            Spot::Page(origin) => origin,
            Spot::Program => "",
        }
    }
}
/// The place of a password edit. `pages` are the addresses of the web
/// documents above it, innermost first: none means the program itself. A
/// frame of another origin than its page is no place at all, since a value
/// of the page's entry must not go into it.
fn spot(pages: &[String]) -> Option<Spot> {
    let Some(top) = pages.last() else {
        return Some(Spot::Program);
    };
    let origin = |address: &String| {
        let origin = url::Url::parse(address).ok()?.origin();
        origin.is_tuple().then_some(origin)
    };
    let top = origin(top)?;
    pages
        .iter()
        .all(|page| origin(page).as_ref() == Some(&top))
        .then(|| Spot::Page(top.ascii_serialization()))
}
/// One edit of the dialog or pane a password edit sits in, in tree order.
struct Field {
    password: bool,
    /// Enabled and on screen.
    usable: bool,
}
/// The edit the id goes into: the usable one nearest before the password.
fn id_field(fields: &[Field], password: usize) -> Option<usize> {
    fields[..password]
        .iter()
        .rposition(|field| field.usable && !field.password)
}
struct Button {
    default: bool,
    name: String,
}
/// The button that sends a sign-in, under the rule of both drivers. A
/// form's default buttons, the ones Enter would press, are what could send
/// it, or all its buttons when it has none.
fn sender(buttons: &[Button]) -> Option<usize> {
    let defaults = buttons.iter().any(|button| button.default);
    let sends: Vec<usize> = (0..buttons.len())
        .filter(|at| !defaults || buttons[*at].default)
        .collect();
    let captions: Vec<String> = sends.iter().map(|at| buttons[*at].name.clone()).collect();
    submit(&captions).map(|at| sends[at])
}
/// A window title under the rule of the click watcher: hidden characters
/// out, white space joined, and nothing of a title that carries a mail
/// address, a link or a file path. It is handed over uncut, since the engine
/// cuts only after sign-in values are blacked out.
fn title(raw: &str) -> String {
    let shown: String = raw
        .chars()
        .filter(|c| !policy::hidden(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let text = shown.split_whitespace().collect::<Vec<_>>().join(" ");
    let drive =
        |w: &[u8]| w[0].is_ascii_alphabetic() && w[1] == b':' && matches!(w[2], b'\\' | b'/');
    let located = text.contains(['@', '＠'])
        || text.contains("://")
        || text.contains("\\\\")
        || text.as_bytes().windows(3).any(drive);
    if located {
        String::new()
    } else {
        text
    }
}
/// Whether a top-level window is a dialog box of the target's: a dialog of
/// the system's kind, a window the target waits on, or any other window of
/// the target that came up after the run opened it (`new`). The target's
/// own window is none.
fn boxed(target: bool, class: &str, waits: bool, new: bool) -> bool {
    !target && (class == "#32770" || waits || new)
}
/// Whether a box covers the whole of another: a dialog that is the page.
fn covers(at: &RECT, page: &RECT) -> bool {
    at.left <= page.left && at.top <= page.top && at.right >= page.right && at.bottom >= page.bottom
}
/// What a dialog says on one line: its name and description, then its words
/// outside its controls, up to `WORDS`. A window with no words of its own,
/// such as a form of fields, says nothing.
fn spoken(name: String, help: String, words: Vec<String>) -> String {
    if words.is_empty() {
        return String::new();
    }
    let parts: Vec<String> = [name, help].into_iter().chain(words).collect();
    line(&parts.join(" "), WORDS)
}
/// What a window or a dialog of a page says outside its controls, and the
/// captions of its buttons: the text items under `root` in tree order, none
/// inside a button, link, field or list, and none of the title bar or the
/// menu bar, whose close button is the window's, not the dialog's. Reading
/// stops after `ITEMS` items, words at `WORDS` units, captions at
/// `BUTTONS`.
fn words<N>(
    root: &N,
    kids: impl Fn(&N) -> Vec<N>,
    fact: impl Fn(&N) -> (UIA_CONTROLTYPE_ID, String),
) -> (Vec<String>, Vec<String>) {
    let (mut out, mut buttons, mut size) = (vec![], vec![], 0);
    let mut left: Vec<N> = kids(root).into_iter().rev().collect();
    for _ in 0..ITEMS {
        let Some(node) = left
            .pop()
            .filter(|_| size < WORDS || buttons.len() < BUTTONS)
        else {
            break;
        };
        let (kind, name) = fact(&node);
        if [UIA_ButtonControlTypeId, UIA_SplitButtonControlTypeId].contains(&kind) {
            if buttons.len() < BUTTONS && !name.trim().is_empty() {
                buttons.push(name);
            }
            continue;
        }
        if CONTROLS.contains(&kind)
            || [UIA_TitleBarControlTypeId, UIA_MenuBarControlTypeId].contains(&kind)
        {
            continue;
        }
        if kind == UIA_TextControlTypeId && !name.trim().is_empty() && size < WORDS {
            size += name.encode_utf16().count() + 1;
            out.push(name);
        }
        left.extend(kids(&node).into_iter().rev());
    }
    (out, buttons)
}

unsafe extern "system" fn each(window: HWND, list: LPARAM) -> BOOL {
    // SAFETY: `list` is the Vec of the function that started the
    // enumeration, which waits for it to end.
    unsafe { (*(list.0 as *mut Vec<HWND>)).push(window) };
    true.into()
}
/// The top-level windows, the topmost first.
fn tops() -> Vec<HWND> {
    let mut list = Vec::<HWND>::new();
    // SAFETY: the callback gets the list it fills and nothing else.
    let _ = unsafe { EnumWindows(Some(each), LPARAM(&raw mut list as isize)) };
    list
}
/// Class and control id of every window inside a window.
fn parts(window: HWND) -> Vec<(String, i32)> {
    let mut list = Vec::<HWND>::new();
    // SAFETY: as in tops(); the id is a handle query.
    unsafe {
        let _ = EnumChildWindows(Some(window), Some(each), LPARAM(&raw mut list as isize));
        list.into_iter()
            .map(|inner| (class(inner), GetDlgCtrlID(inner)))
            .collect()
    }
}
fn class(window: HWND) -> String {
    let mut text = [0u16; 256];
    // SAFETY: the buffer length is passed with the slice.
    let length = unsafe { GetClassNameW(window, &mut text) };
    String::from_utf16_lossy(&text[..length.clamp(0, 256) as usize])
}
fn caption(window: HWND) -> String {
    let mut text = [0u16; 512];
    // SAFETY: the buffer length is passed with the slice. Reading another
    // process's title does not send it a message.
    let length = unsafe { GetWindowTextW(window, &mut text) };
    String::from_utf16_lossy(&text[..length.clamp(0, 512) as usize])
}
/// The process of a window, 0 for a handle that is no window.
fn process(window: HWND) -> u32 {
    let mut process = 0u32;
    // SAFETY: handle query only.
    unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
    process
}
/// On screen for a person: visible and not held back by the system, as a
/// window on another desktop is.
fn shown(window: HWND) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: handle queries; the size passed is the size of `cloaked`.
    unsafe {
        IsWindowVisible(window).as_bool()
            && (DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&raw mut cloaked).cast(), 4).is_err()
                || cloaked == 0)
    }
}
fn iconic(window: HWND) -> bool {
    // SAFETY: handle query only.
    unsafe { IsIconic(window) }.as_bool()
}
/// Puts a window before the others, out of the taskbar when it is minimised,
/// and gives it no focus. The system may keep a program in the background
/// from going above the window in front, so the window is made topmost and at
/// once an ordinary one again, which leaves it there.
fn raise(window: HWND) {
    let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
    // SAFETY: requests to the thread of the window. A stale handle is refused.
    unsafe {
        if iconic(window) {
            let _ = ShowWindowAsync(window, SW_SHOWNOACTIVATE);
        }
        if style(window, true) & WS_EX_TOPMOST.0 == 0 {
            for place in [HWND_TOPMOST, HWND_NOTOPMOST] {
                let _ = SetWindowPos(window, Some(place), 0, 0, 0, 0, keep);
            }
        }
    }
}
fn style(window: HWND, ex: bool) -> u32 {
    // SAFETY: handle query only.
    unsafe { GetWindowLongPtrW(window, if ex { GWL_EXSTYLE } else { GWL_STYLE }) as u32 }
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
// The token API is behind a `windows` feature this crate leaves off.
windows::core::link!("advapi32.dll" "system" fn OpenProcessToken(process: HANDLE, access: u32, token: *mut HANDLE) -> BOOL);
windows::core::link!("advapi32.dll" "system" fn GetTokenInformation(token: HANDLE, class: i32, data: *mut c_void, size: u32, needed: *mut u32) -> BOOL);
/// Whether a process runs elevated, when its token may be read.
fn elevated(process: HANDLE) -> Option<bool> {
    const QUERY: u32 = 8;
    const ELEVATION: i32 = 20;
    let (mut token, mut high, mut needed) = (HANDLE::default(), 0u32, 0u32);
    // SAFETY: the token handle is closed before the answer is looked at, and
    // the size passed is the size of `high`.
    unsafe {
        if !OpenProcessToken(process, QUERY, &mut token).as_bool() {
            return None;
        }
        let read = GetTokenInformation(token, ELEVATION, (&raw mut high).cast(), 4, &mut needed);
        let _ = CloseHandle(token);
        read.as_bool().then_some(high != 0)
    }
}
/// The file name of a process's executable in lower case, and whether the
/// process runs elevated.
fn image(process: u32) -> Option<(String, Option<bool>)> {
    let (mut path, mut units) = ([0u16; 1024], 1024u32);
    // SAFETY: handle queries. The buffer length is passed along and the
    // process handle is closed before the result is looked at.
    let high = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok()?;
        let read = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut units,
        );
        let high = elevated(handle);
        let _ = CloseHandle(handle);
        read.ok()?;
        high
    };
    let path = String::from_utf16_lossy(&path[..(units as usize).min(path.len())]);
    let file = path.rsplit(['\\', '/']).next().unwrap_or_default();
    Some((file.to_lowercase(), high))
}
struct Found {
    window: HWND,
    process: u32,
    elevated: Option<bool>,
}
/// The window of a program: the topmost visible top-level window of a
/// process started from that file, never one of this process. A dialog or a
/// palette is not it, but a window whose owner is hidden is, as the forms of
/// some toolkits are.
fn locate(file: &str) -> Option<Found> {
    // SAFETY: no arguments.
    let (own, wanted) = (unsafe { GetCurrentProcessId() }, file.to_lowercase());
    let mut images = HashMap::new();
    tops().into_iter().find_map(|window| {
        let mut frame = RECT::default();
        // SAFETY: handle queries only; `frame` is a valid RECT.
        let (lone, sized) = unsafe {
            (
                GetWindow(window, GW_OWNER)
                    .ok()
                    .is_none_or(|owner| !shown(owner)),
                iconic(window)
                    || (GetWindowRect(window, &mut frame).is_ok()
                        && frame.right > frame.left
                        && frame.bottom > frame.top),
            )
        };
        let process = process(window);
        let tool = style(window, true) & WS_EX_TOOLWINDOW.0 != 0;
        if process == 0 || process == own || !shown(window) || !lone || tool || !sized {
            return None;
        }
        let (name, elevated) = images
            .entry(process)
            .or_insert_with(|| image(process))
            .clone()?;
        (name == wanted).then_some(Found {
            window,
            process,
            elevated,
        })
    })
}
/// The target and the windows of its process under the same owner, such as
/// its dialogs and menus, the topmost first, each with whether a run acts in
/// it.
fn family(target: HWND, of: u32) -> Vec<(HWND, bool)> {
    let root = owners(target).last().copied();
    let member = |window: HWND| {
        let mut top = Top {
            shown: shown(window),
            process: process(window) == of,
            kin: window == target || owners(window).last().copied() == root,
            taking: true,
            sealed: false,
        };
        // Nothing inside a window of another program is looked at.
        if !within(&top) {
            return None;
        }
        let class = class(window);
        top.taking = style(window, false) & WS_DISABLED.0 == 0;
        top.sealed = class == "#32770" && sealed(&class, &parts(window));
        Some((window, within(&top)))
    };
    tops().into_iter().filter_map(member).collect()
}
/// Whether a browser window draws its page: covered, off screen or
/// minimised it does not, and takes no press.
fn drawing(window: HWND) -> bool {
    let mut list = Vec::<HWND>::new();
    // SAFETY: as in tops().
    let _ = unsafe { EnumChildWindows(Some(window), Some(each), LPARAM(&raw mut list as isize)) };
    list.into_iter()
        .any(|inner| class(inner) == "Chrome_RenderWidgetHostHWND" && shown(inner))
}

/// One control as a look found it.
struct Item {
    element: IUIAutomationElement,
    enabled: bool,
    offscreen: bool,
    password: bool,
    /// Drawn by a browser engine, which takes a press only while its page is
    /// on screen.
    web: bool,
    bare: bool,
    window: HWND,
}
struct Lens {
    automation: IUIAutomation2,
    walker: IUIAutomationTreeWalker,
    /// What is fetched with every control found.
    cache: IUIAutomationCacheRequest,
}
/// What stands above a password edit.
struct Above {
    /// The addresses of the web documents, innermost first.
    pages: Vec<String>,
    /// The dialog, pane or document the edit sits in.
    container: IUIAutomationElement,
    /// A dialog of a page, or a window other than the target, holds it.
    boxed: bool,
}
impl Lens {
    /// The caller has initialised COM on this thread and drops the lens
    /// before it uninitialises COM.
    fn open() -> Option<Self> {
        // SAFETY: plain COM calls on interfaces created here; every failure
        // is returned as None.
        unsafe {
            let automation: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
            automation.SetConnectionTimeout(CONNECT).ok()?;
            automation.SetTransactionTimeout(TRANSACT).ok()?;
            let walker = automation.ControlViewWalker().ok()?;
            let cache = automation.CreateCacheRequest().ok()?;
            for property in [
                UIA_ControlTypePropertyId,
                UIA_NamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_IsEnabledPropertyId,
                UIA_IsOffscreenPropertyId,
                UIA_IsPasswordPropertyId,
                UIA_FrameworkIdPropertyId,
                UIA_NativeWindowHandlePropertyId,
                UIA_AriaRolePropertyId,
                UIA_AriaPropertiesPropertyId,
                UIA_HelpTextPropertyId,
                UIA_BoundingRectanglePropertyId,
            ] {
                cache.AddProperty(property).ok()?;
            }
            Some(Self {
                automation,
                walker,
                cache,
            })
        }
    }
    fn is(
        &self,
        property: UIA_PROPERTY_ID,
        value: impl Into<VARIANT>,
    ) -> Option<IUIAutomationCondition> {
        // SAFETY: a COM call with a value that lives through it.
        unsafe {
            self.automation
                .CreatePropertyCondition(property, &value.into())
        }
        .ok()
    }
    fn kind(&self, kind: UIA_CONTROLTYPE_ID) -> Option<IUIAutomationCondition> {
        self.is(UIA_ControlTypePropertyId, kind.0)
    }
    fn root(&self, window: HWND) -> Option<IUIAutomationElement> {
        // SAFETY: a read of the accessibility tree, bounded by the timeouts
        // set in open().
        unsafe { self.automation.ElementFromHandle(window) }.ok()
    }
    fn read(element: IUIAutomationElement) -> (Mark, Item) {
        let text = |text: windows::core::Result<BSTR>| text.map(|s| s.to_string());
        let flag = |flag: windows::core::Result<BOOL>| flag.map(BOOL::as_bool);
        // SAFETY: reads of what was fetched with the element. A fact that
        // is missing counts against a press.
        unsafe {
            let framework = text(element.CachedFrameworkId()).unwrap_or_default();
            let mark = Mark {
                kind: element.CachedControlType().unwrap_or_default(),
                name: text(element.CachedName()).unwrap_or_default(),
                id: text(element.CachedAutomationId()).unwrap_or_default(),
            };
            let item = Item {
                enabled: flag(element.CachedIsEnabled()).unwrap_or(false),
                offscreen: flag(element.CachedIsOffscreen()).unwrap_or(true),
                password: flag(element.CachedIsPassword()).unwrap_or(true),
                web: framework == "Chrome",
                bare: matches!(framework.as_str(), "" | "Win32"),
                window: element.CachedNativeWindowHandle().unwrap_or_default(),
                element,
            };
            (mark, item)
        }
    }
    /// Every control under `root` that meets the condition, in tree order.
    fn all(
        &self,
        root: &IUIAutomationElement,
        condition: &IUIAutomationCondition,
    ) -> Vec<(Mark, Item)> {
        // SAFETY: reads of the accessibility tree on elements this thread
        // obtained, bounded by the timeouts set in open().
        unsafe {
            let Ok(found) = root.FindAllBuildCache(TreeScope_Descendants, condition, &self.cache)
            else {
                return vec![];
            };
            (0..found.Length().unwrap_or(0))
                .filter_map(|at| found.GetElement(at).ok())
                .map(Self::read)
                .collect()
        }
    }
    /// The address of a web document: its Value, the one Value read here.
    fn address(document: &IUIAutomationElement) -> Option<String> {
        // SAFETY: a pattern read on an element this thread obtained.
        unsafe {
            let held: IUIAutomationValuePattern =
                document.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
            Some(held.CurrentValue().ok()?.to_string())
        }
    }
    /// The web documents a browser window shows, each with its address, in
    /// tree order: a page comes before the frames inside it.
    fn documents(&self, window: HWND) -> Vec<(IUIAutomationElement, String)> {
        let both = || {
            let kind = self.kind(UIA_DocumentControlTypeId)?;
            let web = self.is(UIA_AutomationIdPropertyId, "RootWebArea")?;
            // SAFETY: a COM call on two conditions made here.
            unsafe { self.automation.CreateAndCondition(&kind, &web) }.ok()
        };
        let (Some(both), Some(root)) = (both(), self.root(window)) else {
            return vec![];
        };
        let addressed = |(_, item): (Mark, Item)| {
            let address = Self::address(&item.element)?;
            Some((item.element, address))
        };
        self.all(&root, &both)
            .into_iter()
            .filter_map(addressed)
            .collect()
    }
    fn parent(&self, of: &IUIAutomationElement) -> Option<IUIAutomationElement> {
        // SAFETY: as in all().
        unsafe { self.walker.GetParentElementBuildCache(of, &self.cache) }.ok()
    }
    /// The children of an element, at most `ITEMS`.
    fn kids(&self, of: &IUIAutomationElement) -> Vec<IUIAutomationElement> {
        let mut kids = vec![];
        // SAFETY: as in all(). The walk ends at the first element missing.
        let mut next = unsafe { self.walker.GetFirstChildElementBuildCache(of, &self.cache) }.ok();
        while let Some(kid) = next.take().filter(|_| kids.len() < ITEMS) {
            next = unsafe {
                self.walker
                    .GetNextSiblingElementBuildCache(&kid, &self.cache)
            }
            .ok();
            kids.push(kid);
        }
        kids
    }
    /// What a dialog says under `spoken`, and its buttons' captions.
    fn said(&self, root: &IUIAutomationElement) -> Said {
        let text =
            |text: windows::core::Result<BSTR>| text.map(|s| s.to_string()).unwrap_or_default();
        // SAFETY: reads of elements this thread obtained, the children's
        // fetched with them.
        let (name, help) = unsafe { (text(root.CurrentName()), text(root.CurrentHelpText())) };
        let fact = |node: &IUIAutomationElement| unsafe {
            (
                node.CachedControlType().unwrap_or_default(),
                text(node.CachedName()),
            )
        };
        let (words, buttons) = words(root, |node| self.kids(node), fact);
        Said {
            words: spoken(name, help, words),
            buttons: buttons.iter().map(|caption| line(caption, 80)).collect(),
        }
    }
    /// The dialog of a page an element sits in: the nearest dialog or
    /// alertdialog above it on its page, passed over when it covers the
    /// whole page, as an app root marked as a dialog does.
    fn dialog(&self, element: &IUIAutomationElement) -> Option<IUIAutomationElement> {
        let mut found = vec![];
        let mut at = element.clone();
        for _ in 0..HOPS {
            let parent = self.parent(&at)?;
            // SAFETY: reads of what was fetched with the element.
            let (kind, id, role, frame) = unsafe {
                (
                    parent.CachedControlType().unwrap_or_default(),
                    parent.CachedAutomationId(),
                    parent.CachedAriaRole(),
                    parent.CachedBoundingRectangle().unwrap_or_default(),
                )
            };
            if kind == UIA_DocumentControlTypeId && id.is_ok_and(|id| id == "RootWebArea") {
                let open = |(_, at): &(IUIAutomationElement, RECT)| !covers(at, &frame);
                return found.into_iter().find(open).map(|(dialog, _)| dialog);
            }
            if role.is_ok_and(|role| role == "dialog" || role == "alertdialog") {
                found.push((parent.clone(), frame));
            }
            at = parent;
        }
        None
    }
    /// Whether an edit is a search box of a page or sits in a search area
    /// below `container`.
    fn searching(&self, edit: &IUIAutomationElement, container: &IUIAutomationElement) -> bool {
        // SAFETY: reads of what was fetched with the element.
        let role = |element: &IUIAutomationElement| unsafe { element.CachedAriaRole() };
        if role(edit).is_ok_and(|role| role == "searchbox") {
            return true;
        }
        let mut at = edit.clone();
        for _ in 0..HOPS {
            let Some(parent) = self.parent(&at) else {
                break;
            };
            if role(&parent).is_ok_and(|role| role == "search") {
                return true;
            }
            if self.same(&parent, container) {
                break;
            }
            at = parent;
        }
        false
    }
    /// The facts that decide whether a control may be pressed. Only a
    /// control without a framework of its own is looked into.
    fn facts(&self, item: &Item) -> Facts {
        let mut facts = Facts {
            password: item.password,
            bare: item.bare,
            frame: false,
            host: None,
        };
        let (mut at, mut window) = (item.element.clone(), item.window);
        for hop in 0..HOPS {
            if !item.bare || !window.is_invalid() {
                facts.host = item.bare.then(|| class(window));
                break;
            }
            let Some(parent) = self.parent(&at) else {
                break;
            };
            // SAFETY: reads of what was fetched with the element.
            let kind = unsafe {
                window = parent.CachedNativeWindowHandle().unwrap_or_default();
                parent.CachedControlType().unwrap_or_default()
            };
            if hop == 0 && window.is_invalid() {
                facts.frame = [UIA_TitleBarControlTypeId, UIA_MenuBarControlTypeId].contains(&kind);
            }
            at = parent;
        }
        facts
    }
    /// The web documents and the nearest dialog, pane or document above an
    /// edit. None when the walk does not get to one of `tops`.
    fn above(&self, from: &IUIAutomationElement, tops: &[HWND], target: HWND) -> Option<Above> {
        let (mut pages, mut container, mut boxed) = (vec![], None, false);
        let mut at = from.clone();
        for _ in 0..HOPS {
            let parent = self.parent(&at)?;
            // SAFETY: reads of what was fetched with the element.
            let (kind, id, window, role) = unsafe {
                (
                    parent.CachedControlType().unwrap_or_default(),
                    parent.CachedAutomationId(),
                    parent.CachedNativeWindowHandle().unwrap_or_default(),
                    parent.CachedAriaRole(),
                )
            };
            if kind == UIA_DocumentControlTypeId && id.is_ok_and(|id| id == "RootWebArea") {
                pages.push(Self::address(&parent).unwrap_or_default());
            }
            boxed |= role.is_ok_and(|role| role == "dialog" || role == "alertdialog");
            let holds = [
                UIA_WindowControlTypeId,
                UIA_PaneControlTypeId,
                UIA_DocumentControlTypeId,
            ];
            if container.is_none() && holds.contains(&kind) {
                container = Some(parent.clone());
            }
            if tops.contains(&window) {
                return Some(Above {
                    pages,
                    container: container?,
                    boxed: boxed || window != target,
                });
            }
            at = parent;
        }
        None
    }
    fn same(&self, one: &IUIAutomationElement, other: &IUIAutomationElement) -> bool {
        // SAFETY: a comparison of two elements this thread obtained.
        unsafe { self.automation.CompareElements(one, other) }.is_ok_and(BOOL::as_bool)
    }
}
/// Whether an edit takes several lines, as one for a comment does: an edit
/// window of that style, or a field its page marks so.
fn lines(item: &Item) -> bool {
    // SAFETY: a read of what was fetched with the element.
    let aria = unsafe { item.element.CachedAriaProperties() }.map(|s| s.to_string());
    let marked = aria.is_ok_and(|aria| aria.split(';').any(|part| part == "multiline=true"));
    marked || (!item.window.is_invalid() && style(item.window, false) & MULTILINE != 0)
}
/// The Value pattern of a field that takes a value.
fn writable(field: &IUIAutomationElement) -> Option<IUIAutomationValuePattern> {
    // SAFETY: pattern reads on an element this thread obtained.
    unsafe {
        let value: IUIAutomationValuePattern =
            field.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
        // A field that does not say stands as one that takes a value; one
        // that refuses the value is found out when it is set.
        let fixed = value.CurrentIsReadOnly().is_ok_and(BOOL::as_bool);
        (!fixed).then_some(value)
    }
}
/// Sets a sign-in value as the value of its field. The two copies the call
/// needs are wiped here, the system string by hand.
fn put(field: &IUIAutomationValuePattern, value: &str) -> bool {
    let mut wide = Zeroizing::new(Vec::with_capacity(value.len()));
    wide.extend(value.encode_utf16());
    let sent = BSTR::from_wide(&wide);
    // SAFETY: a COM call with a string that lives through it. The string is
    // owned here and `len` units long, so it can be overwritten in place.
    unsafe {
        let set = field.SetValue(&sent).is_ok();
        std::slice::from_raw_parts_mut(sent.as_ptr().cast_mut(), sent.len()).zeroize();
        set
    }
}
#[derive(Debug, PartialEq)]
enum Pressed {
    /// Sent, or still with the program when the wait ran out.
    Done,
    /// Not taken: a browser whose page is not on screen.
    Shut,
    /// Nothing was sent: the control has no action, went away, or the press
    /// could not be handed over.
    Unsent,
    /// Sent, and the program's answer leaves open whether it went through.
    /// It is never sent again: a second press could land on the next
    /// screen.
    Unsure,
}
/// What an error of the default action tells of the press.
fn answered(code: u32) -> Pressed {
    match code {
        SHUT => Pressed::Shut,
        LOST => Pressed::Unsent,
        _ => Pressed::Unsure,
    }
}
/// What became of a press by what its thread told: `None` once the action
/// is under way, then the outcome.
fn awaited(told: &mpsc::Receiver<Option<Pressed>>, halt: &Halt, wait: Duration) -> Pressed {
    let (until, mut began) = (Instant::now() + wait, false);
    loop {
        match told.recv_timeout(WAIT) {
            Ok(Some(pressed)) => return pressed,
            Ok(None) => began = true,
            // The thread ended without telling the outcome.
            Err(mpsc::RecvTimeoutError::Disconnected) if began => return Pressed::Unsure,
            Err(mpsc::RecvTimeoutError::Disconnected) => return Pressed::Unsent,
            // A press the program is still busy with has been sent; one that
            // is not under way yet may still be.
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if halt.halted() || Instant::now() >= until {
                    return if began {
                        Pressed::Done
                    } else {
                        Pressed::Unsure
                    };
                }
            }
        }
    }
}
/// Sends the default action of a control: a click that needs no pointer and
/// leaves the foreground alone, unlike the Invoke, Toggle and Select
/// patterns. It runs on a thread of its own, since a press that opens a
/// dialog answers only when the dialog closes; the reference that crosses
/// threads is an agile one.
fn press(element: &IUIAutomationElement, halt: &Halt) -> Pressed {
    let Ok(agile) = AgileReference::new(element) else {
        return Pressed::Unsent;
    };
    let (tell, told) = mpsc::channel();
    let call = move || {
        // SAFETY: balanced by CoUninitialize below on this thread, after
        // the block that owns every COM interface has ended.
        let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
        {
            let agile = agile;
            // SAFETY: COM calls on an element resolved for this thread.
            let legacy = agile.resolve().and_then(|element| unsafe {
                element.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                    UIA_LegacyIAccessiblePatternId,
                )
            });
            // No pattern: the control has no action, or it went away.
            let pressed = legacy.map_or(Pressed::Unsent, |legacy| {
                let _ = tell.send(None);
                // SAFETY: a COM call on the pattern just obtained.
                let acted = unsafe { legacy.DoDefaultAction() };
                acted.map_or_else(|error| answered(error.code().0 as u32), |()| Pressed::Done)
            });
            let _ = tell.send(Some(pressed));
        }
        if com {
            // SAFETY: pairs with the successful CoInitializeEx above.
            unsafe { CoUninitialize() }
        }
    };
    if thread::Builder::new()
        .name("skill-press".into())
        .spawn(call)
        .is_err()
    {
        return Pressed::Unsent;
    }
    awaited(&told, halt, PRESS)
}

/// A sign-in form this driver can fill: one password edit on screen.
struct Form {
    field: IUIAutomationElement,
    container: IUIAutomationElement,
    spot: Spot,
    /// It sits in a dialog of a page or in a window other than the target.
    boxed: bool,
}
enum Look {
    /// The control, whether a browser engine draws it, the top-level window
    /// it is in, and its caption as it reads.
    Press(IUIAutomationElement, bool, HWND, String),
    Several(u32),
    Hidden,
    Missing,
    Gone,
}
/// Reads the entry of a place from the logins file.
type Find = Box<dyn Fn(At<'_>) -> Option<Login>>;
struct Window {
    file: String,
    halt: Halt,
    find: Find,
    /// COM was initialised by this driver, on the run's thread.
    com: bool,
    lens: Option<Lens>,
    window: HWND,
    process: u32,
    /// A browser window, which builds its tree late and stops drawing a
    /// page nobody can see.
    browser: bool,
    /// A sign-in form is looked for after opening and after a press that
    /// could not be carried out. A dialog that a press opened is no hurdle.
    armed: bool,
    /// The places a sign-in was tried at in this run.
    tried: HashSet<String>,
    /// The run has pressed something by itself.
    pressed: bool,
    /// The windows of the target when the run opened it. Any other that
    /// comes up is a dialog box.
    known: HashSet<isize>,
}
impl Window {
    fn new(file: &str, halt: Halt, find: Find) -> Self {
        Self {
            file: file.into(),
            halt,
            find,
            com: false,
            lens: None,
            window: HWND::default(),
            process: 0,
            browser: false,
            armed: false,
            tried: HashSet::new(),
            pressed: false,
            known: HashSet::new(),
        }
    }
    /// Waits, and tells whether the run still goes on.
    fn pause(&self, time: Duration) -> bool {
        let until = Instant::now() + time;
        while !self.halt.halted() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return true;
            }
            thread::sleep(left.min(WAIT));
        }
        false
    }
    /// Goes to the topmost window of a program, its windows told from those
    /// that come up later.
    fn take(&mut self, file: &str) -> Acted {
        // SAFETY: a handle of this process that needs no closing.
        let own = elevated(unsafe { GetCurrentProcess() }) == Some(true);
        let Some(found) = locate(file) else {
            return Acted::Missing;
        };
        if !drivable(own, found.elevated) {
            return Acted::Failed("elevated");
        }
        self.file = file.into();
        self.adopt(&found);
        self.known = family(self.window, self.process)
            .into_iter()
            .map(|(window, _)| window.0 as isize)
            .collect();
        self.armed = true;
        Acted::Done
    }
    /// The first question makes a browser build its tree.
    fn wake(&mut self) {
        if let (true, Some(lens)) = (self.browser, &self.lens) {
            lens.documents(self.window);
            self.pause(BUILD);
        }
    }
    fn adopt(&mut self, found: &Found) {
        (self.window, self.process) = (found.window, found.process);
        self.browser = class(found.window).starts_with("Chrome_WidgetWin_");
    }
    /// Whether the program has a window. A program that closed its window
    /// and opened another, as after a sign-in, is followed to that one.
    fn alive(&mut self) -> bool {
        // SAFETY: handle query only.
        let stands = unsafe { IsWindow(Some(self.window)) }.as_bool()
            && process(self.window) == self.process
            && shown(self.window);
        if stands {
            return true;
        }
        // SAFETY: a handle of this process that needs no closing.
        let own = elevated(unsafe { GetCurrentProcess() }) == Some(true);
        match locate(&self.file) {
            Some(found) if drivable(own, found.elevated) => {
                self.adopt(&found);
                true
            }
            _ => false,
        }
    }
    /// The windows a run acts in.
    fn open_tops(&self) -> Vec<HWND> {
        family(self.window, self.process)
            .into_iter()
            .filter_map(|(window, within)| within.then_some(window))
            .collect()
    }
    /// One look for the control of a step. Nothing is pressed here.
    fn look(&mut self, act: &Act<'_>, arriving: bool) -> Look {
        if !self.alive() {
            return Look::Gone;
        }
        let Some(lens) = &self.lens else {
            return Look::Missing;
        };
        // A press recorded on a page is looked for on that page alone, or
        // on another page of its site once that page had time to arrive, and
        // never on a page of another site.
        let roots: Vec<(HWND, IUIAutomationElement)> = match act.address {
            Some(recorded) => {
                let pages = lens.documents(self.window);
                let first = |wanted: Where| {
                    let stands =
                        |(_, showing): &(_, String)| whereabouts(recorded, showing) == wanted;
                    pages.iter().position(stands)
                };
                let near = || first(Where::Near).filter(|_| !arriving);
                let page = first(Where::Here).or_else(near);
                let page = page.map(|at| (self.window, pages[at].0.clone()));
                page.into_iter().collect()
            }
            None => self
                .open_tops()
                .into_iter()
                .filter_map(|window| Some((window, lens.root(window)?)))
                .collect(),
        };
        let kinds = kinds(act.role).iter().filter_map(|kind| lens.kind(*kind));
        // SAFETY: COM calls on conditions made here.
        let any = kinds.reduce(|all, next| {
            unsafe { lens.automation.CreateOrCondition(&all, &next) }.unwrap_or(all)
        });
        let Some(any) = any else {
            return Look::Missing;
        };
        let found = |(top, root): &(HWND, IUIAutomationElement)| {
            let top = *top;
            let all = lens.all(root, &any).into_iter();
            all.map(move |(mark, item)| (mark, (item, top)))
        };
        let (marks, items): (Vec<Mark>, Vec<(Item, HWND)>) = roots.iter().flat_map(found).unzip();
        let meant = meant(&marks, act.role, act.name, act.id);
        let mut ready: Vec<usize> = meant
            .iter()
            .copied()
            .filter(|at| items[*at].0.enabled && !items[*at].0.offscreen)
            .collect();
        if ready.len() <= FEW {
            ready.retain(|at| !refused(&lens.facts(&items[*at].0)));
        }
        let folded = iconic(self.window);
        let unseen = meant
            .iter()
            .map(|at| &items[*at].0)
            .any(|item| item.enabled && item.offscreen && (item.web || folded));
        let shut = ready.is_empty() && self.browser && !drawing(self.window);
        match verdict(ready.len(), unseen, shut) {
            Verdict::One => {
                let ((item, top), mark) = (&items[ready[0]], &marks[ready[0]]);
                let shown = click_watch::shown(&mark.name);
                Look::Press(item.element.clone(), item.web, *top, shown)
            }
            Verdict::Several(count) => Look::Several(count),
            Verdict::Hidden => Look::Hidden,
            Verdict::Missing => Look::Missing,
        }
    }
    /// Waits for the windows of the program to stop changing after a press.
    fn settle(&self) {
        let shape = || (family(self.window, self.process), caption(self.window));
        let start = Instant::now();
        let (mut last, mut since) = (shape(), start);
        while self.pause(WAIT) {
            let (now, seen) = (Instant::now(), shape());
            if seen != last {
                (last, since) = (seen, now);
            }
            if now - since >= CALM || now - start >= SETTLE {
                break;
            }
        }
    }
    /// The sign-in form that is showing: None when no password edit is on
    /// screen, and no form to fill when there are several or their place
    /// cannot be told.
    fn form(&mut self) -> Option<Option<Form>> {
        if !self.alive() {
            return None;
        }
        let lens = self.lens.as_ref()?;
        let tops = self.open_tops();
        let secret = lens.is(UIA_IsPasswordPropertyId, true)?;
        let mut edits: Vec<Item> = tops
            .iter()
            .filter_map(|window| lens.root(*window))
            .flat_map(|root| lens.all(&root, &secret))
            .map(|(_, item)| item)
            .filter(|item| item.enabled && !item.offscreen)
            .collect();
        let field = edits.pop()?.element;
        let form = || {
            let above = edits
                .is_empty()
                .then(|| lens.above(&field, &tops, self.window))??;
            Some(Form {
                spot: spot(&above.pages)?,
                container: above.container,
                boxed: above.boxed,
                field,
            })
        };
        Some(form())
    }
    /// The edit the id goes into, and what tells whether the form is a
    /// sign-in, under the rule of both drivers. Every edit looked at is in
    /// the nearest dialog, pane or document of the password.
    fn pairing(&self, form: &Form) -> (Option<IUIAutomationElement>, Evidence) {
        let mut evidence = Evidence {
            near: true,
            boxed: form.boxed,
            pressed: self.pressed,
            ..Default::default()
        };
        let lens = self.lens.as_ref();
        let edit = lens.and_then(|lens| Some((lens, lens.kind(UIA_EditControlTypeId)?)));
        let Some((lens, edit)) = edit else {
            return (None, evidence);
        };
        let edits = lens.all(&form.container, &edit);
        let fields: Vec<Field> = edits
            .iter()
            .map(|(_, item)| Field {
                password: item.password,
                usable: item.enabled && !item.offscreen,
            })
            .collect();
        evidence.passwords = fields.iter().filter(|f| f.password && f.usable).count();
        let at = edits
            .iter()
            .position(|(_, item)| lens.same(&item.element, &form.field));
        let id = at.and_then(|at| id_field(&fields, at));
        // What the id field is called: its caption, its id, and its help
        // text, where a page's placeholder goes.
        let called = |(mark, item): &(Mark, Item)| {
            // SAFETY: a read of what was fetched with the element.
            let help = unsafe { item.element.CachedHelpText() }.map(|s| s.to_string());
            format!("{} {} {}", mark.name, mark.id, help.unwrap_or_default())
        };
        evidence.called = id.map(|at| called(&edits[at])).unwrap_or_default();
        evidence.textarea = edits.iter().any(|(_, item)| lines(item));
        let said = lens.said(&form.container);
        evidence.words = format!("{} {}", said.words, said.buttons.join(" "));
        let id = id.map(|at| edits[at].1.element.clone());
        evidence.id = id.is_some();
        evidence.search = id
            .as_ref()
            .is_some_and(|id| lens.searching(id, &form.container));
        (id, evidence)
    }
    /// Fills the form from the entry of its place and presses its button.
    /// False when nothing was submitted.
    fn fill(&self, form: &Form) -> bool {
        let Some(lens) = &self.lens else {
            return false;
        };
        let Some(button) = lens.kind(UIA_ButtonControlTypeId) else {
            return false;
        };
        let (id, evidence) = self.pairing(form);
        // Both fields must take a value before either gets one.
        let id = id.filter(|_| sign_in_form(&evidence));
        let (Some(name), Some(secret)) = (id.as_ref().and_then(writable), writable(&form.field))
        else {
            return false;
        };
        let Some(login) = (self.find)(form.spot.at(&self.file)) else {
            return false;
        };
        // SAFETY: a property read on an element this thread obtained. The
        // password goes into nothing that shows what it is given.
        let hides = || unsafe { form.field.CurrentIsPassword() }.is_ok_and(BOOL::as_bool);
        let typed = put(&name, &login.id) && hides() && put(&secret, &login.password);
        drop(login);
        if !typed {
            return false;
        }
        let buttons: Vec<(Mark, Item)> = lens
            .all(&form.container, &button)
            .into_iter()
            .filter(|(_, item)| item.enabled && !item.offscreen && !refused(&lens.facts(item)))
            .collect();
        // SAFETY: pattern reads on elements this thread obtained.
        let default = |item: &Item| unsafe {
            let legacy: windows::core::Result<IUIAutomationLegacyIAccessiblePattern> = item
                .element
                .GetCurrentPatternAs(UIA_LegacyIAccessiblePatternId);
            legacy.and_then(|legacy| legacy.CurrentState())
        };
        let choices: Vec<Button> = buttons
            .iter()
            .map(|(mark, item)| Button {
                default: default(item).is_ok_and(|state| state & DEFAULT != 0),
                name: mark.name.clone(),
            })
            .collect();
        let pressed =
            |at: usize| matches!(press(&buttons[at].1.element, &self.halt), Pressed::Done);
        sender(&choices).is_some_and(pressed)
    }
    /// What the dialog a control sits in says, and its buttons: for a
    /// control of a page, the nearest dialog of that page above it, under
    /// `Lens::dialog`; else the target's window it is in, when that is a
    /// dialog box under `boxed`. Nothing outside a dialog.
    fn said_in(&self, top: HWND, element: &IUIAutomationElement, web: bool) -> Said {
        let Some(lens) = &self.lens else {
            return Said::default();
        };
        if let Some(dialog) = web.then(|| lens.dialog(element)).flatten() {
            return lens.said(&dialog);
        }
        // SAFETY: handle query only. A window without owner gives an error.
        let owner = unsafe { GetWindow(top, GW_OWNER) }.ok();
        let waits = owner.is_some_and(|owner| style(owner, false) & WS_DISABLED.0 != 0);
        let new = !self.known.contains(&(top.0 as isize));
        let boxed = boxed(top == self.window, &class(top), waits, new);
        let root = boxed.then(|| lens.root(top)).flatten();
        root.map(|root| lens.said(&root)).unwrap_or_default()
    }
}
impl Driver for Window {
    fn open(&mut self) -> Acted {
        let file = self.file.clone();
        match self.take(&file) {
            Acted::Done => {}
            acted => return acted,
        }
        if !self.com {
            // SAFETY: balanced by CoUninitialize in drop(), on this thread,
            // after the lens that owns every COM interface is gone.
            self.com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
        }
        if self.lens.is_none() {
            self.lens = Lens::open();
        }
        if self.lens.is_none() {
            return Acted::Failed("uia");
        }
        self.wake();
        Acted::Done
    }
    /// A recording of the whole PC goes on in another program, whose window
    /// the user keeps open and which comes before the others. The places a
    /// sign-in was tried at stay known.
    fn switch(&mut self, program: &Program) -> Acted {
        let acted = self.take(&program.file);
        if acted == Acted::Done {
            raise(self.window);
            let until = Instant::now() + SETTLE;
            let away = || iconic(self.window) || (self.browser && !drawing(self.window));
            while away() && Instant::now() < until && self.pause(WAIT) {}
            self.wake();
        }
        acted
    }
    fn step(&mut self, act: &Act<'_>) -> Acted {
        let start = Instant::now();
        let limit = start + act.limit.saturating_sub(SPARE);
        // A sign-in form may be what keeps a press from being carried out.
        self.armed = true;
        let mut before: Option<(Acted, Instant)> = None;
        loop {
            let now = Instant::now();
            if self.halt.halted() || now >= limit {
                return Acted::Late;
            }
            let answer = match self.look(act, now < start + ARRIVE) {
                Look::Press(element, web, top, shown) => {
                    // The rule again, on the caption the control shows: what
                    // is pressed is judged by what it says now.
                    let dismiss = match classify(act.role, &shown) {
                        Plan::Press(_) => false,
                        Plan::Dismiss(_) => true,
                        Plan::Ask(_) => return Acted::Guarded(String::new()),
                    };
                    // In a dialog box that asks, every press but its no is
                    // the user's, whatever the box speaks of.
                    let said = self.said_in(top, &element, web);
                    if let Some(said) = held(&said, &shown, dismiss) {
                        return Acted::Guarded(said);
                    }
                    match press(&element, &self.halt) {
                        Pressed::Done => {
                            self.pressed = true;
                            self.settle();
                            self.armed = false;
                            return Acted::Done;
                        }
                        // Left to the user, who sees whether it went through.
                        Pressed::Unsure => {
                            self.pressed = true;
                            self.settle();
                            return Acted::Unsure;
                        }
                        Pressed::Shut if web => Acted::Hidden,
                        Pressed::Shut | Pressed::Unsent => Acted::Missing,
                    }
                }
                Look::Several(count) => Acted::Several(count),
                Look::Hidden => Acted::Hidden,
                Look::Missing => Acted::Missing,
                Look::Gone => Acted::Gone,
            };
            let since = match &before {
                Some((last, since)) if *last == answer => *since,
                _ => now,
            };
            let steady = matches!(answer, Acted::Several(_) | Acted::Hidden);
            if (steady && now - since >= STEADY) || now >= start + act.find {
                return answer;
            }
            before = Some((answer, since));
            self.pause(LOOK);
        }
    }
    fn notice(&mut self) -> Option<Notice> {
        if !self.armed {
            return None;
        }
        let Some(form) = self.form() else {
            self.armed = false;
            return None;
        };
        // The entry is read to learn that there is one, and dropped unused.
        let entry = |form: &Form| (self.find)(form.spot.at(&self.file)).is_some();
        let real = |form: &Form| sign_in_form(&self.pairing(form).1);
        Some(Notice::SignIn {
            entry: form.as_ref().is_some_and(entry),
            tried: form
                .as_ref()
                .is_some_and(|form| self.tried.contains(form.spot.key())),
            real: form.as_ref().is_some_and(real),
        })
    }
    fn sign_in(&mut self) -> Acted {
        let limit = Instant::now() + super::STEP.saturating_sub(SPARE);
        let Some(Some(form)) = self.form() else {
            return Acted::Done;
        };
        // Counted before anything is typed: no place is signed in to twice.
        if self.tried.insert(form.spot.key().into()) && self.fill(&form) {
            self.settle();
            let until = limit.min(Instant::now() + SIGNED);
            while Instant::now() < until && self.pause(LOOK) && self.form().is_some() {}
        }
        Acted::Done
    }
    /// A program raises no page dialog, so there is none to answer.
    fn dialog(&mut self, _: bool) -> Acted {
        Acted::Failed("internal")
    }
    /// A program tells nothing of being at rest beyond its windows, which a
    /// press already waited for: its title is read as it stands.
    fn rest(&mut self) -> bool {
        false
    }
    fn page(&mut self, _: bool) -> Option<Page> {
        self.alive().then(|| Page {
            title: title(&caption(self.window)),
            ..Page::default()
        })
    }
    fn sent(&mut self) -> u32 {
        0
    }
}
impl Drop for Window {
    /// Lets go of the program. Its window stays as it is.
    fn drop(&mut self) {
        self.lens = None;
        if self.com {
            // SAFETY: pairs with the successful CoInitializeEx in open().
            unsafe { CoUninitialize() }
        }
    }
}
/// The driver of one run in the program. The start address of a browser is
/// not used: the driver neither starts a program nor sends it anywhere.
pub(super) fn driver(
    app: &AppHandle,
    program: &Program,
    _: Option<&str>,
    halt: Halt,
) -> Box<dyn Driver> {
    let app = app.clone();
    let find: Find = Box::new(move |at| logins::find(&app, at));
    Box::new(Window::new(&program.file, halt, find))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::Cell,
        fs,
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Child, Command},
        rc::Rc,
        sync::Arc,
    };
    use windows::Win32::{
        Foundation::WPARAM,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, GetForegroundWindow, PeekMessageW,
            PostMessageW, MSG, PM_REMOVE, SW_SHOWMINNOACTIVE, WM_CLOSE, WS_EX_LAYERED,
            WS_EX_NOACTIVATE, WS_POPUP, WS_VISIBLE,
        },
    };

    fn halt() -> Halt {
        Halt(Arc::new(|| false))
    }
    /// Two windows of a thread of their own, off the screen, without a
    /// taskbar button and never drawn, until the sender is gone.
    fn unseen() -> (mpsc::Sender<()>, [HWND; 2], thread::JoinHandle<()>) {
        let (stop, stopped) = mpsc::channel::<()>();
        let (told, made) = mpsc::channel::<[isize; 2]>();
        let owner = thread::spawn(move || {
            let make = || {
                let ex = WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
                let style = WS_POPUP | WS_VISIBLE;
                let (class, name) = (windows::core::w!("STATIC"), windows::core::w!(""));
                // SAFETY: a system class, and no parameter that is kept.
                let window = unsafe {
                    CreateWindowExW(
                        ex, class, name, style, -20000, -20000, 40, 40, None, None, None, None,
                    )
                };
                window.unwrap()
            };
            let windows = [make(), make()];
            told.send(windows.map(|window| window.0 as isize)).unwrap();
            while stopped.try_recv() == Err(mpsc::TryRecvError::Empty) {
                let mut message = MSG::default();
                // SAFETY: messages of this thread's own windows.
                while unsafe { PeekMessageW(&mut message, None, 0, 0, PM_REMOVE) }.as_bool() {
                    unsafe { DispatchMessageW(&message) };
                }
                thread::sleep(Duration::from_millis(5));
            }
            for window in windows {
                // SAFETY: made by this thread.
                let _ = unsafe { DestroyWindow(window) };
            }
        });
        let windows = made
            .recv()
            .unwrap()
            .map(|window| HWND(window as *mut c_void));
        (stop, windows, owner)
    }
    #[test]
    fn a_window_comes_before_the_others_and_back_from_the_taskbar_without_the_focus() {
        let (stop, [one, two], owner) = unseen();
        // The window's own thread answers, in the order it was asked.
        let soon = |holds: &dyn Fn() -> bool| {
            let until = Instant::now() + Duration::from_secs(5);
            while !holds() {
                assert!(Instant::now() < until);
                thread::sleep(Duration::from_millis(5));
            }
        };
        let place = |window: HWND| tops().iter().position(|top| *top == window);
        let topmost = |window: HWND| style(window, true) & WS_EX_TOPMOST.0 != 0;
        for (next, other) in [(one, two), (two, one), (one, two)] {
            raise(next);
            soon(&|| place(next) < place(other) && !topmost(next));
        }
        // SAFETY: a request to a window of this process.
        let _ = unsafe { ShowWindowAsync(two, SW_SHOWMINNOACTIVE) };
        soon(&|| iconic(two));
        raise(two);
        soon(&|| !iconic(two) && place(two) < place(one) && !topmost(two));
        // SAFETY: no arguments.
        let front = unsafe { GetForegroundWindow() };
        assert!(front != one && front != two);
        drop(stop);
        owner.join().unwrap();
    }
    fn act<'a>(role: &'a str, name: &'a str, id: Option<&'a str>, find: u64) -> Act<'a> {
        Act {
            role,
            name,
            id,
            address: None,
            dismiss: false,
            find: Duration::from_millis(find),
            limit: super::super::STEP,
        }
    }
    fn mark(kind: UIA_CONTROLTYPE_ID, name: &str, id: &str) -> Mark {
        Mark {
            kind,
            name: name.into(),
            id: id.into(),
        }
    }

    #[test]
    fn a_role_is_looked_for_as_its_control_types() {
        assert_eq!(
            kinds("button"),
            [UIA_ButtonControlTypeId, UIA_SplitButtonControlTypeId]
        );
        for (role, kind) in [
            ("link", UIA_HyperlinkControlTypeId),
            ("menu", UIA_MenuItemControlTypeId),
            ("tab", UIA_TabItemControlTypeId),
            ("check", UIA_CheckBoxControlTypeId),
            ("radio", UIA_RadioButtonControlTypeId),
        ] {
            assert_eq!(kinds(role), [kind], "{role}");
        }
        // No other role is ever pressed.
        for role in [
            "combo", "edit", "tree", "header", "password", "item", "text", "other", "",
        ] {
            assert!(kinds(role).is_empty(), "{role}");
        }
    }

    #[test]
    fn captions_are_compared_as_they_read() {
        assert_eq!(plain("  설비   조회\t"), plain("설비 조회"));
        assert_eq!(plain("Save As"), plain("save as"));
        // An icon beside the caption is no part of it.
        assert_eq!(plain("\u{2261} 메뉴"), "메뉴");
        assert_ne!(plain("설비조회"), plain("설비 조회"));
        assert_ne!(plain("조회"), plain("조회 결과"));
    }

    #[test]
    fn a_step_means_the_control_of_its_id_or_those_of_its_caption() {
        let marks = [
            mark(UIA_ButtonControlTypeId, "조회", "btnQuery"),
            mark(UIA_SplitButtonControlTypeId, " 조회 ", ""),
            mark(UIA_EditControlTypeId, "조회", "txtQuery"),
            mark(UIA_HyperlinkControlTypeId, "조회", "lnkQuery"),
            mark(UIA_ButtonControlTypeId, "삭제", "row"),
            mark(UIA_ButtonControlTypeId, "닫기", "row"),
        ];
        // The caption decides; of several that read as recorded, the one
        // that carries the id.
        assert_eq!(meant(&marks, "button", "조회", Some("btnQuery")), [0]);
        assert_eq!(meant(&marks, "button", " 조회", None), [0, 1]);
        // An id never stands for a caption that changed.
        assert!(meant(&marks, "button", "이름 바뀜", Some("btnQuery")).is_empty());
        assert!(meant(&marks, "button", "저장", Some("row")).is_empty());
        // An id of a control of another type, of two controls or of none
        // leaves the caption alone to decide.
        assert_eq!(meant(&marks, "button", "조회", Some("txtQuery")), [0, 1]);
        assert_eq!(meant(&marks, "button", "삭제", Some("row")), [4]);
        assert_eq!(meant(&marks, "button", "조회", Some("gone")), [0, 1]);
        assert!(meant(&marks, "button", "이름 바뀜", Some("gone")).is_empty());
        // Only the types of the role count.
        assert_eq!(meant(&marks, "link", "조회", None), [3]);
        assert!(meant(&marks, "tab", "조회", None).is_empty());
        assert!(meant(&marks, "edit", "조회", Some("txtQuery")).is_empty());
    }

    #[test]
    fn one_ready_control_is_pressed_and_anything_else_is_told_apart() {
        assert_eq!(verdict(1, false, false), Verdict::One);
        assert_eq!(verdict(1, true, false), Verdict::One);
        assert_eq!(verdict(2, false, false), Verdict::Several(2));
        assert_eq!(verdict(3000, true, false), Verdict::Several(3000));
        assert_eq!(verdict(0, false, false), Verdict::Missing);
        // Showing the window would bring the control back, or the page.
        assert_eq!(verdict(0, true, false), Verdict::Hidden);
        assert_eq!(verdict(0, false, true), Verdict::Hidden);
    }

    #[test]
    fn what_the_system_would_click_or_key_for_is_never_pressed() {
        let facts = |password, bare, frame, host: Option<&str>| Facts {
            password,
            bare,
            frame,
            host: host.map(String::from),
        };
        // A control of a framework that answers for itself, wherever it is.
        assert!(!refused(&facts(false, false, false, None)));
        // A button window, and a link inside a label of a toolkit.
        assert!(!refused(&facts(false, true, false, Some("Button"))));
        let label = "WindowsForms10.STATIC.app.0.34f5582_r6_ad1";
        assert!(!refused(&facts(false, true, false, Some(label))));
        // A password field, whatever it is.
        assert!(refused(&facts(true, false, false, None)));
        assert!(refused(&facts(true, true, false, Some("Edit"))));
        // The title bar and the menu bar of the window frame.
        assert!(refused(&facts(false, true, true, Some("Notepad"))));
        // Tab strips, toolbars, lists, headers and menus of the system.
        for host in [
            "SysTabControl32",
            "WindowsForms10.SysTabControl32.app.0.34f5582_r6_ad1",
            "ToolbarWindow32",
            "SysListView32",
            "SysHeader32",
            "#32768",
        ] {
            assert!(refused(&facts(false, true, false, Some(host))), "{host}");
        }
        // A holder that could not be told.
        assert!(refused(&facts(false, true, false, None)));
    }

    #[test]
    fn a_run_acts_in_the_windows_of_its_target_but_no_file_or_print_dialog() {
        let parts = |list: &[(&str, i32)]| -> Vec<(String, i32)> {
            list.iter()
                .map(|(class, id)| ((*class).into(), *id))
                .collect()
        };
        let open = parts(&[("DUIViewWndClassName", 0), ("Edit", 1001), ("Button", 1)]);
        assert!(sealed("#32770", &open));
        assert!(sealed("#32770", &parts(&[("SHELLDLL_DefView", 0x461)])));
        let print = parts(&[("ComboBox", 0x473), ("Button", 0x401), ("Button", 1)]);
        assert!(sealed("#32770", &print));
        // A dialog of the program, a message box, and a folder window.
        assert!(!sealed(
            "#32770",
            &parts(&[("ComboBox", 0x473), ("Button", 1)])
        ));
        assert!(!sealed(
            "#32770",
            &parts(&[("Static", 0xffff), ("Button", 2)])
        ));
        assert!(!sealed("CabinetWClass", &parts(&[("SHELLDLL_DefView", 0)])));

        let top = Top {
            shown: true,
            process: true,
            kin: true,
            taking: true,
            sealed: false,
        };
        assert!(within(&top));
        for other in [
            Top {
                shown: false,
                ..top
            },
            Top {
                process: false,
                ..top
            },
            Top { kin: false, ..top },
            Top {
                taking: false,
                ..top
            },
            Top {
                sealed: true,
                ..top
            },
        ] {
            assert!(!within(&other));
        }
    }

    #[test]
    fn an_elevated_program_is_not_driven_from_below() {
        assert!(drivable(false, Some(false)));
        assert!(!drivable(false, Some(true)));
        assert!(!drivable(false, None));
        assert!(drivable(true, Some(true)));
        assert!(drivable(true, None));
    }

    #[test]
    fn a_sign_in_form_stands_on_its_page_or_in_its_program() {
        let pages = |list: &[&str]| -> Vec<String> { list.iter().map(|p| (*p).into()).collect() };
        let page = |origin: &str| Some(Spot::Page(origin.into()));
        assert_eq!(spot(&[]), Some(Spot::Program));
        assert_eq!(
            spot(&pages(&["https://LMS.example.com:443/login?next=%2F#form"])),
            page("https://lms.example.com")
        );
        assert_eq!(
            spot(&pages(&["http://127.0.0.1:8080/a"])),
            page("http://127.0.0.1:8080")
        );
        // A frame of the page's own origin.
        assert_eq!(
            spot(&pages(&[
                "https://lms.example.com/frame",
                "https://lms.example.com/"
            ])),
            page("https://lms.example.com")
        );
        // A frame of another origin, either way round, is no place.
        for chain in [
            ["https://ads.example.net/frame", "https://lms.example.com/"],
            ["https://lms.example.com/frame", "https://ads.example.net/"],
            ["http://lms.example.com/frame", "https://lms.example.com/"],
            ["about:blank", "https://lms.example.com/"],
        ] {
            assert_eq!(spot(&pages(&chain)), None, "{chain:?}");
        }
        // A page whose address cannot be read or names no site.
        for address in ["", "about:blank", "file:///C:/a.html", "data:text/html,x"] {
            assert_eq!(spot(&pages(&[address])), None, "{address}");
        }
        // A page asks for the entry of its origin and never of the program.
        let lms = Spot::Page("https://lms.example.com".into());
        assert!(matches!(
            lms.at("chrome.exe"),
            At::Origin("https://lms.example.com")
        ));
        assert!(matches!(
            Spot::Program.at("erp.exe"),
            At::Program("erp.exe")
        ));
        assert_ne!(lms.key(), Spot::Program.key());
    }

    #[test]
    fn the_id_goes_before_the_password_and_one_clear_button_submits() {
        let field = |password, usable| Field { password, usable };
        assert_eq!(
            id_field(&[field(false, true), field(true, true)], 1),
            Some(0)
        );
        // The nearest one before, skipping what is disabled or off screen.
        let search = [field(false, true), field(false, true), field(true, true)];
        assert_eq!(id_field(&search, 2), Some(1));
        let folded = [field(false, true), field(false, false), field(true, true)];
        assert_eq!(id_field(&folded, 2), Some(0));
        // None before: the password alone. An edit after it is never taken,
        // nor another password edit.
        assert_eq!(id_field(&[field(true, true), field(false, true)], 0), None);
        assert_eq!(id_field(&[field(true, true), field(true, true)], 1), None);

        let button = |default, name: &str| Button {
            default,
            name: name.into(),
        };
        // The default buttons are what could send the form, or all buttons
        // when it has none; of those the one that reads as signing in, or a
        // lone 확인.
        assert_eq!(
            sender(&[button(false, "취소"), button(true, "확인")]),
            Some(1)
        );
        assert_eq!(
            sender(&[button(false, "취소"), button(true, "로그인(L)")]),
            Some(1)
        );
        for name in ["로그인", "Login", " Sign  In ", "Log in", "로그 인"] {
            let buttons = [button(false, "취소"), button(false, name)];
            assert_eq!(sender(&buttons), Some(1), "{name}");
        }
        assert_eq!(
            sender(&[button(false, "로그인"), button(false, "확인")]),
            Some(0)
        );
        // Any other caption, a 확인 beside others, or two that read alike,
        // leave the form filled for the user.
        for buttons in [
            vec![button(false, "취소"), button(true, "접속")],
            vec![button(true, "닫기"), button(false, "로그인")],
            vec![button(true, "예"), button(true, "아니요")],
            vec![button(false, "취소"), button(false, "확인")],
            vec![button(false, "취소"), button(false, "OK")],
            vec![button(false, "취소"), button(false, "회원가입")],
            vec![button(false, "로그인"), button(false, "Login")],
            vec![],
        ] {
            let names: Vec<&str> = buttons.iter().map(|b| b.name.as_str()).collect();
            assert_eq!(sender(&buttons), None, "{names:?}");
        }
    }

    #[test]
    fn a_title_is_read_whole_unless_it_carries_an_address_or_a_path() {
        assert_eq!(title("  설비   관리\u{200b} - ERP\r\n"), "설비 관리 - ERP");
        assert_eq!(title("a\tb\u{7}c"), "a b c");
        // The engine cuts, after it has blacked out sign-in values.
        let long = "가".repeat(200);
        assert_eq!(title(&long), long);
        for raw in [
            "kim@example.com - Mail",
            "https://lms.example.com/x - Chrome",
            "C:\\work\\a.xlsx - Excel",
            "\\\\server\\share",
        ] {
            assert_eq!(title(raw), "", "{raw}");
        }
    }

    #[test]
    fn a_press_is_told_by_how_far_it_got() {
        assert_eq!(answered(SHUT), Pressed::Shut);
        assert_eq!(answered(LOST), Pressed::Unsent);
        // Any other answer of the action leaves open what it did.
        for code in [0x8013_1509, 0x8002_0003, 0x8000_4005, 0x8007_0057] {
            assert_eq!(answered(code), Pressed::Unsure, "{code:x}");
        }
        let wait = Duration::from_millis(150);
        // What a press comes to with the thread still there.
        let ends = |script: &dyn Fn(&mpsc::Sender<Option<Pressed>>), halted: bool| {
            let (tell, told) = mpsc::channel();
            script(&tell);
            let pressed = awaited(&told, &Halt(Arc::new(move || halted)), wait);
            drop(tell);
            pressed
        };
        let send = |tell: &mpsc::Sender<Option<Pressed>>, what| tell.send(what).unwrap();
        assert_eq!(
            ends(&|tell| send(tell, Some(Pressed::Done)), false),
            Pressed::Done
        );
        assert_eq!(
            ends(&|tell| send(tell, Some(Pressed::Shut)), false),
            Pressed::Shut
        );
        // A thread that never began the action, or ended in it untold.
        assert_eq!(ends(&|_| {}, true), Pressed::Unsure);
        let (tell, told) = mpsc::channel::<Option<Pressed>>();
        drop(tell);
        assert_eq!(awaited(&told, &halt(), wait), Pressed::Unsent);
        let (tell, told) = mpsc::channel();
        tell.send(None).unwrap();
        drop(tell);
        assert_eq!(awaited(&told, &halt(), wait), Pressed::Unsure);
        // A program still busy with the action, as with a dialog it opened,
        // has the press; a thread that has not got that far yet may still
        // send it.
        assert_eq!(ends(&|tell| send(tell, None), false), Pressed::Done);
        assert_eq!(ends(&|_| {}, false), Pressed::Unsure);
    }

    /// A tree of controls by type and caption, for `words`.
    struct Node(UIA_CONTROLTYPE_ID, &'static str, Vec<Node>);
    fn words_of(root: &Node) -> (Vec<String>, Vec<String>) {
        fn kids<'a>(node: &&'a Node) -> Vec<&'a Node> {
            node.2.iter().collect()
        }
        fn fact(node: &&Node) -> (UIA_CONTROLTYPE_ID, String) {
            (node.0, node.1.into())
        }
        words(&root, kids, fact)
    }

    #[test]
    fn a_dialog_says_what_stands_outside_its_controls() {
        let text = |name| Node(UIA_TextControlTypeId, name, vec![]);
        let button = |name| Node(UIA_ButtonControlTypeId, name, vec![text(name)]);
        let dialog = Node(
            UIA_WindowControlTypeId,
            "ERP",
            vec![
                Node(UIA_TitleBarControlTypeId, "ERP", vec![button("닫기")]),
                text("선택한 3건을 삭제할까요?"),
                Node(
                    UIA_PaneControlTypeId,
                    "",
                    vec![
                        text(" "),
                        text("되돌릴 수 없음"),
                        button("예"),
                        button("취소"),
                    ],
                ),
                Node(UIA_EditControlTypeId, "메모", vec![text("저장 메모")]),
                Node(
                    UIA_ListControlTypeId,
                    "",
                    vec![Node(UIA_ListControlTypeId, "", vec![text("저장 목록")])],
                ),
                Node(UIA_CheckBoxControlTypeId, "다시 묻지 않음", vec![]),
                Node(UIA_HyperlinkControlTypeId, "도움말", vec![text("도움말")]),
            ],
        );
        // Its words and its buttons, the close button of its title bar
        // being the window's and no part of it.
        let (words, buttons) = words_of(&dialog);
        assert_eq!(words, ["선택한 3건을 삭제할까요?", "되돌릴 수 없음"]);
        assert_eq!(buttons, ["예", "취소"]);
        // A window of many items is read only so far.
        let many = Node(
            UIA_WindowControlTypeId,
            "",
            (0..300).map(|_| text("a")).collect(),
        );
        assert_eq!(words_of(&many).0.len(), ITEMS);
        // Words up to 2000 units, past what a question quotes.
        let long = Node(
            UIA_WindowControlTypeId,
            "",
            (0..150)
                .map(|_| text("가나다라마바사아자차카타파하"))
                .collect(),
        );
        let read = words_of(&long).0;
        assert!(read.len() > 100 && read.len() < 150, "{}", read.len());
        let buttons = Node(
            UIA_WindowControlTypeId,
            "",
            (0..30).map(|_| button("확인")).collect(),
        );
        assert_eq!(words_of(&buttons).1.len(), BUTTONS);

        // Only a dialog box of the target's is read: the system's kind, a
        // window the target waits on, or one that came up after the run
        // opened the target.
        let form = "WindowsForms10.Window.8.app.0.34f5582_r6_ad1";
        assert!(boxed(false, "#32770", false, false));
        assert!(boxed(false, form, true, false));
        assert!(boxed(false, form, false, true));
        assert!(!boxed(false, form, false, false));
        assert!(!boxed(true, "#32770", true, true));
        // A dialog of a page that covers the whole page is the page.
        let rect = |left, top, right, bottom| RECT {
            left,
            top,
            right,
            bottom,
        };
        let page = rect(0, 100, 1280, 900);
        assert!(covers(&rect(0, 100, 1280, 900), &page));
        assert!(covers(&rect(-5, 0, 1300, 1000), &page));
        assert!(!covers(&rect(340, 300, 940, 600), &page));
        assert!(!covers(&rect(0, 100, 1280, 899), &page));
    }

    #[test]
    fn a_dialog_box_that_asks_keeps_every_press_but_its_no_for_the_user() {
        // A message box of the target: its title, then its words.
        let words = vec!["출고 처리하시겠습니까?".into(), "되돌릴 수 없음".into()];
        let words = spoken("ERP".into(), String::new(), words);
        assert_eq!(words, "ERP 출고 처리하시겠습니까? 되돌릴 수 없음");
        let said = Said {
            words: words.clone(),
            buttons: vec![],
        };
        // Its yes and anything else wait, with the key letter Windows gives
        // a caption or not; its no is pressed.
        for name in ["예(Y)", "확인", "OK", "계속(C)", "Yes", "출고(S)", "인쇄"] {
            assert_eq!(held(&said, name, false), Some(words.clone()), "{name}");
        }
        for name in ["아니요(N)", "닫기", "No", "취소"] {
            assert_eq!(held(&said, name, false), None, "{name}");
        }
        assert_eq!(held(&said, "취소", true), None);
        // A box that tells and asks nothing.
        let told = Said {
            words: spoken("ERP".into(), String::new(), vec!["저장되었습니다".into()]),
            buttons: vec!["확인".into()],
        };
        assert_eq!(held(&told, "확인", false), None);
        // A window with no words of its own says nothing, a question in its
        // title or description notwithstanding: a form of fields.
        assert_eq!(spoken("검색할까요?".into(), "품목?".into(), vec![]), "");
        // A box whose message is out of reach, as a label a program draws
        // itself, asks by its buttons: a yes beside a no.
        let unread = Said {
            words: String::new(),
            buttons: vec!["예(Y)".into(), "아니요(N)".into()],
        };
        assert_eq!(held(&unread, "예(Y)", false), Some(String::new()));
        assert_eq!(held(&unread, "아니요(N)", false), None);
        assert_eq!(held(&Said::default(), "확인", false), None);
        assert_eq!(held(&Said::default(), "취소", true), Some(String::new()));
    }

    #[test]
    fn a_program_without_a_window_is_missing_and_tells_nothing() {
        let file = "factor-no-such-program.exe";
        let mut driver = Window::new(file, halt(), Box::new(|_| unreachable!()));
        assert_eq!(driver.open(), Acted::Missing);
        assert_eq!(driver.notice(), None);
        assert_eq!(driver.page(true), None);
        assert_eq!(driver.step(&act("button", "조회", None, 0)), Acted::Gone);
        assert_eq!(driver.sign_in(), Acted::Done);
        assert_eq!(driver.sent(), 0);
        // A run that is over gets its call back at once.
        let over = Halt(Arc::new(|| true));
        let mut driver = Window::new(file, over, Box::new(|_| unreachable!()));
        let start = Instant::now();
        assert_eq!(driver.step(&act("button", "조회", None, 5000)), Acted::Late);
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    fn research() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.cache/research/auto")
    }
    /// A test window of this test with a folder of its own. It is asked to
    /// close when the test is over, however that ends.
    struct Stage {
        child: Child,
        folder: PathBuf,
    }
    impl Stage {
        /// Starts a test window, which shows itself without activation, with
        /// the arguments made from its log file and its folder.
        fn start(program: &str, arguments: impl Fn(&str, &str) -> Vec<String>) -> Self {
            let folder = research().join(format!("out/uia-live-{}", std::process::id()));
            fs::create_dir_all(&folder).unwrap();
            let text = |path: PathBuf| path.to_str().unwrap().to_string();
            let child = Command::new(research().join("bin").join(program))
                .args(arguments(
                    &text(folder.join("log.txt")),
                    &text(folder.clone()),
                ))
                .show_window(4)
                .spawn()
                .expect("built by build.ps1 and build-login.ps1 in .cache/research/auto");
            Self { child, folder }
        }
        fn log(&self) -> String {
            fs::read_to_string(self.folder.join("log.txt")).unwrap_or_default()
        }
        /// Whether the window in front is one of the test window's process.
        fn in_front(&self) -> bool {
            // SAFETY: no arguments.
            process(unsafe { GetForegroundWindow() }) == self.child.id()
        }
        /// Opens the driver on the test window once that is there.
        fn opened(&self, driver: &mut Window) -> bool {
            let until = Instant::now() + Duration::from_secs(8);
            while Instant::now() < until {
                if driver.open() == Acted::Done {
                    return process(driver.window) == self.child.id();
                }
                thread::sleep(Duration::from_millis(100));
            }
            false
        }
    }
    impl Drop for Stage {
        fn drop(&mut self) {
            let mine = |window: &HWND| process(*window) == self.child.id();
            for window in tops().into_iter().filter(mine) {
                // SAFETY: a close request to a window this test started.
                let _ = unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) };
            }
            let until = Instant::now() + Duration::from_secs(4);
            while Instant::now() < until && self.child.try_wait().is_ok_and(|over| over.is_none()) {
                thread::sleep(WAIT);
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = fs::remove_dir_all(&self.folder);
        }
    }

    #[test]
    #[ignore = "opens a test window on this desktop"]
    fn a_classic_window_is_pressed_without_coming_to_the_front() {
        let stage = Stage::start("ClassicApp.exe", |log, folder| {
            ["main", log, "1900", "880", "60", folder]
                .map(String::from)
                .to_vec()
        });
        // SAFETY: no arguments.
        let front = unsafe { GetForegroundWindow() };
        let mut driver = Window::new("classicapp.EXE", halt(), Box::new(|_| unreachable!()));
        assert!(stage.opened(&mut driver));
        assert_eq!(driver.notice(), None);
        let title = driver.page(false).map(|page| page.title);
        assert_eq!(title.as_deref(), Some("FACTOR-AUTO-CLASSIC"));
        let mut fronted = vec![stage.in_front()];
        for (role, name, id) in [
            ("button", "설비 조회", Some("btnQuery")),
            ("check", "점검 완료", None),
            // An id that is gone leaves the caption to decide.
            ("radio", "야간", Some("gone")),
            ("link", "설비 상세", None),
        ] {
            assert_eq!(
                driver.step(&act(role, name, id, 5000)),
                Acted::Done,
                "{name}"
            );
            fronted.push(stage.in_front());
        }
        // Looked for and never pressed: two of one name, a tab strip the
        // system would click for, the menu bar of the frame, and none.
        let two = driver.look(&act("button", "삭제", None, 0), false);
        assert!(matches!(two, Look::Several(2)));
        let tab = driver.look(&act("tab", "이력", None, 0), false);
        assert!(matches!(tab, Look::Missing));
        let menu = driver.look(&act("menu", "파일(F)", None, 0), false);
        assert!(matches!(menu, Look::Missing));
        assert_eq!(
            driver.step(&act("button", "없는 단추", None, 400)),
            Acted::Missing
        );
        fronted.push(stage.in_front());
        drop(driver);

        // The window's own record of what reached it.
        let log = stage.log();
        for line in ["click\tquery", "check\ton", "radio\tnight", "click\tlink"] {
            assert_eq!(log.matches(line).count(), 1, "{line}");
        }
        for line in ["click\tdel", "tab\t", "menu\t", "form\tactivated"] {
            assert!(!log.contains(line), "{line}");
        }
        assert_eq!(fronted, [false; 6]);
        // SAFETY: no arguments.
        let same = unsafe { GetForegroundWindow() } == front;
        println!("the window in front stayed the same: {same}");
    }

    #[test]
    #[ignore = "opens a test window on this desktop, which may come to the front"]
    fn a_sign_in_form_is_filled_through_its_own_fields() {
        const ID: &str = "factor-test-user";
        const PASSWORD: &str = "made-up-P4ss!";
        let stage = Stage::start("LoginApp.exe", |log, _| {
            [log, "1900", "1000", "60", ID, PASSWORD]
                .map(String::from)
                .to_vec()
        });
        let asked = Rc::new(Cell::new(0));
        let count = asked.clone();
        let find: Find = Box::new(move |at| {
            count.set(count.get() + 1);
            matches!(at, At::Program("loginapp.EXE")).then(|| Login {
                id: Zeroizing::new(ID.into()),
                password: Zeroizing::new(PASSWORD.into()),
            })
        });
        let mut driver = Window::new("loginapp.EXE", halt(), find);
        assert!(stage.opened(&mut driver));
        // SAFETY: no arguments.
        let front = unsafe { GetForegroundWindow() };
        let form = Notice::SignIn {
            entry: true,
            tried: false,
            real: true,
        };
        assert_eq!(driver.notice(), Some(form));
        assert_eq!(driver.sign_in(), Acted::Done);
        // SAFETY: no arguments.
        let moved = unsafe { GetForegroundWindow() } != front;
        let mine = stage.in_front();
        // The form is gone: signed in. The place counts as tried.
        assert_eq!(driver.notice(), None);
        assert!(driver.tried.contains(""));
        drop(driver);

        // The window's own record: both fields set, the default button
        // pressed once, and the values the ones of the entry. It holds
        // lengths and verdicts, never a value.
        let log = stage.log();
        println!("{log}");
        assert!(log.contains(&format!("text\tid len={}", ID.len())));
        assert!(log.contains(&format!("text\tpw len={}", PASSWORD.len())));
        assert_eq!(log.matches("click\tenter id=True pw=True").count(), 1);
        assert_eq!(log.matches("click\t").count(), 1);
        // Once to learn that there is an entry, once to sign in.
        assert_eq!(asked.get(), 2);
        println!(
            "the window in front changed during the sign-in: {moved}, to the test window: {mine}"
        );
    }
}

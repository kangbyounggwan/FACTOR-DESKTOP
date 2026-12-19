//! The DevTools protocol of the FACTOR browser, called in process. A call is
//! made on the UI thread and answered there by the message loop, so whoever
//! asks waits on another thread. A call that brings no answer tells why by
//! its kind alone: what was sent is never kept, logged or returned, since it
//! may be a sign-in value, and the browser's own words about a refusal may
//! quote it. Events are only watched: they tell when a page has settled,
//! how many requests could have changed data and when a page dialog is open.
//! They come from the page wherever it is: in its own window or in the
//! workspace's pane.
use super::Halt;
use serde::{de::IgnoredAny, Deserialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        mpsc::{self, RecvTimeoutError},
        Arc, Mutex, MutexGuard, PoisonError,
    },
    time::{Duration, Instant},
};
use tauri::{webview::PlatformWebview, Webview};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2CallDevToolsProtocolMethodCompletedHandler,
        ICoreWebView2DevToolsProtocolEventReceivedEventArgs,
    },
};
use windows::core::{HSTRING, PCWSTR, PWSTR};
use zeroize::Zeroizing;

/// The one call a page answers while its dialog is open.
pub(super) const ANSWER: &str = "Page.handleJavaScriptDialog";
/// How long the UI thread may take to take up what it is handed.
const TURN: Duration = Duration::from_secs(5);
/// How often a wait looks whether the run is over or a dialog came up.
const SLICE: Duration = Duration::from_millis(25);
/// A page is at rest after this long without an event.
const QUIET: Duration = Duration::from_millis(500);
/// A request whose response or last piece of body came this long ago and
/// that has not ended is one the page does not read. A response not to be
/// stored (`no-store`, as APIs answer) whose body the page never takes never
/// ends for the protocol (measured with JSON and HTML, kept and closed
/// connections), nor does a stream. A body that is read ends at once when it
/// is in, also one that comes this long after its response; one that comes
/// in pieces is waited for while they come.
const UNREAD: Duration = Duration::from_secs(1);
const EVENTS: [&str; 14] = [
    "Page.frameStartedLoading",
    "Page.frameStoppedLoading",
    "Page.frameDetached",
    "Page.frameNavigated",
    "Page.navigatedWithinDocument",
    "Page.domContentEventFired",
    "Page.loadEventFired",
    "Network.requestWillBeSent",
    "Network.responseReceived",
    "Network.dataReceived",
    "Network.loadingFinished",
    "Network.loadingFailed",
    "Page.javascriptDialogOpening",
    "Page.javascriptDialogClosed",
];

/// Why a call brought no answer.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Fault {
    /// The window is gone.
    Gone,
    /// No answer in time. A minimised window never answers.
    Late,
    /// The browser refused the call.
    Refused,
    /// A page dialog is open, and the page answers nothing until it closes.
    Blocked,
    /// The run is over.
    Halted,
}
/// The protocol as the driver uses it. Tests put a scripted page in its
/// place.
pub(super) trait Wire {
    fn call(&self, method: &'static str, asked: Value, wait: Duration) -> Result<Value, Fault>;
    /// Types text into the field that has the focus, as input the page's own
    /// handlers see. This process keeps no copy of the text afterwards.
    fn insert(&self, text: &str, wait: Duration) -> Result<(), Fault>;
}

/// The text cut where it reaches `most` UTF-16 units, never before. A
/// shorter cut would pass for text that ends there, and half a sign-in value
/// at its end would get past the mask.
pub(super) fn cut(text: &str, most: usize) -> String {
    let mut units = 0;
    let room = |c: &char| {
        let room = units < most;
        units += c.len_utf16();
        room
    };
    text.chars().take_while(room).collect()
}
/// Text on one line, without control characters, cut at `most`.
pub(super) fn line(text: &str, most: usize) -> String {
    let plain: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cut(
        &plain.split_whitespace().collect::<Vec<_>>().join(" "),
        most,
    )
}
/// What a page dialog says, as a question quotes it.
pub(super) fn said(message: &str) -> String {
    line(message, 200)
}

/// A page dialog that is open.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Dialog {
    /// A confirm or prompt box, which the user answers.
    pub(super) ask: bool,
    pub(super) text: String,
    /// What a prompt box offers as its answer.
    pub(super) fill: Option<String>,
}
/// The fields of the watched events. Nothing else of an event is taken in.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Told {
    request_id: Option<String>,
    frame_id: Option<String>,
    request: Option<Asked>,
    /// Present when a request goes on to where it was redirected: the same
    /// request, not another one.
    redirect_response: Option<IgnoredAny>,
    reason: Option<String>,
    r#type: Option<String>,
    message: Option<String>,
    default_prompt: Option<String>,
}
#[derive(Deserialize)]
struct Asked {
    method: String,
}
#[derive(Default)]
struct Seen {
    /// Frames with a load in flight, and requests in flight with the time
    /// their response came.
    loading: HashSet<String>,
    asked: HashMap<String, Option<Instant>>,
    last: Option<Instant>,
    sent: u32,
    dialog: Option<Dialog>,
    /// Downloads the window refused and the run was not told of yet.
    refused: u32,
}
/// What the events of a page tell. The UI thread writes, the run reads.
#[derive(Default)]
pub(super) struct Watch(Mutex<Seen>);
impl Watch {
    fn seen(&self) -> MutexGuard<'_, Seen> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
    /// Takes in one event with its parameters as the browser wrote them.
    pub(super) fn feed(&self, event: &str, told: &str, at: Instant) {
        let Ok(told) = serde_json::from_str::<Told>(told) else {
            return;
        };
        let mut seen = self.seen();
        // A piece of a body counts only for a request the driver waits for:
        // one held open from before may stream for as long as the page
        // shows.
        if event == "Network.dataReceived" {
            let request = told.request_id.as_ref();
            if let Some(came) = request.and_then(|request| seen.asked.get_mut(request)) {
                *came = Some(at);
                seen.last = Some(at);
            }
            return;
        }
        seen.last = Some(at);
        match event {
            "Page.frameStartedLoading" => seen.loading.extend(told.frame_id),
            // A frame that moves to another process goes on loading there.
            "Page.frameDetached" if told.reason.as_deref() == Some("swap") => {}
            "Page.frameStoppedLoading" | "Page.frameDetached" => {
                if let Some(frame) = told.frame_id {
                    seen.loading.remove(&frame);
                }
            }
            "Network.requestWillBeSent" => {
                let reads = |asked: &Asked| {
                    ["GET", "HEAD", "OPTIONS"]
                        .iter()
                        .any(|method| asked.method.eq_ignore_ascii_case(method))
                };
                let new = told.redirect_response.is_none();
                if new && told.request.is_some_and(|asked| !reads(&asked)) {
                    seen.sent = seen.sent.saturating_add(1);
                }
                if let Some(request) = told.request_id {
                    seen.asked.insert(request, None);
                }
            }
            "Network.responseReceived" => {
                let request = told.request_id.as_ref();
                if let Some(came) = request.and_then(|request| seen.asked.get_mut(request)) {
                    *came = Some(at);
                }
            }
            "Network.loadingFinished" | "Network.loadingFailed" => {
                if let Some(request) = told.request_id {
                    seen.asked.remove(&request);
                }
            }
            "Page.javascriptDialogOpening" => {
                let kind = told.r#type.as_deref();
                seen.dialog = Some(Dialog {
                    ask: matches!(kind, Some("confirm" | "prompt")),
                    text: said(told.message.as_deref().unwrap_or_default()),
                    fill: told.default_prompt.filter(|_| kind == Some("prompt")),
                });
            }
            "Page.javascriptDialogClosed" => seen.dialog = None,
            _ => {}
        }
    }
    /// What the driver does to the page counts as an event too.
    pub(super) fn touch(&self, at: Instant) {
        self.seen().last = Some(at);
    }
    /// The driver is about to act on the page. A request in flight by now
    /// is not its doing and is not waited for: a page may hold one open for
    /// as long as it shows.
    pub(super) fn before(&self) {
        self.seen().asked.clear();
    }
    /// The window refused a download. The request that became one never
    /// ends for the page (measured), so none in flight is waited for.
    pub(super) fn refused(&self, at: Instant) {
        let mut seen = self.seen();
        seen.asked.clear();
        seen.last = Some(at);
        seen.refused = seen.refused.saturating_add(1);
    }
    /// Takes one refused download the run was not told of yet.
    pub(super) fn download(&self) -> bool {
        let mut seen = self.seen();
        let left = seen.refused.checked_sub(1);
        seen.refused = left.unwrap_or(0);
        left.is_some()
    }
    /// The measured rule of a page at rest: no load in flight, no request in
    /// flight and no event for half a second. A request the page does not
    /// read is not in flight.
    pub(super) fn settled(&self, now: Instant) -> bool {
        let seen = self.seen();
        let unread = |came: &Option<Instant>| {
            came.is_some_and(|came| now.saturating_duration_since(came) >= UNREAD)
        };
        seen.loading.is_empty()
            && seen.asked.values().all(unread)
            && seen
                .last
                .is_none_or(|last| now.saturating_duration_since(last) >= QUIET)
    }
    /// Requests in flight, and how many of them have their response.
    #[cfg(test)]
    pub(super) fn waiting(&self) -> (usize, usize) {
        let seen = self.seen();
        let came = seen.asked.values().filter(|came| came.is_some()).count();
        (seen.asked.len(), came)
    }
    /// Requests other than GET, HEAD and OPTIONS so far.
    pub(super) fn sent(&self) -> u32 {
        self.seen().sent
    }
    pub(super) fn dialog(&self) -> Option<Dialog> {
        self.seen().dialog.clone()
    }
    pub(super) fn blocked(&self) -> bool {
        self.seen().dialog.is_some()
    }
    /// The dialog was answered.
    pub(super) fn closed(&self) {
        self.seen().dialog = None;
    }
}

fn wide(text: &str) -> Zeroizing<Vec<u16>> {
    Zeroizing::new(text.encode_utf16().chain([0]).collect())
}
/// The parameters of `Input.insertText` in UTF-16 with their end mark: a
/// JSON object with the text as its one string. The buffer has its final
/// size from the start, because one that grew would leave copies of the text
/// behind.
fn typed(text: &str) -> Zeroizing<Vec<u16>> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let hex = |nibble: u16| u16::from(HEX[usize::from(nibble & 15)]);
    let mut out = Zeroizing::new(Vec::with_capacity(text.len() * 6 + 16));
    out.extend(r#"{"text":""#.encode_utf16());
    for unit in text.encode_utf16() {
        match unit {
            0x22 | 0x5c => out.extend([0x5c, unit]),
            0..=0x1f => out.extend([0x5c, 0x75, 0x30, 0x30, hex(unit >> 4), hex(unit)]),
            _ => out.push(unit),
        }
    }
    out.extend("\"}\0".encode_utf16());
    out
}
/// Hands one call to the browser. UI thread only.
fn begin(
    webview: &PlatformWebview,
    method: &str,
    asked: &[u16],
    answer: &ICoreWebView2CallDevToolsProtocolMethodCompletedHandler,
) -> windows::core::Result<()> {
    // SAFETY: on the UI thread, where the webview lives. `asked` ends with a
    // NUL and outlives the call, which copies it.
    unsafe {
        webview
            .controller()
            .CoreWebView2()?
            .CallDevToolsProtocolMethod(&HSTRING::from(method), PCWSTR(asked.as_ptr()), answer)
    }
}
/// A call nobody waits for.
pub(super) fn post(page: &Webview, method: &'static str, asked: Value) {
    let asked = wide(&asked.to_string());
    let _ = page.with_webview(move |webview| {
        let answer = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        let _ = begin(&webview, method, &asked, &answer);
    });
}
fn subscribe(webview: &PlatformWebview, watch: &Arc<Watch>) -> windows::core::Result<Vec<i64>> {
    let mut tokens = vec![];
    for event in EVENTS {
        let watch = watch.clone();
        let told = DevToolsProtocolEventReceivedEventHandler::create(Box::new(
            move |_: Option<ICoreWebView2>,
                  args: Option<ICoreWebView2DevToolsProtocolEventReceivedEventArgs>| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut json = PWSTR::null();
                // SAFETY: the browser allocates the string, `take_pwstr`
                // frees it.
                unsafe { args.ParameterObjectAsJson(&mut json)? };
                watch.feed(event, &take_pwstr(json), Instant::now());
                Ok(())
            },
        ));
        let mut token = 0;
        // SAFETY: on the UI thread, where the webview lives.
        unsafe {
            webview
                .controller()
                .CoreWebView2()?
                .GetDevToolsProtocolEventReceiver(&HSTRING::from(event))?
                .add_DevToolsProtocolEventReceived(&told, &mut token)?;
        }
        tokens.push(token);
    }
    Ok(tokens)
}
/// Starts feeding the watch with the events of the page. The
/// tokens end it again.
pub(super) fn listen(page: &Webview, watch: &Arc<Watch>) -> Result<Vec<i64>, Fault> {
    let (tx, rx) = mpsc::channel();
    let watch = watch.clone();
    page.with_webview(move |webview| {
        let _ = tx.send(subscribe(&webview, &watch).ok());
    })
    .map_err(|_| Fault::Gone)?;
    match rx.recv_timeout(TURN) {
        Ok(Some(tokens)) => Ok(tokens),
        Ok(None) => Err(Fault::Refused),
        Err(RecvTimeoutError::Timeout) => Err(Fault::Late),
        // A window that is gone drops what it is handed without running it.
        Err(RecvTimeoutError::Disconnected) => Err(Fault::Gone),
    }
}
pub(super) fn unlisten(page: &Webview, tokens: Vec<i64>) {
    let _ = page.with_webview(move |webview| {
        for (event, token) in EVENTS.iter().zip(tokens) {
            // SAFETY: on the UI thread, where the webview lives.
            let _ = unsafe {
                webview.controller().CoreWebView2().and_then(|core| {
                    core.GetDevToolsProtocolEventReceiver(&HSTRING::from(*event))?
                        .remove_DevToolsProtocolEventReceived(token)
                })
            };
        }
    });
}

/// The protocol of one page, for the run that drives it.
pub(super) struct Cdp {
    page: Webview,
    halt: Halt,
    watch: Arc<Watch>,
}
impl Cdp {
    pub(super) fn new(page: Webview, halt: Halt, watch: Arc<Watch>) -> Self {
        Self { page, halt, watch }
    }
    fn send(
        &self,
        method: &'static str,
        asked: Zeroizing<Vec<u16>>,
        wait: Duration,
    ) -> Result<String, Fault> {
        let (tx, rx) = mpsc::channel();
        let unsent = tx.clone();
        let handed = self.page.with_webview(move |webview| {
            // A refusal comes with the browser's words about it, which may
            // quote what was sent. They end here.
            let answer = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result: windows::core::Result<()>, json: String| {
                    let _ = tx.send(result.map(|()| json).map_err(|_| Fault::Refused));
                    Ok(())
                },
            ));
            if begin(&webview, method, &asked, &answer).is_err() {
                let _ = unsent.send(Err(Fault::Refused));
            }
        });
        handed.map_err(|_| Fault::Gone)?;
        let until = Instant::now() + wait;
        loop {
            match rx.recv_timeout(SLICE) {
                Ok(answer) => return answer,
                // The window went away: it dropped the call unrun, or the
                // browser let go of a pending one without answering.
                Err(RecvTimeoutError::Disconnected) => return Err(Fault::Gone),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if self.halt.halted() {
                return Err(Fault::Halted);
            }
            if method != ANSWER && self.watch.blocked() {
                return Err(Fault::Blocked);
            }
            if Instant::now() >= until {
                return Err(Fault::Late);
            }
        }
    }
}
impl Wire for Cdp {
    fn call(&self, method: &'static str, asked: Value, wait: Duration) -> Result<Value, Fault> {
        let answer = self.send(method, wide(&asked.to_string()), wait)?;
        serde_json::from_str(&answer).map_err(|_| Fault::Refused)
    }
    fn insert(&self, text: &str, wait: Duration) -> Result<(), Fault> {
        self.send("Input.insertText", typed(text), wait).map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn after(base: Instant, ms: u64) -> Instant {
        base + Duration::from_millis(ms)
    }
    fn feed(watch: &Watch, event: &str, told: Value, at: Instant) {
        watch.feed(event, &told.to_string(), at);
    }

    #[test]
    fn a_page_settles_by_the_measured_rule() {
        let watch = Watch::default();
        let base = Instant::now();
        assert!(watch.settled(base), "a page nothing happened on is at rest");
        // A press alone: half a second without an event.
        watch.touch(base);
        assert!(!watch.settled(after(base, 499)));
        assert!(watch.settled(after(base, 500)));
        // A request in flight holds the page however long it takes.
        let request = json!({"requestId": "7", "request": {"method": "GET"}});
        feed(
            &watch,
            "Network.requestWillBeSent",
            request,
            after(base, 510),
        );
        assert!(!watch.settled(after(base, 9_000)));
        feed(
            &watch,
            "Network.loadingFinished",
            json!({"requestId": "7"}),
            after(base, 800),
        );
        assert!(!watch.settled(after(base, 1_299)));
        assert!(watch.settled(after(base, 1_300)));
        // A failed request is over as well.
        let request = json!({"requestId": "8", "request": {"method": "GET"}});
        feed(
            &watch,
            "Network.requestWillBeSent",
            request,
            after(base, 2_000),
        );
        feed(
            &watch,
            "Network.loadingFailed",
            json!({"requestId": "8"}),
            after(base, 2_100),
        );
        assert!(watch.settled(after(base, 2_600)));
        // A load in flight holds it, also in a frame, until it stops.
        for frame in ["main", "inner"] {
            let told = json!({"frameId": frame});
            feed(&watch, "Page.frameStartedLoading", told, after(base, 3_000));
        }
        feed(
            &watch,
            "Page.frameStoppedLoading",
            json!({"frameId": "main"}),
            after(base, 3_400),
        );
        assert!(!watch.settled(after(base, 9_000)));
        // A frame that moves to another process loads on; one that is
        // removed does not.
        let moved = json!({"frameId": "inner", "reason": "swap"});
        feed(&watch, "Page.frameDetached", moved, after(base, 3_500));
        assert!(!watch.settled(after(base, 9_000)));
        let removed = json!({"frameId": "inner", "reason": "remove"});
        feed(&watch, "Page.frameDetached", removed, after(base, 3_600));
        assert!(!watch.settled(after(base, 4_099)));
        assert!(watch.settled(after(base, 4_100)));
        // A view that changes without a load: two events and then rest.
        let told = json!({"frameId": "main", "url": "https://a.example/#2"});
        feed(
            &watch,
            "Page.navigatedWithinDocument",
            told,
            after(base, 5_000),
        );
        feed(
            &watch,
            "Page.frameStoppedLoading",
            json!({"frameId": "main"}),
            after(base, 5_002),
        );
        assert!(!watch.settled(after(base, 5_501)));
        assert!(watch.settled(after(base, 5_502)));
        // Text that is no event at all changes nothing.
        watch.feed("Page.loadEventFired", "not json", after(base, 8_000));
        assert!(watch.settled(after(base, 8_001)));
        // A request the page held open before the driver acted is not
        // waited for; one sent after that is.
        let held = json!({"requestId": "9", "request": {"method": "GET"}});
        feed(
            &watch,
            "Network.requestWillBeSent",
            held,
            after(base, 10_000),
        );
        assert!(!watch.settled(after(base, 19_000)));
        watch.before();
        watch.touch(after(base, 19_000));
        assert!(!watch.settled(after(base, 19_499)));
        assert!(watch.settled(after(base, 19_500)));
        let caused = json!({"requestId": "10", "request": {"method": "GET"}});
        feed(
            &watch,
            "Network.requestWillBeSent",
            caused,
            after(base, 19_600),
        );
        assert!(!watch.settled(after(base, 29_000)));
        // Unless it became a download, which the window refused.
        assert!(!watch.download());
        watch.refused(after(base, 19_700));
        assert!(!watch.settled(after(base, 20_199)));
        assert!(watch.settled(after(base, 20_200)));
        assert!(watch.download() && !watch.download());
    }

    #[test]
    fn a_response_the_page_does_not_read_holds_it_for_a_second() {
        let watch = Watch::default();
        let base = Instant::now();
        let asked = |id: &str, ms| {
            let told = json!({"requestId": id, "request": {"method": "GET"}});
            feed(&watch, "Network.requestWillBeSent", told, after(base, ms));
        };
        let told = |event: &str, id: &str, ms| {
            feed(&watch, event, json!({"requestId": id}), after(base, ms));
        };
        // A fetch whose body nobody takes: its response comes, its request
        // never ends.
        asked("1", 0);
        told("Network.responseReceived", "1", 3);
        assert!(!watch.settled(after(base, 1_002)));
        assert!(watch.settled(after(base, 1_003)));
        // A body read slowly after its response holds the page until it is
        // in, and the page is at rest half a second later.
        asked("2", 2_000);
        told("Network.responseReceived", "2", 2_001);
        assert!(!watch.settled(after(base, 2_900)));
        told("Network.loadingFinished", "2", 2_950);
        assert!(!watch.settled(after(base, 3_449)));
        assert!(watch.settled(after(base, 3_450)));
        // A request without its response holds it as long as it takes.
        asked("3", 4_000);
        assert!(!watch.settled(after(base, 60_000)));
        // A response of another request changes nothing of it.
        told("Network.responseReceived", "4", 60_000);
        assert!(!watch.settled(after(base, 70_000)));
        told("Network.responseReceived", "3", 70_000);
        assert!(watch.settled(after(base, 71_000)));
        // A redirect is the same request on its way: in flight again.
        asked("3", 72_000);
        assert!(!watch.settled(after(base, 80_000)));
    }

    #[test]
    fn a_body_that_comes_in_pieces_is_waited_for_while_they_come() {
        let watch = Watch::default();
        let base = Instant::now();
        let told = |event: &str, id: &str, ms| {
            feed(&watch, event, json!({"requestId": id}), after(base, ms));
        };
        let asked = json!({"requestId": "1", "request": {"method": "GET"}});
        feed(&watch, "Network.requestWillBeSent", asked, base);
        told("Network.responseReceived", "1", 0);
        // A piece every 0.8 s: each one an event, and a second more for the
        // body after it.
        for ms in [800, 1_600, 2_400] {
            assert!(!watch.settled(after(base, ms - 1)), "{ms}");
            told("Network.dataReceived", "1", ms);
        }
        assert!(!watch.settled(after(base, 3_399)));
        assert!(watch.settled(after(base, 3_400)));
        // A request held open from before the driver acted streams on
        // unheeded.
        watch.before();
        watch.touch(after(base, 5_000));
        for ms in [5_100, 5_300, 5_499] {
            told("Network.dataReceived", "1", ms);
        }
        assert!(watch.settled(after(base, 5_500)));
        assert_eq!(watch.waiting(), (0, 0));
    }

    #[test]
    fn requests_that_could_change_data_are_counted() {
        let watch = Watch::default();
        let now = Instant::now();
        let methods = [
            "GET", "POST", "HEAD", "put", "OPTIONS", "DELETE", "get", "PATCH",
        ];
        for (id, method) in methods.iter().enumerate() {
            // The body of a request is no part of what is taken in.
            let told = json!({
                "requestId": id.to_string(),
                "request": {"method": method, "postData": "pass=Pw!made-up#7", "url": "https://a.example/"},
                "type": "XHR",
            });
            feed(&watch, "Network.requestWillBeSent", told, now);
        }
        assert_eq!(watch.sent(), 4);
        // A POST sent on where it was redirected is the same request.
        let told = json!({
            "requestId": "1",
            "request": {"method": "POST"},
            "redirectResponse": {"status": 307, "headers": {}},
        });
        feed(&watch, "Network.requestWillBeSent", told, now);
        assert_eq!(watch.sent(), 4);
        assert!(!watch.blocked(), "a request type is no dialog type");
    }

    #[test]
    fn a_dialog_is_open_until_it_is_answered() {
        let watch = Watch::default();
        let now = Instant::now();
        let open = |kind: &str, message: &str| {
            let told = json!({"type": kind, "message": message, "defaultPrompt": "3"});
            feed(&watch, "Page.javascriptDialogOpening", told, now);
            watch.dialog().unwrap()
        };
        assert_eq!(watch.dialog(), None);
        let confirm = open("confirm", "진행할까요?\r\n\t두 번째 줄\u{0}\u{7}끝");
        assert!(confirm.ask && watch.blocked());
        assert_eq!(confirm.text, "진행할까요? 두 번째 줄 끝");
        assert_eq!(confirm.fill, None);
        assert_eq!(open("prompt", "수량").fill.as_deref(), Some("3"));
        assert!(open("prompt", "수량").ask);
        assert!(!open("alert", "알림").ask);
        assert!(!open("beforeunload", "").ask);
        // A long message is cut at its bound and not before it.
        let long = open("alert", &"가".repeat(500)).text;
        assert_eq!(long.encode_utf16().count(), 200);
        let pairs = open("alert", &format!("a{}", "😀".repeat(200))).text;
        assert_eq!(pairs.encode_utf16().count(), 201);
        feed(
            &watch,
            "Page.javascriptDialogClosed",
            json!({"result": true}),
            now,
        );
        assert!(!watch.blocked());
        open("confirm", "다시");
        watch.closed();
        assert_eq!(watch.dialog(), None);
    }

    #[test]
    fn text_is_cut_where_it_reaches_its_bound() {
        assert_eq!(cut("abc", 3), "abc");
        assert_eq!(cut("abcd", 3), "abc");
        assert_eq!(cut("", 3), "");
        assert_eq!(cut("abc", 0), "");
        // A character of two units that straddles the bound stays whole.
        assert_eq!(cut("ab😀d", 3), "ab😀");
        assert_eq!(cut("😀😀", 2), "😀");
    }

    #[test]
    fn typed_text_is_one_json_string_in_a_buffer_that_never_grew() {
        for text in [
            "kim.factory",
            "Pw!made-up#7",
            r#"quote " and \ slash"#,
            "한글 비밀 😀",
            "tab\tand\u{1}control",
            "",
        ] {
            let buffer = typed(text);
            assert_eq!(buffer.capacity(), text.len() * 6 + 16, "{text}");
            assert_eq!(buffer.last(), Some(&0));
            let json = String::from_utf16(&buffer[..buffer.len() - 1]).unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&json).unwrap(),
                json!({"text": text})
            );
        }
        let asked = wide(r#"{"a":1}"#);
        assert_eq!(
            String::from_utf16(&asked[..asked.len() - 1]).unwrap(),
            r#"{"a":1}"#
        );
        assert_eq!(asked.last(), Some(&0));
    }
}

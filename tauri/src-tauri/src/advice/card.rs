//! The card beside the pointer. One window, made hidden when 실시간 검토
//! starts, never takes the focus: it cannot be activated, and it is shown
//! and hidden with calls that leave the active window alone. Its page gets
//! the review through a script call and has no command to call back; a
//! press on the card, or anywhere else, closes it. With Claude's opinion on,
//! one row of the card asks for it: the worker tells a press on that row by
//! its place, and from then on only a press on the card closes it.
use super::{
    opinion::Line,
    rules::{Level, Review},
};
use serde::Serialize;
use serde_json::json;
use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND},
    UI::WindowsAndMessaging::{
        GetAncestor, GetClientRect, GetWindowRect, SetWindowPos, ShowWindow, WindowFromPoint,
        GA_ROOT, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW, SW_HIDE,
    },
};

pub(crate) const LABEL: &str = "advice-card";
/// Preferred CSS width and a fallback size while the page is starting.
pub(crate) const WIDTH: f64 = 392.0;
const TOP: f64 = 12.0;
const HEADER: f64 = 40.0;
const ROW: f64 = 52.0;
const EMPTY: f64 = 32.0;
const FOOTER: f64 = 30.0;
/// The row that asks Claude, and that says it was asked or why none came.
const ASK: f64 = 42.0;
/// The answer: its heading, then each line on one row or two, and the gap
/// after it.
const SAID: f64 = 30.0;
const SPOKEN: f64 = 18.0;
const AFTER: f64 = 4.0;
const GAP: i32 = 14;
/// A press on the row this soon was meant for what the card came up over.
const SETTLED: Duration = Duration::from_millis(600);

/// Where Claude's opinion stands on the card.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub(crate) enum Opinion {
    Ask,
    Asking,
    Answer { lines: Vec<Line> },
    Failed { why: &'static str },
}
impl Opinion {
    fn height(&self) -> f64 {
        match self {
            Self::Answer { lines } => lines
                .iter()
                .fold(SAID, |tall, l| tall + SPOKEN * f64::from(l.rows) + AFTER),
            _ => ASK,
        }
    }
    /// Time to wait for the answer, then to read it.
    fn stay(&self) -> Option<Duration> {
        match self {
            Self::Ask => None,
            Self::Asking => Some(Duration::from_secs(100)),
            Self::Answer { .. } => Some(Duration::from_secs(60)),
            Self::Failed { .. } => Some(Duration::from_secs(15)),
        }
    }
}

/// How far down the findings end, and the row of the opinion begins.
fn upper(findings: usize) -> f64 {
    let body = if findings == 0 {
        EMPTY
    } else {
        ROW * findings as f64
    };
    TOP + HEADER + body
}
pub(crate) fn height(findings: usize, opinion: Option<&Opinion>) -> f64 {
    upper(findings) + opinion.map_or(0.0, Opinion::height) + FOOTER
}
/// Where a card of `size` goes for a pointer at `at`: below and right of it,
/// flipped above or left where the work area ends, and kept inside it.
pub(crate) fn place(at: (i32, i32), size: (i32, i32), work: (i32, i32, i32, i32)) -> (i32, i32) {
    let (x, y) = at;
    let (w, h) = size;
    let (left, top, width, height) = work;
    let (right, bottom) = (left + width, top + height);
    let x = if x + GAP + w <= right {
        x + GAP
    } else {
        x - GAP - w
    };
    let y = if y + GAP + h <= bottom {
        y + GAP
    } else {
        y - GAP - h
    };
    (
        x.clamp(left, (right - w).max(left)),
        y.clamp(top, (bottom - h).max(top)),
    )
}
/// Where a card that stands at `at` goes when its size changes: the same
/// place, moved up as far as the work area asks.
fn kept(at: (i32, i32), size: (i32, i32), work: (i32, i32, i32, i32)) -> (i32, i32) {
    let (right, bottom) = (work.0 + work.2, work.1 + work.3);
    (
        at.0.min(right - size.0).max(work.0),
        at.1.min(bottom - size.1).max(work.1),
    )
}
/// How long a card stays when nothing closes it.
fn stay(level: Option<Level>) -> Duration {
    Duration::from_secs(match level {
        Some(Level::Risk) => 20,
        Some(Level::Caution) => 12,
        Some(Level::Note) => 8,
        None => 6,
    })
}

/// The card's window, made hidden. Its page may load only itself.
pub(crate) fn ensure(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Some(window);
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("advice.html".into()))
        .title("FACTOR 메티스라이브")
        .visible(false)
        .focused(false)
        .focusable(false)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(true)
        .inner_size(WIDTH, height(1, None))
        .on_navigation(|url| {
            url.origin().ascii_serialization() == "http://tauri.localhost"
                && url.path() == "/advice.html"
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .ok()?;
    if let Some(hwnd) = handle(&window) {
        let round = DWMWCP_ROUND;
        // SAFETY: the attribute is a 4-byte corner preference read from a
        // local; a system without it returns an error that is ignored.
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&raw const round).cast(),
                size_of_val(&round) as u32,
            )
        };
    }
    Some(window)
}
pub(crate) fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}
fn handle(window: &WebviewWindow) -> Option<HWND> {
    window.hwnd().ok().map(|h| HWND(h.0 as _))
}

fn frame(hwnd: HWND) -> (i32, i32) {
    let (mut outer, mut inner) = (RECT::default(), RECT::default());
    // SAFETY: read-only calls on our own window with live RECT storage.
    unsafe {
        if GetWindowRect(hwnd, &mut outer).is_err() || GetClientRect(hwnd, &mut inner).is_err() {
            return (0, 0);
        }
    }
    (
        (outer.right - outer.left - inner.right).max(0),
        (outer.bottom - outer.top - inner.bottom).max(0),
    )
}

/// WebView zoom can differ from Windows' monitor scale. Get physical
/// content dimensions after Vue committed the new review. No text or
/// callbacks from the page are accepted as IPC.
fn measure(window: &WebviewWindow, limit: i32) -> Option<(i32, i32)> {
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .eval_with_callback(
            format!("window.__factorMeasure?.({WIDTH},{limit})"),
            move |result| {
                let _ = tx.try_send(result);
            },
        )
        .ok()?;
    let result = rx.recv_timeout(Duration::from_millis(180)).ok()?;
    let (w, h) = serde_json::from_str::<(i32, i32)>(&result).ok()?;
    ((1..=limit).contains(&w) && (1..=32000).contains(&h)).then_some((w, h))
}

fn fit(content: (i32, i32), border: (i32, i32), work: (i32, i32, i32, i32)) -> (i32, i32) {
    (
        (content.0 + border.0).clamp(1, work.2.max(1)),
        (content.1 + border.1).clamp(1, work.3.max(1)),
    )
}

/// What the card shows now, and the monitor it is on.
struct Face {
    program: String,
    review: Review,
    provider: Option<&'static str>,
    opinion: Option<Opinion>,
    scale: f64,
    work: (i32, i32, i32, i32),
    since: Instant,
}
impl Face {
    fn size(&self) -> (i32, i32) {
        let tall = height(self.review.findings.len(), self.opinion.as_ref());
        (
            (WIDTH * self.scale).round() as i32,
            (tall * self.scale).round() as i32,
        )
    }
}
/// The card as the advice worker sees it: where it stands and until when.
pub(crate) struct Card {
    window: Option<WebviewWindow>,
    shown: Option<RECT>,
    until: Option<Instant>,
    face: Option<Face>,
}
impl Card {
    pub(crate) fn find(app: &AppHandle) -> Self {
        Self {
            window: app.get_webview_window(LABEL),
            shown: None,
            until: None,
            face: None,
        }
    }
    fn opinion(&self) -> Option<&Opinion> {
        self.face.as_ref()?.opinion.as_ref()
    }
    /// Claude was asked: only a press on the card closes it now.
    pub(crate) fn pinned(&self) -> bool {
        self.visible() && self.opinion().is_some_and(|o| *o != Opinion::Ask)
    }
    /// Whether a point is on the row that asks, or that was just pressed.
    pub(crate) fn on_row(&self, pt: POINT) -> bool {
        if !self.contains(pt) || !matches!(self.opinion(), Some(Opinion::Ask | Opinion::Asking)) {
            return false;
        }
        let Some(window) = &self.window else {
            return false;
        };
        let (Some(hwnd), Ok(origin)) = (handle(window), window.inner_position()) else {
            return false;
        };
        // SAFETY: read-only hit test. Never act on a click on an overlapping window.
        if unsafe { GetAncestor(WindowFromPoint(pt), GA_ROOT) } != hwnd {
            return false;
        }
        // Text wrapping, UI scale and scrolling all affect the actual button.
        // Ignore the gesture if the webview cannot confirm the hit in time.
        let (x, y) = (pt.x - origin.x, pt.y - origin.y);
        let (tx, rx) = mpsc::sync_channel(1);
        window
            .eval_with_callback(format!("window.__factorHit?.({x},{y})"), move |result| {
                let _ = tx.try_send(result == "true");
            })
            .is_ok()
            && rx.recv_timeout(Duration::from_millis(120)) == Ok(true)
    }
    /// Whether a press on the row asks: it stood there long enough to be
    /// read, and was not pressed before.
    pub(crate) fn asks(&self, now: Instant) -> bool {
        self.opinion() == Some(&Opinion::Ask)
            && self
                .face
                .as_ref()
                .is_some_and(|f| now.duration_since(f.since) >= SETTLED)
    }
    pub(crate) fn visible(&self) -> bool {
        self.shown.is_some()
    }
    pub(crate) fn contains(&self, pt: POINT) -> bool {
        self.shown
            .is_some_and(|r| (r.left..r.right).contains(&pt.x) && (r.top..r.bottom).contains(&pt.y))
    }
    pub(crate) fn expired(&self, now: Instant) -> bool {
        self.until.is_some_and(|until| now >= until)
    }
    pub(crate) fn show(
        &mut self,
        app: &AppHandle,
        at: POINT,
        review: Review,
        program: &str,
        provider: Option<&'static str>,
    ) {
        let monitor = app
            .monitor_from_point(f64::from(at.x), f64::from(at.y))
            .ok()
            .flatten();
        let scale = monitor.as_ref().map_or(1.0, |m| m.scale_factor());
        let work = monitor
            .as_ref()
            .map_or((at.x - 2000, at.y - 2000, 4000, 4000), |m| {
                let area = m.work_area();
                (
                    area.position.x,
                    area.position.y,
                    area.size.width as i32,
                    area.size.height as i32,
                )
            });
        let stay = stay(review.level);
        let face = Face {
            program: program.into(),
            review,
            provider,
            opinion: provider.map(|_| Opinion::Ask),
            scale,
            work,
            since: Instant::now(),
        };
        self.face = Some(face);
        self.draw(app, (at.x, at.y), stay, true);
    }
    pub(crate) fn answer(&mut self, app: &AppHandle, answer: Result<String, String>) {
        let Some(face) = self
            .face
            .as_mut()
            .filter(|f| matches!(f.opinion, Some(Opinion::Asking)))
        else {
            return;
        };
        let opinion = super::said(answer, &mut face.review);
        self.tell(app, opinion);
    }
    /// The card says where the opinion stands now, in the same place.
    pub(crate) fn tell(&mut self, app: &AppHandle, opinion: Opinion) {
        let (Some(r), Some(face)) = (self.shown, self.face.as_mut()) else {
            return;
        };
        let stay = opinion.stay().unwrap_or_else(|| stay(face.review.level));
        face.opinion = Some(opinion);
        self.draw(app, (r.left, r.top), stay, false);
    }
    fn draw(&mut self, app: &AppHandle, spot: (i32, i32), stay: Duration, initial: bool) {
        let (Some(window), Some(face)) = (self.window.as_ref(), self.face.as_ref()) else {
            return;
        };
        let Some(hwnd) = handle(window) else {
            return;
        };
        let work = face.work;
        let card = json!({ "app": face.program, "review": face.review, "opinion": face.opinion,"provider":face.provider });
        let _ = window.eval(format!(
            "window.__factorPending={card};window.__factorAdvice&&window.__factorAdvice({card});"
        ));
        let border = frame(hwnd);
        let limit = (work.2 - border.0).max(1);
        let content = measure(window, limit)
            .or_else(|| {
                // On the first gesture the webview may still be loading its page.
                thread::sleep(Duration::from_millis(60));
                measure(window, limit)
            })
            .unwrap_or_else(|| {
                let (w, h) = face.size();
                (
                    w,
                    h + ((30.0 * face.review.findings.len() as f64 + 8.0) * face.scale).ceil()
                        as i32,
                )
            });
        let size = fit(content, border, work);
        let (x, y) = if initial {
            place(spot, size, work)
        } else {
            kept(spot, size, work)
        };
        let raw = hwnd.0 as isize;
        let _ = app.run_on_main_thread(move || {
            // SAFETY: positions and shows a window of this process without
            // activating it; a destroyed window makes the call fail.
            let _ = unsafe {
                SetWindowPos(
                    HWND(raw as _),
                    Some(HWND_TOPMOST),
                    x,
                    y,
                    size.0,
                    size.1,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER,
                )
            };
        });
        self.shown = Some(RECT {
            left: x,
            top: y,
            right: x + size.0,
            bottom: y + size.1,
        });
        let now = Instant::now();
        if let Some(face) = self.face.as_mut() {
            face.since = now;
        }
        self.until = Some(now + stay);
    }
    pub(crate) fn hide(&mut self, app: &AppHandle) {
        self.until = None;
        self.face = None;
        if self.shown.take().is_none() {
            return;
        }
        if let Some(window) = &self.window {
            let _ = window.eval("window.__factorPending=null;window.__factorAdvice?.(null)");
        }
        let Some(hwnd) = self.window.as_ref().and_then(handle) else {
            return;
        };
        let raw = hwnd.0 as isize;
        let _ = app.run_on_main_thread(move || {
            // SAFETY: hides a window of this process; a destroyed window
            // makes the call fail.
            let _ = unsafe { ShowWindow(HWND(raw as _), SW_HIDE) };
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_grows_with_its_findings_and_the_opinion() {
        assert_eq!(height(0, None), 12.0 + 40.0 + 32.0 + 30.0);
        assert_eq!(height(3, None), 12.0 + 40.0 + 156.0 + 30.0);
        for row in [Opinion::Ask, Opinion::Asking, Opinion::Failed { why: "x" }] {
            assert_eq!(height(3, Some(&row)), height(3, None) + 42.0);
        }
        let line = |rows| Line {
            text: "판단: 확인 후 진행".into(),
            rows,
        };
        let answer = Opinion::Answer {
            lines: vec![line(2), line(1), line(1)],
        };
        assert_eq!(height(1, Some(&answer)), height(1, None) + 30.0 + 84.0);
        assert_eq!(
            serde_json::to_value(&answer).unwrap()["state"],
            json!("answer")
        );
    }

    #[test]
    fn only_a_press_on_the_row_asks_and_then_only_the_card_closes_it() {
        let review = Review {
            level: Some(Level::Caution),
            verdict: "확인 후 진행",
            findings: vec![],
        };
        let mut card = Card {
            window: None,
            shown: Some(RECT {
                left: 100,
                top: 200,
                right: 100 + 510,
                bottom: 200 + 234,
            }),
            until: None,
            face: Some(Face {
                program: "Outlook".into(),
                review,
                provider: Some("FACTOR"),
                opinion: Some(Opinion::Ask),
                scale: 1.5,
                work: (0, 0, 1920, 1040),
                since: Instant::now(),
            }),
        };
        // Even inside the old guessed 150% row, no live view means no consent.
        let at = |y: i32| POINT { x: 300, y };
        for y in [325, 326, 388, 389] {
            assert!(!card.on_row(at(y)), "{y}");
        }
        assert!(!card.on_row(POINT { x: 99, y: 350 }));
        assert!(!card.pinned());
        // Not while the hand may still be on what was under the card.
        let now = Instant::now();
        assert!(!card.asks(now) && card.asks(now + SETTLED));
        let opinion = |card: &mut Card, to: Option<Opinion>| {
            card.face.as_mut().unwrap().opinion = to;
        };
        opinion(&mut card, Some(Opinion::Asking));
        assert!(card.pinned() && !card.on_row(at(350)) && !card.asks(now + SETTLED));
        opinion(&mut card, Some(Opinion::Failed { why: "x" }));
        assert!(card.pinned() && !card.on_row(at(350)));
        opinion(&mut card, None);
        assert!(!card.pinned() && !card.on_row(at(350)) && !card.asks(now + SETTLED));
    }

    #[test]
    fn a_card_that_grows_keeps_its_place_inside_the_work_area() {
        let work = (0, 0, 1920, 1040);
        assert_eq!(kept((500, 300), (340, 400), work), (500, 300));
        assert_eq!(kept((500, 800), (340, 400), work), (500, 640));
        assert_eq!(kept((500, 800), (340, 1200), work), (500, 0));
        assert_eq!(kept((1760, 800), (392, 300), work), (1528, 740));
    }

    #[test]
    fn frame_pixels_are_outside_the_measured_and_bounded_content() {
        assert_eq!(fit((468, 225), (16, 8), (0, 0, 1920, 1080)), (484, 233));
        assert_eq!(fit((468, 900), (16, 8), (-300, 0, 300, 500)), (300, 500));
    }

    #[test]
    fn the_card_stays_inside_the_work_area() {
        let work = (0, 0, 1920, 1040);
        // Room below and right: beside the pointer.
        assert_eq!(place((100, 100), (340, 200), work), (114, 114));
        // At the right and bottom edges it flips to the other side.
        assert_eq!(place((1900, 1000), (340, 200), work), (1546, 786));
        // A second monitor on the left has negative coordinates.
        assert_eq!(
            place((-1800, 50), (340, 200), (-1920, 0, 1920, 1080)),
            (-1786, 64)
        );
        // A card larger than the area is pinned to its top left.
        assert_eq!(place((10, 10), (400, 400), (0, 0, 300, 300)), (0, 0));
    }

    #[test]
    fn graver_cards_stay_longer() {
        assert!(stay(Some(Level::Risk)) > stay(Some(Level::Caution)));
        assert!(stay(Some(Level::Caution)) > stay(Some(Level::Note)));
        assert!(stay(Some(Level::Note)) > stay(None));
    }
}

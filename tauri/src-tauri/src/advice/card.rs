//! The card beside the pointer. One window, made hidden when 조언 모드
//! starts, never takes the focus: it cannot be activated, and it is shown
//! and hidden with calls that leave the active window alone. Its page gets
//! the review through a script call and has no command to call back; a
//! press on the card, or anywhere else, closes it.
use super::rules::{Level, Review};
use serde_json::json;
use std::{
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND},
    UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_SHOWWINDOW,
        SW_HIDE,
    },
};

pub(crate) const LABEL: &str = "advice-card";
/// The card's width and the heights its page lays out, in CSS pixels.
pub(crate) const WIDTH: f64 = 340.0;
const TOP: f64 = 12.0;
const HEADER: f64 = 40.0;
const ROW: f64 = 52.0;
const EMPTY: f64 = 32.0;
const FOOTER: f64 = 30.0;
const GAP: i32 = 14;

pub(crate) fn height(findings: usize) -> f64 {
    let body = if findings == 0 {
        EMPTY
    } else {
        ROW * findings as f64
    };
    TOP + HEADER + body + FOOTER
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
        .title("FACTOR 화면 조언")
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
        .inner_size(WIDTH, height(1))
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

/// The card as the advice worker sees it: where it stands and until when.
pub(crate) struct Card {
    window: Option<WebviewWindow>,
    shown: Option<RECT>,
    until: Option<Instant>,
}
impl Card {
    pub(crate) fn find(app: &AppHandle) -> Self {
        Self {
            window: app.get_webview_window(LABEL),
            shown: None,
            until: None,
        }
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
    pub(crate) fn show(&mut self, app: &AppHandle, at: POINT, review: &Review, program: &str) {
        let Some(window) = self.window.as_ref() else {
            return;
        };
        let Some(hwnd) = handle(window) else {
            return;
        };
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
        let size = (
            (WIDTH * scale).round() as i32,
            (height(review.findings.len()) * scale).round() as i32,
        );
        let (x, y) = place((at.x, at.y), size, work);
        let card = json!({ "app": program, "review": review });
        let _ = window.eval(format!(
            "window.__factorPending={card};window.__factorAdvice&&window.__factorAdvice({card});"
        ));
        // Let the page paint the new review before the window shows it.
        thread::sleep(Duration::from_millis(60));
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
        self.until = Some(Instant::now() + stay(review.level));
    }
    pub(crate) fn hide(&mut self, app: &AppHandle) {
        self.until = None;
        if self.shown.take().is_none() {
            return;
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
    fn the_card_grows_with_its_findings() {
        assert_eq!(height(0), 12.0 + 40.0 + 32.0 + 30.0);
        assert_eq!(height(3), 12.0 + 40.0 + 156.0 + 30.0);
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

//! The always-visible ticket has its own narrow capability. It cannot start
//! sharing, inject media, obtain credentials, or invoke workspace commands.
use super::{valid, Failure, Sessions};
use tauri::{AppHandle, Manager, PhysicalPosition, Webview, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "metis-ticket";
const PATH: &str = "/live-ticket.html";
const ERROR: &str = "TICKET";
const WIDTH: f64 = 352.;
const HEIGHT: f64 = 168.;
pub(super) fn owner(window: &Webview, id: &str) -> Result<(), Failure> {
    let url = window.url().map_err(|_| ERROR)?;
    if !valid(id)
        || window.label() != LABEL
        || window.window().label() != LABEL
        || url.path() != PATH
        || url.origin().ascii_serialization() != "http://tauri.localhost"
    {
        return Err(ERROR);
    }
    Ok(())
}
pub(super) fn show(app: &AppHandle, id: &str) -> Result<(), Failure> {
    if !valid(id) {
        return Err(ERROR);
    }
    let ticket = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("live-ticket.html".into()))
        .initialization_script(format!("window.__metisTicket='{id}'"))
        .title("메티스라이브 · Gemini Live 1")
        .inner_size(WIDTH, HEIGHT)
        .visible(false)
        .focused(false)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(true)
        .on_navigation(|url| {
            url.origin().ascii_serialization() == "http://tauri.localhost" && url.path() == PATH
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map_err(|_| ERROR)?;
    let handle = app.clone();
    let token = id.to_owned();
    ticket.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::Destroyed | tauri::WindowEvent::CloseRequested { .. }
        ) {
            handle.state::<Sessions>().stop(&token);
        }
    });
    let monitor = app
        .get_window("workspace")
        .and_then(|w| w.current_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let gap = (16. * scale) as i32;
        let x = area.position.x + (area.size.width as i32 - (WIDTH * scale) as i32 - gap).max(0);
        let y = area.position.y + (area.size.height as i32 - (HEIGHT * scale) as i32 - gap).max(0);
        let _ = ticket.set_position(PhysicalPosition::new(x, y));
    }
    ticket.show().map_err(|_| ERROR)
}
pub(super) fn notice(app: &AppHandle) {
    if let Some(ticket) = app.get_webview_window(LABEL) {
        let _ = ticket.set_always_on_top(true);
    }
    if let Some(window) = app.get_window("workspace") {
        let _ = crate::today::attention(&window);
    }
}
pub(super) fn close(app: &AppHandle) {
    if let Some(ticket) = app.get_webview_window(LABEL) {
        let _ = ticket.destroy();
    }
}

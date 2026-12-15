#![windows_subsystem = "windows"]
mod agent_schema;
mod field;
mod mcp;
mod network;
use network::{Endpoints, Settings};
mod policy;
mod relay;
mod sample;
mod seohan;
mod site;
mod today;
use policy::{Profile, Server};
use serde_json::{json, Value};
use tauri::{
    webview::NewWindowResponse, Manager, PhysicalPosition, PhysicalSize, Rect, Webview,
    WebviewBuilder, WebviewUrl, WebviewWindowBuilder,
};

/// Server changes and report creation must not race. The UI may receive an
/// open request from either the chat harness or the sidebar.
static REPORT_OPEN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn document_url(url: &url::Url, storage: Option<&str>) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if url.scheme() == "blob" {
        return url.origin().ascii_serialization() == network::ORIGIN;
    }
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && storage.is_some_and(|s| s == url.origin().ascii_serialization())
}

// A separate window can still display a previously downloaded report after
// logout. Drop all such windows at the same boundary as conversation state.
fn close_documents(app: &tauri::AppHandle) {
    for (label, child) in app.webview_windows() {
        if label.starts_with("document-") {
            let _ = child.destroy();
        }
    }
}

fn profile(w: &Webview) -> Result<Profile, String> {
    let url = w.url().map_err(|_| "창 주소 오류")?;
    if w.label() != "workspace"
        || w.window().label() != "workspace"
        || url.path() != "/desktop.html"
        || url.origin().ascii_serialization() != "http://tauri.localhost"
    {
        return Err("허용되지 않은 화면입니다.".into());
    }
    let dir = w
        .app_handle()
        .path()
        .app_config_dir()
        .map_err(|_| "설정 폴더 오류")?;
    let mut p = Profile::load(&dir);
    if p.identifier != w.config().identifier {
        return Err("배포 설정이 일치하지 않습니다.".into());
    }
    if p.verification && !p.site {
        if let Some(e) = w
            .state::<Settings>()
            .0
            .lock()
            .map_err(|_| "설정 오류")?
            .as_ref()
        {
            e.apply(&mut p)
        }
    }
    Ok(p)
}
#[tauri::command]
fn configure(window: Webview, endpoints: Option<Endpoints>) -> Result<Profile, String> {
    let _exclusive = REPORT_OPEN
        .try_lock()
        .map_err(|_| "보고서를 여는 중입니다. 잠시 후 다시 시도하세요.")?;
    let p = profile(&window)?;
    if p.site
        || !p.verification
        || p.track != "seohan"
        || p.identifier != "kr.io.factor.workspace.seohan.verify"
    {
        return Err("내부 검증판에서만 변경할 수 있습니다.".into());
    }
    let next = endpoints.map(Endpoints::validate).transpose()?;
    if let Some(report) = window.get_webview("report") {
        if window.state::<relay::Relay>().signed_in() {
            return Err("먼저 상단에서 세션을 종료한 뒤 주소를 변경하세요.".into());
        }
        close_report(&window, &report)?;
    }
    *window
        .state::<Settings>()
        .0
        .lock()
        .map_err(|_| "설정 오류")? = next;
    profile(&window)
}
#[tauri::command]
async fn diagnose(window: Webview) -> Result<Value, String> {
    network::diagnose(Endpoints::from_profile(&profile(&window)?)?).await
}
#[tauri::command]
fn workspace(window: Webview) -> Result<Profile, String> {
    profile(&window)
}

#[tauri::command]
async fn focus_workspace(window: Webview) -> Result<(), String> {
    profile(&window)?;
    window.window().unminimize().map_err(|_| "창 복원 오류")?;
    window.set_focus().map_err(|_| "창 전환 오류".into())
}

#[tauri::command]
fn end_session(window: Webview, generation: u64) -> Result<(), String> {
    let _exclusive = REPORT_OPEN
        .try_lock()
        .map_err(|_| "보고서를 여는 중입니다. 잠시 후 다시 시도하세요.")?;
    let p = profile(&window)?;
    if p.track != "seohan" {
        return Err("서한 업무 공간에서만 사용할 수 있습니다.".into());
    }
    window.state::<relay::Relay>().check(generation)?;
    let report = window
        .get_webview("report")
        .ok_or("이미 종료된 세션입니다.")?;
    close_report(&window, &report)
}

fn close_report(workspace: &Webview, report: &Webview) -> Result<(), String> {
    report
        .close()
        .map_err(|_| "리포트 세션을 종료하지 못했습니다.")?;
    workspace.state::<relay::Relay>().closed();
    workspace.state::<site::Requests>().close();
    close_documents(workspace.app_handle());
    Ok(())
}

/// Pixel bounds are measured at the actual CSS zoom / monitor scale by the
/// workspace. Never let the child overlap the top row of trusted shell controls.
#[derive(serde::Deserialize, Debug, Clone, Copy)]
#[serde(deny_unknown_fields)]
struct Viewport {
    left: u32,
    top: u32,
    width: u32,
    height: u32,
}
impl Viewport {
    fn within(self, size: PhysicalSize<u32>) -> Result<Rect, String> {
        let w = self.width.min(size.width.saturating_sub(self.left));
        let h = self.height.min(size.height.saturating_sub(self.top));
        if self.top < 24 || w < 80 || h < 60 {
            return Err("보고서 표시 공간이 부족합니다.".into());
        }
        Ok(Rect {
            position: PhysicalPosition::new(self.left as i32, self.top as i32).into(),
            size: PhysicalSize::new(w, h).into(),
        })
    }
    fn bounds(self, shell: &Webview) -> Result<Rect, String> {
        self.within(shell.window().inner_size().map_err(|_| "화면 크기 오류")?)
    }
}

#[tauri::command]
async fn report_bounds(window: Webview, area: Option<Viewport>) -> Result<(), String> {
    let _exclusive = REPORT_OPEN.lock().await;
    profile(&window)?;
    let Some(page) = window.get_webview("report") else {
        return Ok(());
    };
    if let Some(area) = area {
        page.set_bounds(area.bounds(&window)?)
            .map_err(|_| "보고서 크기 조정 오류")?;
        page.show().map_err(|_| "보고서 표시 오류".into())
    } else {
        page.hide().map_err(|_| "보고서 숨기기 오류".into())
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DocumentLink {
    id: String,
    generation: u64,
}

#[tauri::command]
async fn open_report(
    window: Webview,
    route: String,
    area: Viewport,
    document: Option<DocumentLink>,
) -> Result<(), String> {
    let _exclusive = REPORT_OPEN.lock().await;
    let rect = area.bounds(&window)?;
    let p = profile(&window)?;
    if p.track != "seohan" || p.api.is_none() || p.chat.is_none() {
        return Err("서한 사내 서버 설정이 필요합니다.".into());
    }
    let path = match route.as_str() {
        "chat" => "/",
        "history" => "/history",
        "generate" => "/generate",
        "ontology" => "/ontology",
        _ => return Err("지원하지 않는 메뉴입니다.".into()),
    };
    // Show the actual site error before opening the login screen. The
    // existing per-request check still detects changes after the page opens.
    #[cfg(feature = "seohan-local")]
    if p.site {
        site::ensure_listener()?;
    }
    let app = window.app_handle();
    if document.is_some() && (route != "chat" || app.get_webview("report").is_none()) {
        return Err("대화 보고서는 작성한 로그인에서만 열 수 있습니다.".into());
    }
    if let Some(w) = app.get_webview("report") {
        if let Some(link) = &document {
            window
                .state::<relay::Relay>()
                .show_document(&w, &link.id, link.generation)?;
        }
        w.set_bounds(rect).map_err(|_| "보고서 크기 조정 오류")?;
        w.show().map_err(|_| "보고서 표시 오류")?;
        w.set_focus().map_err(|_| "창 열기 오류")?;
        if document.is_some() {
            return Ok(());
        }
        return window.state::<relay::Relay>().navigate(&w, path);
    }
    let endpoints = Endpoints::from_profile(&p)?;
    let storage = endpoints.storage.clone();
    let owner = app.clone();
    let sources = endpoints.sources();
    let init = format!(
        "Object.defineProperty(globalThis,'__FACTOR_ENDPOINTS__',{{value:Object.freeze({})}});",
        json!(endpoints)
    );
    use sha2::Digest;
    let key = hex::encode(sha2::Sha256::digest(init.as_bytes()));
    let folder = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "저장 경로 오류")?
        .join("report")
        .join(&key[..16]);
    let report = WebviewBuilder::new(
        "report",
        WebviewUrl::App(path.trim_start_matches('/').into()),
    )
    .initialization_script(init)
    .data_directory(folder)
    .incognito(true)
    .on_web_resource_request(move |_, res| {
        if let Some(header) = res.headers_mut().get_mut("Content-Security-Policy") {
            if let Ok(original) = header.to_str() {
                let revised = original
                    .replace("connect-src ", &format!("connect-src {sources} "))
                    .replace("img-src ", &format!("img-src {sources} "));
                if let Ok(v) = revised.parse() {
                    *header = v
                }
            }
        }
    })
    .use_https_scheme(true)
    .on_navigation(|url| {
        url.origin().ascii_serialization() == "https://tauri.localhost"
            && url.path() != "/desktop.html"
    })
    .on_new_window(move |url, features| {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        if !document_url(&url, storage.as_deref()) {
            return NewWindowResponse::Deny;
        }
        let allowed = storage.clone();
        let label = format!("document-{}", NEXT.fetch_add(1, Ordering::Relaxed));
        let child = WebviewWindowBuilder::new(
            &owner,
            label,
            WebviewUrl::External("about:blank".parse().unwrap()),
        )
        .window_features(features)
        // The child must share the opener's WebView2 profile. Otherwise the
        // empty child appears but window.open returns null to the report.
        .incognito(true)
        .title("FACTOR · 보고서 문서")
        .inner_size(980., 800.)
        .use_https_scheme(true)
        .on_navigation(move |u| document_url(u, allowed.as_deref()))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build();
        match child {
            Ok(window) => NewWindowResponse::Create { window },
            Err(_) => NewWindowResponse::Deny,
        }
    });
    window
        .window()
        .add_child(report, rect.position, rect.size)
        .map(|_| ())
        .map_err(|_| "보고서 화면을 열지 못했습니다.".into())
}
fn validate_mcp(
    track: &str,
    server: &Server,
    call: Option<&mcp::Call>,
    token: Option<&str>,
    agent: bool,
) -> Result<Option<String>, String> {
    if token.is_some_and(|s| {
        !matches!(server, Server::Http { .. })
            || s.is_empty()
            || s.len() > 8192
            || !s.bytes().all(|c| c.is_ascii_graphic())
    }) {
        return Err("HTTPS 서버용 토큰에 공백이나 잘못된 문자가 있습니다.".into());
    }
    if call.is_some_and(|c| {
        c.name.is_empty()
            || c.name.len() > 128
            || c.name.chars().any(char::is_control)
            || json!(&c.arguments).to_string().len() > 8192
    }) {
        return Err("입력이 너무 깁니다.".into());
    }
    if !agent {
        return Ok(None);
    }
    let c = call.ok_or("도구 이름이 필요합니다.")?;
    if track != "seohan"
        || token.is_some()
        || matches!(server, Server::Builtin)
        || !c.schema_hash.as_deref().is_some_and(|h| {
            h.len() == 64
                && h.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
    {
        return Err("허용되지 않은 도구 제안입니다.".into());
    }
    Ok(Some(c.name.clone()))
}

#[tauri::command]
async fn mcp_request(
    window: Webview,
    server: Server,
    call: Option<mcp::Call>,
    token: Option<String>,
    request_id: String,
    agent_generation: Option<u64>,
    started: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value, String> {
    let p = profile(&window)?;
    let tool = validate_mcp(
        &p.track,
        &server,
        call.as_ref(),
        token.as_deref(),
        agent_generation.is_some(),
    )?;
    if let Some(generation) = agent_generation {
        window.state::<relay::Relay>().check_offer(
            &request_id,
            generation,
            &p,
            &server,
            call.as_ref().ok_or("도구가 필요합니다.")?,
        )?
    }
    let request = mcp::register(request_id.clone())?;
    let confirmation = request.confirmation();
    let parent = window
        .window()
        .hwnd()
        .map_err(|_| "업무 창을 찾을 수 없습니다.")?
        .0 as isize;
    let has_token = token.is_some();
    let target = server.clone();
    let action = call.clone();
    let agent_tool = tool.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if let Some(name) = agent_tool {
            p.authorize_read_only(&target, &name)?;
        } else {
            p.authorize(&target)?;
        }
        confirmation.confirm(parent, &target, &action, has_token)
    })
    .await
    .map_err(|_| "권한 확인 오류")??;
    if request.cancelled() {
        return Err("MCP_CANCELLED: 도구 호출 전에 취소했습니다.".into());
    }
    if let Some(generation) = agent_generation {
        let latest = profile(&window)?;
        window
            .state::<relay::Relay>()
            .claim_read(
                &window,
                &request_id,
                generation,
                &latest,
                &server,
                call.as_ref().ok_or("도구가 필요합니다.")?,
            )
            .await?;
        if request.cancelled() {
            return Err("MCP_CANCELLED: 도구 호출 전에 취소했습니다.".into());
        }
    }
    let current = profile(&window)?;
    let check = server.clone();
    // On Windows the verified executable stays open without write/delete sharing through launch.
    let _executable = tauri::async_runtime::spawn_blocking(move || match tool {
        Some(name) => current.authorize_read_only(&check, &name),
        None => current.authorize(&check),
    })
    .await
    .map_err(|_| "정책 확인 오류")??;
    let progress: Option<tauri::ipc::Channel<String>> = if let Some(generation) = agent_generation {
        window
            .state::<relay::Relay>()
            .check_claim(&request_id, generation, &profile(&window)?)?;
        started.map(|id| id.channel_on(window.clone()))
    } else {
        None
    };
    request
        .run(server, call, token, move || {
            if let Some(channel) = progress {
                let _ = channel.send("started".into());
            }
        })
        .await
}

#[tauri::command]
fn cancel_mcp(window: Webview, request_id: String) -> Result<bool, String> {
    profile(&window)?;
    Ok(mcp::cancel(&request_id))
}

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--production-mcp") => return sample::serve(),
        Some("--check-field-profile") => {
            std::process::exit(if field::check_package(std::env::args().nth(2)) {
                0
            } else {
                2
            })
        }
        // Offline release check. Never contacts ERP, signs a policy or reads an account.
        Some("--check-site-profile") => {
            use sha2::Digest;
            let data = include_bytes!("../../dist/profile.json");
            let ok = std::env::args().nth(2).as_deref()
                == Some(&hex::encode(sha2::Sha256::digest(data)))
                && serde_json::from_slice::<Profile>(data).is_ok_and(|p| {
                    site::endpoints(&p).is_ok() && p.approved.is_empty() && p.policy_key.is_some()
                });
            std::process::exit(if ok { 0 } else { 2 })
        }
        Some("--check-seohan-gateway") => {
            std::process::exit(seohan::check_cli(std::env::args().skip(2).collect()))
        }
        Some("--check-mcp") => {
            let rt = tokio::runtime::Runtime::new().unwrap();
            let call = mcp::Call {
                schema_hash: None,
                name: "production_rate".into(),
                arguments: json!({"target":100,"actual":73})
                    .as_object()
                    .unwrap()
                    .clone(),
            };
            let result = rt.block_on(mcp::run(Server::Builtin, Some(call), None));
            std::process::exit(
                if result.is_ok_and(|v| v["structuredContent"]["remaining"] == 27) {
                    0
                } else {
                    1
                },
            )
        }
        _ => (),
    }
    tauri::Builder::default()
        .manage(Settings::default())
        .manage(field::account::Challenge::default())
        .manage(site::Requests::default())
        .manage(relay::Relay::default())
        .on_window_event(|w, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) && w.label() == "workspace" {
                mcp::cancel_workspace();
                w.state::<field::account::Challenge>().clear();
                w.state::<site::Requests>().close();
                w.state::<relay::Relay>().closed();
                close_documents(w.app_handle());
            }
        })
        .setup(|app| {
            let p = Profile::load(&app.path().app_config_dir()?);
            if app.config().identifier != p.identifier {
                return Err("배포 프로필 불일치".into());
            }
            let frame = tauri::Window::builder(app, "workspace")
                .title(p.product)
                // The trusted workspace header owns this frame's caption.
                // Document viewers keep their standard Windows title bars.
                .decorations(false)
                .shadow(true)
                .resizable(true)
                .inner_size(1280., 832.)
                .min_inner_size(800., 600.)
                .build()?;
            let shell = WebviewBuilder::new("workspace", WebviewUrl::App("desktop.html".into()))
                .auto_resize()
                .on_navigation(|url| {
                    url.origin().ascii_serialization() == "http://tauri.localhost"
                        && url.path() == "/desktop.html"
                })
                .on_new_window(|_, _| NewWindowResponse::Deny);
            frame.add_child(shell, PhysicalPosition::new(0, 0), frame.inner_size()?)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workspace,
            today::today_store,
            today::today_attention,
            today::today_clock,
            focus_workspace,
            configure,
            diagnose,
            open_report,
            report_bounds,
            end_session,
            mcp_request,
            seohan::seohan_read,
            field::field_request,
            field::account::field_verify,
            seohan::seohan_gateway,
            cancel_mcp,
            relay::subscribe_report,
            relay::plugins::plugin_request,
            relay::submit_chat,
            relay::stop_chat,
            relay::chat_receipt,
            relay::photos::issue_photo,
            relay::photos::report_issue_photo,
            site::site_fetch,
            site::site_cancel,
            relay::report_event
        ])
        .run(tauri::generate_context!())
        .expect("FACTOR startup");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_panel_respects_workspace_edges() {
        let viewport = Viewport {
            left: 200,
            top: 48,
            width: 1600,
            height: 1080,
        };
        let size = PhysicalSize::new(800, 600);
        let rect = viewport.within(size).unwrap();
        assert_eq!(
            rect.size.to_physical::<u32>(1.0),
            PhysicalSize::new(600, 552)
        );
        assert!(Viewport { top: 0, ..viewport }.within(size).is_err());
        assert!(Viewport {
            left: u32::MAX,
            ..viewport
        }
        .within(size)
        .is_err());
    }

    #[test]
    fn proposed_calls_are_distinct_from_manual_requests() {
        let server = Server::Http {
            url: "https://fixture.invalid/mcp".into(),
        };
        let mut c = mcp::Call {
            name: "read".into(),
            schema_hash: None,
            arguments: Default::default(),
        };
        assert!(validate_mcp("seohan", &server, Some(&c), None, true).is_err());
        c.schema_hash = Some("a".repeat(64));
        assert_eq!(
            validate_mcp("seohan", &server, Some(&c), None, true)
                .unwrap()
                .as_deref(),
            Some("read")
        );
        assert!(validate_mcp("seohan", &server, None, None, true).is_err());
        assert!(validate_mcp("cloud", &server, Some(&c), None, true).is_err());
        assert!(validate_mcp("seohan", &server, Some(&c), Some("fixture"), true).is_err());
        assert!(validate_mcp("seohan", &Server::Builtin, Some(&c), None, true).is_err());
        assert!(validate_mcp("cloud", &server, None, Some("fixture"), false).is_ok());
        assert!(validate_mcp("cloud", &server, None, Some("bad\nheader"), false).is_err());
        assert!(validate_mcp("cloud", &Server::Builtin, None, Some("fixture"), false).is_err());
    }

    #[test]
    fn documents_are_confined_to_storage_or_application_blobs() {
        let storage = Some("https://files.example");
        let allowed = |url: &str| document_url(&url::Url::parse(url).unwrap(), storage);
        assert!(allowed("about:blank"));
        assert!(allowed("blob:https://tauri.localhost/123"));
        assert!(allowed(
            "https://files.example/download/test.pdf?signature=test"
        ));
        assert!(!allowed("blob:https://other.example/123"));
        assert!(!allowed("https://files.example.evil.invalid/x"));
        assert!(!allowed("https://files.example:8443/x"));
        assert!(!allowed("file:///C:/test.pdf"));
        assert!(!allowed("https://other.example"));
    }
}

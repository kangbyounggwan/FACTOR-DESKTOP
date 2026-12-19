//! Fixed Seohan profiles only. The on-site build has no ERP fallback. The reverse proxy serves same-origin browsers
//! and native clients. Never set a synthetic Origin, follow redirects, forward
//! cookies, read server secrets, or allow a caller to choose a host.
use crate::{
    network::{Endpoints, ORIGIN},
    policy::Profile,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Method};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::{ipc::Channel, Manager, Webview};
mod answer_photos;
#[cfg(test)]
mod tests;

#[cfg(any(feature = "seohan-local", test))]
mod graph_mcp;
#[cfg(feature = "seohan-local")]
mod local;
#[cfg(feature = "seohan-local")]
pub(crate) use local::ensure_listener;
#[cfg(feature = "seohan-local")]
pub const REPORT: &str = "http://127.0.0.1:8765/rapi";
#[cfg(feature = "seohan-local")]
pub const CHAT: &str = "http://127.0.0.1:8765/chat-api";
#[cfg(feature = "seohan-local")]
pub const WEB_HEALTH: &str = "http://127.0.0.1:8765/";
#[cfg(not(feature = "seohan-local"))]
pub const REPORT: &str = "https://reports.example.invalid/report/rapi";
#[cfg(not(feature = "seohan-local"))]
pub const CHAT: &str = "https://reports.example.invalid/report/chat-api";
#[cfg(not(feature = "seohan-local"))]
pub const WEB_HEALTH: &str = "https://reports.example.invalid/report/healthz";
const STORAGE: &str = "https://files.example.invalid";
const INVALID: &str = "서한 배포 경로 또는 요청 형식이 올바르지 않습니다.";
const CLOSED: &str = "리포트 연결이 종료됐습니다.";
const IDENTIFIER: &str = "kr.io.factor.workspace.seohan.verify";

pub fn endpoints(p: &Profile) -> Result<Endpoints, String> {
    if !p.site
        || !p.verification
        || !((p.identifier == IDENTIFIER && !cfg!(feature = "seohan-local"))
            || (p.identifier == crate::field::ID && p.product == crate::field::PRODUCT))
        || p.track != "seohan"
        || p.api.as_deref() != Some(REPORT)
        || p.chat.as_deref() != Some(CHAT)
        || p.storage.as_deref() != Some(STORAGE)
    {
        return Err(INVALID.into());
    }
    Ok(Endpoints {
        api: REPORT.into(),
        chat: CHAT.into(),
        storage: Some(STORAGE.into()),
    })
}

pub(crate) fn authorized(w: &Webview) -> Result<(), String> {
    w.state::<crate::factor_auth::Accounts>().generation()?;
    let url = w.url().map_err(|_| CLOSED)?;
    if w.label() != "report"
        || w.window().label() != "workspace"
        || url.origin().ascii_serialization() != ORIGIN
        || url.path() == "/desktop.html"
        || !matches!(
            w.config().identifier.as_str(),
            IDENTIFIER | crate::field::ID
        )
    {
        return Err(INVALID.into());
    }
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if !*ENABLED.get_or_init(|| {
        serde_json::from_str::<Profile>(include_str!("../../dist/profile.json"))
            .is_ok_and(|p| p.identifier == w.config().identifier && endpoints(&p).is_ok())
    }) {
        return Err(INVALID.into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    service: String,
    path: String,
    method: String,
    authorization: Option<String>,
    content_type: Option<String>,
    last_event_id: Option<String>,
    accept: Option<String>,
    body: Option<String>,
}
pub(crate) fn client_builder() -> Result<reqwest::ClientBuilder, &'static str> {
    #[cfg(feature = "seohan-local")]
    {
        local::ensure_listener()?;
        Ok(Client::builder().no_proxy())
    }
    #[cfg(not(feature = "seohan-local"))]
    {
        Ok(Client::builder().https_only(true))
    }
}

fn client() -> Result<Client, &'static str> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c.clone());
    }
    let c = if cfg!(feature = "seohan-local") {
        Client::builder().no_proxy()
    } else {
        Client::builder().https_only(true)
    };
    let c = c
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(180))
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|_| "HTTPS 초기화 오류")?;
    Ok(CLIENT.get_or_init(|| c).clone())
}

impl Request {
    // The legacy in-process ReportStore publishes /chat-api/reports/<id>.
    // Only the PC build can read that exact resource. Validation applies to
    // the full relative path, so a query or an encoded suffix cannot match.
    fn legacy_document(&self) -> bool {
        cfg!(feature = "seohan-local")
            && self.service == "chat"
            && self.method == "GET"
            && self.body.is_none()
            && self.content_type.is_none()
            && self.last_event_id.is_none()
            && self.path.strip_prefix("/reports/").is_some_and(|id| {
                id.len() == 32
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    }

    fn prepare(self, c: &Client) -> Result<reqwest::Request, &'static str> {
        let (base, prefix, limit) = match self.service.as_str() {
            "report" => (REPORT, "/api/reports/v1/", 25 * 1024 * 1024),
            "chat" => (CHAT, "/api/chat/", 1024 * 1024),
            _ => return Err(INVALID),
        };
        let path = self.path.split('?').next().ok_or(INVALID)?;
        if self.path.len() > 16384
            || !(self.path.starts_with(prefix) || self.legacy_document())
            || !self.path.bytes().all(|v| (0x21..=0x7e).contains(&v))
            || self.path.contains(['#', '\\'])
            || path.contains("//")
            || path.split('/').any(|v| matches!(v, "." | ".."))
            || ["%2e", "%2f", "%5c", "%25", "%3f", "%23", "%00"]
                .iter()
                .any(|v| path.to_ascii_lowercase().contains(v))
        {
            return Err(INVALID);
        }
        let url = url::Url::parse(&format!("{base}{}", self.path)).map_err(|_| INVALID)?;
        if url.as_str() != format!("{base}{}", self.path)
            || url.query_pairs().any(|(key, _)| {
                matches!(
                    key.to_ascii_lowercase().as_str(),
                    "token"
                        | "access_token"
                        | "authorization"
                        | "password"
                        | "secret"
                        | "api_key"
                        | "refresh_token"
                )
            })
        {
            return Err(INVALID);
        }
        let method = match self.method.as_str() {
            "GET" => Method::GET,
            "POST" => Method::POST,
            "PUT" => Method::PUT,
            "PATCH" => Method::PATCH,
            "DELETE" => Method::DELETE,
            _ => return Err(INVALID),
        };
        let public = matches!(
            (self.method.as_str(), self.path.as_str()),
            ("GET", "/api/reports/v1/auth/methods") | ("POST", "/api/reports/v1/auth/login")
        );
        let mut req = c.request(method.clone(), url);
        match self.authorization {
            Some(value)
                if !public
                    && value.len() <= 16384
                    && value.strip_prefix("Bearer ").is_some_and(|s| {
                        !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic())
                    }) =>
            {
                let mut header =
                    reqwest::header::HeaderValue::from_str(&value).map_err(|_| INVALID)?;
                header.set_sensitive(true);
                req = req.header(reqwest::header::AUTHORIZATION, header);
            }
            None if public => (),
            _ => return Err(INVALID),
        }
        if let Some(value) = self.accept {
            if !matches!(
                value.as_str(),
                "application/json" | "text/event-stream" | "*/*"
            ) {
                return Err(INVALID);
            }
            req = req.header("Accept", value);
        }
        if let Some(value) = self.last_event_id {
            if value.is_empty() || value.len() > 20 || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(INVALID);
            }
            req = req.header("Last-Event-ID", value)
        }
        if let Some(v) = self.content_type {
            if !v.eq_ignore_ascii_case("application/json") {
                return Err(INVALID);
            }
            req = req.header("Content-Type", "application/json");
        } else if self.body.is_some() {
            return Err(INVALID);
        }
        if let Some(data) = self.body {
            if method == Method::GET
                || data.len() > limit
                || serde_json::from_str::<serde::de::IgnoredAny>(&data).is_err()
            {
                return Err(INVALID);
            }
            req = req.body(data);
        } else if public && method == Method::POST {
            return Err(INVALID);
        }
        req.build().map_err(|_| INVALID)
    }
}

// Only headers the report application reads can leave native code. No cookies,
// upstream URLs or raw network error strings are forwarded to the UI or logs.
struct ResponseReader {
    response: reqwest::Response,
    pending: std::collections::VecDeque<Value>,
    total: usize,
}
impl ResponseReader {
    async fn open(c: Client, request: reqwest::Request) -> Result<Self, ()> {
        let response = c.execute(request).await.map_err(|_| ())?;
        if response.status().is_redirection() {
            return Err(());
        }
        let mut headers = serde_json::Map::new();
        for name in [
            "content-type",
            "x-factor-harness",
            "x-conversation-id",
            "retry-after",
            "content-disposition",
        ] {
            if let Some(value) = response
                .headers()
                .get(name)
                .and_then(|s| s.to_str().ok())
                .filter(|s| s.len() <= 4096)
            {
                headers.insert(name.to_owned(), json!(value));
            }
        }
        let header =
            json!({"type":"headers","status":response.status().as_u16(),"headers":headers});
        Ok(Self {
            response,
            pending: [header].into(),
            total: 0,
        })
    }
    async fn next(&mut self) -> Result<Option<Value>, ()> {
        while self.pending.is_empty() {
            let Some(bytes) = self.response.chunk().await.map_err(|_| ())? else {
                return Ok(None);
            };
            self.total = self.total.saturating_add(bytes.len());
            if self.total > 64 * 1024 * 1024 {
                return Err(());
            }
            self.pending.extend(
                bytes
                    .chunks(32 * 1024)
                    .map(|part| json!({"type":"data","data":STANDARD.encode(part)})),
            );
        }
        Ok(self.pending.pop_front())
    }
}
async fn transfer(
    c: Client,
    request: reqwest::Request,
    send: impl Fn(Value) -> Result<(), ()>,
) -> Result<(), ()> {
    let mut reader = ResponseReader::open(c, request).await?;
    while let Some(packet) = reader.next().await? {
        send(packet)?;
    }
    Ok(())
}

async fn dispatch(
    c: Client,
    req: reqwest::Request,
    send: impl Fn(Value) -> Result<(), ()> + Send + Sync,
) -> Result<(), ()> {
    #[cfg(feature = "seohan-local")]
    if graph_mcp::handles(&req) {
        return graph_mcp::stream(c, req, send).await;
    }
    transfer(c, req, send).await
}

#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>);
impl Requests {
    fn insert(&self, id: &str) -> Result<tokio::sync::watch::Receiver<bool>, &'static str> {
        if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
            return Err(INVALID);
        }
        let mut jobs = self.0.lock().map_err(|_| CLOSED)?;
        if jobs.len() >= 32 || jobs.contains_key(id) {
            return Err("진행 중인 요청을 확인하세요.");
        }
        let (tx, rx) = tokio::sync::watch::channel(false);
        jobs.insert(id.to_owned(), tx);
        Ok(rx)
    }
    pub fn close(&self) {
        if let Ok(jobs) = self.0.lock() {
            for task in jobs.values() {
                let _ = task.send(true);
            }
        }
    }
}

#[tauri::command]
pub fn site_fetch(
    window: Webview,
    id: String,
    request: Request,
    events: Channel<Value>,
) -> Result<(), String> {
    authorized(&window)?;
    #[cfg(feature = "seohan-local")]
    local::ensure_listener()?;
    let c = client()?;
    let relay = window.state::<crate::relay::Relay>();
    let photos = relay
        .epoch()
        .ok()
        .and_then(|epoch| answer_photos::Capture::new(&request, epoch));
    let req = request.prepare(&c)?;
    let mut cancelled = window.state::<Requests>().insert(&id)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let relay = app.state::<crate::relay::Relay>();
        let outcome = tokio::select! {
            biased;
            _ = cancelled.changed() => "cancelled",
            result = dispatch(c, req, |v| {
                if let Some(capture) = &photos {
                    capture.observe(&v, &relay);
                }
                events.send(v).map_err(|_| ())
            }) => {
                if result.is_ok() { "end" } else { "error" }
            }
        };
        if outcome == "end" {
            if let Some(capture) = photos {
                capture.commit(&relay);
            }
        }
        let _ = events.send(json!({"type":outcome}));
        if let Ok(mut jobs) = app.state::<Requests>().0.lock() {
            jobs.remove(&id);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn site_cancel(window: Webview, id: String) -> Result<(), String> {
    authorized(&window)?;
    let state = window.state::<Requests>();
    if let Some(tx) = state.0.lock().map_err(|_| CLOSED)?.get(&id) {
        let _ = tx.send(true);
    }
    Ok(())
}

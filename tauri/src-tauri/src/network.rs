use crate::policy::Profile;
use reqwest::{header::HeaderMap, Client};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Mutex, time::Duration};
use url::Url;

pub const ORIGIN: &str = "https://tauri.localhost";
#[derive(Default)]
pub struct Settings(pub Mutex<Option<Endpoints>>);

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Endpoints {
    pub api: String,
    pub chat: String,
    pub storage: Option<String>,
}

fn endpoint(s: &str, prefix: bool) -> Result<String, String> {
    let err = "HTTPS 주소를 확인하세요. 보고서와 스토리지는 도메인과 포트까지만 입력합니다.";
    // Same rule as address() in scripts/addresses.mjs; both read tests/fixtures/addresses.json.
    // Only ASCII blanks are trimmed and the rest must be printable ASCII, so the Rust and
    // JavaScript URL parsers never see input on which their Unicode handling could differ.
    let raw = s.trim_matches(|c: char| matches!(c, ' ' | '\t' | '\n' | '\x0c' | '\r'));
    if raw.len() > 512
        || raw.starts_with("https:///")
        || !raw.bytes().all(|b| (0x21..=0x7e).contains(&b))
    {
        return Err(err.into());
    }
    let raw = raw.trim_end_matches('/');
    let url = Url::parse(raw).map_err(|_| err)?;
    if !raw.starts_with("https://")
        || url.as_str().trim_end_matches('/').len() > 512
        || url.port() == Some(0)
        || url.host_str().is_some_and(|h| h.ends_with('.'))
        || url.scheme() != "https"
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || raw.contains(['@', '\\', '*', '%'])
        || raw.contains("..")
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || (!prefix && url.path() != "/")
        || !url
            .path()
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_-.".contains(&b))
        || url.host_str() == Some("tauri.localhost")
        || url.host_str() == Some("ipc.localhost")
        || url.path().contains("/api/chat/v2/stream")
        || url.path().contains("/api/reports/v1")
    {
        return Err(err.into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}
impl Endpoints {
    pub fn validate(self) -> Result<Self, String> {
        Ok(Self {
            api: endpoint(&self.api, false)?,
            chat: endpoint(&self.chat, true)?,
            storage: self
                .storage
                .filter(|s| !s.is_empty())
                .map(|s| endpoint(&s, false))
                .transpose()?,
        })
    }
    pub fn from_profile(p: &Profile) -> Result<Self, String> {
        let err = "사내 서버를 먼저 설정하세요.";
        if p.site {
            return crate::site::endpoints(p);
        }
        Self {
            api: p.api.clone().ok_or(err)?,
            chat: p.chat.clone().ok_or(err)?,
            storage: p.storage.clone(),
        }
        .validate()
    }
    pub fn apply(&self, p: &mut Profile) {
        p.api = Some(self.api.clone());
        p.chat = Some(self.chat.clone());
        p.storage = self.storage.clone()
    }
    pub fn sources(&self) -> String {
        [&self.api, &self.chat]
            .into_iter()
            .chain(self.storage.iter())
            .filter_map(|s| Url::parse(s).ok())
            .filter(|u| u.scheme() == "https")
            .map(|u| u.origin().ascii_serialization())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>()
            .join(" ")
    }
}
// Match the pinned report web client's actual methods and non-safelisted headers.
// Only the public login-options endpoint is read. A successful preflight does not
// prove the protected route exists or that an account is allowed to use it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Probe {
    Methods,
    Login,
    Reports,
    Ticket,
    Chat,
}

impl Probe {
    fn request(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Methods => ("/api/reports/v1/auth/methods", "GET", "content-type"),
            Self::Login => ("/api/reports/v1/auth/login", "POST", "content-type"),
            Self::Reports => ("/api/reports/v1/runs", "GET", "authorization,content-type"),
            Self::Ticket => ("/api/reports/v1/auth/chat-token", "GET", "authorization"),
            Self::Chat => ("/api/chat/v2/stream", "POST", "authorization,content-type"),
        }
    }
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
enum Finding {
    Ok,
    ModelMissing,
    TicketMissing,
    ServiceUnavailable,
    Timeout,
    Network,
    Http,
    Redirect,
    Origin,
    Wildcard,
    Method,
    Headers,
    Transfer,
    Size,
    Format,
    Groupware,
    Disabled,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct Check {
    ok: bool,
    code: Finding,
    status: Option<u16>,
    elapsed_ms: u64,
    preflight: bool,
}
impl Check {
    fn new(code: Finding, status: Option<u16>, preflight: bool) -> Self {
        Self {
            ok: code == Finding::Ok,
            code,
            status,
            elapsed_ms: 0,
            preflight,
        }
    }
}

fn check_cors(headers: &HeaderMap, kind: Probe, preflight: bool) -> Finding {
    let mut origins = headers.get_all("access-control-allow-origin").iter();
    let origin = origins.next().and_then(|v| v.to_str().ok());
    if origins.next().is_some() {
        return Finding::Origin;
    }
    match origin {
        Some(ORIGIN) => {}
        Some("*") => return Finding::Wildcard,
        _ => return Finding::Origin,
    }
    if !preflight {
        return Finding::Ok;
    }
    let (_, method, required) = kind.request();
    let has = |key: &str, wanted: &str| {
        headers
            .get_all(key)
            .iter()
            .filter_map(|h| h.to_str().ok())
            .flat_map(|h| h.split(','))
            .any(|h| h.trim().eq_ignore_ascii_case(wanted))
    };
    if !has("access-control-allow-methods", method) && !has("access-control-allow-methods", "*") {
        return Finding::Method;
    }
    // Authorization must be listed by name even if other headers use a wildcard.
    if required.split(',').any(|name| {
        !has("access-control-allow-headers", name)
            && (name == "authorization" || !has("access-control-allow-headers", "*"))
    }) {
        return Finding::Headers;
    }
    Finding::Ok
}

async fn exchange(client: &Client, url: &str, kind: Probe, preflight: bool) -> Check {
    let (_, method, required) = kind.request();
    let req = if preflight {
        client
            .request(reqwest::Method::OPTIONS, url)
            .header("Access-Control-Request-Method", method)
            .header("Access-Control-Request-Headers", required)
    } else {
        client.get(url).header("Content-Type", "application/json")
    };
    let mut res = match req.header("Origin", ORIGIN).send().await {
        Ok(r) => r,
        Err(e) => {
            return Check::new(
                if e.is_timeout() {
                    Finding::Timeout
                } else {
                    Finding::Network
                },
                None,
                preflight,
            )
        }
    };
    let check = |code| Check::new(code, Some(res.status().as_u16()), preflight);
    if res.status().is_redirection() {
        return check(Finding::Redirect);
    }
    if !res.status().is_success() {
        return check(Finding::Http);
    }
    let cors = check_cors(res.headers(), kind, preflight);
    if cors != Finding::Ok {
        return check(cors);
    }
    let status = Some(res.status().as_u16());
    let finish = |code| Check::new(code, status, preflight);
    let mut buf = Vec::new();
    loop {
        let chunk = match res.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(e) => {
                return finish(if e.is_timeout() {
                    Finding::Timeout
                } else {
                    Finding::Transfer
                })
            }
        };
        if buf.len() + chunk.len() > 16384 {
            return finish(Finding::Size);
        }
        buf.extend_from_slice(&chunk);
    }
    if preflight {
        return finish(Finding::Ok);
    }
    let Ok(methods) = serde_json::from_slice::<Value>(&buf) else {
        return finish(Finding::Format);
    };
    finish(match methods["password"].as_bool() {
        Some(true) => Finding::Ok,
        Some(false) if methods["groupware"] == true => Finding::Groupware,
        Some(false) => Finding::Disabled,
        None => Finding::Format,
    })
}

async fn probe(client: &Client, endpoints: &Endpoints, kind: Probe) -> Check {
    let base = if kind == Probe::Chat {
        &endpoints.chat
    } else {
        &endpoints.api
    };
    let url = format!("{}{}", base, kind.request().0);
    let start = std::time::Instant::now();
    let mut preflight = true;
    let task = async {
        let allowed = exchange(client, &url, kind, true).await;
        if !allowed.ok || kind != Probe::Methods {
            return allowed;
        }
        preflight = false;
        exchange(client, &url, kind, false).await
    };
    let mut result = tokio::time::timeout(Duration::from_secs(8), task)
        .await
        .unwrap_or_else(|_| Check::new(Finding::Timeout, None, preflight));
    result.elapsed_ms = start.elapsed().as_millis() as u64;
    result
}

async fn run_checks(client: &Client, e: &Endpoints) -> Value {
    let (methods, login, report, ticket, chat) = tokio::join!(
        probe(client, e, Probe::Methods),
        probe(client, e, Probe::Login),
        probe(client, e, Probe::Reports),
        probe(client, e, Probe::Ticket),
        probe(client, e, Probe::Chat),
    );
    json!({"methods":methods,"login":login,"report":report,"ticket":ticket,"chat":chat})
}

pub async fn diagnose(e: Endpoints) -> Result<Value, String> {
    if cfg!(feature = "seohan-local")
        && (e.api != crate::site::REPORT || e.chat != crate::site::CHAT)
    {
        return Err("이 PC의 리포트만 진단할 수 있습니다.".into());
    }
    let client = crate::site::client_builder()?
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "HTTPS 초기화 실패")?;
    if e.api == crate::site::REPORT && e.chat == crate::site::CHAT {
        return Ok(site_checks(&client).await);
    }
    Ok(run_checks(&client, &e).await)
}

// Anonymous, bounded health reads for the fixed native Seohan profile only.
// Never include account information, request bodies or provider keys.
async fn health(client: &Client, url: &str, plain: bool) -> (Check, Value) {
    let start = std::time::Instant::now();
    let result = |finding, status, value| {
        let mut check = Check::new(finding, status, false);
        check.elapsed_ms = start.elapsed().as_millis() as u64;
        (check, value)
    };
    let mut response = match client.get(url).send().await {
        Ok(r) => r,
        Err(e) => {
            return result(
                if e.is_timeout() {
                    Finding::Timeout
                } else {
                    Finding::Network
                },
                None,
                Value::Null,
            )
        }
    };
    let status = Some(response.status().as_u16());
    let bad = |reason| result(reason, status, Value::Null);
    if response.status().is_redirection() {
        return bad(Finding::Redirect);
    }
    if !response.status().is_success() {
        return bad(Finding::Http);
    }
    let mut buf = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(c)) if buf.len() + c.len() <= 16384 => buf.extend_from_slice(&c),
            Ok(Some(_)) => return bad(Finding::Size),
            Ok(None) => break,
            Err(e) => {
                return bad(if e.is_timeout() {
                    Finding::Timeout
                } else {
                    Finding::Transfer
                })
            }
        }
    }
    if plain {
        let expected_app = cfg!(feature = "seohan-local")
            && url == crate::site::WEB_HEALTH
            && std::str::from_utf8(&buf)
                .is_ok_and(|s| s.contains("id=\"app\"") && s.contains("<html"));
        return bad(if buf.trim_ascii() == b"ok" || expected_app {
            Finding::Ok
        } else {
            Finding::Format
        });
    }
    match serde_json::from_slice::<Value>(&buf) {
        Ok(v) if v.is_object() => result(Finding::Ok, status, v),
        _ => bad(Finding::Format),
    }
}
fn health_flag(mut check: Check, field: &Value, missing: Finding) -> Check {
    if check.ok {
        check.code = match field.as_bool() {
            Some(true) => Finding::Ok,
            Some(false) => missing,
            None => Finding::Format,
        };
        check.ok = check.code == Finding::Ok;
    }
    check
}
fn chat_checks(http: Check, flags: &Value) -> (Check, Check, Check) {
    let alive = health_flag(http, &flags["ok"], Finding::ServiceUnavailable);
    let ticket = health_flag(alive.clone(), &flags["chat_token"], Finding::TicketMissing);
    let model = health_flag(alive.clone(), &flags["model_key"], Finding::ModelMissing);
    (alive, ticket, model)
}
async fn site_checks(client: &Client) -> Value {
    let methods_url = format!("{}/api/reports/v1/auth/methods", crate::site::REPORT);
    let chat_url = format!("{}/healthz", crate::site::CHAT);
    let ((gateway, _), (api, methods), (service, flags)) = tokio::join!(
        health(client, crate::site::WEB_HEALTH, true),
        health(client, &methods_url, false),
        health(client, &chat_url, false),
    );
    let password = health_flag(
        api,
        &methods["password"],
        if methods["groupware"] == true {
            Finding::Groupware
        } else {
            Finding::Disabled
        },
    );
    let (alive, ticket, model) = chat_checks(service, &flags);
    json!({"site":true,"methods":password,"login":gateway,"report":alive,"ticket":ticket,"chat":model})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reachable_is_not_authenticated_or_model_ready() {
        let ok = Check::new(Finding::Ok, Some(200), false);
        let (alive, ticket, model) = chat_checks(
            ok.clone(),
            &json!({"ok":true,"model_key":false,"chat_token":false}),
        );
        assert!(alive.ok);
        assert_eq!(ticket.code, Finding::TicketMissing);
        assert_eq!(model.code, Finding::ModelMissing);
        let (_, ticket, model) = chat_checks(ok.clone(), &json!({"ok":true,"chat_token":true}));
        assert!(ticket.ok);
        assert_eq!(model.code, Finding::Format);
        let (alive, ticket, model) =
            chat_checks(ok, &json!({"ok":false,"chat_token":true,"model_key":true}));
        assert!(!alive.ok && !ticket.ok && !model.ok);
    }

    async fn fixture(body: &str, origin: &str, status: &str, preflight: bool) -> Value {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let response=format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\nLocation: /not-allowed\r\nAccess-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Headers: authorization,content-type\r\n\r\n{body}",body.len());
        let service = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut headers = String::new();
            for line in BufReader::new(&socket).lines() {
                let line = line.unwrap();
                if line.is_empty() {
                    break;
                }
                headers.push_str(&line.to_ascii_lowercase());
                headers.push('\n');
            }
            assert!(headers.contains("origin: https://tauri.localhost"));
            assert!(!headers.contains("\nauthorization:"));
            if preflight {
                assert!(headers.starts_with("options / "));
                assert!(headers.contains("access-control-request-method: post"));
            }
            socket.write_all(response.as_bytes()).unwrap();
        });
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        let result = json!(
            exchange(
                &client,
                &format!("http://{address}"),
                if preflight {
                    Probe::Chat
                } else {
                    Probe::Methods
                },
                preflight
            )
            .await
        );
        service.join().unwrap();
        result
    }
    #[tokio::test]
    async fn probes_are_bounded_and_distinguish_exact_wildcard_denied_and_redirect() {
        let methods = r#"{"password":true}"#;
        let a = fixture(methods, ORIGIN, "200 OK", false).await;
        assert_eq!(a["ok"], true);
        assert_eq!(a["code"], "ok");
        let b = fixture("", "*", "204 No Content", true).await;
        assert_eq!(b["code"], "wildcard");
        assert_eq!(b["ok"], false);
        assert_eq!(
            fixture("{}", ORIGIN, "200 OK", false).await["code"],
            "format"
        );
        assert_eq!(
            fixture(
                r#"{"groupware":true,"password":false}"#,
                ORIGIN,
                "200 OK",
                false
            )
            .await["code"],
            "groupware"
        );
        assert_eq!(
            fixture(r#"{"password":false}"#, ORIGIN, "200 OK", false).await["code"],
            "disabled"
        );
        let forbidden = fixture("not returned", ORIGIN, "403 Forbidden", true).await;
        assert_eq!(forbidden["status"], 403);
        assert_eq!(forbidden["code"], "http");
        assert_eq!(
            fixture("", "https://other.invalid", "204 No Content", true).await["ok"],
            false
        );
        assert_eq!(
            fixture(methods, ORIGIN, "302 Found", false).await["ok"],
            false
        );
        assert_eq!(
            fixture(&"x".repeat(16385), ORIGIN, "200 OK", false).await["ok"],
            false
        );
    }
    #[tokio::test]
    async fn incomplete_body_is_a_diagnostic_failure_even_after_valid_json() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = [0; 4096];
            let n = socket.read(&mut request).unwrap();
            assert!(request[..n].starts_with(b"GET "));
            socket.write_all(b"HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: https://tauri.localhost\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{\"password\":true}").unwrap();
        });
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let result =
            json!(exchange(&client, &format!("http://{address}"), Probe::Methods, false).await);
        server.join().unwrap();
        assert_eq!(result["ok"], false);
        assert_eq!(result["code"], "transfer");
    }
    #[test]
    fn addresses() {
        let cases: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/addresses.json")).unwrap();
        for c in cases["accept"].as_array().unwrap() {
            let result = endpoint(c["input"].as_str().unwrap(), c["prefix"].as_bool().unwrap());
            assert_eq!(result.as_deref(), Ok(c["output"].as_str().unwrap()), "{c}");
        }
        for c in cases["reject"].as_array().unwrap() {
            let result = endpoint(c["input"].as_str().unwrap(), c["prefix"].as_bool().unwrap());
            assert!(result.is_err(), "{c}");
        }
        assert_eq!(
            endpoint("https://REPORT.intra:8443/", false).unwrap(),
            "https://report.intra:8443"
        );
        assert_eq!(
            endpoint("https://gateway.intra/chat-api/", true).unwrap(),
            "https://gateway.intra/chat-api"
        );
        for s in [
            "http://a",
            "https://a/auth",
            "https://a?token=1",
            "https://b@a",
            "https://a#x",
            "https://tauri.localhost",
            "https://*.org",
            "https://a\\b",
            "https://a/../b",
        ] {
            assert!(endpoint(s, false).is_err(), "{s}")
        }
        assert!(endpoint("https://a/api/chat/v2/stream", true).is_err());
        assert!(endpoint("https://a/api/reports/v1", true).is_err());
        assert!(endpoint("HTTPS://a", true).is_err());
        assert!(endpoint(&format!("https://a/{}", "x".repeat(503)), true).is_err());
        assert_eq!(
            endpoint("  https://REPORT.intra///  ", false).unwrap(),
            "https://report.intra"
        );
    }
    #[test]
    fn preflight_needs_only_the_headers_used_by_each_endpoint() {
        let mut h = HeaderMap::new();
        h.insert("access-control-allow-origin", ORIGIN.parse().unwrap());
        assert_eq!(check_cors(&h, Probe::Methods, false), Finding::Ok);
        assert_eq!(check_cors(&h, Probe::Chat, true), Finding::Method);
        h.insert("access-control-allow-methods", "GET, POST".parse().unwrap());
        h.insert(
            "access-control-allow-headers",
            "Content-Type".parse().unwrap(),
        );
        assert_eq!(check_cors(&h, Probe::Methods, true), Finding::Ok);
        assert_eq!(check_cors(&h, Probe::Login, true), Finding::Ok);
        assert_eq!(check_cors(&h, Probe::Reports, true), Finding::Headers);
        h.insert("access-control-allow-headers", "*".parse().unwrap());
        assert_eq!(check_cors(&h, Probe::Chat, true), Finding::Headers);
        h.insert(
            "access-control-allow-headers",
            "Authorization".parse().unwrap(),
        );
        assert_eq!(check_cors(&h, Probe::Ticket, true), Finding::Ok);
        assert_eq!(check_cors(&h, Probe::Chat, true), Finding::Headers);
        h.append(
            "access-control-allow-headers",
            "Content-Type".parse().unwrap(),
        );
        assert_eq!(check_cors(&h, Probe::Chat, true), Finding::Ok);
        h.append("access-control-allow-origin", ORIGIN.parse().unwrap());
        assert_eq!(check_cors(&h, Probe::Chat, true), Finding::Origin);
        h.insert("access-control-allow-origin", "*".parse().unwrap());
        assert_eq!(check_cors(&h, Probe::Chat, true), Finding::Wildcard);
        h.insert(
            "access-control-allow-origin",
            "https://other.invalid".parse().unwrap(),
        );
        assert_eq!(check_cors(&h, Probe::Methods, false), Finding::Origin);
    }

    #[tokio::test]
    async fn diagnosis_mirrors_the_report_client_and_never_sends_credentials_or_submits_data() {
        use std::collections::BTreeSet;
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let service = std::thread::spawn(move || {
            let started = std::time::Instant::now();
            let mut seen = BTreeSet::new();
            while seen.len() < 6 {
                assert!(
                    started.elapsed() < Duration::from_secs(7),
                    "missing probe: {seen:?}"
                );
                let (mut socket, _) = match listener.accept() {
                    Ok(pair) => pair,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(e) => panic!("{e}"),
                };
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut input = BufReader::new(&socket).lines().map_while(Result::ok);
                let request = input.next().unwrap();
                let mut method = "";
                let mut required = "";
                let expected = [
                    (
                        "OPTIONS /api/reports/v1/auth/methods HTTP/1.1",
                        "GET",
                        "content-type",
                    ),
                    (
                        "OPTIONS /api/reports/v1/auth/login HTTP/1.1",
                        "POST",
                        "content-type",
                    ),
                    (
                        "OPTIONS /api/reports/v1/runs HTTP/1.1",
                        "GET",
                        "authorization,content-type",
                    ),
                    (
                        "OPTIONS /api/reports/v1/auth/chat-token HTTP/1.1",
                        "GET",
                        "authorization",
                    ),
                    (
                        "OPTIONS /proxy/api/chat/v2/stream HTTP/1.1",
                        "POST",
                        "authorization,content-type",
                    ),
                ];
                let read = request == "GET /api/reports/v1/auth/methods HTTP/1.1";
                if !read {
                    let expectation = expected
                        .iter()
                        .find(|e| e.0 == request)
                        .expect("unknown path");
                    method = expectation.1;
                    required = expectation.2;
                }
                let headers = input
                    .take_while(|l| !l.is_empty())
                    .map(|l| l.to_lowercase())
                    .collect::<Vec<_>>();
                assert!(headers.contains(&format!("origin: {ORIGIN}")));
                assert!(!headers
                    .iter()
                    .any(|h| h.starts_with("authorization:") || h.starts_with("cookie:")));
                let body = if read {
                    assert!(headers.contains(&"content-type: application/json".to_string()));
                    r#"{"password":true,"other":"never-return-this"}"#
                } else {
                    assert!(headers.contains(&format!(
                        "access-control-request-method: {}",
                        method.to_lowercase()
                    )));
                    assert!(
                        headers.contains(&format!("access-control-request-headers: {required}"))
                    );
                    ""
                };
                assert!(seen.insert(request));
                let response=format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Origin: {ORIGIN}\r\nAccess-Control-Allow-Methods: {method}\r\nAccess-Control-Allow-Headers: {required}\r\n\r\n{body}",body.len());
                socket.write_all(response.as_bytes()).unwrap();
            }
        });
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let result = run_checks(
            &client,
            &Endpoints {
                api: format!("http://{address}"),
                chat: format!("http://{address}/proxy"),
                storage: Some("https://never-request.invalid".to_string()),
            },
        )
        .await;
        service.join().unwrap();
        assert_eq!(result.as_object().unwrap().len(), 5);
        for key in ["methods", "login", "report", "ticket", "chat"] {
            assert_eq!(result[key]["ok"], true, "{result}");
            assert_eq!(result[key]["preflight"], key != "methods");
            assert_eq!(result[key]["status"], 200);
            assert!(result[key]["elapsedMs"].is_u64());
        }
        let serialized = result.to_string();
        for value in ["never-return-this", "127.0.0.1", "http://", "never-request"] {
            assert!(!serialized.contains(value));
        }
    }
}

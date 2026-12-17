//! An enterprise data connection belongs to exactly one active FACTOR session.
//! Signed destination, separate bearer, one tool and no access to chat history.
//! The signed policy may also name read tools of the same connection for the
//! user's own Claude. A separate opt-in covers just the pinned read tools
//! for the lifetime of this connection. Neither grant leaves this process.
use crate::{
    agent_schema,
    factor_auth::Accounts,
    mcp::{self, Allow, Call},
    policy::{Profile, ReportLogin, Server},
};
use serde_json::{json, Map, Value};
use std::{
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{Manager, Webview};
use zeroize::Zeroizing;

const TOOL: &str = "ask_factory";
const DENIED: &str = "기업 MCP의 계정 또는 승인 정책을 확인하세요.";
const INVALID: &str = "기업 MCP 응답을 확인할 수 없습니다.";
const CANCEL: &str = "MCP_CANCELLED: 기업 조회를 취소했습니다.";
const UNKNOWN: &str = "MCP_OUTCOME_UNKNOWN: 기업 MCP의 응답을 받지 못했습니다.";
const LOGIN_REQUIRED: &str =
    "REPORT_LOGIN_REQUIRED: FACTOR 계정으로 서한 리포트에 다시 연결해 주세요.";

struct ReportLease {
    config: ReportLogin,
    until: Instant,
    client: reqwest::Client,
    url: String,
}

struct Credential {
    bearer: Zeroizing<String>,
    report: Option<ReportLease>,
}
impl Credential {
    fn valid(&self, login: Option<&ReportLogin>) -> bool {
        match (&self.report, login) {
            (Some(lease), Some(cfg)) => &lease.config == cfg && lease.until > Instant::now(),
            (None, None) => true,
            _ => false,
        }
    }
}
impl Drop for Credential {
    fn drop(&mut self) {
        // Revoke even if registration was cancelled during tools/list. Local
        // invalidation is immediate and never waits for a disconnected VPN.
        if let Some(lease) = self.report.take() {
            let body = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("client_id", &lease.config.client_id)
                .append_pair("token", &self.bearer)
                .finish();
            let request = lease
                .client
                .post(format!("{}/revoke", lease.url))
                .timeout(Duration::from_secs(4))
                .header("content-type", "application/x-www-form-urlencoded")
                .body(body);
            tauri::async_runtime::spawn(async move {
                let _ = request.send().await;
            });
        }
    }
}

struct Session {
    generation: u64,
    server: Server,
    name: String,
    credential: Credential,
    policy_expires_at: Option<u64>,
    schema: String,
    /// A legacy server without explicit read-only metadata must still ask.
    direct_read_only: bool,
    /// A changed signed scope requires a fresh connection, even when the
    /// URL and expiry stayed the same. Never silently add tools.
    named: Vec<String>,
    /// The signed Claude tools the server offered when the user connected.
    data: Vec<DataTool>,
    claude: Mutex<ReadConsent>,
}
#[derive(Default)]
struct ReadConsent {
    revision: u64,
    allowed: bool,
}
impl Session {
    fn forget_claude(&self) {
        let mut consent = self.claude.lock().unwrap_or_else(|e| e.into_inner());
        // Invalidate even a first permission prompt or queued turn.
        consent.revision = consent.revision.wrapping_add(1);
        consent.allowed = false;
    }
}
#[derive(Default)]
pub struct Connection {
    session: Mutex<Option<Arc<Session>>>,
    // Serialize registration, query and disconnect. The cancel and logout
    // paths remain outside this lock so that a pending dialog can be closed.
    operation: tokio::sync::Mutex<()>,
}
impl Connection {
    pub(crate) fn forget_claude(&self, generation: u64) {
        if let Some(s) = self
            .session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            if s.generation == generation {
                s.forget_claude();
            }
        }
    }
    pub fn clear(&self) {
        self.session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
    }
    fn active(&self, p: &Profile, generation: u64) -> Option<Arc<Session>> {
        let mut slot = self.session.lock().ok()?;
        let s = slot.as_ref()?;
        if s.generation != generation
            || approved(p, &s.server).ok() != Some(s.name.as_str())
            || s.policy_expires_at != p.policy_expires_at
            || claude_tools(p, &s.server) != s.named
            || !s.credential.valid(report_login(p, &s.server))
        {
            slot.take();
            return None;
        }
        slot.clone()
    }
    fn same(&self, s: &Arc<Session>) -> bool {
        self.session
            .lock()
            .is_ok_and(|slot| slot.as_ref().is_some_and(|active| Arc::ptr_eq(active, s)))
    }
}

pub fn dedicated(p: &Profile, server: &Server) -> bool {
    p.approved
        .iter()
        .any(|e| &e.server == server && e.read_only_tools.iter().any(|name| name == TOOL))
}
fn report_login<'a>(p: &'a Profile, server: &Server) -> Option<&'a ReportLogin> {
    p.approved
        .iter()
        .find(|e| &e.server == server)?
        .report_login
        .as_ref()
}
/// The reads a company's signed policy opens to the user's own Claude.
fn claude_tools<'a>(p: &'a Profile, server: &Server) -> &'a [String] {
    p.approved
        .iter()
        .find(|e| &e.server == server)
        .map_or(&[], |e| e.claude_tools.as_slice())
}
fn approved<'a>(p: &'a Profile, server: &Server) -> Result<&'a str, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| DENIED)?
        .as_secs();
    if !matches!(server, Server::Http { .. })
        || p.policy_expires_at.is_none_or(|expires| expires <= now)
    {
        return Err(DENIED.into());
    }
    let mut matching = p.approved.iter().filter(|entry| &entry.server == server);
    let e = matching.next().ok_or(DENIED)?;
    if matching.next().is_some()
        || e.seohan_oauth.is_some()
        || e.read_only_tools != [TOOL]
        || e.report_login
            .as_ref()
            .is_some_and(|c| p.track != "cloud" || !c.valid(server))
    {
        return Err(DENIED.into());
    }
    p.authorize_read_only(server, TOOL).map_err(|_| DENIED)?;
    Ok(&e.name)
}
fn identity(window: &Webview, generation: u64) -> Result<Profile, String> {
    let p = crate::profile(window)?;
    if window.state::<Accounts>().generation()? != generation {
        return Err(DENIED.into());
    }
    Ok(p)
}
fn current(window: &Webview, session: &Arc<Session>) -> Result<(), String> {
    let p = identity(window, session.generation)?;
    if !window
        .state::<Connection>()
        .active(&p, session.generation)
        .is_some_and(|s| Arc::ptr_eq(&s, session))
    {
        return Err(DENIED.into());
    }
    Ok(())
}
fn valid_bearer(token: &str) -> bool {
    !token.trim_end_matches('=').is_empty()
        && token.len() <= 8192
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._~+/=".contains(&c))
}
fn question_args(question: &str) -> Map<String, Value> {
    Map::from_iter([("question".to_owned(), Value::String(question.to_owned()))])
}
fn direct_tool(list: &Value) -> Result<&Value, String> {
    let tools = list["tools"].as_array().ok_or(INVALID)?;
    let mut matches = tools.iter().filter(|t| t["name"] == TOOL);
    let tool = matches.next().ok_or(INVALID)?;
    let input = &tool["inputSchema"];
    if matches.next().is_some()
        || input["required"] != json!(["question"])
        || !input["properties"]
            .as_object()
            .is_some_and(|m| m.len() == 1)
        || input["properties"]["question"]["type"] != "string"
        || tool["annotations"]["destructiveHint"] == true
        || !matches!(
            tool["annotations"]["readOnlyHint"],
            Value::Bool(true) | Value::Null
        )
    {
        return Err(INVALID.into());
    }
    Ok(tool)
}
fn schema_hash(list: &Value) -> Result<String, String> {
    let input = &direct_tool(list)?["inputSchema"];
    let schema = input.as_object().ok_or(INVALID)?;
    let hash = agent_schema::digest(schema);
    agent_schema::check(schema, &question_args("업무 데이터 조회"), &hash).map_err(|_| INVALID)?;
    Ok(hash)
}
fn safe_error(e: String) -> String {
    if e.starts_with("MCP_CANCELLED:") || e == "실행을 취소했습니다." {
        CANCEL.into()
    } else if e.starts_with("MCP_OUTCOME_UNKNOWN:") {
        UNKNOWN.into()
    } else {
        DENIED.into()
    }
}
// The MCP protocol also permits a single JSON text item from older SDKs.
// No resource links, raw errors, ids, task directives or tool calls are
// returned to the shell. Cards are projected again before Vue sees them.
fn answer(mut reply: Value, token: &str) -> Result<Value, String> {
    if !matches!(reply.get("isError"), None | Some(Value::Bool(false))) {
        return Err(INVALID.into());
    }
    let mut record = if reply["structuredContent"].is_object() {
        reply["structuredContent"].take()
    } else {
        let content = reply["content"].as_array().ok_or(INVALID)?;
        if content.len() != 1 || content[0]["type"] != "text" {
            return Err(INVALID.into());
        }
        serde_json::from_str::<Value>(content[0]["text"].as_str().ok_or(INVALID)?)
            .map_err(|_| INVALID)?
    };
    let text = record["answer"]
        .as_str()
        .filter(|s| s.len() <= 131072)
        .ok_or(INVALID)?
        .to_owned();
    let mut cards = record["cards"].take();
    if cards.is_null() {
        cards = json!([]);
    }
    let blocks = cards.as_array_mut().ok_or(INVALID)?;
    if blocks.len() > 256 {
        return Err(INVALID.into());
    }
    for block in blocks {
        if block["type"] == "issues" {
            if let Some(rows) = block["items"].as_array_mut() {
                for row in rows.iter_mut().filter_map(Value::as_object_mut) {
                    for name in ["photo", "photo_cap", "photo_full"] {
                        row.remove(name);
                    }
                }
            }
        } else if !matches!(
            block["type"].as_str(),
            Some("table" | "comparison" | "chart")
        ) {
            *block = Value::Null;
        }
    }
    let clarification = &record["clarification"];
    let message = clarification["message"]
        .as_str()
        .filter(|m| !m.trim().is_empty() && m.len() <= 4096);
    let examples = clarification["examples"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|m| !m.trim().is_empty() && m.len() <= 1050)
        .take(4)
        .collect::<Vec<_>>();
    if text.trim().is_empty()
        && message.is_none()
        && cards
            .as_array()
            .is_none_or(|items| items.iter().all(Value::is_null))
        && examples.is_empty()
    {
        return Err(INVALID.into());
    }
    let prompt = if message.is_some() || !examples.is_empty() {
        json!({"message":message,"examples":examples})
    } else {
        Value::Null
    };
    let visible = json!({"answer":text,"cards":cards,"clarification":prompt});
    if !token.is_empty() && visible.to_string().contains(token) {
        return Err(INVALID.into());
    }
    Ok(visible)
}
async fn confirm_connection(
    window: &Webview,
    request: &mcp::Request,
    server: &Server,
    company: &str,
    factor_login: bool,
) -> Result<(), String> {
    let parent = window.window().hwnd().map_err(|_| DENIED)?.0 as isize;
    let prompt = request.confirmation();
    let Server::Http { url } = server else {
        return Err(DENIED.into());
    };
    let auth = if factor_login {
        "현재 FACTOR 계정으로 회사 조회 권한을 확인합니다."
    } else {
        "등록한 기업 토큰을 이 HTTPS 서버에 전송합니다."
    };
    let message = format!(
        "{company}\n{url}\n\n{auth}\n도구 목록을 확인하고 연결 중 이 회사에 보낸 질문을 읽기 전용 도구(ask_factory)로 바로 조회합니다. 서버가 읽기 전용임을 표시하지 않으면 다시 확인합니다.\n\n개인 Claude로 결과를 전달하는 권한은 포함되지 않습니다. 연결을 해제하거나 로그아웃하면 허용이 끝납니다."
    );
    tauri::async_runtime::spawn_blocking(move || prompt.allow_company(parent, message))
        .await
        .map_err(|_| DENIED)?
        .map_err(safe_error)?;
    if request.cancelled() {
        return Err(CANCEL.into());
    }
    Ok(())
}

// Some development MCP servers accept anonymous tools/list and only check
// credentials inside a business query. Never bless those as authenticated.
async fn challenge(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-03-26","capabilities":{},
        "clientInfo":{"name":"FACTOR Desktop","version":env!("CARGO_PKG_VERSION")}
    }});
    let response = client
        .post(url)
        .timeout(Duration::from_secs(10))
        .header("accept", "application/json, text/event-stream")
        .header("content-type", "application/json")
        .body(init.to_string())
        .send()
        .await
        .map_err(|_| DENIED)?;
    if response.status() != reqwest::StatusCode::UNAUTHORIZED {
        return Err(DENIED.into());
    }
    response
        .headers()
        .get_all("www-authenticate")
        .iter()
        .filter_map(|s| s.to_str().ok())
        .find(|s| {
            s.split_ascii_whitespace()
                .next()
                .is_some_and(|name| name.eq_ignore_ascii_case("bearer"))
        })
        .map(str::to_owned)
        .ok_or_else(|| DENIED.into())
}

#[tauri::command]
pub async fn company_connection(
    window: Webview,
    action: String,
    generation: u64,
    server: Option<Server>,
    token: Option<String>,
    request_id: Option<String>,
) -> Result<Option<String>, String> {
    let token = token.map(Zeroizing::new);
    let state = window.state::<Connection>();
    let p = identity(&window, generation)?;
    let active = state.active(&p, generation);
    if action == "status" {
        return Ok(active.and_then(|s| match &s.server {
            Server::Http { url } => Some(url.clone()),
            _ => None,
        }));
    }
    let _op = state.operation.try_lock().map_err(|_| DENIED)?;
    let target = server.ok_or(DENIED)?;
    if action == "disconnect" {
        if let Some(s) = active {
            if s.server != target || !state.same(&s) {
                return Err(DENIED.into());
            }
            state.clear();
        }
        return Ok(None);
    }
    if action != "register" || active.is_some() {
        return Err(DENIED.into());
    }
    let Server::Http { url } = &target else {
        return Err(DENIED.into());
    };
    let url = url.clone();
    let name = approved(&p, &target)?.to_owned();
    let named = claude_tools(&p, &target).to_vec();
    let login = report_login(&p, &target);
    match (&token, login) {
        (Some(bearer), None)
            if valid_bearer(bearer)
                && bearer.as_str()
                    != window.state::<Accounts>().chat_token(generation)?.as_str() => {}
        (None, Some(_)) => {}
        _ => return Err(DENIED.into()),
    }
    let request = mcp::register(request_id.ok_or(DENIED)?)?;
    confirm_connection(&window, &request, &target, &name, login.is_some()).await?;
    let check = || -> Result<(), String> {
        if request.cancelled() {
            return Err(CANCEL.into());
        }
        let fresh = identity(&window, generation)?;
        if approved(&fresh, &target)? != name
            || fresh.policy_expires_at != p.policy_expires_at
            || claude_tools(&fresh, &target) != named
            || report_login(&fresh, &target) != login
        {
            return Err(DENIED.into());
        }
        Ok(())
    };
    check()?;
    let client = mcp::https_client()?;
    let header = request
        .login(challenge(&client, &url))
        .await
        .map_err(safe_error)?;
    check()?;
    let credential = if let Some(config) = login {
        let session = window.state::<Accounts>().chat_token(generation)?;
        let (bearer, lifetime) = request
            .login(crate::seohan::factor_authorize_report(
                &client,
                &url,
                config,
                &header,
                session.as_str(),
            ))
            .await?;
        Credential {
            bearer: Zeroizing::new(bearer),
            report: Some(ReportLease {
                config: config.clone(),
                until: Instant::now() + lifetime,
                client: client.clone(),
                url: url.clone(),
            }),
        }
    } else {
        Credential {
            bearer: token.ok_or(DENIED)?,
            report: None,
        }
    };
    check()?;
    let list = request
        .company(
            client,
            target.clone(),
            credential.bearer.to_string(),
            None,
            || {},
        )
        .await
        .map_err(safe_error)?;
    let schema = schema_hash(&list)?;
    let direct_read_only = direct_tool(&list)?["annotations"]["readOnlyHint"] == true;
    let data = data_tools(&list, &named, &credential.bearer);
    let mut slot = state.session.lock().map_err(|_| DENIED)?;
    check()?;
    if slot.is_some() || !credential.valid(login) {
        return Err(DENIED.into());
    }
    *slot = Some(Arc::new(Session {
        generation,
        server: target,
        name,
        credential,
        policy_expires_at: p.policy_expires_at,
        schema,
        direct_read_only,
        named,
        data,
        claude: Mutex::default(),
    }));
    Ok(Some(url))
}

#[tauri::command]
pub async fn company_query(
    window: Webview,
    generation: u64,
    request_id: String,
    server: Server,
    question: String,
    report_thread: Option<String>,
    started: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value, String> {
    let state = window.state::<Connection>();
    let _op = state.operation.try_lock().map_err(|_| DENIED)?;
    let p = identity(&window, generation)?;
    let s = state
        .active(&p, generation)
        .filter(|s| s.server == server)
        .ok_or(DENIED)?;
    let args = question_args(&question);
    if report_thread
        .as_deref()
        .is_some_and(|id| s.credential.report.is_none() || !crate::factor_chat::valid_id(id))
        || question.trim().is_empty()
        || (s.credential.report.is_some() && question.chars().count() > 2000)
        || question
            .chars()
            .any(|c| c.is_control() || crate::policy::hidden(c))
        || serde_json::to_vec(&args).map_or(true, |v| v.len() > 2048)
        || question.contains(s.credential.bearer.as_str())
    {
        return Err(INVALID.into());
    }
    let call = Call {
        name: TOOL.into(),
        arguments: args,
        schema_hash: Some(s.schema.clone()),
    };
    let request = mcp::register(request_id)?;
    if !s.direct_read_only {
        let parent = window.window().hwnd().map_err(|_| DENIED)?.0 as isize;
        let prompt = request.confirmation();
        let (target, one) = (server.clone(), Some(call.clone()));
        tauri::async_runtime::spawn_blocking(move || prompt.confirm(parent, &target, &one, true))
            .await
            .map_err(|_| DENIED)?
            .map_err(safe_error)?;
    }
    current(&window, &s)?;
    let progress: Option<tauri::ipc::Channel<String>> =
        started.map(|id| id.channel_on(window.clone()));
    let reply = request
        .company_in_thread(
            mcp::https_client()?,
            server,
            s.credential.bearer.to_string(),
            Some(call),
            mcp::CompanyRead {
                thread: report_thread,
                require_read_only: s.direct_read_only,
                validate: &|| current(&window, &s),
            },
            move || {
                if let Some(channel) = progress {
                    let _ = channel.send("started".into());
                }
            },
        )
        .await;
    current(&window, &s)?;
    let reply = match reply {
        Ok(value) => value,
        Err(e) => {
            let tool_error = e.starts_with("MCP_SERVER_ERROR:");
            let safe = safe_error(e);
            if safe == DENIED && !tool_error {
                state.clear();
            }
            return Err(safe);
        }
    };
    if s.credential.report.is_some() && reply["isError"] == true {
        // Map a closed set of machine codes. Never relay upstream errors to Vue.
        return Err(match reply["structuredContent"]["report_error"].as_str() {
            Some("session_expired") => {
                state.clear();
                LOGIN_REQUIRED
            }
            Some("chat_denied") => "REPORT_CHAT_DENIED: 리포트 채팅 인증을 확인해 주세요.",
            Some("chat_failed") => "REPORT_CHAT_FAILED: 리포트가 답변 생성을 완료하지 못했습니다.",
            Some("source_not_connected") => {
                "REPORT_SOURCE_MISSING: 조회 원천이 연결되지 않았습니다."
            }
            Some("source_read_failed") => "REPORT_SOURCE_FAILED: 원천 조회에 실패했습니다.",
            Some("unverified") => "REPORT_UNVERIFIED: 리포트가 조회 근거를 확인하지 못했습니다.",
            Some("throttled") => "REPORT_THROTTLED: 잠시 뒤 다시 조회해 주세요.",
            _ => INVALID,
        }
        .into());
    }
    answer(reply, &s.credential.bearer)
}

/// A read tool of the company connection that the user's own Claude may
/// call: named by the signed policy and offered by the server when the user
/// connected, read-only and with a flat input FACTOR checks on every call.
#[derive(Clone, Debug)]
pub struct DataTool {
    pub name: String,
    pub title: String,
    pub description: String,
    pub schema: Map<String, Value>,
    hash: String,
}
/// The server's words for a tool as one plain line of at most `most`
/// characters.
fn plain(text: &Value, most: usize) -> String {
    let mut line = String::new();
    for c in text.as_str().unwrap_or_default().chars() {
        if c.is_control() || c.is_whitespace() {
            if !line.is_empty() && !line.ends_with(' ') {
                line.push(' ');
            }
        } else if !crate::policy::hidden(c) {
            line.push(c);
        }
    }
    let line = line.trim_end();
    if line.chars().count() > most {
        line.chars().take(most - 1).collect::<String>() + "…"
    } else {
        line.to_owned()
    }
}
/// The signed Claude tools among those the server lists. Each appears once,
/// is marked read-only and not destructive and takes a flat input; one that
/// does not stays closed. No bearer appears in what Claude sees.
fn data_tools(list: &Value, named: &[String], bearer: &str) -> Vec<DataTool> {
    let Some(tools) = list["tools"].as_array() else {
        return Vec::new();
    };
    named
        .iter()
        .filter_map(|name| {
            let mut matching = tools.iter().filter(|t| t["name"] == name.as_str());
            let tool = matching.next()?;
            let a = &tool["annotations"];
            if matching.next().is_some()
                || a["readOnlyHint"] != true
                || a["destructiveHint"] == true
            {
                return None;
            }
            let schema = tool["inputSchema"].as_object()?;
            if !agent_schema::supported(schema) {
                return None;
            }
            let title = match plain(&tool["title"], 40) {
                t if t.is_empty() => plain(&a["title"], 40),
                t => t,
            };
            let description = plain(&tool["description"], 1000);
            let shown = json!([title, description, schema]).to_string();
            if bearer.is_empty() || shown.contains(bearer) {
                return None;
            }
            Some(DataTool {
                name: name.clone(),
                title,
                description,
                schema: schema.clone(),
                hash: agent_schema::digest(schema),
            })
        })
        .collect()
}

/// What the user's own Claude may read in one answer: this login's company
/// connection and its pinned tools that the current policy still names.
pub struct ClaudeData {
    session: Arc<Session>,
    pub tools: Vec<DataTool>,
    revision: u64,
    // A refusal applies to the rest of this answer, including queued calls.
    refused: OnceLock<&'static str>,
}
impl ClaudeData {
    pub fn company(&self) -> &str {
        &self.session.name
    }
    fn url(&self) -> &str {
        match &self.session.server {
            Server::Http { url } => url,
            _ => "",
        }
    }
    fn allowed(&self) -> Result<bool, String> {
        let consent = self.session.claude.lock().map_err(|_| DENIED)?;
        if consent.revision != self.revision {
            return Err(CANCEL.into());
        }
        Ok(consent.allowed)
    }

    // Called under Connection::operation. The lazy prompt is never polled
    // after approval, even for a different pinned tool in the same answer.
    async fn permit(
        &self,
        validate: impl Fn() -> Result<(), String>,
        prompt: impl std::future::Future<Output = Result<Allow, String>>,
    ) -> Result<(), String> {
        validate()?;
        if let Some(reason) = self.refused.get() {
            return Err((*reason).into());
        }
        if self.allowed()? {
            return Ok(());
        }
        let decision = prompt.await?;
        validate()?;
        if decision != Allow::Yes {
            let reason = if decision == Allow::No {
                DATA_DECLINED
            } else {
                DATA_UNANSWERED
            };
            let _ = self.refused.set(reason);
            return Err(reason.into());
        }
        let mut consent = self.session.claude.lock().map_err(|_| DENIED)?;
        if consent.revision != self.revision {
            return Err(CANCEL.into());
        }
        consent.allowed = true;
        Ok(())
    }
}
fn granted(p: &Profile, s: &Arc<Session>) -> Option<ClaudeData> {
    if approved(p, &s.server).ok()? != s.name
        || s.data.is_empty()
        || claude_tools(p, &s.server) != s.named
    {
        return None;
    }
    Some(ClaudeData {
        session: s.clone(),
        tools: s.data.clone(),
        revision: s.claude.lock().ok()?.revision,
        refused: OnceLock::new(),
    })
}
/// The company data Claude may read for this login, if any.
pub fn claude_data(window: &Webview, generation: u64) -> Option<ClaudeData> {
    let p = identity(window, generation).ok()?;
    let s = window.state::<Connection>().active(&p, generation)?;
    granted(&p, &s)
}
/// The company and the titles of the tools it opens to Claude, for the
/// composer. None without a connection that opens any.
#[tauri::command]
pub async fn company_claude(
    window: Webview,
    generation: u64,
    forget: Option<bool>,
) -> Result<Option<Value>, String> {
    if forget == Some(true) {
        identity(&window, generation)?;
        window.state::<Connection>().forget_claude(generation);
    }
    Ok(claude_data(&window, generation).map(|d| {
        json!({
            "name": d.company(),
            "allowed": d.allowed().unwrap_or(false),
            "tools": d.tools.iter().map(|t| json!({"name": t.name, "title": t.title})).collect::<Vec<_>>(),
        })
    }))
}

/// What Claude is told when the user did not allow a read.
pub const DATA_DECLINED: &str =
    "MCP_CANCELLED: 사용자가 이 조회를 허용하지 않음 · 같은 조회를 다시 요청하지 않음";
const DATA_UNANSWERED: &str = "MCP_CANCELLED: 승인 창이 닫혀 조회하지 않음";
const DATA_INPUT: &str =
    "입력이 도구 규격과 다름 · 도구 설명의 입력 이름과 값 범위 확인 후 다시 요청";
/// The longest result Claude gets, below the size at which Claude Code
/// moves a result into a file that a chat without built-in tools cannot open.
const DATA_TEXT: usize = 20_000;

/// Show the full scope of the reusable grant, not just the first call.
fn data_prompt(data: &ClaudeData, tool: &DataTool, input: &str) -> String {
    let name = if tool.title.is_empty() {
        tool.name.clone()
    } else {
        format!("{} · {}", tool.title, tool.name)
    };
    let scope = data
        .tools
        .iter()
        .map(|t| t.name.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "{}\n{}\n\n읽기 전용 도구 · {scope}\n이 연결에서 다음 질문도 별도 확인 없이 조회합니다. 조회 결과는 이 PC의 Claude 계정으로 전달되어 Anthropic에서 처리됩니다.\n‘회사 데이터 조회’를 끄거나 연결 해제 또는 로그아웃하면 허용이 끝납니다.\n\n첫 조회 · {name}\n{input}",
        data.company(),
        data.url()
    )
}
/// The text Claude gets from a read: its structured content as JSON, or its
/// text items, at most `DATA_TEXT` characters and never the bearer. Images,
/// links and resources are left out.
fn data_result(reply: Value, bearer: &str) -> Result<String, String> {
    let failed = reply.get("isError").and_then(Value::as_bool) == Some(true);
    let structured = &reply["structuredContent"];
    let text = if !failed && (structured.is_object() || structured.is_array()) {
        structured.to_string()
    } else {
        reply["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["type"] == "text")
            .filter_map(|item| item["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };
    let text: String = text
        .chars()
        .filter(|c| !crate::policy::hidden(*c) && (!c.is_control() || matches!(c, '\n' | '\t')))
        .collect();
    if bearer.is_empty() || text.contains(bearer) {
        return Err(INVALID.into());
    }
    if failed {
        let said: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
        let said: String = said.chars().take(500).collect();
        return Err(format!(
            "기업 MCP가 조회 오류를 반환함 · {}",
            if said.is_empty() {
                "설명 없음"
            } else {
                &said
            }
        ));
    }
    if text.trim().is_empty() {
        return Err("기업 MCP가 빈 결과를 반환함".into());
    }
    if text.chars().count() > DATA_TEXT {
        return Err(format!(
            "조회 결과가 {DATA_TEXT}자를 넘음 · 기간 · 라인 · 개수를 줄여 다시 조회"
        ));
    }
    Ok(text)
}

/// One read of the user's own Claude. The input is checked against the
/// schema pinned when the user connected. The first read requests an
/// explicit grant for the connection's signed Claude tools. FACTOR keeps
/// the bearer, rechecks the tool on the server and returns only text.
pub async fn claude_call(
    window: &Webview,
    data: &ClaudeData,
    name: &str,
    args: Map<String, Value>,
    request_id: String,
    halted: Arc<dyn Fn() -> bool + Send + Sync>,
) -> Result<String, String> {
    let state = window.state::<Connection>();
    let stop = halted.clone();
    let context = ReadContext {
        state: &state,
        client: mcp::https_client()?,
        validate: &|| {
            if halted() {
                return Err(CANCEL.into());
            }
            current(window, &data.session)
        },
    };
    read_for_claude(
        context,
        data,
        name,
        args,
        request_id,
        |confirmation, message| async move {
            let parent = window.window().hwnd().map_err(|_| DENIED)?.0 as isize;
            tauri::async_runtime::spawn_blocking(move || {
                confirmation.allow_data(parent, message, &*stop)
            })
            .await
            .map_err(|_| DENIED.to_owned())
        },
    )
    .await
}

struct ReadContext<'a> {
    state: &'a Connection,
    client: reqwest::Client,
    validate: &'a (dyn Fn() -> Result<(), String> + Sync),
}

async fn read_for_claude<F: std::future::Future<Output = Result<Allow, String>>>(
    context: ReadContext<'_>,
    data: &ClaudeData,
    name: &str,
    args: Map<String, Value>,
    request_id: String,
    prompt: impl FnOnce(mcp::Confirmation, String) -> F,
) -> Result<String, String> {
    let s = &data.session;
    let tool = data
        .tools
        .iter()
        .find(|t| t.name == name)
        .ok_or("승인되지 않은 조회 도구")?;
    agent_schema::check(&tool.schema, &args, &tool.hash).map_err(|_| DATA_INPUT)?;
    let input = serde_json::to_string_pretty(&args).map_err(|_| DATA_INPUT)?;
    if input.contains(s.credential.bearer.as_str()) {
        return Err(INVALID.into());
    }
    let state = context.state;
    let _op = state.operation.lock().await;
    let request = mcp::register(request_id)?;
    let validate = || {
        if request.cancelled() || !state.same(s) {
            return Err(CANCEL.into());
        }
        (context.validate)()
    };
    data.permit(validate, async {
        let message = data_prompt(data, tool, &input);
        prompt(request.confirmation(), message).await
    })
    .await?;
    let still_allowed = || {
        validate()?;
        data.allowed()?
            .then_some(())
            .ok_or_else(|| DENIED.to_owned())
    };
    let call = Call {
        name: name.into(),
        arguments: args,
        schema_hash: Some(tool.hash.clone()),
    };
    let reply = request
        .company_in_thread(
            context.client,
            s.server.clone(),
            s.credential.bearer.to_string(),
            Some(call),
            mcp::CompanyRead {
                thread: None,
                require_read_only: true,
                validate: &still_allowed,
            },
            || {},
        )
        .await;
    still_allowed()?;
    match reply {
        // A report sign-in that ran out: connect again, as for a question.
        Ok(reply)
            if s.credential.report.is_some()
                && reply["isError"] == true
                && reply["structuredContent"]["report_error"] == "session_expired" =>
        {
            state.clear();
            Err(LOGIN_REQUIRED.into())
        }
        Ok(reply) => data_result(reply, &s.credential.bearer),
        // The server's own refusal, already one cleaned line.
        Err(e)
            if e.starts_with("MCP_SERVER_ERROR:") && !e.contains(s.credential.bearer.as_str()) =>
        {
            Err(e)
        }
        Err(e) => {
            let safe = safe_error(e);
            if safe == DENIED {
                state.clear();
            }
            Err(safe)
        }
    }
}

#[cfg(test)]
mod tests;

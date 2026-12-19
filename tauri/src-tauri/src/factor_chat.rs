//! FACTOR Desktop general chat. No company endpoint, ticket or MCP context.
//! Progress is advisory. Only the terminal return value completes a turn.
use crate::factor_auth::{Accounts, WorkProfile};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Manager, Webview};
use tokio::sync::oneshot;
mod clarification;
use clarification::{Clarification, Reference, Suggestion};

const CLOUD: &str = "https://api.factor.io.kr/api/chat/desktop/v1/stream";
const LOCAL: &str = "https://127.0.0.1:41793/api/chat/desktop/v1/stream";
const MAX_TEXT: usize = 128 * 1024;
const INVALID: &str = "질문과 대화 길이를 확인하세요.";
const NETWORK: &str =
    "FACTOR 채팅 서버에 연결하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도하세요.";
const BROKEN: &str = "답변 수신이 중단됐습니다. 질문을 자동으로 다시 보내지 않았습니다.";
const CANCELLED: &str = "FACTOR_CHAT_CANCELLED";
const AUTH: &str = "FACTOR 계정 인증이 필요합니다. 다시 로그인해 주세요.";
const RATE: &str = "요청이 많습니다. 잠시 후 다시 시도하세요.";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    question: String,
    answer: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    id: String,
    question: String,
    history: Vec<Pair>,
    offset: i16,
    #[serde(default, skip_serializing)]
    resuming: bool,
    // Local partition handles only. Neither one belongs in an AI request.
    #[serde(default, rename = "contextKey", skip_serializing)]
    context_key: Option<String>,
    #[serde(default, rename = "historyScope", skip_serializing)]
    history_scope: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    references: Vec<Reference>,
}
pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(idx, c)| match idx {
            8 | 13 | 18 | 23 => c == b'-',
            14 => c == b'4',
            19 => matches!(c, b'8' | b'9' | b'a' | b'b'),
            _ => c.is_ascii_hexdigit() && !c.is_ascii_uppercase(),
        })
}
impl Input {
    fn prepare(&mut self, profile: Option<&WorkProfile>, supported: bool) -> bool {
        let current = profile.map(|p| p.scope.as_str());
        if self.history_scope.is_some() && self.history_scope.as_deref() != current {
            self.history.clear();
            self.resuming = false;
        }
        // Reject the full batch on mismatch. Source positions are used for
        // suggested edits, so removing individual items could retarget them.
        let enabled = supported
            && current == self.context_key.as_deref()
            && profile.is_some_and(|p| self.references.iter().all(|r| r.allowed_for(p)));
        if !enabled {
            self.references.clear();
        }
        enabled
    }
    fn body(&self) -> Result<Vec<u8>, String> {
        let valid = |v: &str, limit| {
            !v.trim().is_empty() && v.chars().count() <= limit && !v.contains('\0')
        };
        if !valid_id(&self.id)
            || !(-720..=840).contains(&self.offset)
            || !valid(&self.question, 4000)
            || !Reference::valid_batch(&self.references)
            || self.history.len() > 6
            || self
                .history
                .iter()
                .any(|p| !valid(&p.question, 4000) || !valid(&p.answer, 8192))
            || self
                .history
                .iter()
                .map(|p| p.question.chars().count() + p.answer.chars().count())
                .sum::<usize>()
                > 16000
        {
            return Err(INVALID.into());
        }
        let bytes = serde_json::to_vec(self).map_err(|_| INVALID)?;
        if bytes.len() > 96 * 1024 {
            return Err(INVALID.into());
        }
        Ok(bytes)
    }
}

struct Pending {
    id: String,
    cancel: oneshot::Sender<()>,
}
#[derive(Default)]
struct State {
    current: Option<Pending>,
    context_supported: Option<(bool, Instant)>,
    // Handle cancellation that reaches a different async command before start.
    recent: VecDeque<String>,
}
impl State {
    fn remember(&mut self, id: &str) {
        if self.recent.len() >= 64 {
            self.recent.pop_front();
        }
        self.recent.push_back(id.into());
    }
    fn begin(&mut self, id: &str) -> Result<oneshot::Receiver<()>, String> {
        if self.recent.iter().any(|s| s == id) {
            return Err(CANCELLED.into());
        }
        if self.current.is_some() {
            return Err("이전 답변을 기다리고 있습니다.".into());
        }
        let (cancel, rx) = oneshot::channel();
        self.remember(id);
        self.current = Some(Pending {
            id: id.to_string(),
            cancel,
        });
        Ok(rx)
    }
    fn take(&mut self, id: &str) -> Option<Pending> {
        if self.current.as_ref().is_some_and(|p| p.id == id) {
            self.current.take()
        } else {
            None
        }
    }
    fn abort(&mut self, id: &str) {
        if let Some(p) = self.take(id) {
            let _ = p.cancel.send(());
        } else if !self.recent.iter().any(|s| s == id) {
            self.remember(id);
        }
    }
}
#[derive(Default)]
pub struct Requests(Mutex<State>);
impl Requests {
    fn supported(&self) -> Option<bool> {
        self.0
            .lock()
            .ok()?
            .context_supported
            .filter(|(_, at)| at.elapsed() < Duration::from_secs(300))
            .map(|(enabled, _)| enabled)
    }
    fn remember_support(&self, enabled: bool) {
        if let Ok(mut state) = self.0.lock() {
            state.context_supported = Some((enabled, Instant::now()));
        }
    }
    pub fn clear(&self) {
        if let Ok(mut state) = self.0.lock() {
            state.context_supported = None;
            if let Some(p) = state.current.take() {
                let _ = p.cancel.send(());
            }
        }
    }
}

pub(crate) fn target() -> Result<(Client, &'static str), String> {
    let ca = option_env!("FACTOR_PUBLIC_CHAT_CA").unwrap_or_default();
    if ca.is_empty() {
        #[cfg(test)]
        if crate::factor_auth::TEST_PORT.get().is_some() {
            return Err("No local chat fixture configured".into());
        }
        return Ok((crate::mcp::https_client()?, CLOUD));
    }
    let bytes = STANDARD.decode(ca).map_err(|_| NETWORK)?;
    let root = reqwest::Certificate::from_der(&bytes).map_err(|_| NETWORK)?;
    let client = Client::builder()
        .https_only(true)
        .tls_certs_only([root])
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| NETWORK)?;
    #[cfg(test)]
    if crate::factor_auth::TEST_PORT.get().is_some() {
        // The isolated issuer can run alongside the user's fixed-port server.
        // A fixture can only choose a loopback port. TLS still pins the test CA.
        static FIXTURE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        if let Ok(raw) = std::env::var("FACTOR_TEST_CHAT_PORT") {
            let port = raw
                .parse::<u16>()
                .ok()
                .filter(|port| *port > 1024)
                .ok_or("Invalid local chat fixture port")?;
            let url = FIXTURE.get_or_init(|| LOCAL.replace(":41793/", &format!(":{port}/")));
            return Ok((client, url.as_str()));
        }
    }
    Ok((client, LOCAL))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    title: String,
    date: String,
    time: String,
    daily: bool,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Frame {
    Delta {
        text: String,
    },
    Error {
        code: String,
    },
    Done {
        task: Option<Candidate>,
        clarification: Option<Clarification>,
        memory: Option<Suggestion>,
    },
}
#[derive(Serialize)]
pub struct Reply {
    text: String,
    #[serde(rename = "contextAvailable", skip_serializing_if = "Option::is_none")]
    context_available: Option<bool>,
    task: Option<Candidate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clarification: Option<Clarification>,
    #[serde(skip_serializing_if = "Option::is_none")]
    memory: Option<Suggestion>,
}
#[derive(Default)]
struct Reader {
    line: Vec<u8>,
    text: String,
    bytes: usize,
    done: bool,
    task: Option<Candidate>,
    clarification: Option<Clarification>,
    memory: Option<Suggestion>,
}
impl Reader {
    fn feed(
        &mut self,
        data: &[u8],
        mut send: impl FnMut(String) -> Result<(), String>,
    ) -> Result<(), String> {
        self.bytes += data.len();
        if self.bytes > 1024 * 1024 {
            return Err(BROKEN.into());
        }
        for &byte in data {
            if self.done {
                return Err(BROKEN.into());
            }
            if byte != b'\n' {
                if self.line.len() >= 16384 {
                    return Err(BROKEN.into());
                }
                self.line.push(byte);
                continue;
            }
            let frame = serde_json::from_slice::<Frame>(&self.line).map_err(|_| BROKEN)?;
            self.line.clear();
            match frame {
                Frame::Delta { text } => {
                    if text.is_empty()
                        || self.text.len() + text.len() > MAX_TEXT
                        || text.contains('\0')
                    {
                        return Err(BROKEN.into());
                    }
                    self.text.push_str(&text);
                    send(text)?;
                }
                Frame::Done {
                    task,
                    clarification,
                    memory,
                } => {
                    if clarification
                        .as_ref()
                        .is_some_and(|f| task.is_some() || memory.is_some() || !f.valid())
                        || memory
                            .as_ref()
                            .is_some_and(|m| task.is_some() || !m.valid())
                    {
                        return Err(BROKEN.into());
                    }
                    self.done = true;
                    self.task = task;
                    self.clarification = clarification;
                    self.memory = memory;
                }
                Frame::Error { code } => {
                    return Err(match code.as_str() {
                        "busy" => RATE,
                        "limit" => "답변 길이 한도에 도달했습니다. 범위를 줄여 질문해 주세요.",
                        _ => "FACTOR가 답변을 생성하지 못했습니다. 잠시 후 다시 시도하세요.",
                    }
                    .into())
                }
            }
        }
        Ok(())
    }
    fn finish(self) -> Result<Reply, String> {
        if !self.done || !self.line.is_empty() || self.text.trim().is_empty() {
            return Err(BROKEN.into());
        }
        Ok(Reply {
            text: self.text,
            context_available: None,
            task: self.task,
            clarification: self.clarification,
            memory: self.memory,
        })
    }
}

fn advertises_context(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get("X-Factor-Context")
        .is_some_and(|v| v == "1")
}

async fn receive(
    input: &mut Input,
    accounts: &Accounts,
    requests: &Requests,
    generation: u64,
    send: impl Fn(String) -> Result<(), String>,
) -> Result<Reply, String> {
    let (client, url) = target()?;
    // Never retry a submitted question. Check compatibility without a bearer
    // or body only when the very first request has private references.
    let supported = match requests.supported() {
        Some(value) => value,
        None if input.references.is_empty() => true,
        None => client
            .head(url)
            .timeout(Duration::from_millis(1500))
            .send()
            .await
            .is_ok_and(|r| r.status() == StatusCode::NO_CONTENT && advertises_context(&r)),
    };
    let token = accounts.chat_token(generation)?;
    let enabled = input.prepare(
        accounts.current_work_profile(generation).as_ref(),
        supported,
    );
    let mut request = client
        .post(url)
        .bearer_auth(token.as_str())
        .header("Content-Type", "application/json")
        .header("Accept", "application/x-ndjson")
        .header(
            "X-Factor-Clarify",
            if input.resuming { "reply" } else { "1" },
        );
    if enabled {
        request = request.header("X-Factor-Context", "1");
    }
    let mut response = request
        .body(input.body()?)
        .timeout(Duration::from_secs(135))
        .send()
        .await
        .map_err(|error| {
            if url == LOCAL && error.is_connect() {
                "FACTOR_LOCAL_CHAT_UNREACHABLE"
            } else {
                NETWORK
            }
        })?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(AUTH.into()),
        StatusCode::TOO_MANY_REQUESTS | StatusCode::CONFLICT => return Err(RATE.into()),
        StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE => return Err(INVALID.into()),
        _ => return Err(NETWORK.into()),
    }
    if !response
        .headers()
        .get("Content-Type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/x-ndjson")
        })
    {
        return Err(NETWORK.into());
    }
    let advertised = advertises_context(&response);
    requests.remember_support(advertised);
    let mut reader = Reader::default();
    while let Some(chunk) = response.chunk().await.map_err(|_| BROKEN)? {
        reader.feed(&chunk, &send)?;
    }
    let mut reply = reader.finish()?;
    reply.context_available = input.context_key.as_ref().map(|_| enabled && advertised);
    if reply.context_available != Some(true) {
        reply.memory = None;
    }
    Ok(reply)
}

#[tauri::command]
pub async fn factor_chat(
    window: Webview,
    generation: u64,
    input: Input,
    sink: Channel<String>,
) -> Result<Reply, String> {
    crate::workspace_only(&window)?;
    let mut input = input;
    let accounts = window.state::<Accounts>();
    if accounts.generation()? != generation {
        return Err(CANCELLED.into());
    }
    let requests = window.state::<Requests>();
    let cancelled = requests.0.lock().map_err(|_| BROKEN)?.begin(&input.id)?;
    let answer = tokio::select! {
        biased;
        _=cancelled=>Err(CANCELLED.into()),
        result=receive(&mut input, &accounts, &requests, generation,|delta|{
            if accounts.generation()!=Ok(generation){return Err(CANCELLED.into())}
            sink.send(delta).map_err(|_|CANCELLED.to_string())
        })=>result,
    };
    if requests
        .0
        .lock()
        .map_err(|_| BROKEN)?
        .take(&input.id)
        .is_none()
        || accounts.generation() != Ok(generation)
    {
        return Err(CANCELLED.into());
    }
    answer
}

#[tauri::command]
pub fn factor_abort(window: Webview, generation: u64, id: String) -> Result<(), String> {
    crate::workspace_only(&window)?;
    if window.state::<Accounts>().generation() != Ok(generation) || !valid_id(&id) {
        return Err(INVALID.into());
    }
    window
        .state::<Requests>()
        .0
        .lock()
        .map_err(|_| BROKEN)?
        .abort(&id);
    Ok(())
}

#[cfg(test)]
mod tests;

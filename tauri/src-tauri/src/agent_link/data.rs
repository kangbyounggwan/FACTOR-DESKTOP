//! Company data in FACTOR's chat box: the user's own Claude answers and
//! reads the company's data through FACTOR. When the user leaves company
//! data on for Claude and the connected company's signed policy names read
//! tools for Claude, the answer's Claude Code gets FACTOR's server as its
//! only MCP server: the `FACTOR.exe --agent-mcp` stub, which reaches this
//! process through the pipe as a session's stub does. FACTOR admits it when
//! its parent is the claude.exe of that answer, lists the signed tools and
//! checks the connection's permission before every call. Only the first
//! read asks the user. The token, the company's other
//! tools and FACTOR's own data never reach Claude; the answer shows each
//! call, and FACTOR keeps no copy of what was read.
use super::{
    chat::Stop,
    pipe::{self, Key, Processes},
    serve, Shared,
};
use serde_json::{json, Map, Value};
use std::{
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::Arc,
};

/// The server's name in Claude Code's MCP config, and so its tools' prefix.
pub(super) const SERVER: &str = "factor";
/// Reads one answer may ask for, refused ones included.
pub(super) const CALLS: u8 = 8;
const ENDED: &str = "이 답변의 데이터 연결 종료 · 조회 없이 답변";
const LIMIT: &str = "한 답변의 조회 8회 도달 · 지금까지의 결과로 답변";
const UNKNOWN: &str = "없는 조회 도구 · 도구 목록의 이름만 사용";
const INPUT: &str = "입력은 객체 하나 · 도구 설명의 입력 형식 확인";

pub(super) type Reply<'a> = Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>>;
/// Turns true once the read's answer is over.
pub(super) type Halted = Arc<dyn Fn() -> bool + Send + Sync>;
/// Shows the answer's calls: false once nobody listens.
pub(super) type Notify = Arc<dyn Fn(Value) -> bool + Send + Sync>;

/// A read tool as Claude sees it.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Tool {
    pub(super) name: String,
    pub(super) title: String,
    pub(super) description: String,
    pub(super) schema: Map<String, Value>,
}
/// Where reads go: this login's company connection in FACTOR.
pub(super) trait Source: Send + Sync {
    fn company(&self) -> String;
    fn tools(&self) -> Vec<Tool>;
    /// One read within an approved connection. An error starting `MCP_CANCELLED:`
    /// means nothing was read.
    fn call<'a>(
        &'a self,
        name: &'a str,
        args: Map<String, Value>,
        id: String,
        halted: Halted,
    ) -> Reply<'a>;
}

/// The data link of the answer running now.
pub(super) struct Link {
    /// The turn of the answer.
    pub(super) run: String,
    /// The claude.exe FACTOR started for it.
    pub(super) pid: u32,
    pub(super) launched: PathBuf,
    /// Its one connection is held by a stub.
    pub(super) connected: bool,
    pub(super) source: Arc<dyn Source>,
    pub(super) stop: Arc<Stop>,
    pub(super) notify: Notify,
    /// Reads asked for, refused ones included.
    pub(super) calls: u8,
}

/// What the server says of itself: its tools and how they are used.
pub(super) fn initialize(params: &Value, company: &str) -> Value {
    let mut reply = serve::initialize(params);
    reply["instructions"] = json!(format!(
        "FACTOR가 연결한 {company} 데이터 조회 도구\n\
         - 조회 권한은 FACTOR가 확인 · 거부된 조회는 다시 요청하지 않음\n\
         - 회사 수치는 조회 결과에 있는 값만 사용\n\
         - 한 답변에 조회 {CALLS}회까지"
    ));
    reply
}
/// The read tools, as their company named and described them.
pub(super) fn list(company: &str, tools: &[Tool]) -> Value {
    let tools: Vec<Value> = tools
        .iter()
        .map(|t| {
            let about = if t.description.is_empty() {
                &t.title
            } else {
                &t.description
            };
            let mut tool = json!({
                "name": t.name,
                "description": format!("{company} 데이터 · {about}"),
                "inputSchema": t.schema,
                "annotations": {"readOnlyHint": true, "destructiveHint": false, "openWorldHint": false}
            });
            if !t.title.is_empty() {
                tool["title"] = json!(t.title);
            }
            tool
        })
        .collect();
    json!({ "tools": tools })
}
fn refused(text: &str) -> Value {
    json!({"isError": true, "content": [{"type": "text", "text": text}]})
}
/// An error for Claude without FACTOR's code word in front.
fn said(error: &str) -> &str {
    match error.split_once(": ") {
        Some((code, rest))
            if !code.is_empty() && code.bytes().all(|b| b.is_ascii_uppercase() || b == b'_') =>
        {
            rest
        }
        _ => error,
    }
}

/// The answer whose claude.exe started `client`, now held by this
/// connection.
pub(super) fn claim(
    shared: &Shared,
    client: u32,
    procs: &dyn Processes,
    exe: &Path,
) -> Option<String> {
    let mut board = shared.board.lock().ok()?;
    let link = board.chat.link.as_mut()?;
    let key = [Key {
        pid: link.pid,
        launched: &link.launched,
        via: None,
    }];
    pipe::admit(client, procs, exe, &key)?;
    if link.connected {
        return None;
    }
    link.connected = true;
    Some(link.run.clone())
}
/// The answer's stub left.
pub(super) fn release(shared: &Shared, run: &str) {
    if let Ok(mut board) = shared.board.lock() {
        if let Some(link) = board.chat.link.as_mut().filter(|l| l.run == run) {
            link.connected = false;
        }
    }
}

/// The answer to one request of an answer's stub; none for a notification
/// or anything that is not a request. A read runs without the board held:
/// the user's decision and the company's answer may take minutes.
pub(super) async fn answer(shared: &Arc<Shared>, run: &str, req: &Value) -> Option<Value> {
    let method = req.get("method")?.as_str()?;
    let id = req
        .get("id")
        .filter(|id| id.is_string() || id.is_i64() || id.is_u64())?
        .clone();
    let reply = |result: Value| Some(json!({"jsonrpc": "2.0", "id": id, "result": result}));
    let found = {
        let board = shared.board.lock().ok()?;
        board
            .chat
            .link
            .as_ref()
            .filter(|l| l.run == run)
            .map(|l| (l.source.clone(), l.stop.clone(), l.notify.clone()))
    };
    match method {
        "initialize" => {
            let company = found.map(|(source, ..)| source.company());
            reply(initialize(&req["params"], &company.unwrap_or_default()))
        }
        "ping" => reply(json!({})),
        "tools/list" => match found {
            Some((source, ..)) => reply(list(&source.company(), &source.tools())),
            None => reply(json!({"tools": []})),
        },
        "tools/call" => {
            let Some((source, stop, notify)) = found else {
                return reply(refused(ENDED));
            };
            let name = req["params"]["name"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let args = match &req["params"]["arguments"] {
                Value::Null => Map::new(),
                Value::Object(args) => args.clone(),
                _ => return reply(refused(INPUT)),
            };
            let n = {
                let mut board = shared.board.lock().ok()?;
                let Some(link) = board.chat.link.as_mut().filter(|l| l.run == run) else {
                    return reply(refused(ENDED));
                };
                if link.calls >= CALLS {
                    return reply(refused(LIMIT));
                }
                link.calls += 1;
                link.calls
            };
            if !source.tools().iter().any(|t| t.name == name) {
                return reply(refused(UNKNOWN));
            }
            let event =
                |state: &str| json!({"tool": {"id": n.to_string(), "name": name, "state": state}});
            notify(event("running"));
            let halted: Halted = {
                let (shared, run, stop) = (shared.clone(), run.to_owned(), stop.clone());
                Arc::new(move || {
                    stop.asked()
                        || !shared.board.lock().is_ok_and(|board| {
                            board.chat.link.as_ref().is_some_and(|l| l.run == run)
                        })
                })
            };
            let request = format!("claude-{}-{n}", run.get(..8).unwrap_or("turn"));
            let outcome = source.call(&name, args, request, halted).await;
            let (state, result) = match outcome {
                Ok(text) => (
                    "completed",
                    json!({"content": [{"type": "text", "text": text}]}),
                ),
                Err(e) if e.starts_with("MCP_CANCELLED:") => ("cancelled", refused(said(&e))),
                Err(e) => ("failed", refused(said(&e))),
            };
            notify(event(state));
            reply(result)
        }
        _ => Some(json!({"jsonrpc": "2.0", "id": id,
            "error": {"code": -32601, "message": "Not supported"}})),
    }
}

/// In FACTOR: reads go to this login's company connection.
pub(super) struct Company {
    pub(super) window: tauri::Webview,
    pub(super) data: crate::company::ClaudeData,
}
impl Source for Company {
    fn company(&self) -> String {
        self.data.company().to_owned()
    }
    fn tools(&self) -> Vec<Tool> {
        self.data
            .tools
            .iter()
            .map(|t| Tool {
                name: t.name.clone(),
                title: t.title.clone(),
                description: t.description.clone(),
                schema: t.schema.clone(),
            })
            .collect()
    }
    fn call<'a>(
        &'a self,
        name: &'a str,
        args: Map<String, Value>,
        id: String,
        halted: Halted,
    ) -> Reply<'a> {
        Box::pin(crate::company::claude_call(
            &self.window,
            &self.data,
            name,
            args,
            id,
            halted,
        ))
    }
}

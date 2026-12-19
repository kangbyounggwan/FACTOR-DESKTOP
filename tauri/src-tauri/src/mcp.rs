use crate::policy::Server;
use rmcp::{
    model::CallToolRequestParams,
    transport::{
        streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport,
        TokioChildProcess,
    },
    ServiceExt,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{process::Stdio, time::Duration};
use tokio::process::Command;
use windows_sys::Win32::UI::{
    Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOG_BUTTON,
        TDCBF_NO_BUTTON, TDCBF_YES_BUTTON, TDE_FOOTER, TDF_ALLOW_DIALOG_CANCELLATION,
        TDF_CALLBACK_TIMER, TDF_POSITION_RELATIVE_TO_WINDOW, TDM_CLICK_BUTTON,
        TDM_SET_ELEMENT_TEXT, TDN_TIMER, TD_WARNING_ICON,
    },
    WindowsAndMessaging::{SendMessageW, IDNO, IDYES},
};

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub name: String,
    #[serde(default, rename = "schemaHash")]
    pub schema_hash: Option<String>,
    pub arguments: Map<String, Value>,
}

/// UTF-16 units the native confirmation can show in full. The signer keeps the
/// server part within `policy::DISPLAY_LIMIT`, leaving room for the call.
const CONFIRM_LIMIT: usize = 3500;

/// The exact text the user approves, `None` when no confirmation is needed.
/// Anything that cannot be shown completely and unambiguously is refused with a reason.
fn confirmation_text(
    server: &Server,
    call: &Option<Call>,
    has_token: bool,
) -> Result<Option<String>, String> {
    let target = match server {
        Server::Builtin => return Ok(None),
        Server::Http { url } => format!(
            "HTTPS 서버에 연결합니다.\n{url}\n{}",
            if has_token {
                "이 요청의 Bearer 토큰을 이 서버로 전송합니다."
            } else {
                "토큰은 전송하지 않습니다."
            }
        ),
        Server::Stdio { command, args, .. } => format!(
            "이 프로그램은 현재 Windows 사용자 권한으로 실행됩니다.\n{command}\n인수 {}",
            json!(args)
        ),
    };
    let action = match call {
        None => "도구 목록 조회".to_owned(),
        Some(c) => format!(
            "도구 실행  {}\n{}",
            json!(c.name),
            serde_json::to_string_pretty(&c.arguments).map_err(|_| "입력값 형식 오류")?
        ),
    };
    let msg = format!("{target}\n\n{action}");
    if msg
        .chars()
        .any(|c| crate::policy::hidden(c) || (c.is_control() && c != '\n'))
    {
        return Err("보이지 않는 문자나 방향 제어 문자가 있어 승인 창에 정확히 표시할 수 없습니다. 입력값을 확인하세요.".into());
    }
    let units = msg.encode_utf16().count();
    if units > CONFIRM_LIMIT {
        return Err(format!("승인 창에 전체 내용을 표시할 수 없어 실행하지 않았습니다. 표시 길이 {units}자, 한도 {CONFIRM_LIMIT}자입니다. 입력값을 줄이세요."));
    }
    Ok(Some(msg))
}

const APPROVAL_TTL: Duration = Duration::from_secs(120);
const DECLINED: &str = "실행을 취소했습니다.";
static PROMPT_OPEN: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub struct Confirmation(Arc<Pending>);
/// What a prompt says around its message, and who may take it back. An MCP
/// approval keeps the Yes and No buttons.
struct Wording<'a> {
    title: &'a str,
    heading: &'a str,
    buttons: Option<[&'a str; 2]>,
    halted: &'a (dyn Fn() -> bool + Sync),
}
struct Prompt<'a> {
    pending: &'a Pending,
    opened: std::time::Instant,
    shown: std::cell::Cell<u64>,
    halted: &'a (dyn Fn() -> bool + Sync),
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
fn remaining(seconds: u64) -> Vec<u16> {
    wide(&format!(
        "남은 시간 {}분 {:02}초   ·   응답하지 않으면 취소됩니다.",
        seconds / 60,
        seconds % 60
    ))
}
fn approval_valid(pending: &Pending, elapsed: Duration) -> Result<(), String> {
    if pending.cancelled.load(Ordering::SeqCst) {
        return Err("MCP_CANCELLED: 도구 호출 전에 취소했습니다.".into());
    }
    if elapsed >= APPROVAL_TTL {
        return Err(
            "MCP_CANCELLED: Windows 승인 시간 2분이 지나 도구를 실행하지 않았습니다.".into(),
        );
    }
    Ok(())
}

// This callback only handles messages delivered by this request's native dialog.
// Its data and pointers remain valid until TaskDialogIndirect returns.
unsafe extern "system" fn on_dialog(
    hwnd: windows_sys::Win32::Foundation::HWND,
    message: u32,
    _w: usize,
    _l: isize,
    data: isize,
) -> i32 {
    if message != TDN_TIMER as u32 || data == 0 {
        return 0;
    }
    let prompt = unsafe { &*(data as *const Prompt<'_>) };
    let elapsed = prompt.opened.elapsed();
    if approval_valid(prompt.pending, elapsed).is_err() || (prompt.halted)() {
        // Only decline. An approval is accepted exclusively from the user's Yes button.
        unsafe {
            SendMessageW(hwnd, TDM_CLICK_BUTTON as u32, IDNO as usize, 0);
        }
    } else {
        let seconds = APPROVAL_TTL.as_secs().saturating_sub(elapsed.as_secs());
        if prompt.shown.replace(seconds) != seconds {
            let next = remaining(seconds);
            unsafe {
                SendMessageW(
                    hwnd,
                    TDM_SET_ELEMENT_TEXT as u32,
                    TDE_FOOTER as usize,
                    next.as_ptr() as isize,
                );
            }
        }
    }
    0
}

impl Confirmation {
    /// One Windows approval at a time. The owner keeps it attached to this
    /// workspace without placing it above unrelated programs. Escape declines.
    pub fn confirm(
        &self,
        parent: isize,
        server: &Server,
        call: &Option<Call>,
        has_token: bool,
    ) -> Result<(), String> {
        let Some(msg) = confirmation_text(server, call, has_token)? else {
            return Ok(());
        };
        self.show_consent(parent, msg, call.is_some())
    }
    pub(crate) fn show_consent(
        &self,
        parent: isize,
        msg: String,
        executing: bool,
    ) -> Result<(), String> {
        let heading = if executing {
            "이 도구를 실행할까요?"
        } else {
            "이 서버에서 도구 목록을 가져올까요?"
        };
        let wording = Wording {
            title: "FACTOR · MCP 실행 확인",
            heading,
            buttons: None,
            halted: &|| false,
        };
        self.prompt(parent, msg, &wording)
    }
    /// The allow prompt of an automation run on a PC program: drawn and
    /// checked like an MCP approval, under its own wording and outside the
    /// MCP requests. `halted` turns true when the run is over before an
    /// answer, which closes the prompt.
    pub(crate) fn allow_run(
        parent: isize,
        name: &str,
        program: &str,
        steps: usize,
        scheduled: bool,
        halted: &(dyn Fn() -> bool + Sync),
    ) -> Allow {
        let (heading, msg) = run_wording(name, program, steps, scheduled);
        let wording = Wording {
            title: "FACTOR 자동화",
            heading: &heading,
            buttons: Some(["허용", "거부"]),
            halted,
        };
        match Self(Arc::default()).prompt(parent, msg, &wording) {
            Ok(()) => Allow::Yes,
            Err(e) if e == DECLINED => Allow::No,
            Err(_) => Allow::Unanswered,
        }
    }
    /// The allow prompt before an item is shared with Claude Code or Codex,
    /// drawn and checked like an MCP approval under its own wording.
    pub(crate) fn allow_share(parent: isize, heading: &str, msg: String) -> Allow {
        let wording = Wording {
            title: "FACTOR · AI 공급자 계정",
            heading,
            buttons: Some(["허용", "거부"]),
            halted: &|| false,
        };
        match Self(Arc::default()).prompt(parent, msg, &wording) {
            Ok(()) => Allow::Yes,
            Err(e) if e == DECLINED => Allow::No,
            Err(_) => Allow::Unanswered,
        }
    }
    /// Company registration is the native approval for subsequent signed
    /// read-only questions. Unrelated MCP servers keep their own prompts.
    pub(crate) fn allow_company(&self, parent: isize, msg: String) -> Result<(), String> {
        self.prompt(
            parent,
            msg,
            &Wording {
                title: "FACTOR · 기업 MCP 연결",
                heading: "연결 중 회사 자료 조회를 허용할까요?",
                buttons: Some(["연결 중 허용", "취소"]),
                halted: &|| false,
            },
        )
    }
    /// Bind the initial Claude data permission to the first live read.
    pub(crate) fn allow_data(
        &self,
        parent: isize,
        msg: String,
        halted: &(dyn Fn() -> bool + Sync),
    ) -> Allow {
        let wording = Wording {
            title: "FACTOR · Claude 데이터 조회",
            heading: "이 연결에서 Claude의 회사 데이터 조회를 허용할까요?",
            buttons: Some(["연결 중 허용", "거부"]),
            halted,
        };
        match self.prompt(parent, msg, &wording) {
            Ok(()) => Allow::Yes,
            Err(e) if e == DECLINED => Allow::No,
            Err(_) => Allow::Unanswered,
        }
    }
    fn prompt(&self, parent: isize, msg: String, wording: &Wording<'_>) -> Result<(), String> {
        // The heading is FACTOR's own and short: the whole allowance is the
        // message's, as `confirmation_text` counts it.
        if msg.encode_utf16().count() > CONFIRM_LIMIT
            || msg
                .chars()
                .chain(wording.heading.chars())
                .any(|c| crate::policy::hidden(c) || (c.is_control() && c != '\n'))
        {
            return Err("승인 창에 표시할 수 없는 요청입니다.".into());
        }
        let _only = PROMPT_OPEN
            .try_lock()
            .map_err(|_| "이미 열려 있는 Windows 승인 창에서 먼저 결정하세요.")?;
        approval_valid(&self.0, Duration::ZERO)?;
        if parent == 0 {
            return Err("승인 창을 열 수 없습니다. 도구를 실행하지 않았습니다.".into());
        }
        // DirectUI must not inherit the apartment or the message queue of a
        // reused Tokio worker. End this STA when its one dialog has closed.
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .name("factor-approval".into())
                .spawn_scoped(scope, || {
                    use windows_sys::Win32::System::Com::{
                        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
                    };
                    let hr = unsafe {
                        CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32)
                    };
                    if hr < 0 {
                        return Err("Windows 승인 환경을 준비하지 못해 실행하지 않았습니다.".into());
                    }
                    let result = self.show(parent, &msg, wording);
                    unsafe {
                        CoUninitialize();
                    }
                    result
                })
                .map_err(|_| "Windows 승인 창을 열 수 없습니다.")?
                .join()
                .map_err(|_| "승인 창이 예기치 않게 종료되었습니다.")?
        })
    }

    fn show(&self, parent: isize, message: &str, wording: &Wording<'_>) -> Result<(), String> {
        approval_valid(&self.0, Duration::ZERO)?;
        let prompt = Prompt {
            pending: &self.0,
            opened: std::time::Instant::now(),
            shown: std::cell::Cell::new(APPROVAL_TTL.as_secs()),
            halted: wording.halted,
        };
        let title = wide(wording.title);
        let heading = wide(wording.heading);
        let text = wide(message);
        let footer = remaining(APPROVAL_TTL.as_secs());
        // Captions of its own take the ids of Yes and No, so the timer and
        // the answer below read both kinds of prompt alike.
        let captions = wording.buttons.map(|names| names.map(wide));
        let buttons = captions.as_ref().map(|[yes, no]| {
            [(IDYES, yes), (IDNO, no)].map(|(id, caption)| TASKDIALOG_BUTTON {
                nButtonID: id,
                pszButtonText: caption.as_ptr(),
            })
        });
        let config = TASKDIALOGCONFIG {
            cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
            hwndParent: parent as _,
            dwFlags: TDF_ALLOW_DIALOG_CANCELLATION
                | TDF_POSITION_RELATIVE_TO_WINDOW
                | TDF_CALLBACK_TIMER,
            dwCommonButtons: if buttons.is_some() {
                0
            } else {
                TDCBF_YES_BUTTON | TDCBF_NO_BUTTON
            },
            cButtons: buttons.as_ref().map_or(0, |b| b.len() as u32),
            pButtons: buttons.as_ref().map_or(std::ptr::null(), |b| b.as_ptr()),
            nDefaultButton: IDNO,
            pszWindowTitle: title.as_ptr(),
            Anonymous1: TASKDIALOGCONFIG_0 {
                pszMainIcon: TD_WARNING_ICON,
            },
            pszMainInstruction: heading.as_ptr(),
            pszContent: text.as_ptr(),
            pszFooter: footer.as_ptr(),
            pfCallback: Some(on_dialog),
            lpCallbackData: (&prompt as *const Prompt<'_>) as isize,
            cxWidth: 310,
            ..Default::default()
        };
        let mut answer = IDNO;
        // Both the config and UTF-16 buffers are owned by this blocking call.
        let status = unsafe {
            TaskDialogIndirect(
                &config,
                &mut answer,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        approval_valid(&self.0, prompt.opened.elapsed())?;
        if status < 0 {
            return Err("Windows 승인 창을 표시하지 못해 실행하지 않았습니다.".into());
        }
        if answer != IDYES {
            return Err(DECLINED.into());
        }
        Ok(())
    }
}
/// How the allow prompt of an automation run ended. A prompt that could not
/// be shown, or that closed by itself, was not answered.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Allow {
    Yes,
    No,
    Unanswered,
}
fn run_wording(name: &str, program: &str, steps: usize, scheduled: bool) -> (String, String) {
    let start = if scheduled { "일정 실행\n" } else { "" };
    (
        format!("‘{name}’ 자동화 실행 허용"),
        format!("{start}대상: {program}\n단계 {steps}개 · 버튼 · 링크 · 메뉴를 대신 누름"),
    )
}

/// A JSON-RPC error is the server's definite answer. Only a missing answer is ambiguous.
fn call_error(e: rmcp::ServiceError) -> String {
    match e {
        rmcp::ServiceError::McpError(e) => {
            let text: String = e
                .message
                .chars()
                .filter(|c| !c.is_control() && !crate::policy::hidden(*c))
                .take(300)
                .collect();
            format!(
                "MCP_SERVER_ERROR: 서버가 요청을 거부하거나 오류를 반환했습니다 (코드 {}). {}",
                e.code.0,
                if text.trim().is_empty() {
                    "서버가 설명을 제공하지 않았습니다."
                } else {
                    text.trim()
                }
            )
        }
        _ => ambiguous("응답을 받지 못했습니다"),
    }
}
fn list_error(e: rmcp::ServiceError) -> String {
    match e {
        rmcp::ServiceError::ListPaginationExceeded { .. } => {
            "도구 목록이 너무 깁니다. 8쪽을 넘는 목록은 지원하지 않습니다.".into()
        }
        _ => "도구 목록을 받지 못했습니다.".into(),
    }
}

fn process(server: Server) -> Result<TokioChildProcess, String> {
    let mut cmd = match server {
        Server::Builtin => {
            let exe = std::env::current_exe().map_err(|_| "설치 위치를 찾지 못했습니다.")?;
            // libtest owns the command-line parser in the WebView fixture.
            // Run the companion built from the same sources for real stdio MCP.
            #[cfg(test)]
            let exe = if crate::factor_auth::TEST_PORT.get().is_some() {
                std::path::PathBuf::from(
                    std::env::var_os("FACTOR_TEST_BUILTIN_EXE")
                        .ok_or("Missing test application")?,
                )
            } else {
                exe
            };
            let mut c = Command::new(exe);
            c.arg("--production-mcp");
            c
        }
        Server::Stdio { command, args, .. } => {
            let mut c = Command::new(command);
            c.args(args);
            c
        }
        _ => return Err("전송 유형 오류".into()),
    };
    cmd.env_clear()
        .kill_on_drop(true)
        .creation_flags(0x08000000);
    for k in [
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "PATH",
    ] {
        if let Some(v) = std::env::var_os(k) {
            cmd.env(k, v);
        }
    }
    TokioChildProcess::builder(cmd)
        .stderr(Stdio::null())
        .max_line_length(1024 * 1024)
        .spawn()
        .map(|v| v.0)
        .map_err(|_| "MCP 프로그램을 시작하지 못했습니다.".into())
}
fn http_transport(
    client: reqwest::Client,
    url: String,
    token: Option<String>,
) -> StreamableHttpClientTransport<reqwest::Client> {
    let mut conf = StreamableHttpClientTransportConfig::with_uri(url)
        .max_sse_event_size(1048576)
        .max_json_response_size(1048576);
    if let Some(t) = token.filter(|s| !s.is_empty()) {
        conf = conf.auth_header(t)
    }
    StreamableHttpClientTransport::with_client(client, conf)
}
pub fn https_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "HTTPS 구성 오류".into())
}
/// Only the native company code supplies this guard, never the renderer.
/// Revalidate immediately before tools/call, after the network round trips
/// for initialization and discovery.
pub(crate) struct CompanyRead<'a> {
    pub thread: Option<String>,
    pub require_read_only: bool,
    pub validate: &'a (dyn Fn() -> Result<(), String> + Sync),
}
impl CompanyRead<'_> {
    pub(crate) fn check(&self, tool: &rmcp::model::Tool) -> Result<(), String> {
        let hints = tool.annotations.as_ref();
        let read_only = hints.and_then(|a| a.read_only_hint);
        if hints.and_then(|a| a.destructive_hint) == Some(true)
            || read_only == Some(false)
            || (self.require_read_only && read_only != Some(true))
        {
            return Err("기업 MCP 읽기 전용 권한을 확인할 수 없습니다.".into());
        }
        (self.validate)()
    }
}
enum Transport<'a> {
    Seohan(reqwest::Client, &'a (dyn Fn() -> Result<(), String> + Sync)),
    Company(reqwest::Client, CompanyRead<'a>),
}

// Per-call transport metadata, never a model argument or a user identity.
// Only the signed Report connection can receive a thread handle.
fn tool_params(c: Call, report_thread: Option<String>) -> CallToolRequestParams {
    let mut params = CallToolRequestParams::new(c.name).with_arguments(c.arguments);
    if let Some(id) = report_thread {
        params.meta = Some(
            Map::from_iter([("factor.io.kr/conversation".to_owned(), Value::String(id))]).into(),
        );
    }
    params
}
async fn execute(
    server: Server,
    call: Option<Call>,
    token: Option<String>,
    state: &Pending,
    started: impl FnOnce(),
    transport: Option<Transport<'_>>,
    deadline_secs: u64,
) -> Result<Value, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(deadline_secs);
    let (client, company, seohan) = match transport {
        Some(Transport::Company(client, guard)) => (Some(client), Some(guard), None),
        Some(Transport::Seohan(client, check)) => (Some(client), None, Some(check)),
        None => (None, None, None),
    };
    let session = guarded(state, deadline, async {
        // A cancellation during the native prompt must win before progress
        // is reported, just as it does before the transport is opened.
        started();
        match server {
            Server::Http { url } => {
                let client = match client {
                    Some(client) => client,
                    None => https_client()?,
                };
                ().serve(http_transport(client, url, token)).await
            }
            _ => ().serve(process(server)?).await,
        }
        .map_err(|_| "MCP 연결에 실패했습니다. 주소, 인증과 프로토콜을 확인하세요.".to_owned())
    })
    .await?;
    let result = guarded(state, deadline, async {
        let tools = session
            .list_all_tools_with_max_pages(8)
            .await
            .map_err(list_error)?
            .items;
        let value = if let Some(c) = call {
            let mut matching = tools.iter().filter(|t| t.name == c.name);
            let tool = matching.next().ok_or("서버가 제공하지 않는 도구입니다.")?;
            if matching.next().is_some() {
                return Err("이름이 같은 도구가 있어 실행할 수 없습니다.".into());
            }
            if let Some(expected) = &c.schema_hash {
                crate::agent_schema::check(&tool.input_schema, &c.arguments, expected)?;
            }
            if let Some(recheck) = seohan {
                crate::seohan::check_contract(&c.name, &json!(tool))?;
                recheck()?;
            }
            let report_thread = if let Some(guard) = company {
                guard.check(tool)?;
                guard.thread
            } else {
                None
            };
            if state.cancelled.load(Ordering::SeqCst) {
                return Err("MCP_CANCELLED: 도구 호출 전에 취소했습니다.".into());
            }
            state.sent.store(true, Ordering::SeqCst);
            let res = session
                .call_tool(tool_params(c, report_thread))
                .await
                .map_err(|err| match err {
                    rmcp::ServiceError::McpError(_) if seohan.is_some() => {
                        "서한 MCP가 조회를 거부했습니다. 조회 범위와 사용 권한을 확인하세요.".into()
                    }
                    err => call_error(err),
                })?;
            json!(res)
        } else {
            json!({"tools":tools})
        };
        if value.to_string().len() > 1048576 {
            return Err(if state.sent.load(Ordering::SeqCst) {
                ambiguous("응답이 1MB를 초과합니다")
            } else {
                "응답이 1MB를 초과합니다.".into()
            });
        }
        Ok(value)
    })
    .await;
    // The outcome is final before cleanup; neither cancellation nor cleanup timeout replaces it.
    preserve_result(result, session.cancel(), Duration::from_secs(2)).await
}

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};
use tokio::sync::Notify;
#[derive(Default)]
struct Pending {
    cancelled: AtomicBool,
    sent: AtomicBool,
    wake: Notify,
}
static PENDING: OnceLock<Mutex<HashMap<String, Arc<Pending>>>> = OnceLock::new();
fn registry() -> &'static Mutex<HashMap<String, Arc<Pending>>> {
    PENDING.get_or_init(Mutex::default)
}
fn ambiguous(reason: &str) -> String {
    format!("MCP_OUTCOME_UNKNOWN: {reason}. 서버에서 실행되었을 수 있습니다. 서버 기록을 확인하기 전에는 다시 실행하지 마세요. 대기 취소는 서버의 실행 중단 확인이 아닙니다.")
}
async fn guarded<T>(
    state: &Pending,
    deadline: tokio::time::Instant,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let cancelled = async {
        loop {
            let notified = state.wake.notified();
            if state.cancelled.load(Ordering::SeqCst) {
                break;
            }
            notified.await;
        }
    };
    tokio::select! {
        biased;
        _ = cancelled => Err(if state.sent.load(Ordering::SeqCst) { ambiguous("응답 대기를 취소했습니다") } else { "MCP_CANCELLED: 도구 호출 전에 취소했습니다.".into() }),
        result = work => result,
        _ = tokio::time::sleep_until(deadline) => Err(if state.sent.load(Ordering::SeqCst) { ambiguous("응답 제한 시간을 초과했습니다") } else { "MCP_TIMEOUT: 연결 또는 도구 조회 시간이 초과되었습니다. 연결 설정을 확인하세요.".into() }),
    }
}
async fn preserve_result<T, U>(
    result: T,
    cleanup: impl std::future::Future<Output = U>,
    limit: Duration,
) -> T {
    let _ = tokio::time::timeout(limit, cleanup).await;
    result
}
fn signal_cancel(state: &Pending) {
    state.cancelled.store(true, Ordering::SeqCst);
    state.wake.notify_one();
}
// Only the one workspace is allowed to register requests in this process.
pub fn cancel_workspace() -> bool {
    let entries = registry().lock().unwrap_or_else(|e| e.into_inner());
    for state in entries.values() {
        signal_cancel(state);
    }
    !entries.is_empty()
}
pub fn cancel(id: &str) -> bool {
    let entries = registry().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(state) = entries.get(id) {
        signal_cancel(state);
        true
    } else {
        false
    }
}
struct Registration(String);
impl Drop for Registration {
    fn drop(&mut self) {
        registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}
pub struct Request {
    _registration: Registration,
    state: Arc<Pending>,
}
impl Request {
    pub async fn login<T>(
        &self,
        work: impl std::future::Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        guarded(
            &self.state,
            tokio::time::Instant::now() + Duration::from_secs(120),
            work,
        )
        .await
        .map_err(|msg| {
            if msg.starts_with("MCP_TIMEOUT:") {
                "MCP_TIMEOUT: 서한 MCP 로그인 대기 시간이 지났습니다. 다시 요청하세요.".into()
            } else {
                msg
            }
        })
    }
    pub fn cancelled(&self) -> bool {
        self.state.cancelled.load(Ordering::SeqCst)
    }
    pub fn confirmation(&self) -> Confirmation {
        Confirmation(Arc::clone(&self.state))
    }

    pub async fn run(
        self,
        server: Server,
        call: Option<Call>,
        token: Option<String>,
        started: impl FnOnce(),
    ) -> Result<Value, String> {
        execute(server, call, token, &self.state, started, None, 25).await
    }
    pub(crate) async fn company(
        &self,
        client: reqwest::Client,
        server: Server,
        bearer: String,
        call: Option<Call>,
        started: impl FnOnce(),
    ) -> Result<Value, String> {
        self.company_in_thread(
            client,
            server,
            bearer,
            call,
            CompanyRead {
                thread: None,
                require_read_only: true,
                validate: &|| Ok(()),
            },
            started,
        )
        .await
    }
    pub(crate) async fn company_in_thread(
        &self,
        client: reqwest::Client,
        server: Server,
        bearer: String,
        call: Option<Call>,
        guard: CompanyRead<'_>,
        started: impl FnOnce(),
    ) -> Result<Value, String> {
        let deadline = if call.is_some() { 120 } else { 20 };
        execute(
            server,
            call,
            Some(bearer),
            &self.state,
            started,
            Some(Transport::Company(client, guard)),
            deadline,
        )
        .await
    }
    pub(crate) async fn run_field(
        self,
        server: Server,
        call: Call,
        started: impl FnOnce(),
    ) -> Result<Value, String> {
        // The operator may need to unlock the local collector during this one read.
        execute(server, Some(call), None, &self.state, started, None, 210).await
    }
    pub(crate) async fn field_chat(
        self,
        work: impl std::future::Future<Output = Result<Value, String>>,
    ) -> Result<Value, String> {
        guarded(
            &self.state,
            tokio::time::Instant::now() + Duration::from_secs(90),
            async {
                // Once the HTTP future is polled a user cancellation cannot
                // guarantee that the provider never received the request.
                self.state.sent.store(true, Ordering::SeqCst);
                work.await
            },
        )
        .await
    }
    // Registration proves that the signed server accepts this account and
    // offers the approved read schemas. It must never run a business tool.
    pub(crate) async fn verify_seohan(
        &self,
        client: reqwest::Client,
        server: Server,
        bearer: String,
        approved: &[String],
    ) -> Result<(), String> {
        let reply = execute(
            server,
            None,
            Some(bearer),
            &self.state,
            || {},
            Some(Transport::Seohan(client, &|| Ok(()))),
            18,
        )
        .await?;
        let missing = "승인된 지표 도구 목록을 확인하지 못했습니다.";
        let tools = reply["tools"].as_array().ok_or(missing)?;
        if approved.is_empty() {
            return Err(missing.into());
        }
        for name in approved {
            let mut entries = tools.iter().filter(|tool| tool["name"] == name.as_str());
            let tool = entries.next().ok_or(missing)?;
            if entries.next().is_some() {
                return Err(missing.into());
            }
            crate::seohan::check_contract(name, tool)?;
        }
        Ok(())
    }
    pub async fn run_seohan(
        self,
        client: reqwest::Client,
        server: Server,
        call: Call,
        bearer: String,
        validate: &(dyn Fn() -> Result<(), String> + Sync),
        started: impl FnOnce(),
    ) -> Result<Value, String> {
        let reply = execute(
            server,
            Some(call),
            Some(bearer),
            &self.state,
            started,
            Some(Transport::Seohan(client, validate)),
            25,
        )
        .await?;
        // Never pass through arbitrary text, raw errors, or resource links.
        if reply["isError"] == true {
            return Ok(json!({"isError":true}));
        }
        Ok(json!({"structuredContent":reply["structuredContent"]}))
    }
}
pub fn register(id: String) -> Result<Request, String> {
    if id.is_empty()
        || id.len() > 128
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("잘못된 요청 ID입니다.".into());
    }
    let state = Arc::new(Pending::default());
    {
        let mut entries = registry().lock().unwrap_or_else(|e| e.into_inner());
        if entries.contains_key(&id) {
            return Err("이미 실행 중인 요청 ID입니다.".into());
        }
        if entries.len() >= 32 {
            return Err("진행 중인 MCP 요청이 너무 많습니다. 완료 후 다시 시도하세요.".into());
        }
        entries.insert(id.clone(), state.clone());
    }
    Ok(Request {
        _registration: Registration(id),
        state,
    })
}
pub async fn run(
    server: Server,
    call: Option<Call>,
    token: Option<String>,
) -> Result<Value, String> {
    execute(server, call, token, &Pending::default(), || {}, None, 25).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_approval_expires_at_the_deadline_and_cancel_precedes_yes() {
        let pending = Pending::default();
        assert!(approval_valid(&pending, APPROVAL_TTL - Duration::from_millis(1)).is_ok());
        assert!(approval_valid(&pending, APPROVAL_TTL)
            .unwrap_err()
            .contains("2분"));
        signal_cancel(&pending);
        assert!(approval_valid(&pending, Duration::ZERO)
            .unwrap_err()
            .contains("호출 전에 취소"));
        assert!(approval_valid(&pending, APPROVAL_TTL)
            .unwrap_err()
            .contains("호출 전에 취소"));
    }
    #[tokio::test]
    async fn streamable_http_list_and_sse_call_use_one_bearer_and_session() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/mcp-http.mjs");
        let mut node = Command::new("node.exe")
            .arg(path)
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .creation_flags(0x08000000)
            .spawn()
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            let mut port = String::new();
            BufReader::new(node.stdout.take().unwrap())
                .read_line(&mut port)
                .await
                .unwrap();
            let port = port.trim().parse::<u16>().unwrap();
            let client = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();
            let t = http_transport(
                client,
                format!("http://127.0.0.1:{port}/mcp"),
                Some("only-for-loopback".into()),
            );
            let session = ().serve(t).await.unwrap();
            let tools = session
                .list_all_tools_with_max_pages(8)
                .await
                .unwrap()
                .items;
            let c = proposed_call();
            assert_eq!(tools[0].name, c.name);
            crate::agent_schema::check(
                &tools[0].input_schema,
                &c.arguments,
                c.schema_hash.as_deref().unwrap(),
            )
            .unwrap();
            let result = session
                .call_tool(CallToolRequestParams::new(c.name).with_arguments(c.arguments))
                .await
                .unwrap();
            assert_eq!(json!(result)["structuredContent"]["line"], 3);
            let _ = session.cancel().await;
        })
        .await
        .expect("local MCP HTTP test timed out");
        let _ = node.kill().await;
    }
    fn local_peer(mode: &str) -> Server {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/mcp-stdio.mjs");
        Server::Stdio {
            command: "node.exe".into(),
            args: vec![path.to_string_lossy().into_owned(), mode.into()],
            sha256: String::new(),
        }
    }
    fn proposed_call() -> Call {
        let data: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/read-proposal.json")).unwrap();
        let p = &data["proposal"]["payload"];
        Call {
            name: p["tool"].as_str().unwrap().into(),
            arguments: p["arguments"].as_object().unwrap().clone(),
            schema_hash: Some(p["schemaHash"].as_str().unwrap().into()),
        }
    }
    #[tokio::test]
    async fn real_stdio_negotiates_and_validates_the_shared_korean_schema() {
        let result = run(local_peer("ok"), Some(proposed_call()), None)
            .await
            .unwrap();
        assert_eq!(result["structuredContent"]["line"], 3);
        assert_eq!(result["content"][0]["text"], "서한 테스트");
        let mut c = proposed_call();
        c.schema_hash = Some("0".repeat(64));
        assert!(run(local_peer("ok"), Some(c), None)
            .await
            .unwrap_err()
            .contains("규격"));
        for (mode, reason) in [
            ("duplicate", "이름이 같은"),
            ("pages", "8쪽"),
            ("reject", "MCP_SERVER_ERROR"),
            ("drop", "MCP_OUTCOME_UNKNOWN"),
            ("huge", "MCP_OUTCOME_UNKNOWN"),
        ] {
            let err = run(local_peer(mode), Some(proposed_call()), None)
                .await
                .unwrap_err();
            assert!(err.contains(reason), "{mode} returned {err}");
        }
    }
    #[tokio::test]
    async fn real_stdio_cancellation_after_dispatch_never_claims_server_rollback() {
        let id = "fixture-dispatched";
        let req = register(id.into()).unwrap();
        let sent = req.state.clone();
        let running = tokio::spawn(req.run(local_peer("hold"), Some(proposed_call()), None, || {}));
        tokio::time::timeout(Duration::from_secs(6), async {
            while !sent.sent.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(15)).await
            }
        })
        .await
        .expect("stdio call did not start");
        assert!(cancel(id));
        let outcome = running.await.unwrap().unwrap_err();
        assert!(outcome.starts_with("MCP_OUTCOME_UNKNOWN"));
        assert!(!cancel(id));
    }
    #[tokio::test]
    async fn registry_cancels_exact_id_rejects_duplicates_and_cleans_up() {
        let id = "registry-unit-test".to_owned();
        let state = Arc::new(Pending::default());
        registry().lock().unwrap().insert(id.clone(), state.clone());
        let registration = Registration(id.clone());
        assert!(register(id.clone()).is_err());
        assert!(!cancel("different-unit-test"));
        assert!(cancel(&id));
        assert!(state.cancelled.load(Ordering::SeqCst));
        drop(registration);
        assert!(!cancel(&id));
    }
    #[tokio::test]
    async fn cancelled_before_native_confirmation_never_starts_a_server() {
        let id = "early-cancel-test";
        let req = register(id.to_string()).unwrap();
        assert!(cancel(id));
        let result = req
            .run(Server::Builtin, None, None, || {
                panic!("cancelled call reported as started")
            })
            .await
            .unwrap_err();
        assert!(result.starts_with("MCP_CANCELLED:"));
        assert!(!cancel(id));
    }
    fn call(arguments: Value) -> Option<Call> {
        Some(Call {
            name: "read".into(),
            schema_hash: None,
            arguments: arguments.as_object().unwrap().clone(),
        })
    }
    #[test]
    fn conversation_is_transport_metadata_only() {
        let id = "6bf7106e-cc76-4780-926b-7c280753d08c";
        let args = json!({"question":"전부 조회해줘"});
        let plain = json!(tool_params(call(args.clone()).unwrap(), None));
        assert!(plain.get("_meta").is_none());
        let threaded = json!(tool_params(call(args.clone()).unwrap(), Some(id.into())));
        assert_eq!(threaded["arguments"], args);
        assert_eq!(threaded["_meta"], json!({"factor.io.kr/conversation":id}));
        assert!(crate::factor_chat::valid_id(id));
        assert!(!crate::factor_chat::valid_id("not-a-conversation"));
    }
    #[test]
    fn confirmation_shows_exact_call_token_use_and_refuses_what_it_cannot_show() {
        let http = Server::Http {
            url: "https://example.org/mcp".into(),
        };
        assert_eq!(confirmation_text(&Server::Builtin, &None, false), Ok(None));
        let text = confirmation_text(&http, &call(json!({"line":"가","n":3})), true)
            .unwrap()
            .unwrap();
        for part in [
            "https://example.org/mcp",
            "Bearer 토큰을 이 서버로 전송",
            "\"read\"",
            "\"line\": \"가\"",
            "\"n\": 3",
        ] {
            assert!(text.contains(part), "{part}");
        }
        let without = confirmation_text(&http, &None, false).unwrap().unwrap();
        assert!(without.contains("토큰은 전송하지 않습니다") && without.contains("도구 목록 조회"));
        // Control characters stay visible as JSON escapes; invisible ones are refused.
        assert!(confirmation_text(&http, &call(json!({"a":"x\ny"})), false)
            .unwrap()
            .unwrap()
            .contains("x\\ny"));
        for hidden in [
            "\u{202e}", "\u{200f}", "\u{200b}", "\u{61c}", "\u{2028}", "\u{feff}",
        ] {
            let reason = confirmation_text(&http, &call(json!({"a":hidden})), false).unwrap_err();
            assert!(reason.contains("표시") && !reason.contains("취소"));
        }
        let long =
            confirmation_text(&http, &call(json!({"a":"가".repeat(3500)})), false).unwrap_err();
        assert!(long.contains("한도 3500자") && !long.contains("취소"));
        assert!(confirmation_text(&http, &call(json!({"a":"가".repeat(3000)})), false).is_ok());
    }
    #[test]
    fn an_automation_prompt_names_the_run_and_is_not_shown_when_it_cannot_be() {
        assert_eq!(
            run_wording("재고 조회", "사내 ERP", 12, false),
            (
                "‘재고 조회’ 자동화 실행 허용".to_string(),
                "대상: 사내 ERP\n단계 12개 · 버튼 · 링크 · 메뉴를 대신 누름".to_string()
            )
        );
        let scheduled = run_wording("재고 조회", "사내 ERP", 1, true).1;
        assert!(scheduled.starts_with("일정 실행\n대상: 사내 ERP\n단계 1개"));
        // Without an owner window, or with a name that hides a character,
        // nothing is drawn and nothing is allowed.
        let never = || false;
        for (parent, name) in [
            (0, "재고 조회"),
            (1, "재고\u{202e}조회"),
            (1, "재고\u{7}조회"),
        ] {
            let allow = Confirmation::allow_run(parent, name, "사내 ERP", 1, false, &never);
            assert_eq!(allow, Allow::Unanswered, "{parent}");
        }
        let long = "가".repeat(CONFIRM_LIMIT);
        let allow = Confirmation::allow_run(1, "재고 조회", &long, 1, false, &never);
        assert_eq!(allow, Allow::Unanswered);
    }

    #[test]
    fn an_approval_shows_a_message_of_the_whole_limit_beside_its_heading() {
        let refused = "승인 창에 표시할 수 없는 요청입니다.";
        let shown = |msg: String| Confirmation(Arc::default()).show_consent(0, msg, true);
        // Without an owner window nothing is drawn, but the message passed.
        let whole = shown("가".repeat(CONFIRM_LIMIT)).unwrap_err();
        assert_ne!(whole, refused);
        assert_eq!(shown("가".repeat(CONFIRM_LIMIT + 1)).unwrap_err(), refused);
    }

    #[test]
    fn largest_signed_program_still_leaves_room_for_a_call() {
        let args = vec!["x".repeat(crate::policy::DISPLAY_LIMIT - 20)];
        let server = Server::Stdio {
            command: "C:\\mcp.exe".into(),
            args,
            sha256: "a".repeat(64),
        };
        let text = confirmation_text(&server, &call(json!({"a":"가".repeat(1000)})), false)
            .unwrap()
            .unwrap();
        assert!(text.contains("C:\\mcp.exe") && text.contains("인수 [\"xxx"));
    }
    #[test]
    fn server_errors_are_definite_and_missing_answers_are_not() {
        let rejected = call_error(rmcp::ServiceError::McpError(
            rmcp::ErrorData::invalid_params("bad \u{202e}line\nid", None),
        ));
        assert!(rejected.starts_with("MCP_SERVER_ERROR:"));
        assert!(rejected.contains("-32602") && rejected.contains("bad lineid"));
        assert!(!rejected.contains("MCP_OUTCOME_UNKNOWN"));
        let long = call_error(rmcp::ServiceError::McpError(
            rmcp::ErrorData::internal_error("가".repeat(5000), None),
        ));
        assert!(long.chars().count() < 400);
        assert!(call_error(rmcp::ServiceError::TransportClosed).starts_with("MCP_OUTCOME_UNKNOWN"));
        assert!(
            call_error(rmcp::ServiceError::UnexpectedResponse).starts_with("MCP_OUTCOME_UNKNOWN")
        );
        assert!(
            list_error(rmcp::ServiceError::ListPaginationExceeded { max_pages: 8 }).contains("8쪽")
        );
        assert!(!list_error(rmcp::ServiceError::TransportClosed).contains("MCP_OUTCOME_UNKNOWN"));
    }
    #[tokio::test]
    async fn success_survives_slow_cleanup() {
        let value = preserve_result(
            Ok::<_, String>(json!({"ok":true})),
            std::future::pending::<()>(),
            Duration::from_millis(5),
        )
        .await;
        assert_eq!(value.unwrap()["ok"], true);
    }
    #[tokio::test]
    async fn cancellation_distinguishes_dispatch() {
        let state = Pending::default();
        state.cancelled.store(true, Ordering::SeqCst);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(1);
        assert!(guarded::<()>(&state, deadline, std::future::pending())
            .await
            .unwrap_err()
            .starts_with("MCP_CANCELLED"));
        state.sent.store(true, Ordering::SeqCst);
        assert!(guarded::<()>(&state, deadline, std::future::pending())
            .await
            .unwrap_err()
            .starts_with("MCP_OUTCOME_UNKNOWN"));
        assert!(!cancel("missing-request"));
    }
    #[tokio::test]
    async fn timeout_after_dispatch_is_ambiguous() {
        let state = Pending::default();
        state.sent.store(true, Ordering::SeqCst);
        assert!(
            guarded::<()>(&state, tokio::time::Instant::now(), std::future::pending())
                .await
                .unwrap_err()
                .starts_with("MCP_OUTCOME_UNKNOWN")
        );
    }
}

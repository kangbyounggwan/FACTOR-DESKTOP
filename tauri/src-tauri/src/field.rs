//! Optional sealed Seohan PC channel. No ports, no shared JWT signing key, and no
//! fallback from a rejected report login. Only the separately built PC app can use it.
use crate::{mcp, policy, profile, Profile, Server};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, State, Webview};
pub mod account;
use zeroize::{Zeroize, Zeroizing};

pub(crate) const ID: &str = "kr.io.factor.workspace.seohan.pc";
pub(crate) const PRODUCT: &str = "FACTOR Seohan PC";
const NOT_FIELD: &str = "서한 PC 전용 검증판에서만 사용할 수 있습니다.";
const LINK: &str = "이 Windows 계정에서 FACTOR Seohan Link를 연결하고 창을 열어 두세요.";
const REFUSED: &str = "현장 조회 요청의 종류와 기간을 확인하세요.";
const WORKER: &str = "FACTOR Seohan Data.exe";
const MODEL: &str = "claude-sonnet-4-6";
const URL: &str = "https://api.anthropic.com/v1/messages";
const SCHEMA: &str = "b72eb6f894f05a1cd056c596ab357686257347639a56a27a5e6ec63f438a0930";
const CHECK: &str = "Reply with OK only.";
pub fn check_package(expected: Option<String>) -> bool {
    let data = include_str!("../../dist/profile.json");
    if Some(hex::encode(Sha256::digest(data))) != expected {
        return false;
    }
    let Ok(p) = serde_json::from_str::<Profile>(data) else {
        return false;
    };
    let Ok(hash) = worker_hash(&p, data) else {
        return false;
    };
    let Ok((_, path)) = worker(hash.clone()) else {
        return false;
    };
    p.approved.is_empty() && p.policy_key.is_some() && policy::lock_program(&path, &hash).is_ok()
}
static ACTIVE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn worker_hash(p: &Profile, embedded: &str) -> Result<String, String> {
    if !p.verification
        || p.track != "seohan"
        || crate::site::endpoints(p).is_err()
        || p.identifier != ID
        || p.product != PRODUCT
    {
        return Err(NOT_FIELD.into());
    }
    let config: Value = serde_json::from_str(embedded).map_err(|_| NOT_FIELD)?;
    let hash = config["fieldDataSha256"].as_str().ok_or(NOT_FIELD)?;
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(NOT_FIELD.into());
    }
    Ok(hash.to_string())
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields, tag = "type", rename_all = "camelCase")]
pub enum Action {
    Read { tool: String, period: String },
    Workdays { queries: Vec<Workday> },
    CheckClaude,
    AskClaude { prompt: String },
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Workday {
    metric: String,
    date: String,
    line: String,
}

fn valid_day(s: &str, now: u64) -> bool {
    if s.len() != 10
        || !s.as_bytes().iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
        || s < "2026-08-10"
    {
        return false;
    }
    let y: u64 = s[0..4].parse().unwrap();
    let m: usize = s[5..7].parse().unwrap();
    let d: u64 = s[8..].parse().unwrap();
    let leap = |v: u64| v.is_multiple_of(4) && (!v.is_multiple_of(100) || v.is_multiple_of(400));
    let len = [
        31,
        if leap(y) { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=12).contains(&m) || !(1..=len[m - 1]).contains(&d) {
        return false;
    }
    let before = |v: u64| 365 * v + v / 4 - v / 100 + v / 400;
    let day = before(y - 1) - before(1969) + len[..m - 1].iter().sum::<u64>() + d - 1;
    day <= now.saturating_add(9 * 3600) / 86400
}
fn workdays_call(queries: &[Workday], now: u64) -> Result<mcp::Call, String> {
    if !(1..=3).contains(&queries.len()) {
        return Err(REFUSED.into());
    }
    let mut arguments = serde_json::Map::new();
    for (key, q) in ["first", "second", "third"].into_iter().zip(queries) {
        if !valid_day(&q.date, now)
            || !matches!(
                (q.metric.as_str(), q.line.as_str()),
                ("LMS_TARGET", "P91A" | "P91B") | ("SPC_NG", "P91A" | "P91B" | "P92C")
            )
        {
            return Err(REFUSED.into());
        }
        let value = json!(format!("{} {} {}", q.metric, q.date, q.line));
        if arguments.values().any(|v| *v == value) {
            return Err(REFUSED.into());
        }
        arguments.insert(key.to_owned(), value);
    }
    Ok(mcp::Call {
        name: "seohan_workday".into(),
        arguments,
        schema_hash: Some(
            "e413326bd161f53ab0224a773c3dac165a3c2516c8e9ade14ecd26de1b72f915".into(),
        ),
    })
}
fn read_call(tool: &str, period: &str) -> Result<mcp::Call, String> {
    if !matches!(period, "today" | "yesterday" | "latest")
        || !matches!(
            tool,
            "seohan_lms_target" | "seohan_spc_selfcheck" | "seohan_live_check"
        )
    {
        return Err(REFUSED.into());
    }
    Ok(mcp::Call {
        name: tool.into(),
        arguments: serde_json::Map::from_iter([("period".to_owned(), json!(period))]),
        schema_hash: Some(SCHEMA.into()),
    })
}
fn worker(hash: String) -> Result<(Server, PathBuf), String> {
    let path = std::env::current_exe()
        .map_err(|_| REFUSED)?
        .with_file_name(WORKER);
    let command = path.to_str().ok_or(REFUSED)?.to_owned();
    if !path.is_absolute() || path.is_symlink() || !path.is_file() {
        return Err("같은 폴더에 서한 데이터 모듈을 압축 해제하세요.".into());
    }
    Ok((
        Server::Stdio {
            command,
            args: vec!["--seohan-stdio".into()],
            sha256: hash,
        },
        path,
    ))
}

struct Lease {
    fingerprint: [u8; 32],
    key: Zeroizing<Vec<u8>>,
}

fn unpack(mut plain: Zeroizing<Vec<u8>>, fingerprint: [u8; 32], now: u64) -> Result<Lease, String> {
    if !(53..=503).contains(&plain.len()) {
        return Err(LINK.into());
    }
    let issued = u64::from_be_bytes(plain[0..8].try_into().unwrap());
    let expiry = u64::from_be_bytes(plain[8..16].try_into().unwrap());
    if issued > now.saturating_add(180)
        || issued.checked_add(8 * 3600) != Some(expiry)
        || expiry <= now
        || !plain[16..].starts_with(b"sk-ant-")
        || !plain[23..]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(LINK.into());
    }
    let key = Zeroizing::new(plain[16..].to_vec());
    plain.zeroize();
    Ok(Lease { fingerprint, key })
}

fn session() -> Result<Lease, String> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, LocalFree},
        Security::Cryptography::{
            CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
        System::Memory::{MapViewOfFile, OpenFileMappingW, UnmapViewOfFile, FILE_MAP_READ},
    };
    let name: Vec<_> = "Local\\FACTOR-Seohan-PC-v1\0".encode_utf16().collect();
    let mut image = [0u8; 4096];
    // Own the view only long enough to copy a bounded encrypted value. No page from
    // the mapping is treated as a trusted pointer, key, length, or credential.
    unsafe {
        let handle = OpenFileMappingW(FILE_MAP_READ, 0, name.as_ptr());
        if handle.is_null() {
            return Err(LINK.into());
        }
        let view = MapViewOfFile(handle, FILE_MAP_READ, 0, 0, image.len());
        CloseHandle(handle);
        if view.Value.is_null() {
            return Err(LINK.into());
        }
        std::ptr::copy_nonoverlapping(view.Value.cast::<u8>(), image.as_mut_ptr(), image.len());
        UnmapViewOfFile(view);
    }
    let n = u32::from_le_bytes(image[..4].try_into().unwrap()) as usize;
    if n == 0 || n > 4092 {
        return Err(LINK.into());
    }
    let payload = &mut image[4..4 + n];
    let fingerprint = Sha256::digest(&*payload).into();
    let input = CRYPT_INTEGER_BLOB {
        cbData: n as u32,
        pbData: payload.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let plain = unsafe {
        use std::ptr::{null, null_mut};
        if CryptUnprotectData(
            &input,
            null_mut(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        ) == 0
            || output.pbData.is_null()
        {
            return Err(LINK.into());
        }
        let raw = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let bytes = Zeroizing::new(raw.to_vec());
        raw.zeroize();
        LocalFree(output.pbData.cast());
        bytes
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| LINK)?
        .as_secs();
    unpack(plain, fingerprint, now)
}
fn recheck(expected: [u8; 32]) -> Result<Lease, String> {
    let active = session()?;
    if active.fingerprint != expected {
        return Err("연결 계정이 바뀌어 요청을 중단했습니다.".into());
    }
    Ok(active)
}

fn validate_text(prompt: &str) -> Result<(), String> {
    let low = prompt.to_ascii_lowercase();
    if prompt.trim().is_empty()
        || prompt.encode_utf16().count() > 2000
        || prompt
            .chars()
            .any(|c| policy::hidden(c) || (c.is_control() && c != '\n'))
        || [
            "lms",
            "spc",
            "sk-ant-",
            "password",
            "비밀번호",
            "토큰",
            "api_key",
            "bearer ",
            "secret",
            "db2",
            "eyj",
            "select ",
            "사번",
            "jdbc:",
        ]
        .iter()
        .any(|s| low.contains(s))
    {
        return Err("현장 자료와 인증 정보는 Claude에 보낼 수 없습니다. 일반 질문만 2,000자 안에 입력하세요.".into());
    }
    Ok(())
}

#[derive(Default)]
struct Answer {
    model_ok: bool,
    text: String,
    complete: bool,
    end_turn: bool,
    buffer: Vec<u8>,
}
impl Answer {
    fn feed(&mut self, bytes: &[u8], emit: &impl Fn(&str)) -> Result<(), String> {
        const FAIL: &str = "Claude 응답이 완전하지 않습니다.";
        self.buffer.extend_from_slice(bytes);
        if self.buffer.len() > 1024 * 1024 {
            return Err(FAIL.into());
        }
        while let Some(i) = self.buffer.iter().position(|b| *b == b'\n') {
            let line: Vec<_> = self.buffer.drain(..=i).collect();
            let Some(data) = line.strip_prefix(b"data:") else {
                continue;
            };
            let ev: Value = serde_json::from_slice(data).map_err(|_| FAIL)?;
            match ev["type"].as_str() {
                Some("message_start") if !self.model_ok && ev["message"]["model"] == MODEL => {
                    self.model_ok = true
                }
                Some("content_block_delta")
                    if self.model_ok && !self.complete && ev["delta"]["type"] == "text_delta" =>
                {
                    let chunk = ev["delta"]["text"].as_str().ok_or(FAIL)?;
                    if self.text.len() + chunk.len() > 131072 {
                        return Err(FAIL.into());
                    }
                    self.text.push_str(chunk);
                    emit(chunk);
                }
                Some("message_delta") => self.end_turn = ev["delta"]["stop_reason"] == "end_turn",
                Some("message_stop") if self.model_ok && self.end_turn => self.complete = true,
                Some("ping" | "content_block_stop" | "content_block_start") => (),
                _ => return Err(FAIL.into()),
            }
        }
        Ok(())
    }
    fn finish(self, probe: bool) -> Result<Value, String> {
        if !self.complete
            || !self.end_turn
            || self.text.trim().is_empty()
            || !self.buffer.iter().all(u8::is_ascii_whitespace)
            || (probe && self.text.trim() != "OK")
        {
            return Err("Claude 응답이 중간에 끊겼거나 완료를 확인하지 못했습니다.".into());
        }
        let text = if probe {
            "Claude Sonnet 4.6 · HTTP 200 · OK · 응답 완료".to_owned()
        } else {
            self.text
        };
        Ok(json!({"content":[{"type":"text","text":text}],"isError":false}))
    }
}
fn chat_body(prompt: &str, probe: bool) -> Value {
    json!({"model":MODEL,"max_tokens":if probe{8}else{1600},"stream":true,
        "messages":[{"role":"user","content":prompt}]})
}
async fn claude(
    lease: Lease,
    prompt: &str,
    probe: bool,
    events: &Channel<Value>,
) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(85))
        .build()
        .map_err(|_| "Claude HTTPS 연결을 준비할 수 없습니다.")?;
    let mut header = reqwest::header::HeaderValue::from_bytes(&lease.key).map_err(|_| LINK)?;
    header.set_sensitive(true);
    drop(lease);
    let _ = events.send(json!({"stage":"claude"}));
    let mut response = client
        .post(URL)
        .header("anthropic-version", "2023-06-01")
        .header("x-api-key", header)
        .header("Content-Type", "application/json")
        .body(chat_body(prompt, probe).to_string())
        .send()
        .await
        .map_err(|_| "Claude에 연결하지 못했습니다. 인터넷 연결을 확인하세요.")?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "Claude 요청이 거부됐습니다. HTTP {}",
            response.status().as_u16()
        ));
    }
    let mut answer = Answer::default();
    let emit = |text: &str| {
        if !probe {
            let _ = events.send(json!({"delta":text}));
        }
    };
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|_| "Claude 연결이 중단됐습니다.")?
    {
        answer.feed(&bytes, &emit)?;
    }
    answer.finish(probe)
}

#[tauri::command]
pub async fn field_request(
    window: Webview,
    challenge: State<'_, account::Challenge>,
    relay: State<'_, crate::relay::Relay>,
    generation: u64,
    request_id: String,
    action: Action,
    events: Channel<Value>,
) -> Result<Value, String> {
    let hash = worker_hash(&profile(&window)?, include_str!("../../dist/profile.json"))?;
    let _active = ACTIVE
        .try_lock()
        .map_err(|_| "진행 중인 현장 요청을 먼저 마쳐 주세요.")?;
    relay.check(generation)?;
    let fingerprint = session()?.fingerprint;
    let request = mcp::register(request_id)?;
    let approval = request.confirmation();
    let parent = window
        .window()
        .hwnd()
        .map_err(|_| "업무 창을 찾을 수 없습니다.")?
        .0 as isize;
    let call = match &action {
        Action::Read { tool, period } => Some(read_call(tool, period)?),
        Action::Workdays { queries } => Some(workdays_call(
            queries,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| REFUSED)?
                .as_secs(),
        )?),
        _ => None,
    };
    if let Some(call) = call {
        let (server, path) = worker(hash.clone())?;
        let target = server.clone();
        let shown = call.clone();
        let file = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let file = policy::lock_program(&path, &hash)?;
            approval.confirm(parent, &target, &Some(shown), false)?;
            Ok(file)
        })
        .await
        .map_err(|_| REFUSED)??;
        recheck(fingerprint)?;
        challenge.validate(&window, &relay, generation).await?;
        recheck(fingerprint)?;
        let response = request
            .run_field(server, call, || {
                let _ = events.send(json!({"stage":"collector"}));
            })
            .await;
        drop(file);
        relay.check(generation)?;
        recheck(fingerprint)?;
        return response;
    }
    let probe = matches!(action, Action::CheckClaude);
    let prompt = match action {
        Action::AskClaude { prompt } => prompt,
        _ => CHECK.into(),
    };
    validate_text(&prompt)?;
    let info=format!("Claude Sonnet 4.6 · 이번 질문만 전송\n{URL}\n\n이 PC의 연결 키로 인증합니다. 이전 대화와 원천 조회 결과는 첨부하지 않습니다.\n\n{}",json!(&prompt));
    tauri::async_runtime::spawn_blocking(move || approval.show_consent(parent, info, true))
        .await
        .map_err(|_| REFUSED)??;
    challenge.validate(&window, &relay, generation).await?;
    let lease = recheck(fingerprint)?;
    let result = request
        .field_chat(claude(lease, &prompt, probe, &events))
        .await?;
    relay.check(generation)?;
    recheck(fingerprint)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_complete_scoped_requests_reach_the_worker() {
        let now = 1_797_210_000;
        assert!(valid_day("2026-11-25", now));
        for s in [
            "2026-02-29",
            "2026-11-31",
            "2026-11-25 ",
            "2026-08-09",
            "2027-01-01",
            "2026-00-01",
            "2026-09-00",
            "가나다x",
        ] {
            assert!(!valid_day(s, now));
        }
        let q = |metric: &str, line: &str| Workday {
            metric: metric.into(),
            date: "2026-11-25".into(),
            line: line.into(),
        };
        let lms = || q("LMS_TARGET", "P91A");
        let spc = || q("SPC_NG", "P92C");
        let call = workdays_call(&[lms(), spc()], now).unwrap();
        assert_eq!(call.arguments["second"], "SPC_NG 2026-11-25 P92C");
        assert_eq!(call.arguments.len(), 2);
        for invalid in [
            vec![],
            vec![spc(), spc()],
            vec![q("LMS_TARGET", "P92C")],
            vec![q("SPC_NG", "P92X")],
            vec![q("sql", "P91A")],
            vec![spc(), lms(), lms(), lms()],
        ] {
            assert!(workdays_call(&invalid, now).is_err());
        }
    }
    #[tokio::test]
    #[ignore = "run on a development PC with the actual packaged data worker, without a pairing"]
    async fn actual_stdio_refuses_unpaired() {
        assert!(session().is_err());
        let command =
            std::env::var("FACTOR_TEST_FIELD_BINARY").expect("explicit packaged fixture path");
        let reply = mcp::run(
            Server::Stdio {
                command,
                args: vec!["--seohan-stdio".into()],
                sha256: String::new(),
            },
            Some(read_call("seohan_live_check", "latest").unwrap()),
            None,
        )
        .await
        .unwrap();
        assert_eq!(reply["isError"], true);
        for source in ["lms", "spc"] {
            assert_eq!(
                reply["structuredContent"]["sources"][source]["status"],
                "denied"
            );
        }
    }
    #[test]
    fn isolated_from_other_profiles() {
        let mut p = Profile::load(std::path::Path::new("."));
        let cfg = json!({"fieldDataSha256":"a".repeat(64)}).to_string();
        p.identifier = ID.into();
        p.product = PRODUCT.into();
        p.track = "seohan".into();
        p.site = true;
        p.verification = true;
        let preset: crate::network::Endpoints =
            serde_json::from_str(include_str!("../../profiles/seohan.site.json")).unwrap();
        preset.apply(&mut p);
        p.api = Some(crate::site::REPORT.into());
        p.chat = Some(crate::site::CHAT.into());
        assert!(worker_hash(&p, &cfg).is_ok());
        assert!(worker_hash(&p, "{}").is_err());
        p.site = false;
        assert!(worker_hash(&p, &cfg).is_err());
        p.site = true;
        p.track = "cloud".into();
        assert!(worker_hash(&p, &cfg).is_err());
        p.track = "seohan".into();
        p.identifier = "kr.io.factor.workspace.seohan.verify".into();
        assert!(worker_hash(&p, &cfg).is_err());
    }
    #[test]
    fn lifetime_and_scope() {
        let mut b = Vec::from(42u64.to_be_bytes());
        b.extend_from_slice(&(42u64 + 28800).to_be_bytes());
        b.extend_from_slice(b"sk-ant-test-only-00000000000000000000000000000000");
        assert!(unpack(Zeroizing::new(b.clone()), [0; 32], 42).is_ok());
        assert!(unpack(Zeroizing::new(b.clone()), [0; 32], 42 + 28800).is_err());
        b[16] = 0;
        assert!(unpack(Zeroizing::new(b), [0; 32], 42).is_err());
        for v in [
            "lms",
            "SPC",
            "select 1",
            "sk-ant-sample",
            "a\u{200b}b",
            "비밀번호",
            "",
        ] {
            assert!(validate_text(v).is_err())
        }
        assert!(validate_text("안녕하세요").is_ok());
        assert!(serde_json::from_value::<Action>(
            json!({"type":"read","tool":"seohan_lms_target","period":"latest","url":"x"})
        )
        .is_err());
        assert!(read_call("seohan_live_check", "latest").is_ok());
        assert!(read_call("sql", "latest").is_err());
        assert!(read_call("seohan_spc_selfcheck", "year").is_err());
        assert_eq!(
            chat_body(CHECK, true)["messages"],
            json!([{"role":"user","content":CHECK}])
        );
    }
    #[test]
    fn requires_terminal_event_and_valid_model() {
        let f = format!(
            "data: {}\r\n\r\ndata: {}\n\ndata: {}\n\n",
            json!({"type":"message_start","message":{"model":MODEL}}),
            json!({"type":"content_block_delta","delta":{"type":"text_delta","text":"확인"}}),
            json!({"type":"message_delta","delta":{"stop_reason":"end_turn"}})
        );
        let mut a = Answer::default();
        for buf in f.as_bytes().chunks(1) {
            a.feed(buf, &|_| {}).unwrap();
        }
        assert!(!a.complete);
        assert_eq!(a.text, "확인");
        a.feed(b"data: {\"type\":\"message_stop\"}\n\n", &|_| {})
            .unwrap();
        assert_eq!(a.finish(false).unwrap()["content"][0]["text"], "확인");
        let mut b = Answer::default();
        b.feed(f.as_bytes(), &|_| {}).unwrap();
        assert!(b.finish(false).is_err());
        assert!(Answer::default()
            .feed(f.replace(MODEL, "other").as_bytes(), &|_| {})
            .is_err());
    }
}

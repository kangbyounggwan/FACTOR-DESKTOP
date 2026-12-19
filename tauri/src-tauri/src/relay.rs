//! The report window owns login, not executable tools. Only the local workspace
//! may subscribe. Ignore late replies after cancellation, logout or navigation.
//! Chat commands here are synchronous on purpose: Tauri runs them in arrival order,
//! so identity, reply, cancel and submit transitions cannot overtake each other.
pub(crate) mod photos;
pub mod plugins;
mod transcript;
use crate::{network, profile};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{ipc::Channel, Manager, Webview};

#[derive(Default)]
struct State {
    sink: Option<Channel<Value>>,
    signed_in: bool,
    generation: u64,
    binding: Option<String>,
    schedule_key: Option<String>,
    pending: Option<String>,
    transcript: transcript::Transcript,
    photos: photos::Photos,
    report_photos: photos::Photos,
    plugins: plugins::Mailboxes,
    logins: plugins::PendingLogins,
    bytes: usize,
    /// The report page announced its listeners (ready or identity event).
    ready: bool,
    seq: u64,
    /// Latest requested SPA path, kept until the page acknowledges it.
    route: Option<(String, &'static str)>,
}
const ROUTES: [&str; 4] = ["/", "/history", "/generate", "/ontology"];
fn dispatch(name: &str, detail: Value) -> String {
    format!("window.dispatchEvent(new CustomEvent('{name}',{{detail:{detail}}}));")
}
#[derive(Default)]
pub struct Relay(Mutex<State>);

impl State {
    fn reconnect(&mut self) -> Option<String> {
        // The old renderer and its callback are gone. Invalidate outstanding
        // approvals while keeping the live report page and its login binding.
        self.generation += 1;
        self.photos = Default::default();
        self.report_photos = Default::default();
        self.plugins.clear();
        self.logins.clear();
        if self.signed_in
            && self.binding.is_some()
            && self.pending.is_some()
            && self.transcript.admitted
        {
            // Same report renderer and still-running, sequenced v3 turn. A new
            // workspace may see the sealed answer, never its old tool action.
            self.transcript.reattached = true;
            self.transcript.policy.clear();
            return None;
        }
        self.bytes = 0;
        self.transcript = Default::default();
        self.pending.take()
    }
    fn emit(&self, v: Value) {
        if let Some(sink) = &self.sink {
            let _ = sink.send(v);
        }
    }
    fn identity(&mut self, value: bool) {
        if !value {
            self.binding = None;
            self.photos = Default::default();
            self.report_photos = Default::default();
            self.transcript = Default::default();
            self.schedule_key = None;
            self.plugins.clear();
            self.logins.clear();
        }
        if self.signed_in != value {
            self.generation += 1;
            self.pending = None;
            self.signed_in = value;
        }
        self.emit(json!({"type":"identity","signedIn":value,"generation":self.generation}));
    }
    fn closed(&mut self) {
        self.identity(false);
        self.ready = false;
        self.route = None;
        self.emit(json!({"type":"closed"}));
    }
    /// Script for the newest unacknowledged path, once the page can receive it.
    fn delivery(&self) -> Option<String> {
        if !self.ready {
            return None;
        }
        self.route
            .as_ref()
            .map(|(seq, path)| dispatch("factor:navigate", json!({"seq":seq,"path":path})))
    }
    fn queue(&mut self, path: &str) -> Result<Option<String>, String> {
        let path = ROUTES
            .iter()
            .find(|r| **r == path)
            .ok_or("지원하지 않는 메뉴입니다.")?;
        self.seq += 1;
        self.route = Some((self.seq.to_string(), *path));
        Ok(self.delivery())
    }
    /// Page lifecycle events. A reloaded page says ready again and receives any
    /// path the previous document did not acknowledge.
    fn page(&mut self, kind: &str, id: Option<&str>) -> Option<String> {
        if kind == "ready" {
            self.ready = true;
            return self.delivery();
        }
        if self
            .route
            .as_ref()
            .is_some_and(|(seq, _)| Some(seq.as_str()) == id)
        {
            self.route = None;
        }
        None
    }
    /// Returns the request ID the report page must stop streaming, if any.
    fn update(&mut self, event: Event) -> Result<Option<String>, String> {
        let kind = event.kind.as_str();
        if kind == "identity" {
            let signed_in = event.signed_in.ok_or("로그인 상태 오류")?;
            if signed_in {
                let binding = event
                    .binding
                    .filter(|s| {
                        s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                    })
                    .ok_or("세션 식별 오류")?;
                let key = event
                    .schedule_key
                    .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()));
                if self.signed_in
                    && (self.binding.as_ref() != Some(&binding) || self.schedule_key != key)
                {
                    self.identity(false);
                }
                self.binding = Some(binding);
                self.schedule_key = key;
            }
            self.identity(signed_in);
            return Ok(None);
        }
        let id = event.id.clone().ok_or("질문 번호 오류")?;
        if kind == "claim" {
            if self.signed_in && self.binding.is_some() && self.binding == event.binding {
                self.transcript
                    .resolve(&id, event.text.as_deref() == Some("granted"));
            }
            return Ok(None);
        }
        if kind == "plugin" {
            self.deliver_plugin(&id, event.binding.as_deref(), event.text);
            return Ok(None);
        }
        if !self.signed_in || self.pending.as_ref() != Some(&id) {
            return Ok(None);
        }
        if event.binding.is_none() || event.binding != self.binding {
            return Err("세션 식별 오류".into());
        }
        let text = event.text.as_deref().unwrap_or("");
        let limit = match kind {
            "proposal" => 65536,
            "delta" => 131072,
            "progress"
                if matches!(
                    text,
                    "request"
                        | "headers"
                        | "admitted"
                        | "bytes"
                        | "retry"
                        | "interpret"
                        | "lookup"
                        | "results"
                        | "compose"
                        | "card"
                ) =>
            {
                16
            }
            // Activity is a display-only trace. It never enters the sealed tool proposal.
            "activity" => 512,
            "step" | "error" | "conversation" => 1024,
            "reset" if text == "prose" => 5,
            "done" | "cancelled" | "reset" => 0,
            _ => return Err("알 수 없는 응답입니다.".into()),
        };
        self.bytes = self.bytes.saturating_add(text.len() + 16);
        if text.len() > limit || self.bytes > 2 * 1024 * 1024 {
            self.pending = None;
            let receipt =
                self.transcript
                    .reject(&id, self.generation, "응답 크기 제한을 초과했습니다.");
            self.emit(receipt);
            return Ok(Some(id));
        }
        let packet = match self.transcript.push(&event, self.generation) {
            Ok(Some(packet)) => packet,
            Ok(None) => return Ok(None),
            Err(reason) => {
                self.pending = None;
                let receipt = self.transcript.reject(&id, self.generation, &reason);
                self.emit(receipt);
                return Ok(Some(id));
            }
        };
        if matches!(kind, "done" | "cancelled" | "error") {
            self.pending = None
        }
        if kind == "done" && packet["verified"] == true {
            if let Some(preview) = packet["preview"].as_str() {
                self.photos.remember(preview);
            }
        }
        self.emit(packet);
        Ok(None)
    }
}
impl Relay {
    pub fn epoch(&self) -> Result<u64, String> {
        self.0
            .lock()
            .map(|s| s.generation)
            .map_err(|_| "세션을 확인할 수 없습니다.".into())
    }
    // A signed-in request must match this session. Never fall back to the
    // shared Windows profile when the report did not supply an employee key.
    pub fn schedule_partition(&self, generation: Option<u64>) -> Result<Option<String>, String> {
        let s = self.0.lock().map_err(|_| "세션 오류")?;
        match (s.signed_in, generation) {
            (false, None) => Ok(None),
            (true, Some(g)) if g == s.generation => s
                .schedule_key
                .clone()
                .map(Some)
                .ok_or_else(|| "TODAY_IDENTITY".to_string()),
            _ => Err("로그인 상태가 변경되었습니다.".into()),
        }
    }
    pub fn signed_in(&self) -> bool {
        self.0.lock().map(|s| s.signed_in).unwrap_or(true)
    }
    pub fn closed(&self) {
        if let Ok(mut s) = self.0.lock() {
            s.closed();
        }
    }
    /// Moves an already-created report window to an allowed SPA path without a
    /// reload. Before the page is ready the path is queued; the newest wins.
    pub fn navigate(&self, window: &Webview, path: &str) -> Result<(), String> {
        let script = self.0.lock().map_err(|_| "세션 오류")?.queue(path)?;
        match script {
            Some(script) => window.eval(script).map_err(|_| "메뉴 이동 오류".into()),
            None => Ok(()),
        }
    }
    pub fn show_document(&self, window: &Webview, id: &str, generation: u64) -> Result<(), String> {
        let script = {
            let mut state = self.0.lock().map_err(|_| "세션 오류")?;
            if !state.ready
                || !state.signed_in
                || generation != state.generation
                || state.binding.is_none()
                || id.len() != 32
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err("현재 로그인으로 열 수 있는 대화 보고서인지 확인하세요.".into());
            }
            state.route = None;
            dispatch("factor:document", json!({"id":id,"binding":state.binding}))
        };
        window
            .eval(script)
            .map_err(|_| "대화 보고서를 열지 못했습니다.".into())
    }
    pub fn check(&self, generation: u64) -> Result<(), String> {
        let s = self.0.lock().map_err(|_| "세션 오류")?;
        if s.signed_in && generation == s.generation {
            Ok(())
        } else {
            Err("로그인 상태가 변경되었습니다.".into())
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    #[serde(rename = "type")]
    kind: String,
    id: Option<String>,
    text: Option<String>,
    signed_in: Option<bool>,
    binding: Option<String>,
    schedule_key: Option<String>,
    from: Option<u64>,
    through: Option<u64>,
    snapshot: Option<[String; 3]>,
    preview: Option<String>,
    seal: Option<String>,
}
#[tauri::command]
pub fn subscribe_report(window: Webview, sink: Channel<Value>) -> Result<(), String> {
    profile(&window)?;
    if let Some(view) = window.get_webview("report") {
        let _ = view.hide();
    }
    let relay = window.state::<Relay>();
    let stale = {
        let mut s = relay.0.lock().map_err(|_| "세션 오류")?;
        let resuming = s.sink.replace(sink).is_some();
        let stale = if resuming { s.reconnect() } else { None };
        let interrupted_mcp = resuming && crate::mcp::cancel_workspace();
        let active = s.signed_in;
        s.identity(active);
        if resuming && s.transcript.reattached && s.pending.is_some() {
            s.emit(json!({"type":"reattach","id":s.pending,"generation":s.generation}));
        }
        if interrupted_mcp || stale.is_some() {
            s.emit(json!({"type":"interrupted","text": if interrupted_mcp {
                "업무 화면을 다시 불러와 이전 요청 대기를 중단했습니다. 도구를 다시 실행하기 전에 서버 기록을 확인하세요."
            } else {
                "업무 화면을 다시 불러와 이전 질문의 응답 대기를 중단했습니다."
            }}));
        }
        stale
    };
    if let (Some(id), Some(report)) = (stale, window.get_webview("report")) {
        let _ = report.eval(dispatch("factor:cancel", json!({"id":id})));
    }
    Ok(())
}
#[tauri::command]
pub fn report_event(window: Webview, event: Event) -> Result<(), String> {
    window
        .state::<crate::factor_auth::Accounts>()
        .generation()?;
    if window.label() != "report"
        || window.window().label() != "workspace"
        || window
            .url()
            .map_err(|_| "리포트 주소 오류")?
            .origin()
            .ascii_serialization()
            != network::ORIGIN
    {
        return Err("리포트 화면 전용입니다.".into());
    }
    if event.kind == "focus" {
        let w = window
            .get_webview("workspace")
            .ok_or("업무 공간이 닫혔습니다.")?;
        w.window().unminimize().map_err(|_| "창 복원 오류")?;
        w.eval("window.dispatchEvent(new Event('factor:workspace'))")
            .map_err(|_| "화면 이동 오류")?;
        return w.set_focus().map_err(|_| "창 전환 오류".into());
    }
    let page = matches!(event.kind.as_str(), "ready" | "navigated");
    let identity = event.kind == "identity";
    let relay = window.state::<Relay>();
    let ((script, result), ended_session) = {
        let mut s = relay.0.lock().map_err(|_| "세션 오류")?;
        let previous = s.signed_in.then_some(s.generation);
        let action = if page {
            (s.page(&event.kind, event.id.as_deref()), Ok(()))
        } else {
            match s.update(event) {
                // Oversized reply: stop the upstream stream too, not only the display.
                Ok(Some(id)) => (Some(dispatch("factor:cancel", json!({"id":id}))), Ok(())),
                Ok(None) if identity && !s.ready => {
                    s.ready = true;
                    (s.delivery(), Ok(()))
                }
                Ok(None) => (None, Ok(())),
                Err(e) => (None, Err(e)),
            }
        };
        (action, previous.is_some_and(|g| g != s.generation))
    };
    // Do not destroy child windows while holding the relay mutex.
    if ended_session {
        crate::close_documents(window.app_handle());
    }
    if let Some(script) = script {
        let _ = window.eval(script);
    }
    result
}
#[tauri::command]
pub fn submit_chat(
    window: Webview,
    id: String,
    question: String,
    conversation_id: Option<String>,
    generation: u64,
) -> Result<(), String> {
    let p = profile(&window)?;
    if p.track != "seohan"
        || p.api.is_none()
        || id.is_empty()
        || id.len() > 128
        || question.trim().is_empty()
        || question.encode_utf16().count() > 4000
        || conversation_id.as_ref().is_some_and(|c| c.len() > 256)
    {
        return Err("질문 또는 서버 설정을 확인하세요.".into());
    }
    let report = window
        .get_webview("report")
        .ok_or("리포트 대화를 다시 열어 주세요.")?;
    let relay = window.state::<Relay>();
    let binding = {
        let mut s = relay.0.lock().map_err(|_| "세션 오류")?;
        if s.generation != generation || !s.signed_in || s.pending.is_some() {
            return Err("로그인 또는 기존 질문 상태를 확인하세요.".into());
        }
        let binding = s.binding.clone().ok_or("로그인 상태를 확인하세요.")?;
        s.pending = Some(id.clone());
        s.transcript = Default::default();
        s.transcript.policy = transcript::policy_epoch(&p);
        s.bytes = 0;
        binding
    };
    let detail =
        json!({"id":id,"question":question,"conversationId":conversation_id,"binding":binding});
    if report.eval(dispatch("factor:chat", detail)).is_err() {
        let mut s = relay.0.lock().map_err(|_| "세션 오류")?;
        if s.pending.as_ref() == Some(&id) {
            s.pending = None;
        }
        return Err("질문 전송에 실패했습니다.".into());
    }
    Ok(())
}
/// Terminal delivery is pullable even if the Channel lost its final push.
#[tauri::command]
pub fn chat_receipt(window: Webview, id: String, generation: u64) -> Result<Option<Value>, String> {
    profile(&window)?;
    let relay = window.state::<Relay>();
    let script = {
        let s = relay.0.lock().map_err(|_| "세션 오류")?;
        if !s.signed_in || generation != s.generation {
            return Err("세션이 변경되었습니다.".into());
        }
        if let Some(receipt) = s.transcript.receipt.as_ref().filter(|r| r["id"] == id) {
            return Ok(Some(receipt.clone()));
        }
        if s.pending.as_ref() != Some(&id) {
            return Ok(None);
        }
        dispatch("factor:receipt", json!({"id":id,"binding":s.binding}))
    };
    if let Some(report) = window.get_webview("report") {
        let _ = report.eval(script);
    }
    Ok(None)
}
#[tauri::command]
pub fn stop_chat(window: Webview, id: String) -> Result<(), String> {
    profile(&window)?;
    {
        let relay = window.state::<Relay>();
        let mut s = relay.0.lock().map_err(|_| "세션 오류")?;
        if s.pending.as_ref() != Some(&id) {
            return Ok(());
        }
        s.pending = None;
        s.transcript = Default::default();
    }
    if let Some(w) = window.get_webview("report") {
        let _ = w.eval(dispatch("factor:cancel", json!({"id":id})));
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn renderer_replacement_discards_the_pending_turn_but_keeps_the_report_binding() {
        let mut s = State {
            signed_in: true,
            binding: Some(A.into()),
            generation: 4,
            pending: Some("old".into()),
            bytes: 4096,
            ..State::default()
        };
        assert_eq!(s.reconnect().as_deref(), Some("old"));
        assert_eq!(s.generation, 5);
        assert!(s.signed_in && s.pending.is_none() && s.bytes == 0);
        assert_eq!(s.binding.as_deref(), Some(A));
        s.pending = Some("new".into());
        s.update(event(json!({"type":"done","id":"old"}))).unwrap();
        assert_eq!(s.pending.as_deref(), Some("new"));
    }
    #[test]
    fn logout_and_late_events() {
        let mut s = State::default();
        s.identity(true);
        let old = s.generation;
        s.pending = Some("first".into());
        s.identity(false);
        assert!(s.pending.is_none());
        s.identity(true);
        assert_ne!(old, s.generation);
        s.binding = Some(A.into());
        s.pending = Some("second".into());
        for (id, expected) in [("first", true), ("second", false)] {
            s.update(event(json!({"type":"done","id":id}))).unwrap();
            assert_eq!(s.pending.is_some(), expected);
        }
    }
    fn event(mut v: Value) -> Event {
        if v.get("id").is_some() && v.get("binding").is_none() {
            v["binding"] = json!(A);
            v["from"] = json!(1);
            v["through"] = json!(1);
            if v["type"] == "done" {
                use sha2::Digest;
                v["snapshot"] = json!(["", "", ""]);
                v["seal"] = json!(hex::encode(sha2::Sha256::digest(
                    v["snapshot"].to_string().as_bytes()
                )));
            }
        }
        serde_json::from_value(v).unwrap()
    }
    const A: &str = "11111111-1111-4111-8111-111111111111";
    const B: &str = "22222222-2222-4222-8222-222222222222";
    #[test]
    fn schedule_scope_is_native_only_and_tied_to_the_current_binding() {
        let relay = Relay::default();
        assert_eq!(relay.schedule_partition(None).unwrap(), None);
        assert!(relay.schedule_partition(Some(0)).is_err());
        let signed_in = |key: &str| {
            let mut s = relay.0.lock().unwrap();
            s.update(event(json!({
                "type":"identity", "signedIn":true,
                "binding":"dba2ae68-5891-4fa0-a055-cf31753595b8","scheduleKey":key,
            })))
            .unwrap();
            s.generation
        };
        let a = signed_in(&"a".repeat(64));
        assert_eq!(
            relay.schedule_partition(Some(a)).unwrap(),
            Some("a".repeat(64))
        );
        assert!(relay.schedule_partition(None).is_err());
        let b = signed_in(&"b".repeat(64));
        assert_ne!(a, b);
        assert!(relay.schedule_partition(Some(a)).is_err());
        assert_eq!(
            relay.schedule_partition(Some(b)).unwrap(),
            Some("b".repeat(64))
        );
        let bad = signed_in("not-a-storage-key");
        assert!(relay.schedule_partition(Some(bad)).is_err());
        assert!(relay.schedule_partition(None).is_err());
        relay.closed();
        assert!(relay.schedule_partition(Some(b)).is_err());
        assert_eq!(relay.schedule_partition(None).unwrap(), None);
    }
    #[test]
    fn binding_is_required_and_a_replacement_revokes_the_previous_identity() {
        let mut s = State::default();
        for bad in [
            json!({"type":"identity","signedIn":true}),
            json!({"type":"identity","signedIn":true,"binding":"short"}),
            json!({"type":"identity","signedIn":true,"binding":"zzzzzzzz-1111-4111-8111-111111111111"}),
            json!({"type":"identity"}),
        ] {
            assert!(s.update(event(bad)).is_err());
            assert!(!s.signed_in && s.binding.is_none());
        }
        s.update(event(
            json!({"type":"identity","signedIn":true,"binding":A}),
        ))
        .unwrap();
        let first = s.generation;
        assert!(s.signed_in && s.binding.as_deref() == Some(A));
        // Repeating the same identity neither revokes nor drops the active question.
        s.pending = Some("q".into());
        s.update(event(
            json!({"type":"identity","signedIn":true,"binding":A}),
        ))
        .unwrap();
        assert_eq!((s.generation, s.pending.as_deref()), (first, Some("q")));
        // A true without the preceding false (lost on reload) still ends the old identity.
        s.update(event(
            json!({"type":"identity","signedIn":true,"binding":B}),
        ))
        .unwrap();
        assert_eq!(s.generation, first + 2);
        assert!(s.signed_in && s.pending.is_none() && s.binding.as_deref() == Some(B));
        s.pending = Some("q2".into());
        s.update(event(json!({"type":"identity","signedIn":false})))
            .unwrap();
        assert!(!s.signed_in && s.binding.is_none() && s.pending.is_none());
        // Replies after logout are ignored without error.
        assert_eq!(
            s.update(event(json!({"type":"delta","id":"q2","text":"late"}))),
            Ok(None)
        );
    }
    #[test]
    fn progress_requires_a_known_stage_and_an_active_turn() {
        let mut s = State::default();
        s.update(event(
            json!({"type":"identity","signedIn":true,"binding":A}),
        ))
        .unwrap();
        s.pending = Some("q".into());
        let stage = |id: &str, value: &str| event(json!({"type":"progress","id":id,"text":value}));
        let before = s.bytes;
        assert_eq!(s.update(stage("old", "request")), Ok(None));
        for invalid in ["", "heartbeat", "text", "done", "unknown"] {
            assert!(s.update(stage("q", invalid)).is_err());
        }
        assert_eq!(s.bytes, before);
        for name in [
            "request",
            "headers",
            "bytes",
            "retry",
            "interpret",
            "lookup",
            "results",
            "compose",
            "card",
        ] {
            assert_eq!(s.update(stage("q", name)), Ok(None));
            assert_eq!(s.pending.as_deref(), Some("q"));
        }
        assert!(s.bytes > before);
        s.update(event(json!({"type":"done","id":"q"}))).unwrap();
        let finished = s.bytes;
        s.update(stage("q", "request")).unwrap();
        assert_eq!(s.bytes, finished);
    }

    #[test]
    fn size_limits_end_the_turn_and_request_upstream_cancellation() {
        let signed = || {
            let mut s = State::default();
            s.update(event(
                json!({"type":"identity","signedIn":true,"binding":A}),
            ))
            .unwrap();
            s.pending = Some("q".into());
            s
        };
        for (kind, limit) in [
            ("delta", 131072),
            ("proposal", 65536),
            ("activity", 512),
            ("step", 1024),
            ("conversation", 1024),
            ("error", 1024),
            ("done", 0),
        ] {
            let mut s = signed();
            if limit > 0 {
                let ok = s.update(event(
                    json!({"type":kind,"id":"q","text":"x".repeat(limit)}),
                ));
                assert_eq!(ok, Ok(None), "{kind}");
                s.pending = Some("q".into());
            }
            let over = s.update(event(
                json!({"type":kind,"id":"q","text":"x".repeat(limit + 1)}),
            ));
            assert_eq!(over, Ok(Some("q".to_owned())), "{kind}");
            assert!(s.pending.is_none());
            assert_eq!(
                s.update(event(json!({"type":"delta","id":"q","text":"late"}))),
                Ok(None)
            );
        }
        let mut s = signed();
        let chunk = "x".repeat(131072);
        let mut cancelled = None;
        for _ in 0..17 {
            cancelled = s
                .update(event(json!({"type":"delta","id":"q","text":chunk})))
                .unwrap();
            if cancelled.is_some() {
                break;
            }
        }
        assert_eq!(cancelled.as_deref(), Some("q"));
        assert!(s.bytes > 2 * 1024 * 1024 && s.pending.is_none());
        let mut s = signed();
        assert!(s.update(event(json!({"type":"other","id":"q"}))).is_err());
        assert!(s.update(event(json!({"type":"delta"}))).is_err());
        // A different question ID never consumes the budget or ends the turn.
        assert_eq!(
            s.update(event(
                json!({"type":"delta","id":"x","text":"x".repeat(200000)})
            )),
            Ok(None)
        );
        assert_eq!((s.bytes, s.pending.as_deref()), (0, Some("q")));
    }
    #[test]
    fn navigation_waits_for_readiness_survives_reload_and_resets_on_close() {
        let mut s = State::default();
        assert!(s.queue("/desktop.html").is_err());
        assert!(s.queue("https://example.invalid/").is_err());
        assert_eq!(s.queue("/history"), Ok(None));
        assert_eq!(s.queue("/generate"), Ok(None));
        let script = s.page("ready", None).unwrap();
        assert!(
            script.contains("factor:navigate")
                && script.contains("\"/generate\"")
                && !script.contains("history")
        );
        // Unacknowledged (reload before the listener ran): delivered again on the next ready.
        assert!(s.page("navigated", Some("1")).is_none() && s.route.is_some());
        assert!(s.page("ready", None).is_some());
        assert!(s.page("navigated", Some("2")).is_none() && s.route.is_none());
        assert!(s.page("ready", None).is_none());
        assert!(s.queue("/").unwrap().unwrap().contains("\"seq\":\"3\""));
        s.closed();
        assert!(!s.ready && s.route.is_none());
        assert_eq!(s.queue("/ontology"), Ok(None));
    }
}

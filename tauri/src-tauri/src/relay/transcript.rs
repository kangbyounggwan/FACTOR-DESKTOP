//! Last-turn delivery and one-use authorization. All values are bound to the
//! authenticated report page and cleared on renderer or identity replacement.
use super::{dispatch, Event, Relay, State};
use crate::{
    mcp::Call,
    policy::{Profile, Server},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{Manager, Webview};
use tokio::sync::oneshot;

const MISSING: &str = "서명된 도구 정책 또는 세션이 변경되어 실행하지 않았습니다.";
const LOST: &str = "답변 전달 내용을 확인하지 못했습니다.";
const STALE: &str = "도구 승인이 만료됐거나 이미 사용되었습니다. 실행하지 않았습니다.";

fn hash(value: &Value) -> String {
    hex::encode(Sha256::digest(
        serde_json::to_vec(value).expect("JSON value"),
    ))
}

pub(super) fn policy_epoch(p: &Profile) -> String {
    hash(&json!([
        p.track,
        p.chat,
        p.policy_key,
        p.policy_expires_at,
        p.approved
    ]))
}

#[derive(Default)]
pub(super) struct Transcript {
    pub(super) policy: String,
    pub(super) admitted: bool,
    pub(super) reattached: bool,
    last: u64,
    previous: String,
    gap: bool,
    live: [String; 3],
    pub(super) receipt: Option<Value>,
    consumed: bool,
    granted: bool,
    confirmation: Option<(String, oneshot::Sender<bool>)>,
}

impl Transcript {
    pub(super) fn reject(&mut self, id: &str, generation: u64, msg: &str) -> Value {
        self.live = Default::default();
        let terminal = json!({"type":"error","id":id,"generation":generation,"text":msg});
        self.receipt = Some(terminal.clone());
        terminal
    }
    pub(super) fn push(&mut self, event: &Event, generation: u64) -> Result<Option<Value>, String> {
        let kind = event.kind.as_str();
        let text = event.text.as_deref().unwrap_or("");
        let id = event.id.as_deref().ok_or(LOST)?;
        let (Some(from), Some(through)) = (event.from, event.through) else {
            return Err(LOST.into());
        };
        if from == 0 || through < from || through > 65536 || (from != through && kind != "delta") {
            return Err(LOST.into());
        }
        let key = hash(&json!([from, through, kind, text]));
        if self.previous == key {
            return Ok(None);
        }
        if from != self.last + 1 {
            self.gap = true;
        }
        self.last = self.last.max(through);
        self.previous = key;
        let mut packet = json!({"type":kind,"id":id,"generation":generation,"text":text,"from":from,"through":through});
        match kind {
            "error" | "cancelled" => {
                self.live = Default::default();
                self.receipt = Some(packet.clone());
            }
            "done" => {
                let snapshot = event.snapshot.as_ref().ok_or(LOST)?;
                if snapshot[0].len() > 2 * 1024 * 1024
                    || snapshot[1].len() > 1024
                    || snapshot[2].len() > 65536
                {
                    return Err(LOST.into());
                }
                // Keep the optional table/clarification projection bound to the
                // same receipt. Never treat its content as an MCP proposal.
                let mut signed = json!(snapshot);
                if let Some(preview) = &event.preview {
                    if preview.is_empty() || preview.len() > 65536 {
                        return Err(LOST.into());
                    }
                    signed.as_array_mut().ok_or(LOST)?.push(json!(preview));
                    packet["preview"] = json!(preview);
                }
                if event.seal.as_deref() != Some(hash(&signed).as_str()) {
                    return Err(LOST.into());
                }
                packet["text"] = json!(snapshot[0]);
                packet["conversation"] = json!(snapshot[1]);
                packet["proposal"] = if self.reattached {
                    json!("")
                } else {
                    json!(snapshot[2])
                };
                packet["repaired"] = json!(self.gap || self.live != *snapshot);
                packet["verified"] = json!(true);
                self.live = Default::default();
                self.receipt = Some(packet.clone());
            }
            "reset" => {
                self.live = Default::default();
                self.gap = false;
            }
            "progress" if text == "admitted" => self.admitted = true,
            _ if self.gap => return Ok(None),
            "delta" => self.live[0].push_str(text),
            "conversation" => self.live[1] = text.into(),
            "proposal" => self.live[2] = text.into(),
            _ => {}
        }
        Ok(Some(packet))
    }

    fn proposal(
        &self,
        id: &str,
        p: &Profile,
        target: &Server,
        call: &Call,
    ) -> Result<(String, String), String> {
        let r = self.receipt.as_ref().ok_or(MISSING)?;
        if self.consumed
            || r["id"] != id
            || r["type"] != "done"
            || r["verified"] != true
            || self.policy != policy_epoch(p)
        {
            return Err(MISSING.into());
        }
        let mut value: Value =
            serde_json::from_str(r["proposal"].as_str().ok_or(MISSING)?).map_err(|_| MISSING)?;
        let call_id = value["callId"].as_str().ok_or(MISSING)?.to_string();
        let alias = value["server"].as_str().ok_or(MISSING)?;
        let Some(schema) = call.schema_hash.as_deref() else {
            return Err(MISSING.into());
        };
        if call_id.is_empty()
            || call_id.len() > 96
            || !call_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            || !p.approved.iter().any(|e| {
                e.seohan_oauth.is_none()
                    && e.name == alias
                    && e.server == *target
                    && e.read_only_tools.contains(&call.name)
            })
            || value
                != json!({"version":1,"callId":call_id,"server":alias,"tool":call.name,
                            "arguments":call.arguments,"schemaHash":schema})
        {
            return Err(MISSING.into());
        }
        value.sort_all_objects();
        Ok((call_id, hash(&value)))
    }
    pub(super) fn resolve(&mut self, id: &str, accepted: bool) {
        if self.confirmation.as_ref().is_some_and(|(key, _)| key == id) {
            if let Some((_, tx)) = self.confirmation.take() {
                let _ = tx.send(accepted);
            }
        }
    }
}

impl State {
    fn check_turn(&self, generation: u64) -> Result<(), String> {
        if self.signed_in
            && self.generation == generation
            && self.pending.is_none()
            && self.binding.is_some()
        {
            Ok(())
        } else {
            Err(MISSING.into())
        }
    }
}

impl Relay {
    pub fn check_claim(&self, id: &str, generation: u64, p: &Profile) -> Result<(), String> {
        let s = self.0.lock().map_err(|_| MISSING)?;
        s.check_turn(generation)?;
        if s.transcript.granted
            && s.transcript.confirmation.is_none()
            && s.transcript.receipt.as_ref().is_some_and(|r| r["id"] == id)
            && s.transcript.policy == policy_epoch(p)
        {
            Ok(())
        } else {
            Err(MISSING.into())
        }
    }
    pub fn check_offer(
        &self,
        id: &str,
        generation: u64,
        p: &Profile,
        server: &Server,
        call: &Call,
    ) -> Result<(), String> {
        let s = self.0.lock().map_err(|_| MISSING)?;
        s.check_turn(generation)?;
        s.transcript.proposal(id, p, server, call).map(|_| ())
    }
    // Acquire an irrevocable, per-user server claim after both confirmations.
    // Rust sends only IDs and a digest to the authenticated report transport.
    pub async fn claim_read(
        &self,
        window: &Webview,
        id: &str,
        generation: u64,
        p: &Profile,
        server: &Server,
        call: &Call,
    ) -> Result<(), String> {
        let report = window.get_webview("report").ok_or(MISSING)?;
        let (key, script, rx) = {
            let mut s = self.0.lock().map_err(|_| MISSING)?;
            s.check_turn(generation)?;
            let (call_id, digest) = s.transcript.proposal(id, p, server, call)?;
            s.transcript.consumed = true;
            s.seq += 1;
            let key = format!("claim-{}", s.seq);
            let command = dispatch(
                "factor:claim",
                json!({"id":key,"turn":id,"callId":call_id,"callHash":digest,"binding":s.binding}),
            );
            let (tx, rx) = oneshot::channel();
            s.transcript.confirmation = Some((key.clone(), tx));
            (key, command, rx)
        };
        let granted = report.eval(script).is_ok()
            && matches!(
                tokio::time::timeout(Duration::from_secs(10), rx).await,
                Ok(Ok(true))
            );
        let mut s = self.0.lock().map_err(|_| MISSING)?;
        s.transcript.resolve(&key, false);
        s.check_turn(generation)?;
        if granted && s.transcript.receipt.as_ref().is_some_and(|v| v["id"] == id) {
            s.transcript.granted = true;
            Ok(())
        } else {
            Err(STALE.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wire(data: Value) -> Event {
        serde_json::from_value(data).unwrap()
    }
    fn text(n: u64, value: &str) -> Event {
        wire(json!({"type":"delta","id":"t","from":n,"through":n,"text":value}))
    }
    fn done(n: u64, value: &str, proposal: &str) -> Event {
        let snap = json!([value, "thread", proposal]);
        wire(
            json!({"type":"done","id":"t","from":n,"through":n,"seal":hash(&snap),"snapshot":snap}),
        )
    }

    #[test]
    fn activity_is_sequenced_but_not_a_message_or_proposal() {
        let mut tx = Transcript::default();
        let display =
            r#"{"kind":"tool","name":"Skill","id":"1","state":"running","proposal":"ignored"}"#;
        let event = wire(json!({"type":"activity","id":"t","from":1,"through":1,"text":display}));
        let packet = tx.push(&event, 9).unwrap().unwrap();
        assert_eq!(packet["type"], "activity");
        assert_eq!(packet["text"], display);
        assert!(tx.push(&event, 9).unwrap().is_none());
        assert_eq!(tx.live, ["", "", ""]);
        assert!(!tx.admitted && !tx.granted && tx.receipt.is_none());
        tx.push(&text(2, "완료"), 9).unwrap();
        let terminal = tx.push(&done(3, "완료", ""), 9).unwrap().unwrap();
        assert_eq!(terminal["text"], "완료");
        assert_eq!(terminal["proposal"], "");
        assert!(!terminal.to_string().contains("Skill"));
    }
    #[test]
    fn sealed_preview_is_bound_to_the_answer_and_cannot_authorize_a_tool() {
        let mut event = done(1, "요약", "");
        let preview = r#"{"choices":["오늘"],"tables":[],"proposal":"ignored"}"#;
        event.preview = Some(preview.into());
        assert!(Transcript::default().push(&event, 8).is_err());
        event.seal = Some(hash(&json!(["요약", "thread", "", preview])));
        let packet = Transcript::default().push(&event, 8).unwrap().unwrap();
        assert_eq!(packet["preview"], preview);
        assert_eq!(packet["proposal"], "");
        event.preview = Some("X".repeat(65537));
        event.seal = Some(hash(&json!(["요약", "thread", "", event.preview])));
        assert!(Transcript::default().push(&event, 8).is_err());
    }
    #[test]
    fn numbers_are_sequenced_not_deduplicated_by_content_and_gaps_repair_from_receipt() {
        let mut tx = Transcript::default();
        let v = text(1, "37");
        assert!(tx.push(&v, 9).unwrap().is_some());
        assert!(tx.push(&v, 9).unwrap().is_none());
        tx.push(&text(2, "37"), 9).unwrap();
        assert_eq!(tx.live[0], "3737");
        assert!(tx.push(&text(4, "개"), 9).unwrap().is_none());
        let complete = tx.push(&done(5, "3737.1개", ""), 9).unwrap().unwrap();
        assert_eq!(complete["repaired"], true);
        assert_eq!(complete["text"], "3737.1개");
        assert_eq!(tx.receipt, Some(complete));
        assert_eq!(tx.live[0], "");
    }
    #[test]
    fn reconnect_keeps_only_admitted_answers_and_does_not_rearm_policy() {
        let mut s = State {
            signed_in: true,
            generation: 7,
            binding: Some("x".into()),
            pending: Some("t".into()),
            ..State::default()
        };
        s.transcript.policy = "original".to_string();
        s.update(wire(json!({"type":"progress","id":"t","from":1,"through":1,"text":"admitted","binding":"x"}))).unwrap();
        assert_eq!(s.reconnect(), None);
        assert_eq!(s.pending.as_deref(), Some("t"));
        assert!(s.transcript.reattached && s.transcript.policy.is_empty());
        let mut terminal = done(3, "37개", "ignored");
        terminal.binding = s.binding.clone();
        s.update(terminal).unwrap();
        let result = s.transcript.receipt.as_ref().unwrap();
        assert_eq!(result["text"], "37개");
        assert_eq!(result["proposal"], "");
        assert_eq!(result["generation"], 8);
        s.identity(false);
        assert!(s.transcript.receipt.is_none());
    }

    #[test]
    fn conflicting_same_sequence_and_a_forged_terminal_never_commit() {
        let mut s = State {
            signed_in: true,
            generation: 7,
            binding: Some("x".into()),
            pending: Some("t".into()),
            ..State::default()
        };
        s.transcript.push(&text(1, "1"), 7).unwrap();
        s.transcript.push(&text(1, "3"), 7).unwrap();
        assert!(s.transcript.gap);
        let mut terminal = done(2, "3", "{}");
        terminal.seal = Some("a".repeat(64));
        terminal.binding = s.binding.clone();
        assert_eq!(s.update(terminal).unwrap().as_deref(), Some("t"));
        let r = s.transcript.receipt.as_ref().unwrap();
        assert_eq!(r["type"], "error");
        assert_eq!(r["generation"], 7);
        assert!(r.get("proposal").is_none() && s.pending.is_none());
        s.identity(false);
        assert!(s.transcript.receipt.is_none());
    }
    #[test]
    fn exact_call_target_arguments_policy_and_consumption_bind_the_read() {
        let target = json!({"type":"http","url":"https://fixture.invalid/mcp"});
        let mut p:Profile=serde_json::from_value(json!({"track":"seohan","product":"test","name":"test","identifier":"fixture",
            "approved":[{"name":"품질","server":target,"readOnlyTools":["view"]}],"policyKey":"test","policyStatus":"valid"})).unwrap();
        let server = serde_json::from_value(target).unwrap();
        let digest = "a".repeat(64);
        let call: Call = serde_json::from_value(
            json!({"name":"view","schemaHash":digest,"arguments":{"line":"가","n":12}}),
        )
        .unwrap();
        let mut payload = json!({"version":1,"callId":"one","tool":"view","arguments":call.arguments,
            "server":"품질","schemaHash":digest});
        let mut tx = Transcript {
            policy: policy_epoch(&p),
            ..Transcript::default()
        };
        tx.push(&done(1, "품질", &payload.to_string()), 2).unwrap();
        payload.sort_all_objects();
        let check = |tx: &Transcript, p: &Profile, c: &Call| tx.proposal("t", p, &server, c);
        assert_eq!(
            check(&tx, &p, &call).unwrap(),
            ("one".into(), hash(&payload))
        );
        assert!(tx.proposal("other", &p, &server, &call).is_err());
        assert!(tx.proposal("t", &p, &Server::Builtin, &call).is_err());
        let mut changed = call.clone();
        changed.arguments.insert("n".into(), json!(21));
        assert!(check(&tx, &p, &changed).is_err());
        changed = call.clone();
        changed.schema_hash = Some("b".repeat(64));
        assert!(check(&tx, &p, &changed).is_err());
        p.policy_expires_at = Some(1);
        assert!(check(&tx, &p, &call).is_err());
        p.policy_expires_at = None;
        tx.consumed = true;
        assert!(check(&tx, &p, &call).is_err());
        let relay = Relay::default();
        {
            let mut s = relay.0.lock().unwrap();
            s.transcript = tx;
            s.binding = Some("fixture".into());
            s.signed_in = true;
            s.generation = 2;
        }
        assert!(relay.check_claim("t", 2, &p).is_err());
        relay.0.lock().unwrap().transcript.granted = true;
        assert!(relay.check_claim("t", 2, &p).is_ok());
        assert!(relay.check_claim("t", 3, &p).is_err());
        p.approved.clear();
        assert!(relay.check_claim("t", 2, &p).is_err());
        relay.closed();
        assert!(relay.check_claim("t", 2, &p).is_err());
    }
}

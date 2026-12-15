//! The embedded Report renders both new answers and earlier messages. Only
//! the fixed native transport can register an image for that webview.
use crate::relay::photos::Photos;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::sync::Mutex;

const MAX: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy)]
enum Kind {
    Stream,
    History,
}

pub(super) struct Capture {
    generation: u64,
    kind: Kind,
    body: Mutex<Option<Vec<u8>>>,
}

fn thread(path: &str, prefix: &str) -> bool {
    path.strip_prefix(prefix)
        .is_some_and(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
}

impl Capture {
    pub(super) fn new(r: &super::Request, generation: u64) -> Option<Self> {
        r.authorization.as_ref()?;
        let kind = match (r.service.as_str(), r.method.as_str(), r.path.as_str()) {
            ("chat", "POST", "/api/chat/v2/stream") => Kind::Stream,
            ("chat", "GET", p) if thread(p, "/api/chat/conversations/") => Kind::History,
            ("report", "GET", p) if thread(p, "/api/reports/v1/chat/threads/") => Kind::History,
            _ => return None,
        };
        Some(Self {
            generation,
            kind,
            body: Mutex::new(None),
        })
    }

    // No blocking I/O, no log and no second HTTP request. Size, malformed
    // frames or an unrelated media type can only disable the photo preview.
    pub(super) fn observe(&self, packet: &Value, relay: &crate::relay::Relay) {
        let Ok(mut body) = self.body.lock() else {
            return;
        };
        match packet["type"].as_str() {
            Some("headers") if packet["status"] == 200 => {
                let expected = match self.kind {
                    Kind::Stream => "text/event-stream",
                    Kind::History => "application/json",
                };
                *body = packet["headers"]["content-type"]
                    .as_str()
                    .and_then(|s| s.split(';').next())
                    .filter(|s| s.trim().eq_ignore_ascii_case(expected))
                    .map(|_| Vec::new());
            }
            Some("data") => {
                if let Some(bytes) = body.as_mut() {
                    let start = bytes.len();
                    if STANDARD
                        .decode_vec(packet["data"].as_str().unwrap_or(""), bytes)
                        .is_err()
                        || bytes.len() > MAX
                    {
                        *body = None;
                    } else if matches!(self.kind, Kind::Stream)
                        && has_terminal_block(&bytes[start.saturating_sub(32)..])
                    {
                        // The SSE client seals its cards and cancels the reader
                        // on [DONE], before the HTTP connection necessarily
                        // closes. Register the completed envelope before IPC.
                        if let Some(complete) = body.take() {
                            drop(body);
                            register(&complete, self.kind, self.generation, relay);
                        }
                    }
                }
            }
            _ => *body = None,
        }
    }
    pub(super) fn commit(self, relay: &crate::relay::Relay) {
        let Some(bytes) = self.body.into_inner().ok().flatten() else {
            return;
        };
        register(&bytes, self.kind, self.generation, relay);
    }
}

fn has_terminal_block(bytes: &[u8]) -> bool {
    bytes.split(|&v| v == b'\n').any(|line| {
        line.strip_prefix(b"data:")
            .is_some_and(|data| data.trim_ascii() == b"[DONE]")
    }) && (bytes.ends_with(b"\n\n") || bytes.ends_with(b"\r\n\r\n"))
}

fn register(bytes: &[u8], kind: Kind, generation: u64, relay: &crate::relay::Relay) {
    if let Ok(raw) = std::str::from_utf8(bytes) {
        if raw.contains("ImageResize.aspx") {
            if let Some(images) = photos(raw, kind) {
                relay.record_report_photos(generation, images);
            }
        }
    }
}

fn photos(raw: &str, kind: Kind) -> Option<Photos> {
    let mut images = Photos::default();
    match kind {
        Kind::History => {
            let thread: Value = serde_json::from_str(raw).ok()?;
            for msg in thread["messages"].as_array()? {
                if msg["role"] != "assistant"
                    || !matches!(
                        msg.get("state").map(Value::as_str),
                        None | Some(Some("done"))
                    )
                {
                    continue;
                }
                if let Some(cards) = msg["cards"].as_array() {
                    for card in cards.iter().take(12) {
                        images.remember_card(card);
                    }
                }
            }
        }
        Kind::Stream => {
            let mut done = false;
            let mut closed = false;
            for line in raw.lines().filter_map(|line| line.strip_prefix("data:")) {
                let data = line.trim();
                if closed {
                    return None;
                }
                if data == "[DONE]" {
                    closed = true;
                    continue;
                }
                if done {
                    return None;
                }
                let frame: Value = serde_json::from_str(data).ok()?;
                // A v3 transcript must pass its own digest/receipt checks.
                if frame.get("harness").is_some_and(|v| v != 2) {
                    return None;
                }
                match frame["type"].as_str()? {
                    "error" => return None,
                    "card" | "report_sheet" => images.remember_card(&frame["payload"]),
                    "done" => {
                        if !matches!(
                            frame["payload"]["status"].as_str(),
                            Some("ok" | "completed")
                        ) {
                            return None;
                        }
                        done = true;
                    }
                    _ => {}
                }
            }
            if !done || !closed {
                return None;
            }
        }
    }
    Some(images)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stream_seals_on_the_last_frame_before_reader_cancellation() {
        let relay = crate::relay::Relay::default();
        for separator in ["\n", "\r\n"] {
            let raw = format!("data: {{\"type\":\"done\",\"payload\":{{\"status\":\"ok\"}}}}{separator}{separator}data: [DONE]{separator}{separator}");
            for cut in 0..raw.len() {
                let capture = Capture {
                    generation: 1,
                    kind: Kind::Stream,
                    body: Mutex::new(None),
                };
                capture.observe(&json!({"type":"headers","status":200,"headers":{"content-type":"text/event-stream; charset=utf-8"}}), &relay);
                let push = |part: &str| {
                    capture.observe(&json!({"type":"data","data":STANDARD.encode(part)}), &relay)
                };
                push(&raw[..cut]);
                assert!(capture.body.lock().unwrap().is_some());
                push(&raw[cut..]);
                assert!(capture.body.lock().unwrap().is_none());
            }
        }
    }

    #[test]
    fn report_only_records_completed_assistant_cards() {
        let addr =
            "https://photos.example.invalid/Resources/Framework/ImageResize.aspx?src=2025/10/01/sample.jpg";
        let card = json!({"type":"issues","items":[{"photo_full":addr}]});
        let head = format!("data: {}\r\n\r\n", json!({"type":"card","payload":card}));
        let tail = "data: {\"type\":\"done\",\"payload\":{\"status\":\"ok\"}}\n\ndata: [DONE]\n\n";
        let stream = head + tail;
        assert_eq!(photos(&stream, Kind::Stream).unwrap().len(), 2);
        for invalid in [
            stream.replace("[DONE]", ""),
            stream.replace("ok", "blocked_tools"),
            stream.replace("done", "error"),
            stream.replace("done", "trace"),
        ] {
            assert!(photos(&invalid, Kind::Stream).is_none());
        }
        for (role, state, expected) in [
            ("assistant", "done", 2),
            ("assistant", "failed", 0),
            ("user", "done", 0),
        ] {
            let body = json!({"messages":[{"role":role,"state":state,"cards":[card]}]}).to_string();
            assert_eq!(photos(&body, Kind::History).unwrap().len(), expected);
        }
    }
}

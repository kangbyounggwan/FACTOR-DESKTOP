//! A separate FACTOR route. No general chat, conversation id, tools, or
//! references. Check for support before sending any selection or credential.
use crate::{factor_auth::Accounts, factor_chat};
use reqwest::StatusCode;
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

const OFF: &str = "METIS_UNAVAILABLE";
const AUTH: &str = "METIS_SIGN_IN";
const BUSY: &str = "METIS_LIMIT";
const INVALID: &str = "METIS_INVALID";

#[derive(Serialize)]
struct Input<'a> {
    id: String,
    text: &'a str,
}
pub(super) struct Ticket(tauri::async_runtime::JoinHandle<()>);
impl Drop for Ticket {
    fn drop(&mut self) {
        self.0.abort();
    }
}
pub(super) fn ask(
    app: AppHandle,
    generation: u64,
    text: Zeroizing<String>,
    done: impl FnOnce(Result<String, String>) + Send + 'static,
) -> Ticket {
    Ticket(tauri::async_runtime::spawn(async move {
        let answer = receive(&app, generation, &text).await;
        if app
            .try_state::<Accounts>()
            .is_some_and(|a| a.generation() == Ok(generation))
        {
            done(answer);
        }
    }))
}
async fn receive(app: &AppHandle, generation: u64, text: &str) -> Result<String, String> {
    let (client, base) = factor_chat::target().map_err(|_| OFF)?;
    let url = format!("{}metis", base.strip_suffix("stream").ok_or(OFF)?);
    let supported = client
        .head(&url)
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .is_ok_and(|r| {
            r.status() == StatusCode::NO_CONTENT
                && r.headers().get("X-Factor-Metis").is_some_and(|h| h == "1")
        });
    if !supported {
        return Err(OFF.into());
    }
    let mut nonce = [0; 16];
    getrandom::fill(&mut nonce).map_err(|_| OFF)?;
    let body = serde_json::to_vec(&Input {
        id: hex::encode(nonce),
        text,
    })
    .map_err(|_| INVALID)?;
    if body.len() > 16 * 1024 {
        return Err(INVALID.into());
    }
    let token = app
        .state::<Accounts>()
        .chat_token(generation)
        .map_err(|_| AUTH)?;
    let mut reply = client
        .post(&url)
        .bearer_auth(token.as_str())
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(30))
        .body(body)
        .send()
        .await
        .map_err(|_| OFF)?;
    match reply.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(AUTH.into()),
        StatusCode::TOO_MANY_REQUESTS | StatusCode::CONFLICT => return Err(BUSY.into()),
        StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE => return Err(INVALID.into()),
        _ => return Err(OFF.into()),
    }
    if !reply
        .headers()
        .get("Content-Type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(';')
                .next()
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
        })
    {
        return Err(OFF.into());
    }
    let mut out = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| OFF)? {
        if out.len() + chunk.len() > 4096 {
            return Err(INVALID.into());
        }
        out.extend_from_slice(&chunk);
    }
    String::from_utf8(out).map_err(|_| INVALID.into())
}

//! A separate, typed channel for the FACTOR account's task list. No arbitrary
//! destination, browser bearer, report URL or corporate MCP input is accepted.
use crate::{
    factor_auth::Accounts,
    today::{validate_rows, Daily},
};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tauri::{Manager, Webview};

const FAILED: &str = "unavailable";
const LIMIT: usize = 160 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Input {
    Status {
        #[serde(skip_serializing_if = "Option::is_none")]
        ticket: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        link: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        revision: Option<u64>,
    },
    Start,
    Confirm {
        ticket: String,
        pin: String,
        items: Vec<Daily>,
    },
    Cancel {
        ticket: String,
    },
    Sync {
        link: String,
        revision: u64,
        items: Vec<Daily>,
    },
    Unlink {
        link: String,
        revision: u64,
    },
}
fn id(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
impl Input {
    fn body(&self) -> Result<Vec<u8>, String> {
        let valid = match self {
            Input::Status {
                ticket,
                link,
                revision,
            } => {
                ticket.as_deref().is_none_or(id)
                    && link.as_deref().is_none_or(id)
                    && link.is_some() == revision.is_some()
                    && !(ticket.is_some() && link.is_some())
            }
            Input::Start => true,
            Input::Confirm { ticket, pin, items } => {
                id(ticket)
                    && pin.len() == 6
                    && pin.bytes().all(|b| b.is_ascii_digit())
                    && validate_rows(items, true).is_ok()
            }
            Input::Cancel { ticket } => id(ticket),
            Input::Sync { link, items, .. } => id(link) && validate_rows(items, true).is_ok(),
            Input::Unlink { link, .. } => id(link),
        };
        if !valid {
            return Err("invalid".into());
        }
        serde_json::to_vec(self)
            .ok()
            .filter(|v| v.len() <= LIMIT)
            .ok_or_else(|| "invalid".to_string())
    }
}

async fn exchange(token: &str, body: Vec<u8>) -> Result<Value, String> {
    let (client, stream) = crate::factor_chat::target()?;
    let base = stream.strip_suffix("/stream").ok_or(FAILED)?;
    let mut res = client
        .post(format!("{base}/tasks"))
        .bearer_auth(token)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(12))
        .body(body)
        .send()
        .await
        .map_err(|_| FAILED)?;
    match res.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Ok(serde_json::json!({"state":"error","kind":"auth"}))
        }
        StatusCode::OK => {}
        _ => return Err(FAILED.into()),
    }
    if !res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(';').next() == Some("application/json"))
    {
        return Err(FAILED.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| FAILED)? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err(FAILED.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| FAILED)?;
    let object = data.as_object().ok_or(FAILED)?;
    if object.keys().any(|k| {
        !matches!(
            k.as_str(),
            "state" | "kind" | "link" | "revision" | "items" | "ttl" | "ticket" | "code" | "stale"
        )
    }) {
        return Err(FAILED.into());
    }
    if let Some(rows) = object.get("items") {
        let list: Vec<Daily> = serde_json::from_value(rows.clone()).map_err(|_| FAILED)?;
        validate_rows(&list, true).map_err(|_| FAILED)?;
    }
    Ok(data)
}

#[tauri::command]
pub async fn today_sync(window: Webview, generation: u64, input: Input) -> Result<Value, String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    let token = accounts.chat_token(generation).map_err(|_| "auth")?;
    let result = exchange(&token, input.body()?).await?;
    if accounts.generation() != Ok(generation) {
        return Err("auth".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn sync_has_no_user_defined_endpoint_actor_or_web_claim() {
        let input: Input = serde_json::from_value(json!({"op":"status"})).unwrap();
        assert_eq!(input.body().unwrap(), br#"{"op":"status"}"#);
        for op in [
            json!({"op":"claim","code":"A"}),
            json!({"op":"status","url":"bad"}),
            json!({"op":"sync","link":"a","revision":1,"items":[],"actor":"a"}),
        ] {
            assert!(serde_json::from_value::<Input>(op).is_err());
        }
        assert!(Input::Cancel {
            ticket: "wrong".into()
        }
        .body()
        .is_err());
    }
    #[test]
    fn a_shared_today_without_time_does_not_change_private_file_validation() {
        let row = json!({"id":"12345678-1234-1234-1234-123456789abc","title":"자료 준비","daily":false,"time":"",
       "firstOn":"2030-10-31","completedOn":"","dismissedOn":"","snoozeUntil":0});
        let local: Daily = serde_json::from_value(row.clone()).unwrap();
        assert!(validate_rows(&[local], false).is_err());
        let input: Input = serde_json::from_value(
            json!({"op":"confirm","ticket":"e".repeat(32),"pin":"001234","items":[row]}),
        )
        .unwrap();
        assert!(input.body().is_ok());
    }
}

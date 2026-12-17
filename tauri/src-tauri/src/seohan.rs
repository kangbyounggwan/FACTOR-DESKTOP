//! User-initiated Seohan monthly reads. Never accepts a token, issuer, arbitrary
//! RPC or a chat-server proposal. All OAuth settings come from the signed policy.
mod auth;
pub(crate) use auth::factor_authorize_report;
#[cfg(test)]
pub(crate) use auth::{authorize_report, factor_exchange};
mod gateway;
pub mod registration;
pub use gateway::check_cli;
pub use registration::Connection;
#[cfg(test)]
mod tests;
use crate::{
    mcp::{self, Call},
    policy::{Entry, Profile, Server},
    relay::Relay,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Manager, Webview};
use url::Url;

const PATH: &str = "/api/chat/seohan-mcp";
const TOOLS: [&str; 3] = ["seohan_catalog", "seohan_query", "seohan_detail"];
const METRICS: [&str; 3] = ["process_defect_ppm", "shipment_amount", "ncr_by_status"];
const INVALID: &str = "승인된 서한 MCP 조회와 일치하지 않습니다. 플러그인 정책을 확인하세요.";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuth {
    issuer: String,
    client_id: String,
    port: u16,
}
fn id(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
}
impl OAuth {
    pub fn valid(&self, e: &Entry) -> bool {
        let Server::Http { url } = &e.server else {
            return false;
        };
        url.starts_with("https://")
            && Url::parse(url)
                .is_ok_and(|u| format!("{}{PATH}", u.origin().ascii_serialization()) == *url)
            && !e.read_only_tools.is_empty()
            && e.read_only_tools
                .iter()
                .all(|t| TOOLS.contains(&t.as_str()))
            && self.port >= 1024
            && id(&self.client_id, 128)
            && self.issuer.len() <= 256
            && self.issuer.starts_with("https://")
            && Url::parse(&self.issuer)
                .is_ok_and(|u| u.origin().ascii_serialization() == self.issuer)
    }
}
fn month(m: &str) -> bool {
    let b = m.as_bytes();
    b.len() == 7
        && b[0] != b'0'
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..].iter().all(u8::is_ascii_digit)
        && ("01"..="12").contains(&&m[5..])
}
fn valid_call(c: &Call) -> bool {
    let a = &c.arguments;
    let field = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("");
    if c.schema_hash.is_some() {
        return false;
    }
    match c.name.as_str() {
        "seohan_catalog" => a.is_empty(),
        "seohan_query" => {
            let scope = field("scope_ref");
            let period = field("month");
            a.len() == 3 + usize::from(a.contains_key("compare_month"))
                && METRICS.contains(&field("metric"))
                && !scope.is_empty()
                && scope.chars().count() <= 64
                && scope
                    .chars()
                    .all(|v| v.is_alphanumeric() || matches!(v, '-' | '_' | '.'))
                && month(period)
                && (!a.contains_key("compare_month")
                    || (month(field("compare_month")) && field("compare_month") < period))
        }
        "seohan_detail" => {
            let r = field("result_id");
            a.len() == 1 && r.len() == 32 && id(r, 32) && !r.contains('.')
        }
        _ => false,
    }
}
// An administrator's allowlist is necessary even when the pilot advertises
// read-only annotations. Reject a changed wire contract before tools/call.
pub fn check_contract(name: &str, tool: &Value) -> Result<(), String> {
    let a = &tool["annotations"];
    let schema = &tool["inputSchema"];
    let props = &schema["properties"];
    let valid = match name {
        "seohan_catalog" => {
            props == &json!({}) && schema.get("required").is_none_or(|v| v == &json!([]))
        }
        "seohan_detail" => {
            props == &json!({"result_id":{"type":"string"}})
                && schema["required"] == json!(["result_id"])
        }
        "seohan_query" => {
            let period = json!({"type":"string","pattern":r"^[1-9][0-9]{3}-(0[1-9]|1[0-2])$"});
            props
                == &json!({
                   "metric":{"type":"string","enum":METRICS},
                   "scope_ref":{"type":"string"},
                   "month":period,
                   "compare_month":{"anyOf":[period,{"type":"null"}],"default":null}
                })
                && schema["required"] == json!(["metric", "scope_ref", "month"])
        }
        _ => false,
    };
    if !valid
        || schema["type"] != "object"
        || a["readOnlyHint"] != true
        || a["destructiveHint"] != false
        || a["openWorldHint"] != false
    {
        return Err(
            "서한 MCP 도구의 읽기 권한 또는 입력 규격이 변경되어 실행하지 않았습니다.".into(),
        );
    }
    Ok(())
}

fn approved_entry<'a>(p: &'a Profile, server: &Server) -> Result<(&'a Entry, &'a OAuth), String> {
    let managed = p.track == "cloud" && p.managed_companies && p.policy_expires_at.is_some();
    if (p.track != "seohan" && !managed) || p.policy_key.is_none() || p.policy_status != "valid" {
        return Err(INVALID.into());
    }
    let mut list = p.approved.iter().filter(|e| e.seohan_oauth.is_some());
    let entry = list.next().ok_or(INVALID)?;
    let auth = entry.seohan_oauth.as_ref().ok_or(INVALID)?;
    if list.next().is_some() || &entry.server != server || !auth.valid(entry) {
        return Err(INVALID.into());
    }
    Ok((entry, auth))
}
fn approved(p: &Profile, server: &Server, c: &Call) -> Result<OAuth, String> {
    let (entry, auth) = approved_entry(p, server)?;
    if !valid_call(c) || !entry.read_only_tools.contains(&c.name) {
        return Err(INVALID.into());
    }
    Ok(auth.clone())
}

#[tauri::command]
pub async fn seohan_gateway(window: Webview, server: Server, login: OAuth) -> Result<(), String> {
    let check = || -> Result<(), String> {
        let p = crate::profile(&window)?;
        if approved_entry(&p, &server)?.1 != &login {
            return Err(INVALID.into());
        }
        Ok(())
    };
    check()?;
    let Server::Http { url } = &server else {
        return Err(INVALID.into());
    };
    let result = gateway::probe(&mcp::https_client()?, url, Some(&login.issuer)).await;
    check()?;
    result.map_err(|e| e.message().to_owned())
}

#[tauri::command]
pub async fn seohan_read(
    window: Webview,
    server: Server,
    call: Call,
    request_id: String,
    started: tauri::ipc::JavaScriptChannelId,
    login: OAuth,
) -> Result<Value, String> {
    let initial = crate::profile(&window)?;
    let epoch = window.state::<Relay>().epoch()?;
    let auth = approved(&initial, &server, &call)?;
    if auth != login {
        return Err(INVALID.into());
    }
    let accounts = window.state::<crate::factor_auth::Accounts>();
    let connection = window.state::<Connection>();
    let key = registration::key(&initial, &server, accounts.generation()?)?;
    let serial = connection.serial(&key)?;
    let request = mcp::register(request_id)?;
    // The active registration owns a native read grant. Recheck at the
    // actual call too, as the user can disconnect during MCP discovery.
    let recheck = || -> Result<(), String> {
        let now = crate::profile(&window)?;
        if registration::key(&now, &server, accounts.generation()?)? != key
            || connection.serial(&key)? != serial
            || window.state::<Relay>().epoch()? != epoch
            || now.api != initial.api
            || now.chat != initial.chat
            || now.storage != initial.storage
            || approved(&now, &server, &call)? != auth
        {
            return Err("세션 또는 승인 정책이 바뀌었습니다. 다시 조회하세요.".into());
        }
        Ok(())
    };
    recheck()?;
    let progress: tauri::ipc::Channel<String> = started.channel_on(window.clone());
    let client = mcp::https_client()?;
    let (active, bearer) = connection.token(&key)?;
    if active != serial {
        return Err(registration::REGISTER.into());
    }
    let result = request
        .run_seohan(
            client,
            server.clone(),
            call.clone(),
            bearer,
            &recheck,
            || {
                let _ = progress.send("started".into());
            },
        )
        .await?;
    recheck()?;
    Ok(result)
}

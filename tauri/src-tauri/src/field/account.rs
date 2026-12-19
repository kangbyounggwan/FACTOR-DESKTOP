//! Use the report's existing employee login. A report event is only a UI hint.
//! Before each confirmed field operation, the report webview proves the same
//! identity via a short lived challenge and the one fixed /auth/me endpoint.
//! The workspace receives no password, employee number or bearer token.
use crate::{relay::Relay, site};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{sync::Mutex, time::Duration};
use tauri::{Manager, State, Webview};
use tokio::sync::oneshot;
use zeroize::Zeroizing;

const SESSION: &str = "리포트 로그인 상태가 바뀌었습니다. 다시 로그인하세요.";
const SERVICE: &str = "서한 계정의 조회 권한을 확인할 수 없습니다. 사내망 연결을 확인하세요.";
type Outcome = Result<(), &'static str>;
struct Pending {
    nonce: String,
    session: u64,
    reply: oneshot::Sender<Outcome>,
}
#[derive(Default)]
pub struct Challenge(Mutex<Option<Pending>>);
impl Challenge {
    pub fn clear(&self) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = None;
        }
    }
    fn take(&self, nonce: &str) -> Result<Pending, &'static str> {
        let mut slot = self.0.lock().map_err(|_| SESSION)?;
        if !slot.as_ref().is_some_and(|p| p.nonce == nonce) {
            return Err(SESSION);
        }
        slot.take().ok_or(SESSION)
    }
    pub async fn validate(
        &self,
        window: &Webview,
        relay: &Relay,
        session: u64,
    ) -> Result<(), String> {
        relay.check(session)?;
        let report = window.get_webview("report").ok_or(SESSION)?;
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| SERVICE)?;
        let nonce = hex::encode(bytes);
        let (tx, rx) = oneshot::channel();
        *self.0.lock().map_err(|_| SESSION)? = Some(Pending {
            nonce: nonce.clone(),
            session,
            reply: tx,
        });
        let script = format!(
            "window.dispatchEvent(new CustomEvent('factor:verify-employee',{{detail:{}}}))",
            json!({"nonce":nonce})
        );
        if report.eval(script).is_err() {
            self.clear();
            return Err(SESSION.into());
        }
        let response = tokio::time::timeout(Duration::from_secs(16), rx).await;
        self.clear();
        response.map_err(|_| SERVICE)?.map_err(|_| SESSION)??;
        relay.check(session)
    }
}

#[derive(Deserialize)]
struct User {
    sabun: String,
    role: String,
}
fn check_user(user: User, expected: &str) -> Outcome {
    if !(3..=20).contains(&user.sabun.len())
        || !user.sabun.bytes().all(|c| c.is_ascii_alphanumeric())
        || !matches!(user.role.as_str(), "VIEW" | "USER" | "ADMIN")
        || hex::encode(Sha256::digest(format!("factor.today.v1/{}", user.sabun))) != expected
    {
        return Err(SESSION);
    }
    Ok(())
}

async fn verify(token: Zeroizing<String>, expected: &str) -> Outcome {
    if token.is_empty() || token.len() > 16384 || !token.bytes().all(|c| c.is_ascii_graphic()) {
        return Err(SESSION);
    }
    let client = site::client_builder()
        .map_err(|_| SERVICE)?
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| SERVICE)?;
    let mut response = client
        .get(format!("{}/api/reports/v1/auth/me", site::REPORT))
        .bearer_auth(token.as_str())
        .send()
        .await
        .map_err(|_| SERVICE)?;
    drop(token);
    match response.status().as_u16() {
        401 | 403 => return Err(SESSION),
        200 => (),
        _ => return Err(SERVICE),
    }
    if !response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(SERVICE);
    }
    let mut data = Zeroizing::new(Vec::with_capacity(16384));
    while let Some(chunk) = response.chunk().await.map_err(|_| SERVICE)? {
        if data.len() + chunk.len() > 16384 {
            return Err(SERVICE);
        }
        data.extend_from_slice(&chunk);
    }
    check_user(
        serde_json::from_slice(&data).map_err(|_| SERVICE)?,
        expected,
    )
}

#[tauri::command]
pub async fn field_verify(
    window: Webview,
    challenge: State<'_, Challenge>,
    relay: State<'_, Relay>,
    nonce: String,
    token: String,
) -> Result<bool, String> {
    let token = Zeroizing::new(token);
    site::authorized(&window)?;
    if window.config().identifier != super::ID {
        return Err(SESSION.into());
    }
    let pending = challenge.take(&nonce)?;
    let account = relay
        .schedule_partition(Some(pending.session))?
        .ok_or(SESSION)?;
    let outcome = verify(token, &account).await;
    relay.check(pending.session)?;
    let valid = outcome != Err(SESSION);
    pending.reply.send(outcome).map_err(|_| SESSION)?;
    Ok(valid)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_report_partition_and_checks_role() {
        let key = hex::encode(Sha256::digest(b"factor.today.v1/ABC01"));
        let user = |sabun: &str, role: &str| User {
            sabun: sabun.into(),
            role: role.into(),
        };
        assert!(check_user(user("ABC01", "VIEW"), &key).is_ok());
        assert!(check_user(user("ABC01", "ADMIN"), &key).is_ok());
        assert!(check_user(user("ABC02", "VIEW"), &key).is_err());
        assert!(check_user(user("ABC01", "DENY"), &key).is_err());
        assert!(check_user(user("ABC01", "user"), &key).is_err());
    }
    #[test]
    fn challenge_is_single_use() {
        let c = Challenge::default();
        let (tx, _rx) = oneshot::channel();
        *c.0.lock().unwrap() = Some(Pending {
            nonce: "abc".into(),
            session: 3,
            reply: tx,
        });
        assert!(c.take("old").is_err());
        assert_eq!(c.take("abc").unwrap().session, 3);
        assert!(c.take("abc").is_err());
    }
}

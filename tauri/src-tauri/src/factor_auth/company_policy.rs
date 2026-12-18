//! Authenticated discovery for a fresh FACTOR installation. No policy files
//! or bearer tokens are written. The configured company never receives the
//! Supabase token and the renderer cannot choose a destination.
use super::{Accounts, EXPIRED};
use crate::policy::{accepts_account_policy, apply_account_policy, Profile};
use reqwest::{redirect::Policy, Client, StatusCode};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const URL: &str = "https://report-api.factor.io.kr/api/reports/v1/auth/desktop/policy";
const LIMIT: usize = 32768;
const UNAVAILABLE: &str = "accountUnavailable";

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(u64::MAX, |d| d.as_secs())
}

async fn fetch(token: &str) -> Result<Vec<u8>, &'static str> {
    let client = Client::builder().https_only(true);
    // A test identity is only valid at its disposable loopback issuer.
    #[cfg(test)]
    let (client, url) = match super::TEST_PORT.get() {
        Some(port) => (
            Client::builder(),
            format!("http://127.0.0.1:{port}/api/reports/v1/auth/desktop/policy"),
        ),
        None => (client, URL.to_owned()),
    };
    #[cfg(not(test))]
    let url = URL;
    let client = client
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(9))
        .build()
        .map_err(|_| UNAVAILABLE)?;
    let mut response = client
        .post(url)
        .bearer_auth(token)
        .header("accept", "application/json")
        .header("accept-encoding", "identity")
        .body(Vec::<u8>::new())
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::FORBIDDEN => return Err("validEmpty"),
        StatusCode::UNAUTHORIZED => return Err("accountExpired"),
        _ => return Err(UNAVAILABLE),
    }
    if response.content_length().is_some_and(|n| n > LIMIT as u64)
        || !response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|t| t.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(UNAVAILABLE);
    }
    let mut raw = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > LIMIT - raw.len() {
            return Err(UNAVAILABLE);
        }
        raw.extend_from_slice(&chunk);
    }
    Ok(raw)
}

impl Accounts {
    pub(crate) fn attach_policy(&self, p: &mut Profile) -> Result<(), String> {
        if !accepts_account_policy(p) {
            return Ok(());
        }
        let state = self.lock()?;
        state.active()?;
        if let Some(raw) = state.company_policy.as_ref() {
            if let Err(status) = apply_account_policy(p, raw, now()) {
                p.policy_status = status;
            }
        }
        Ok(())
    }

    pub(super) fn update_signed_policy(
        &self,
        generation: u64,
        raw: Option<Vec<u8>>,
    ) -> Result<(), String> {
        let mut state = self.lock()?;
        if state.active()?.account.generation != generation {
            return Err(EXPIRED.into());
        }
        state.company_policy = raw;
        Ok(())
    }

    pub(crate) async fn discover_policy(
        &self,
        generation: u64,
        mut p: Profile,
    ) -> Result<&'static str, String> {
        let _serial = self.policy_reads.lock().await;
        if !accepts_account_policy(&p) {
            return Ok("missing");
        }
        let token = self.chat_token(generation)?;
        let result = fetch(token.as_str()).await.and_then(|raw| {
            apply_account_policy(&mut p, &raw, now()).map_err(|_| "accountInvalid")?;
            Ok(raw)
        });
        match result {
            Ok(bytes) => {
                self.update_signed_policy(generation, Some(bytes))?;
                Ok("valid")
            }
            Err(status) => {
                self.update_signed_policy(generation, None)?;
                Ok(status)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_https_endpoint_does_not_accept_company_input() {
        let u = reqwest::Url::parse(URL).unwrap();
        assert_eq!(u.scheme(), "https");
        assert_eq!(u.host_str(), Some("report-api.factor.io.kr"));
        assert_eq!(u.path(), "/api/reports/v1/auth/desktop/policy");
        assert!(u.query().is_none() && u.fragment().is_none());
    }
}

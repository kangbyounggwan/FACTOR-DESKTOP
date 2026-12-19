//! A signed MCP registration is bound to one FACTOR account generation and
//! to the administrator's exact provider / server / tool list / expiry.
use super::{approved_entry, auth, INVALID};
use crate::{
    factor_auth::Accounts,
    mcp,
    policy::{Entry, Profile, Server},
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{sync::Mutex, time::Instant};
use tauri::{Manager, Webview};
use zeroize::Zeroizing;

pub(super) const REGISTER: &str =
    "서한 지표 MCP 인증이 필요합니다. MCP 및 플러그인에서 다시 등록하세요.";
struct Credential {
    key: [u8; 32],
    token: Zeroizing<String>,
    until: Instant,
}
#[derive(Default)]
struct State {
    serial: u64,
    active: Option<Credential>,
}
#[derive(Default)]
pub struct Connection(Mutex<State>);
impl Connection {
    pub fn clear(&self) {
        if let Ok(mut state) = self.0.lock() {
            state.active = None;
            state.serial = state.serial.wrapping_add(1);
        }
    }
    fn inspect<T>(
        &self,
        key: &[u8; 32],
        read: impl FnOnce(u64, &Credential) -> T,
    ) -> Result<T, String> {
        let mut state = self.0.lock().map_err(|_| INVALID)?;
        if let Some(active) = state.active.as_ref() {
            if active.key == *key && active.until > Instant::now() {
                return Ok(read(state.serial, active));
            }
        }
        state.active = None;
        Err(REGISTER.into())
    }
    pub(super) fn serial(&self, key: &[u8; 32]) -> Result<u64, String> {
        self.inspect(key, |id, _| id)
    }
    pub(super) fn token(&self, key: &[u8; 32]) -> Result<(u64, String), String> {
        self.inspect(key, |id, active| (id, active.token.to_string()))
    }
    pub(super) async fn register<F: std::future::Future<Output = Result<(), String>>>(
        &self,
        request: &mcp::Request,
        client: &reqwest::Client,
        binding: (&Entry, [u8; 32]),
        verify: impl Fn() -> Result<(), String>,
        allow: impl FnOnce(String) -> F,
        open: impl FnOnce(String) -> Result<(), String>,
    ) -> Result<bool, String> {
        let (entry, registered) = binding;
        let auth = entry.seohan_oauth.as_ref().ok_or(INVALID)?;
        let Server::Http { url } = &entry.server else {
            return Err(INVALID.into());
        };
        if !auth.valid(entry) {
            return Err(INVALID.into());
        }
        let serial = {
            let mut state = self.0.lock().map_err(|_| INVALID)?;
            state.active = None;
            state.serial = state.serial.wrapping_add(1);
            state.serial
        };
        let check = || -> Result<(), String> {
            verify()?;
            if request.cancelled() || self.0.lock().map_err(|_| INVALID)?.serial != serial {
                return Err(INVALID.into());
            }
            Ok(())
        };
        // One native decision, tied to this exact registration. No consent or
        // bearer can cross a different signed scope or a new account epoch.
        check()?;
        let scope = entry
            .read_only_tools
            .iter()
            .map(|tool| match tool.as_str() {
                "seohan_catalog" => Ok("지표 목록"),
                "seohan_query" => Ok("월별 지표"),
                "seohan_detail" => Ok("계산 근거"),
                _ => Err(INVALID),
            })
            .collect::<Result<Vec<_>, _>>()?
            .join(", ");
        allow(format!(
            "서한 지표 MCP\n{url}\n인증 서버  {}\n\n읽기 범위  {scope}\n\n브라우저 인증 후 연결 중에는 조회 조건을 이 서버로 보내고 추가 확인 없이 읽습니다. 질문과 결과는 AI 서버로 보내지 않습니다. 로그아웃하거나 연결이 끝나면 다시 허용해야 합니다.",
            auth.issuer
        )).await?;
        check()?;
        let (token, duration) = request
            .login(auth::authorize(client, url, auth, |address| {
                check()?;
                open(address)
            }))
            .await?;
        let token = Zeroizing::new(token);
        let until = Instant::now() + duration;
        check()?;
        request
            .verify_seohan(
                client.clone(),
                entry.server.clone(),
                token.to_string(),
                &entry.read_only_tools,
            )
            .await?;
        check()?;
        let mut state = self.0.lock().map_err(|_| INVALID)?;
        if state.serial != serial || request.cancelled() || until <= Instant::now() {
            return Err(INVALID.into());
        }
        state.active = Some(Credential {
            key: registered,
            token,
            until,
        });
        Ok(true)
    }
}
pub(super) fn key(p: &Profile, server: &Server, account: u64) -> Result<[u8; 32], String> {
    let (entry, _) = approved_entry(p, server)?;
    let input = serde_json::to_vec(&(account, &p.policy_key, p.policy_expires_at, entry))
        .map_err(|_| INVALID)?;
    Ok(Sha256::digest(input).into())
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Status,
    Register,
    Disconnect,
}
#[tauri::command]
pub async fn seohan_connection(
    window: Webview,
    action: Action,
    server: Server,
    request_id: Option<String>,
) -> Result<bool, String> {
    let initial = crate::profile(&window)?;
    let connection = window.state::<Connection>();
    if matches!(action, Action::Disconnect) {
        connection.clear();
        return Ok(false);
    }
    let accounts = window.state::<Accounts>();
    let registered = key(&initial, &server, accounts.generation()?)?;
    if matches!(action, Action::Status) {
        return Ok(connection.serial(&registered).is_ok());
    }
    let (entry, _) = approved_entry(&initial, &server)?;
    let request = mcp::register(request_id.ok_or(INVALID)?)?;
    let client = mcp::https_client()?;
    let parent = window.window().hwnd().map_err(|_| INVALID)?.0 as isize;
    let confirmation = request.confirmation();
    connection
        .register(
            &request,
            &client,
            (entry, registered),
            || {
                if registered != key(&crate::profile(&window)?, &server, accounts.generation()?)? {
                    return Err(INVALID.into());
                }
                Ok(())
            },
            |message| async move {
                tauri::async_runtime::spawn_blocking(move || {
                    confirmation.allow_company(parent, message)
                })
                .await
                .map_err(|_| INVALID)?
            },
            |address| {
                crate::relay::plugins::open_login(address)
                    .map_err(|_| "브라우저를 열지 못했습니다.".to_string())
            },
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    #[test]
    fn epoch_expiry_and_disconnect_invalidate_credentials() {
        let c = Connection::default();
        let put = |until| {
            c.0.lock().unwrap().active = Some(Credential {
                key: [1; 32],
                token: Zeroizing::new("test-only".into()),
                until,
            })
        };
        put(Instant::now() + Duration::from_secs(300));
        assert!(c.token(&[1; 32]).is_ok());
        assert!(c.token(&[2; 32]).is_err());
        assert!(c.token(&[1; 32]).is_err());
        put(Instant::now());
        assert!(c.token(&[1; 32]).is_err());
        put(Instant::now() + Duration::from_secs(300));
        c.clear();
        assert!(c.token(&[1; 32]).is_err());
    }
}

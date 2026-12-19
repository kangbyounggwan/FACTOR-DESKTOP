//! FACTOR is the desktop identity. Report credentials, signed gateway OAuth
//! and plugin authorizations are narrower, independent connections.
mod browser;
mod client;
mod company_policy;
#[cfg(test)]
pub(crate) static TEST_PORT: std::sync::OnceLock<u16> = std::sync::OnceLock::new();
pub(crate) use client::WorkProfile;
use client::{AuthApi, Options};
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager, Webview};
use tokio::sync::oneshot;
use zeroize::Zeroizing;

const CONFIG: &str =
    "이 설치본에 FACTOR 계정 서버가 설정되지 않았습니다. 관리자에게 설치본을 확인해 주세요.";
const NETWORK: &str =
    "FACTOR 계정 서버에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도해 주세요.";
const AUTH: &str = "인증을 완료하지 못했습니다. 로그인 정보와 계정 상태를 확인해 주세요.";
const EXPIRED: &str = "FACTOR_SESSION_EXPIRED";
const CANCEL: &str = "로그인을 취소했습니다.";

#[derive(Serialize, Clone)]
pub struct Account {
    pub email: String,
    pub provider: String,
    pub generation: u64,
}
struct Session {
    // Verified by /user. Never accept a profile id from the renderer.
    subject: String,
    access: Zeroizing<String>,
    refresh: Zeroizing<String>,
    expires: Instant,
    scope: String,
    account: Account,
}
#[derive(Default)]
struct State {
    generation: u64,
    pending: Option<oneshot::Sender<()>>,
    session: Option<Session>,
    // This is a cache partition, never an authorization to read company data.
    work: Option<(WorkProfile, Instant)>,
    // This envelope is never persisted or shared between FACTOR sign-ins.
    company_policy: Option<Vec<u8>>,
    options: Options,
}
impl State {
    fn invalidate(&mut self) -> Option<Session> {
        self.work = None;
        self.company_policy = None;
        if let Some(cancel) = self.pending.take() {
            let _ = cancel.send(());
        }
        self.generation = self.generation.wrapping_add(1);
        self.session.take()
    }
    fn active(&self) -> Result<&Session, String> {
        self.session
            .as_ref()
            .filter(|s| s.expires > Instant::now())
            .ok_or_else(|| EXPIRED.to_owned())
    }
    fn start(&mut self, req: &Login) -> Result<(u64, oneshot::Receiver<()>), String> {
        if self.pending.is_some() || self.session.is_some() {
            return Err("진행 중인 로그인이 있습니다.".into());
        }
        let enabled = match req {
            Login::Password { signup, .. } => {
                self.options.email_enabled && (!*signup || self.options.signup_enabled)
            }
            Login::Social { provider } => self.options.providers.contains(provider),
        };
        if !enabled {
            return Err("사용 가능한 로그인 방법을 다시 확인하세요.".into());
        }
        let (tx, rx) = oneshot::channel();
        self.generation = self.generation.wrapping_add(1);
        self.pending = Some(tx);
        Ok((self.generation, rx))
    }
    fn accept(
        &mut self,
        generation: u64,
        result: Result<Option<Session>, String>,
    ) -> Result<Option<Account>, String> {
        if self.generation != generation || self.pending.take().is_none() {
            return Err(CANCEL.into());
        }
        self.session = result?;
        Ok(self.session.as_ref().map(|s| s.account.clone()))
    }
}
#[derive(Default)]
pub struct Accounts {
    inner: Mutex<State>,
    renewal: tokio::sync::Mutex<()>,
    policy_reads: tokio::sync::Mutex<()>,
    profile_reads: tokio::sync::Mutex<()>,
}
impl Accounts {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, State>, String> {
        self.inner.lock().map_err(|_| EXPIRED.to_owned())
    }
    pub fn generation(&self) -> Result<u64, String> {
        Ok(self.lock()?.active()?.account.generation)
    }
    pub(crate) fn current_work_profile(&self, generation: u64) -> Option<WorkProfile> {
        let state = self.lock().ok()?;
        let (profile, at) = state.work.as_ref()?;
        (state.active().ok()?.account.generation == generation
            && at.elapsed() < Duration::from_secs(15 * 60))
        .then(|| profile.clone())
    }
    // The bearer token stays in Rust and is never exposed by a command.
    pub(crate) fn chat_token(&self, generation: u64) -> Result<Zeroizing<String>, String> {
        let state = self.lock()?;
        let session = state.active()?;
        if session.account.generation != generation {
            return Err(EXPIRED.into());
        }
        Ok(session.access.clone())
    }
    pub fn schedule_scope(&self, generation: Option<u64>) -> Result<String, String> {
        let state = self.lock()?;
        let s = state.active()?;
        if Some(s.account.generation) != generation {
            return Err("TODAY_IDENTITY".into());
        }
        Ok(s.scope.clone())
    }
    pub fn clear(&self) {
        if let Ok(mut state) = self.lock() {
            state.invalidate();
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Login {
    Password {
        email: String,
        password: String,
        signup: bool,
    },
    Social {
        provider: String,
    },
}
#[derive(Serialize)]
pub struct Boot {
    options: Options,
    account: Option<Account>,
}
#[tauri::command]
pub async fn work_profile(window: Webview, generation: u64) -> Result<client::WorkProfile, String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    // Keep slow profile calls out of the sign-in and token renewal paths.
    let _reader = accounts.profile_reads.lock().await;
    let (subject, token) = {
        let mut state = accounts.lock()?;
        let session = state.active()?;
        if session.account.generation != generation {
            return Err(EXPIRED.into());
        }
        let credentials = (session.subject.clone(), session.access.clone());
        state.work = None;
        credentials
    };
    let profile = AuthApi::configured()?
        .work_profile(&subject, token.as_str())
        .await?;
    let mut state = accounts.lock()?;
    if state.active()?.account.generation != generation {
        return Err(EXPIRED.into());
    }
    state.work = Some((profile.clone(), Instant::now()));
    Ok(profile)
}
#[tauri::command]
pub async fn factor_boot(window: Webview) -> Result<Boot, String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    let _serial = accounts.renewal.lock().await;
    let current = {
        let state = accounts.lock()?;
        if let Ok(s) = state.active() {
            return Ok(Boot {
                options: state.options.clone(),
                account: Some(s.account.clone()),
            });
        }
        state.session.as_ref().map(|s| s.account.generation)
    };
    if let Some(g) = current {
        end(&window, g).await?;
    }
    let options = AuthApi::configured()?.options().await?;
    accounts.lock()?.options = options.clone();
    Ok(Boot {
        options,
        account: None,
    })
}

async fn login(api: &AuthApi, req: Login, generation: u64) -> Result<Option<Session>, String> {
    let (provider, grant) = match req {
        Login::Password {
            email,
            password,
            signup,
        } => {
            let password = Zeroizing::new(password);
            let Some(grant) = api.credentials(email.trim(), &password, signup).await? else {
                return Ok(None);
            };
            ("email".into(), grant)
        }
        Login::Social { provider } => {
            let grant = browser::sign_in(api, &provider).await?;
            (provider, grant)
        }
    };
    api.session(grant, provider, generation).await.map(Some)
}
#[tauri::command]
pub async fn factor_login(window: Webview, request: Login) -> Result<Option<Account>, String> {
    crate::workspace_only(&window)?;
    let api = AuthApi::configured()?;
    let accounts = window.state::<Accounts>();
    let (generation, cancelled) = accounts.lock()?.start(&request)?;
    let result = tokio::select! {
        biased;
        _=cancelled =>return Err(CANCEL.into()),
        _=tokio::time::sleep(Duration::from_secs(180))=>Err("로그인 시간이 지났습니다. 다시 시도해 주세요.".into()),
        res=login(&api,request,generation)=>res,
    };
    let account = accounts.lock()?.accept(generation, result)?;
    if account.is_some() {
        let _ = window.window().unminimize();
        let _ = window.window().set_focus();
    }
    Ok(account)
}
#[tauri::command]
pub fn factor_cancel(window: Webview) -> Result<(), String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    let mut state = accounts.lock()?;
    if state.pending.is_some() {
        state.invalidate();
    }
    Ok(())
}

async fn end(window: &Webview, generation: u64) -> Result<(), String> {
    let _guard = crate::REPORT_OPEN.lock().await;
    let accounts = window.state::<Accounts>();
    let session = {
        let mut state = accounts.lock()?;
        if state
            .session
            .as_ref()
            .is_none_or(|s| s.account.generation != generation)
        {
            return Err(EXPIRED.into());
        }
        state.invalidate()
    };
    window.state::<crate::factor_chat::Requests>().clear();
    window.state::<crate::company::Connection>().clear();
    crate::mcp::cancel_workspace();
    window.state::<crate::field::account::Challenge>().clear();
    window.state::<crate::site::Requests>().close();
    window.state::<crate::relay::Relay>().closed();
    window.state::<crate::seohan::Connection>().clear();
    window.state::<crate::api_provider::ApiProviders>().clear();
    crate::gemini::end(window.app_handle());
    window.state::<crate::agent_link::AgentLink>().clear();
    crate::advice::stop(window.app_handle());
    crate::close_documents(window.app_handle());
    crate::skill_run::close_browser(window.app_handle());
    if let Some(report) = window.get_webview("report") {
        let _ = report.hide();
        if report.close().is_err() {
            // Never reuse a connector whose old WebView could not be torn down.
            let _ = window.window().destroy();
        }
    }
    if let Some(s) = session {
        tauri::async_runtime::spawn(async move {
            if let Ok(api) = AuthApi::configured() {
                api.revoke(&s.access).await
            }
        });
    }
    Ok(())
}
#[tauri::command]
pub async fn factor_logout(window: Webview, generation: u64) -> Result<(), String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    let _serial = accounts.renewal.lock().await;
    end(&window, generation).await
}
#[tauri::command]
pub async fn factor_pulse(window: Webview, generation: u64) -> Result<(), String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    let _serial = accounts.renewal.lock().await;
    let (refresh, scope, provider) = {
        let state = accounts.lock()?;
        let s = state
            .session
            .as_ref()
            .filter(|s| s.account.generation == generation)
            .ok_or(EXPIRED)?;
        if s.expires > Instant::now() + Duration::from_secs(120) {
            return Ok(());
        }
        (
            s.refresh.clone(),
            s.scope.clone(),
            s.account.provider.clone(),
        )
    };
    let api = AuthApi::configured()?;
    let next = async {
        let grant = api.refresh(&refresh).await?;
        api.session(grant, provider, generation).await
    }
    .await;
    match next {
        Ok(s) if s.scope == scope => {
            let mut state = accounts.lock()?;
            if state.generation != generation {
                return Err(EXPIRED.into());
            }
            state.session = Some(s);
            Ok(())
        }
        Err(e) if e == NETWORK && accounts.generation() == Ok(generation) => Ok(()),
        _ => {
            end(&window, generation).await?;
            Err(EXPIRED.into())
        }
    }
}
pub mod profile;
#[cfg(test)]
mod tests;

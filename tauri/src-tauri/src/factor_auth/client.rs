use super::{Account, Session, AUTH, CONFIG, NETWORK};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use url::Url;
use zeroize::Zeroizing;

// Pinned Supabase project. A renderer cannot supply a server or a redirect.
const OAUTH: &[&str] = &[
    "google",
    "azure",
    "apple",
    "kakao",
    "github",
    "facebook",
    "linkedin_oidc",
    "slack_oidc",
    "discord",
    "gitlab",
    "bitbucket",
    "figma",
    "notion",
    "spotify",
    "twitch",
    "twitter",
    "x",
    "zoom",
    "keycloak",
    "workos",
    "snapchat",
    "fly",
    "linkedin",
    "slack",
];
pub(super) fn valid_public(url: &str, key: &str) -> bool {
    let Some(project) = url
        .strip_prefix("https://")
        .and_then(|s| s.strip_suffix(".supabase.co"))
    else {
        return false;
    };
    if project.len() != 20
        || !project
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        || key.len() > 2048
    {
        return false;
    }
    let urlsafe = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    };
    if let Some(s) = key.strip_prefix("sb_publishable_") {
        return (16..=128).contains(&s.len()) && urlsafe(s);
    }
    let parts: Vec<_> = key.split('.').collect();
    if parts.len() != 3 || !parts.iter().all(|s| urlsafe(s)) {
        return false;
    }
    let Ok(raw) = URL_SAFE_NO_PAD.decode(parts[1]) else {
        return false;
    };
    let Ok(p) = serde_json::from_slice::<Value>(&raw) else {
        return false;
    };
    p["role"] == "anon" && p["ref"] == project && p["iss"] == "supabase"
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub email_enabled: bool,
    pub signup_enabled: bool,
    pub providers: Vec<String>,
}
fn custom_id(id: &str) -> bool {
    id.strip_prefix("custom:").is_some_and(|s| {
        (2..=50).contains(&s.len())
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
    })
}
fn options(json: &Value, custom: &str) -> Result<Options, String> {
    let external = json["external"].as_object().ok_or(NETWORK)?;
    let enabled = |id: &str| external.get(id).and_then(Value::as_bool) == Some(true);
    let mut providers = Vec::new();
    for &id in OAUTH {
        if enabled(id)
            && !(id == "slack" && enabled("slack_oidc")
                || id == "linkedin" && enabled("linkedin_oidc")
                || id == "twitter" && enabled("x"))
        {
            providers.push(id.to_owned());
        }
    }
    for id in custom.split(',').filter(|s| !s.is_empty()) {
        if !custom_id(id) || providers.len() >= 60 {
            return Err(CONFIG.into());
        }
        if !providers.iter().any(|s| s == id)
            && external.get(id).and_then(Value::as_bool) != Some(false)
        {
            providers.push(id.into());
        }
    }
    Ok(Options {
        email_enabled: enabled("email"),
        signup_enabled: enabled("email") && json["disable_signup"] == false,
        providers,
    })
}

pub(super) struct AuthApi {
    pub client: Client,
    pub base: String,
    pub key: String,
    pub custom: String,
}
#[derive(Deserialize)]
pub(super) struct Grant {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    token_type: Option<String>,
    id: Option<String>,
}
#[derive(Deserialize)]
struct User {
    id: String,
    email: String,
    role: String,
    is_anonymous: Option<bool>,
    factors: Option<Vec<Value>>,
}

#[derive(Serialize)]
struct Credentials<'a> {
    email: &'a str,
    password: &'a str,
}

const MAX_RESPONSE: usize = 128 * 1024;
async fn reply<T: DeserializeOwned>(req: RequestBuilder) -> Result<T, String> {
    let mut result = req.send().await.map_err(|_| NETWORK)?;
    if !result.status().is_success() {
        return Err(match result.status() {
            StatusCode::TOO_MANY_REQUESTS => "요청이 많습니다. 잠시 후 다시 시도하세요.",
            StatusCode::UNPROCESSABLE_ENTITY => {
                "이메일과 비밀번호 조건을 확인해 주세요. 이미 가입했다면 로그인해 주세요."
            }
            s if s.is_client_error() => AUTH,
            _ => NETWORK,
        }
        .into());
    }
    if result
        .content_length()
        .is_some_and(|n| n > MAX_RESPONSE as u64)
        || !result
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| {
                v.split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .eq_ignore_ascii_case("application/json")
            })
    {
        return Err(NETWORK.into());
    }
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(chunk) = result.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > MAX_RESPONSE {
            return Err(NETWORK.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| NETWORK.into())
}
fn safe_token(token: &str) -> bool {
    (8..=16384).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_graphic())
}
fn user_ok(user: &User) -> bool {
    let id = user.id.as_bytes();
    id.len() == 36
        && id.iter().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                *c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
        && user.role == "authenticated"
        && user.is_anonymous == Some(false)
        && valid_email(&user.email)
}
fn valid_email(email: &str) -> bool {
    email.len() <= 320
        && email
            .split_once('@')
            .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('@'))
        && !email
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || crate::policy::hidden(c))
}
#[derive(Deserialize)]
struct Department {
    name: String,
    company_id: Option<String>,
    factory_id: Option<String>,
    is_active: bool,
}
#[derive(Deserialize)]
struct ProfileRow {
    id: String,
    company_id: Option<String>,
    factory_id: Option<String>,
    department_id: Option<String>,
    department: Option<Department>,
    job_title: Option<String>,
    is_active: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkProfile {
    // Used only for local partitioning. Not a company identity or permission.
    pub(crate) scope: String,
    pub(crate) department: String,
    pub(crate) job_title: String,
    pub(crate) personal: bool,
}
impl WorkProfile {
    fn from_rows(mut rows: Vec<ProfileRow>, subject: &str, issuer: &str) -> Result<Self, String> {
        if subject.is_empty() || issuer.is_empty() || rows.len() > 1 {
            return Err(AUTH.into());
        }
        if let Some(row) = rows.pop() {
            return row.checked(subject, issuer);
        }
        // Successful lookup, no visible active membership. The verified
        // account gets its own private notes, never a previous employer's
        // namespace. Transport, policy and malformed-row errors stay errors.
        Ok(Self {
            scope: hex::encode(Sha256::digest(format!(
                "factor-context-personal-v1\0{issuer}\0{subject}"
            ))),
            department: String::new(),
            job_title: String::new(),
            personal: true,
        })
    }
}
fn display_field(raw: &str) -> String {
    let s = raw.trim();
    if s.encode_utf16().count() > 64
        || s.chars().any(|c| {
            c.is_control() || crate::policy::hidden(c) || matches!(c, '@' | '<' | '>' | '/' | '\\')
        })
    {
        return String::new();
    }
    s.to_owned()
}
impl ProfileRow {
    fn checked(self, subject: &str, issuer: &str) -> Result<WorkProfile, String> {
        if !self.is_active || self.id != subject {
            return Err(AUTH.into());
        }
        let company = self.company_id.as_deref().unwrap_or("");
        let factory = self.factory_id.as_deref().unwrap_or("");
        let id = self.department_id.as_deref().unwrap_or("");
        let department = match self.department {
            Some(d)
                if !company.is_empty()
                    && !id.is_empty()
                    && d.is_active
                    && d.company_id == self.company_id
                    && (d.factory_id.is_none() || d.factory_id == self.factory_id) =>
            {
                display_field(&d.name)
            }
            None if id.is_empty() => String::new(),
            // A relationship hidden by RLS must not enable department memory.
            _ => return Err(AUTH.into()),
        };
        let scope = hex::encode(Sha256::digest(format!(
            "factor-context-dept-v1\0{issuer}\0{subject}\0{company}\0{factory}\0{id}"
        )));
        Ok(WorkProfile {
            scope,
            department,
            job_title: display_field(self.job_title.as_deref().unwrap_or("")),
            personal: false,
        })
    }
}
impl AuthApi {
    // Optional, separate from login. Use only the account's RLS-protected row.
    // There is no fallback to a secret key, a directory search or Auth metadata.
    pub(super) async fn work_profile(
        &self,
        subject: &str,
        token: &str,
    ) -> Result<WorkProfile, String> {
        let origin = self.base.strip_suffix("/auth/v1").ok_or(CONFIG)?;
        let select="id,is_active,company_id,factory_id,department_id,job_title,department:departments!department_id(name,company_id,factory_id,is_active)";
        let mut url = Url::parse(&format!("{origin}/rest/v1/profiles")).map_err(|_| CONFIG)?;
        url.query_pairs_mut()
            .append_pair("select", select)
            .append_pair("id", &format!("eq.{subject}"))
            .append_pair("is_active", "is.true")
            .append_pair("limit", "1");
        let rows: Vec<ProfileRow> = reply(
            self.client
                .get(url)
                .header("apikey", &self.key)
                .bearer_auth(token)
                .header("Accept", "application/json")
                .timeout(Duration::from_secs(5)),
        )
        .await?;
        WorkProfile::from_rows(rows, subject, origin)
    }
    pub fn configured() -> Result<Self, String> {
        // Only the opt-in Windows integration test can install a loopback issuer.
        // Cargo build, including debug builds, never compiles this branch.
        #[cfg(test)]
        if let Some(port) = super::TEST_PORT.get() {
            return Ok(Self {
                client: Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .no_proxy()
                    .build()
                    .map_err(|_| CONFIG)?,
                base: format!("http://127.0.0.1:{port}/auth/v1"),
                key: "native-test-only".into(),
                custom: String::new(),
            });
        }
        let base = option_env!("FACTOR_PUBLIC_AUTH_URL").unwrap_or_default();
        let key = option_env!("FACTOR_PUBLIC_AUTH_KEY").unwrap_or_default();
        if !valid_public(base, key) {
            return Err(CONFIG.into());
        }
        Ok(Self {
            client: crate::mcp::https_client()?,
            base: format!("{base}/auth/v1"),
            key: key.into(),
            custom: option_env!("FACTOR_PUBLIC_AUTH_CUSTOM")
                .unwrap_or_default()
                .into(),
        })
    }
    fn request(&self, method: reqwest::Method, path: &str) -> RequestBuilder {
        self.client
            .request(method, format!("{}{path}", self.base))
            .header("apikey", &self.key)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(13))
    }
    async fn post(&self, path: &str, body: &impl Serialize) -> Result<Grant, String> {
        let body = serde_json::to_vec(body).map_err(|_| AUTH)?;
        reply(
            self.request(reqwest::Method::POST, path)
                .header("Content-Type", "application/json")
                .body(body),
        )
        .await
    }
    pub async fn options(&self) -> Result<Options, String> {
        options(
            &reply(self.request(reqwest::Method::GET, "/settings")).await?,
            &self.custom,
        )
    }
    pub async fn credentials(
        &self,
        email: &str,
        password: &str,
        signup: bool,
    ) -> Result<Option<Grant>, String> {
        if !valid_email(email)
            || password.is_empty()
            || password.len() > 1024
            || password.contains('\0')
        {
            return Err("이메일 주소와 비밀번호를 확인해 주세요.".into());
        }
        let grant = self
            .post(
                if signup {
                    "/signup"
                } else {
                    "/token?grant_type=password"
                },
                &Credentials { email, password },
            )
            .await?;
        if signup && grant.access_token.is_none() && grant.id.is_some() {
            return Ok(None);
        }
        Ok(Some(grant))
    }
    pub fn url(&self, provider: &str, callback: &str, challenge: &str) -> Result<String, String> {
        let mut url = Url::parse(&format!("{}/authorize", self.base)).map_err(|_| CONFIG)?;
        url.query_pairs_mut()
            .append_pair("provider", provider)
            .append_pair("redirect_to", callback)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "s256");
        if provider == "azure" || provider == "keycloak" {
            url.query_pairs_mut().append_pair("scopes", "email");
        }
        Ok(url.into())
    }
    pub async fn exchange(&self, code: &str, verifier: &str) -> Result<Grant, String> {
        self.post(
            "/token?grant_type=pkce",
            &json!({"auth_code":code,"code_verifier":verifier}),
        )
        .await
    }
    pub async fn refresh(&self, token: &str) -> Result<Grant, String> {
        self.post(
            "/token?grant_type=refresh_token",
            &json!({"refresh_token":token}),
        )
        .await
    }
    pub async fn revoke(&self, token: &str) {
        let _ = self
            .request(reqwest::Method::POST, "/logout?scope=local")
            .bearer_auth(token)
            .timeout(Duration::from_secs(5))
            .send()
            .await;
    }
    pub async fn session(
        &self,
        grant: Grant,
        provider: String,
        generation: u64,
    ) -> Result<Session, String> {
        let access = Zeroizing::new(grant.access_token.ok_or(AUTH)?);
        let refresh = Zeroizing::new(grant.refresh_token.ok_or(AUTH)?);
        if !safe_token(&access)
            || !safe_token(&refresh)
            || !grant
                .token_type
                .is_some_and(|s| s.eq_ignore_ascii_case("bearer"))
        {
            return Err(AUTH.into());
        }
        let ttl = grant
            .expires_in
            .filter(|n| *n >= 30)
            .ok_or(AUTH)?
            .min(86400);
        let expires = Instant::now() + Duration::from_secs(ttl);
        // An email, local JWT payload, or a cached profile alone is never a session.
        let user: User = reply(
            self.request(reqwest::Method::GET, "/user")
                .bearer_auth(access.as_str()),
        )
        .await?;
        if !user_ok(&user) {
            return Err(AUTH.into());
        }
        if user
            .factors
            .iter()
            .flatten()
            .any(|f| f["status"] != "unverified")
        {
            self.revoke(&access).await;
            return Err(
                "추가 인증이 필요한 계정입니다. FACTOR 관리자에게 데스크톱 인증 방법을 확인하세요."
                    .into(),
            );
        }
        let scope = hex::encode(Sha256::digest(format!(
            "factor-account-v1\0{}\0{}",
            self.base, user.id
        )));
        Ok(Session {
            subject: user.id,
            access,
            refresh,
            expires,
            scope,
            account: Account {
                email: user.email,
                provider,
                generation,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_an_empty_successful_profile_query_allows_a_separate_personal_partition() {
        let personal = |user, issuer| WorkProfile::from_rows(vec![], user, issuer).unwrap();
        let p = personal("first", "issuer");
        assert!(p.personal && p.department.is_empty() && p.job_title.is_empty());
        assert_eq!(p.scope, personal("first", "issuer").scope);
        assert_ne!(p.scope, personal("first", "another").scope);
        assert_ne!(p.scope, personal("second", "issuer").scope);
        assert!(WorkProfile::from_rows(vec![], "", "issuer").is_err());
        let row = || ProfileRow {
            id: "first".into(),
            is_active: true,
            company_id: None,
            factory_id: None,
            department_id: None,
            department: None,
            job_title: None,
        };
        let member = WorkProfile::from_rows(vec![row()], "first", "issuer").unwrap();
        assert!(!member.personal);
        assert_ne!(p.scope, member.scope);
        assert!(WorkProfile::from_rows(vec![row()], "second", "issuer").is_err());
        assert!(WorkProfile::from_rows(vec![row(), row()], "first", "issuer").is_err());
    }
    #[test]
    fn profiles_are_local_to_the_verified_department_and_have_no_ids_in_display_fields() {
        let row = || ProfileRow {
            id: "subject".into(),
            is_active: true,
            company_id: Some("company".into()),
            factory_id: None,
            department_id: Some("department-a".into()),
            job_title: Some("  조달  ".into()),
            department: Some(Department {
                name: "구매".into(),
                company_id: Some("company".into()),
                factory_id: None,
                is_active: true,
            }),
        };
        let ok = row().checked("subject", "issuer").unwrap();
        assert_eq!(ok.department, "구매");
        assert_eq!(ok.job_title, "조달");
        let payload = serde_json::to_string(&ok).unwrap();
        assert!(
            !payload.contains("company")
                && !payload.contains("subject")
                && !payload.contains("department-a")
        );
        let mut moved = row();
        moved.department_id = Some("department-b".into());
        assert_ne!(ok.scope, moved.checked("subject", "issuer").unwrap().scope);
        assert!(row().checked("other", "issuer").is_err());
        let mut wrong = row();
        wrong.company_id = Some("elsewhere".into());
        assert!(wrong.checked("subject", "issuer").is_err());
        let mut blocked = row();
        blocked.department = None;
        assert!(blocked.checked("subject", "issuer").is_err());
        let mut inactive = row();
        inactive.department.as_mut().unwrap().is_active = false;
        assert!(inactive.checked("subject", "issuer").is_err());
    }
    #[test]
    fn publishable_only() {
        let url = "https://abcdefghijklmnopqrst.supabase.co";
        let legacy = |role: &str| {
            format!(
                "x.{}.y",
                URL_SAFE_NO_PAD.encode(
                    json!({"iss":"supabase","ref":"abcdefghijklmnopqrst","role":role}).to_string()
                )
            )
        };
        assert!(valid_public(url, &legacy("anon")));
        assert!(!valid_public(url, &legacy("service_role")));
        assert!(!valid_public(
            "https://abcdefghijklmnopqrst.supabase.co@evil.invalid",
            &legacy("anon")
        ));
        assert!(!valid_public(url, "sb_secret_not_a_public_client_key"));
        assert!(valid_public(url, "sb_publishable_testing1234567890"));
    }
    #[test]
    fn provider_list_is_advertised_bounded_and_uses_current_names() {
        let p=options(&json!({"external":{"email":true,"anonymous_users":true,"phone":true,"kakao":true,"google":false,"foo":true,"linkedin":true,"linkedin_oidc":true},"disable_signup":true}),"custom:naver").unwrap();
        assert_eq!(p.providers, vec!["kakao", "linkedin_oidc", "custom:naver"]);
        assert!(p.email_enabled && !p.signup_enabled);
        assert!(options(&json!({"external":{}}), "custom:abc/?").is_err());
        assert!(options(&json!({}), "").is_err());
        assert!(
            options(
                &json!({"external":{"email":true},"disable_signup":false}),
                ""
            )
            .unwrap()
            .signup_enabled
        );
    }
}

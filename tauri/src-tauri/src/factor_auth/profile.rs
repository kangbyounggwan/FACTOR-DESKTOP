//! The signed-in user's own name, phone and job title. An account with a
//! FACTOR work profile edits that row under its own RLS. An account without
//! one keeps only a name in Auth metadata. No row is ever created here.
use super::{client::AuthApi, Accounts, CONFIG, EXPIRED, NETWORK};
use reqwest::{header::CONTENT_TYPE, Method, RequestBuilder, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize};
use serde_json::{json, Map, Value};
use std::time::Duration;
use tauri::{Manager, Webview};

const LOAD: &str = "프로필 불러오기 실패 · 잠시 후 다시 시도";
const SAVE: &str = "프로필 저장 실패 · 잠시 후 다시 시도";
const BUSY: &str = "요청 많음 · 잠시 후 다시 시도";
const DENIED: &str = "프로필 접근 권한 없음 · 관리자에게 계정 상태 확인";
const INACTIVE: &str = "프로필 비활성 상태 · 관리자에게 계정 상태 확인";
const NAME: &str = "이름 1~40자 입력";
const NAME_CHARS: &str = "이름에 쓸 수 없는 문자(< > 등) 포함";
const PHONE: &str = "연락처 숫자 7자리 이상 입력 · 기호는 + - ( )만 사용";
const JOB: &str = "직무 64자 이내 입력 · @ < > / \\ 사용 불가";
const UNLINKED: &str = "연락처 · 직무는 소속이 연결된 계정에서만 저장 가능";
const NOTHING: &str = "프로필 변경 내용 없음";
// The renderer reads the profile again when it gets exactly this message.
const CHANGED: &str = "프로필 항목 변경됨 · 확인 후 다시 저장";

// Auth copies the provider's claims, full_name and name among them, over the
// metadata at every social sign-in. It has no claim with this key.
const KEPT: &str = "display_name";

const COLUMNS: &str = "id,full_name,phone,job_title,is_active";
const LIMIT: usize = 128 * 1024;
const WAIT: Duration = Duration::from_secs(8);

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    // The RLS-protected work profile row.
    Profile,
    // No row. Only the name, kept in Auth metadata.
    Account,
}
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    name: String,
    phone: String,
    job_title: String,
    source: Source,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Update {
    // The account kind the form was showing. A save for another kind is
    // refused, so nothing is written on a stale view.
    expect: Source,
    // Only what the user changed. A field that is absent is never written.
    #[serde(default, deserialize_with = "sent")]
    name: Option<String>,
    #[serde(default, deserialize_with = "sent")]
    phone: Option<String>,
    #[serde(default, deserialize_with = "sent")]
    job_title: Option<String>,
}
// A null does not stand for an absent field.
fn sent<'de, D: Deserializer<'de>>(value: D) -> Result<Option<String>, D::Error> {
    String::deserialize(value).map(Some)
}

fn unclear(s: &str) -> bool {
    s.chars()
        .any(|c| c.is_control() || crate::policy::hidden(c))
}
impl Update {
    // Authoritative. The form repeats these rules only for early feedback.
    fn checked(self) -> Result<Self, String> {
        let trimmed = |field: Option<String>| field.map(|s| s.trim().to_owned());
        let next = Self {
            expect: self.expect,
            name: trimmed(self.name),
            phone: trimmed(self.phone),
            job_title: trimmed(self.job_title),
        };
        if next.name.is_none() && next.phone.is_none() && next.job_title.is_none() {
            return Err(NOTHING.into());
        }
        if let Some(name) = &next.name {
            if !(1..=40).contains(&name.chars().count()) {
                return Err(NAME.into());
            }
            if unclear(name) || name.contains(['<', '>']) {
                return Err(NAME_CHARS.into());
            }
        }
        if let Some(phone) = next.phone.as_deref().filter(|phone| !phone.is_empty()) {
            if phone.chars().count() > 20
                || !phone
                    .chars()
                    .all(|c| c.is_ascii_digit() || matches!(c, ' ' | '+' | '-' | '(' | ')'))
                || phone.chars().filter(char::is_ascii_digit).count() < 7
            {
                return Err(PHONE.into());
            }
        }
        // The same display rule the affiliation line applies to a job title.
        if let Some(job) = &next.job_title {
            if job.encode_utf16().count() > 64
                || unclear(job)
                || job.contains(['@', '<', '>', '/', '\\'])
            {
                return Err(JOB.into());
            }
        }
        Ok(next)
    }
}

// Stored text is shown as text only, without control or hidden characters.
fn shown(raw: Option<&str>) -> String {
    let plain: String = raw
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control() && !crate::policy::hidden(*c))
        .collect();
    let cut: String = plain.trim().chars().take(100).collect();
    cut.trim_end().into()
}
fn uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

#[derive(Deserialize)]
struct User {
    id: String,
    #[serde(default)]
    user_metadata: Value,
}
impl User {
    fn profile(&self) -> Profile {
        let name = [KEPT, "full_name", "name"]
            .iter()
            .map(|key| shown(self.user_metadata[*key].as_str()))
            .find(|name| !name.is_empty())
            .unwrap_or_default();
        Profile {
            name,
            phone: String::new(),
            job_title: String::new(),
            source: Source::Account,
        }
    }
}
#[derive(Deserialize)]
struct Row {
    id: String,
    full_name: Option<String>,
    phone: Option<String>,
    job_title: Option<String>,
    is_active: Option<bool>,
}
impl Row {
    fn profile(self, subject: &str, failed: &str) -> Result<Profile, String> {
        if !self.id.eq_ignore_ascii_case(subject) {
            return Err(failed.into());
        }
        if self.is_active != Some(true) {
            return Err(INACTIVE.into());
        }
        Ok(Profile {
            name: shown(self.full_name.as_deref()),
            phone: shown(self.phone.as_deref()),
            job_title: shown(self.job_title.as_deref()),
            source: Source::Profile,
        })
    }
}

// Bounded JSON only. A lost session reads the same as in every other command.
async fn fetch<T: DeserializeOwned>(
    request: RequestBuilder,
    identity: bool,
    failed: &str,
) -> Result<T, String> {
    let mut reply = request
        .header("Accept", "application/json")
        .timeout(WAIT)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if !reply.status().is_success() {
        return Err(match reply.status() {
            StatusCode::UNAUTHORIZED => EXPIRED,
            // Auth answers 403 once the session or its user is gone.
            StatusCode::FORBIDDEN if identity => EXPIRED,
            StatusCode::FORBIDDEN => DENIED,
            StatusCode::TOO_MANY_REQUESTS => BUSY,
            _ => failed,
        }
        .into());
    }
    let json = reply
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        });
    if !json || reply.content_length().is_some_and(|n| n > LIMIT as u64) {
        return Err(failed.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(failed.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| failed.into())
}

// Fails once the session that started the call is no longer the current one.
type Live<'a> = &'a (dyn Fn() -> Result<(), String> + Sync);

struct Own<'a> {
    api: &'a AuthApi,
    token: &'a str,
    live: Live<'a>,
    failed: &'static str,
}
impl Own<'_> {
    fn auth(&self, method: Method) -> RequestBuilder {
        self.api
            .client
            .request(method, format!("{}/user", self.api.base))
            .header("apikey", &self.api.key)
            .bearer_auth(self.token)
    }
    fn rest(&self, method: Method, query: &str) -> Result<RequestBuilder, String> {
        let origin = self.api.base.strip_suffix("/auth/v1").ok_or(CONFIG)?;
        Ok(self
            .api
            .client
            .request(method, format!("{origin}/rest/v1/profiles?{query}"))
            .header("apikey", &self.api.key)
            .bearer_auth(self.token))
    }
    async fn send<T: DeserializeOwned>(
        &self,
        request: RequestBuilder,
        identity: bool,
    ) -> Result<T, String> {
        let reply = fetch(request, identity, self.failed).await;
        (self.live)()?;
        reply
    }
    // The id comes from Auth for this bearer, never from the renderer. Whether
    // a row exists is read again on every call, so a save cannot be steered.
    async fn current(&self) -> Result<(User, Option<Row>), String> {
        let mut user: User = self.send(self.auth(Method::GET), true).await?;
        if !uuid(&user.id) {
            return Err(self.failed.into());
        }
        user.id.make_ascii_lowercase();
        let query = format!("select={COLUMNS}&id=eq.{}&limit=1", user.id);
        let mut rows: Vec<Row> = self.send(self.rest(Method::GET, &query)?, false).await?;
        if rows.len() > 1 {
            return Err(self.failed.into());
        }
        Ok((user, rows.pop()))
    }
    async fn read(&self) -> Result<Profile, String> {
        let (user, row) = self.current().await?;
        match row {
            Some(row) => row.profile(&user.id, self.failed),
            None => Ok(user.profile()),
        }
    }
    async fn write(&self, update: Update) -> Result<Profile, String> {
        let next = update.checked()?;
        let (user, row) = self.current().await?;
        let json = |body: Value| serde_json::to_vec(&body).map_err(|_| self.failed.to_owned());
        let Some(row) = row else {
            if next.expect != Source::Account {
                return Err(CHANGED.into());
            }
            let (Some(name), None, None) = (next.name, next.phone, next.job_title) else {
                return Err(UNLINKED.into());
            };
            let request = self
                .auth(Method::PUT)
                .header(CONTENT_TYPE, "application/json")
                .body(json(json!({ "data": { KEPT: name } }))?);
            let saved: User = self.send(request, true).await?;
            if !saved.id.eq_ignore_ascii_case(&user.id) {
                return Err(self.failed.into());
            }
            return Ok(saved.profile());
        };
        row.profile(&user.id, self.failed)?;
        if next.expect != Source::Profile {
            return Err(CHANGED.into());
        }
        let empty = |s: String| (!s.is_empty()).then_some(s);
        let mut body = Map::new();
        if let Some(name) = next.name {
            body.insert("full_name".into(), json!(name));
            body.insert("name".into(), json!(name));
        }
        if let Some(phone) = next.phone {
            body.insert("phone".into(), json!(empty(phone)));
        }
        if let Some(job) = next.job_title {
            body.insert("job_title".into(), json!(empty(job)));
        }
        let request = self
            .rest(
                Method::PATCH,
                &format!("id=eq.{}&select={COLUMNS}", user.id),
            )?
            .header("Prefer", "return=representation")
            .header(CONTENT_TYPE, "application/json")
            .body(json(Value::Object(body))?);
        let mut rows: Vec<Row> = self.send(request, false).await?;
        // RLS filters a row that is not the caller's own to an empty result.
        match (rows.pop(), rows.is_empty()) {
            (Some(row), true) => row.profile(&user.id, self.failed),
            _ => Err(self.failed.into()),
        }
    }
}

#[tauri::command]
pub async fn factor_profile(window: Webview, generation: u64) -> Result<Profile, String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    // The bearer token stays in Rust and is never exposed by a command.
    let token = accounts.chat_token(generation)?;
    let api = AuthApi::configured()?;
    let live = || accounts.chat_token(generation).map(drop);
    let own = Own {
        api: &api,
        token: &token,
        live: &live,
        failed: LOAD,
    };
    own.read().await
}
#[tauri::command]
pub async fn factor_profile_save(
    window: Webview,
    generation: u64,
    update: Update,
) -> Result<Profile, String> {
    crate::workspace_only(&window)?;
    let accounts = window.state::<Accounts>();
    let token = accounts.chat_token(generation)?;
    let api = AuthApi::configured()?;
    let live = || accounts.chat_token(generation).map(drop);
    let own = Own {
        api: &api,
        token: &token,
        live: &live,
        failed: SAVE,
    };
    own.write(update).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const UID: &str = "00000000-0000-4000-8000-000000000001";
    const TOKEN: &str = "sample-access";

    // An update as the renderer sends it.
    fn update(value: Value) -> Update {
        serde_json::from_value(value).unwrap()
    }
    fn rename(name: &str) -> Update {
        update(json!({"expect":"profile","name":name}))
    }
    fn check(name: &str, phone: &str, job: &str) -> Result<(String, String, String), String> {
        update(json!({"expect":"profile","name":name,"phone":phone,"jobTitle":job}))
            .checked()
            .map(|u| (u.name.unwrap(), u.phone.unwrap(), u.job_title.unwrap()))
    }
    #[test]
    fn name_phone_and_job_title_rules() {
        assert_eq!(
            check("  홍길동  ", " 010-1234-5678 ", " 생산관리 ").unwrap(),
            ("홍길동".into(), "010-1234-5678".into(), "생산관리".into())
        );
        assert_eq!(
            check(&"가".repeat(40), "", "").unwrap(),
            ("가".repeat(40), String::new(), String::new())
        );
        let long = "가".repeat(41);
        for name in ["", "   ", long.as_str()] {
            assert_eq!(check(name, "", "").unwrap_err(), NAME);
        }
        for name in [
            "홍<b>",
            "a>b",
            "홍\u{200b}길동",
            "홍\n길동",
            "홍\u{202e}길동",
        ] {
            assert_eq!(check(name, "", "").unwrap_err(), NAME_CHARS);
        }
        for phone in ["+82 (10) 1234-5678", "0212345", "010 1234 5678"] {
            assert!(check("홍길동", phone, "").is_ok(), "{phone}");
        }
        for phone in [
            "123456",
            "010-12-3",
            "010.1234.5678",
            "010-1234-5678x",
            "０１０１２３４５６７８",
            "010-1234-5678-9012-34",
        ] {
            assert_eq!(check("홍길동", phone, "").unwrap_err(), PHONE, "{phone}");
        }
        assert!(check("홍길동", "", &"가".repeat(64)).is_ok());
        for job in [
            "가".repeat(65),
            "😀".repeat(33),
            "생산/품질".into(),
            "a@b".into(),
            "<b>".into(),
            "a\\b".into(),
            "생산\u{feff}".into(),
            "생산\t관리".into(),
        ] {
            assert_eq!(check("홍길동", "", &job).unwrap_err(), JOB, "{job}");
        }
    }
    #[test]
    fn only_the_fields_that_were_sent_are_checked_and_kept() {
        let one = update(json!({"expect":"profile","phone":" 010-1234-5678 "}))
            .checked()
            .unwrap();
        assert_eq!(
            (one.name, one.phone.as_deref(), one.job_title),
            (None, Some("010-1234-5678"), None)
        );
        let cleared = update(json!({"expect":"profile","jobTitle":"  "}))
            .checked()
            .unwrap();
        assert_eq!(
            (cleared.name, cleared.phone, cleared.job_title.as_deref()),
            (None, None, Some(""))
        );
        // A name that is sent is never empty. One that is not sent is not asked for.
        for (sent, error) in [
            (json!({"expect":"profile","name":" "}), NAME),
            (json!({"expect":"profile","phone":"123"}), PHONE),
            (json!({"expect":"account","jobTitle":"a/b"}), JOB),
            (json!({"expect":"profile"}), NOTHING),
            (json!({"expect":"account"}), NOTHING),
        ] {
            assert_eq!(update(sent).checked().err().unwrap(), error);
        }
    }
    #[test]
    fn an_update_names_the_shown_kind_and_nothing_outside_the_three_fields() {
        let parse = serde_json::from_value::<Update>;
        assert!(parse(json!({"expect":"profile","name":"a","phone":"","jobTitle":""})).is_ok());
        assert!(parse(json!({"expect":"account","name":"a"})).is_ok());
        for extra in ["id", "company_id", "role_id", "source", "job_title"] {
            let mut body = json!({"expect":"profile","name":"a"});
            body[extra] = json!("x");
            assert!(parse(body).is_err(), "{extra}");
        }
        for bad in [
            json!({"name":"a"}),
            json!({"expect":"admin","name":"a"}),
            json!({"expect":"Profile","name":"a"}),
            json!({"expect":null,"name":"a"}),
            json!({"expect":"profile","name":null}),
            json!({"expect":"profile","name":"a","phone":null}),
            json!({"expect":"profile","jobTitle":7}),
        ] {
            assert!(parse(bad.clone()).is_err(), "{bad}");
        }
    }
    fn row(value: Value) -> Row {
        serde_json::from_value(value).unwrap()
    }
    #[test]
    fn only_the_own_active_row_becomes_a_profile() {
        let own = json!({"id":UID,"full_name":"  홍길동 ","phone":null,"job_title":"생산\u{200b}관리","is_active":true});
        let profile = row(own.clone()).profile(UID, LOAD).unwrap();
        assert_eq!(
            serde_json::to_value(&profile).unwrap(),
            json!({"name":"홍길동","phone":"","jobTitle":"생산관리","source":"profile"})
        );
        assert!(row(own.clone()).profile(&UID.to_uppercase(), LOAD).is_ok());
        let other = "00000000-0000-4000-8000-000000000002";
        assert_eq!(row(own.clone()).profile(other, LOAD).unwrap_err(), LOAD);
        for state in [json!(false), json!(null)] {
            let mut inactive = own.clone();
            inactive["is_active"] = state;
            assert_eq!(row(inactive).profile(UID, LOAD).unwrap_err(), INACTIVE);
        }
        assert!(serde_json::from_value::<Row>(json!({"full_name":"홍길동"})).is_err());
        assert_eq!(shown(Some(&"가".repeat(120))).chars().count(), 100);
        // A cut that falls after a space leaves no space at the end, or the
        // form would take the untouched field for a changed one.
        let cut = format!("{} {}", "가".repeat(99), "나".repeat(20));
        assert_eq!(shown(Some(&cut)), "가".repeat(99));
    }
    #[test]
    fn account_name_comes_from_metadata_and_nothing_else() {
        let account = |meta: Value| -> Profile {
            serde_json::from_value::<User>(json!({"id":UID,"user_metadata":meta}))
                .unwrap()
                .profile()
        };
        let named =
            account(json!({"full_name":" 김하나 ","name":"other","job_title":"x","phone":"1"}));
        assert_eq!(
            serde_json::to_value(&named).unwrap(),
            json!({"name":"김하나","phone":"","jobTitle":"","source":"account"})
        );
        assert_eq!(
            account(json!({"full_name":"  ","name":"Hana Kim"})).name,
            "Hana Kim"
        );
        // The name saved here wins over what a social sign-in wrote back.
        let kept = json!({"display_name":" 김하나 ","full_name":"Hana","name":"Hana Kim"});
        assert_eq!(account(kept).name, "김하나");
        assert_eq!(
            account(json!({"display_name":" ","full_name":"Hana"})).name,
            "Hana"
        );
        assert_eq!(
            account(json!({"display_name":7,"name":"Hana Kim"})).name,
            "Hana Kim"
        );
        assert_eq!(account(json!({"full_name":7,"name":["x"]})).name, "");
        assert_eq!(account(json!("text")).name, "");
        assert_eq!(account(json!(null)).name, "");
        let bare: User = serde_json::from_value(json!({"id":UID})).unwrap();
        assert_eq!(bare.profile().name, "");
        assert!(uuid(UID) && uuid(&UID.to_uppercase()));
        for id in [
            "",
            "0000",
            "00000000-0000-4000-8000-00000000000g",
            "00000000 0000-4000-8000-000000000001",
            "00000000-0000-4000-8000-000000000001&select=*",
        ] {
            assert!(!uuid(id), "{id}");
        }
    }

    struct Reply {
        status: &'static str,
        kind: &'static str,
        body: String,
        sized: bool,
    }
    fn reply(status: &'static str, body: Value) -> Reply {
        Reply {
            status,
            kind: "application/json; charset=utf-8",
            body: body.to_string(),
            sized: true,
        }
    }
    fn ok(body: Value) -> Reply {
        reply("200 OK", body)
    }
    fn user(meta: Value) -> Reply {
        ok(
            json!({"id":UID,"email":"member@example.invalid","role":"authenticated","user_metadata":meta}),
        )
    }
    fn stored(name: &str, phone: Value, job: Value) -> Value {
        json!({"id":UID,"full_name":name,"phone":phone,"job_title":job,"is_active":true})
    }
    // Answers one connection per canned reply and keeps what was asked.
    async fn serve(replies: Vec<Reply>) -> (AuthApi, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/auth/v1", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            for reply in replies {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = vec![];
                let mut part = [0; 4096];
                loop {
                    let n = stream.read(&mut part).await.unwrap();
                    assert!(n > 0);
                    buffer.extend_from_slice(&part[..n]);
                    if let Some(end) = buffer.windows(4).position(|b| b == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&buffer[..end]).to_lowercase();
                        let length = head
                            .lines()
                            .find_map(|v| v.strip_prefix("content-length: "))
                            .map_or(0, |v| v.parse::<usize>().unwrap());
                        if buffer.len() >= end + 4 + length {
                            break;
                        }
                    }
                }
                log.lock().unwrap().push(String::from_utf8(buffer).unwrap());
                let length = if reply.sized {
                    format!("Content-Length: {}\r\n", reply.body.len())
                } else {
                    String::new()
                };
                let head = format!(
                    "HTTP/1.1 {}\r\nContent-Type: {}\r\n{length}Connection: close\r\n\r\n",
                    reply.status, reply.kind
                );
                stream.write_all(head.as_bytes()).await.unwrap();
                // A reader that stops at its limit may close before the end.
                let _ = stream.write_all(reply.body.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        let api = AuthApi {
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .build()
                .unwrap(),
            base,
            key: "public-test".into(),
            custom: String::new(),
        };
        (api, seen)
    }
    fn own<'a>(api: &'a AuthApi, live: Live<'a>, failed: &'static str) -> Own<'a> {
        Own {
            api,
            token: TOKEN,
            live,
            failed,
        }
    }
    const ALIVE: Live<'static> = &|| Ok(());
    // Request line, lowercased headers and the JSON body of one request.
    fn parts(request: &str) -> (String, String, Value) {
        let (head, body) = request.split_once("\r\n\r\n").unwrap();
        let (line, headers) = head.split_once("\r\n").unwrap();
        (
            line.trim_end_matches(" HTTP/1.1").to_owned(),
            headers.to_lowercase(),
            serde_json::from_str(body).unwrap_or(Value::Null),
        )
    }

    #[tokio::test]
    async fn a_work_profile_is_read_and_only_the_sent_columns_are_patched() {
        // The stored job title breaks today's rule. It is shown, and it does
        // not stand in the way of saving another field.
        let before = || {
            ok(json!([stored(
                "홍길동",
                json!("010-1234-5678"),
                json!("생산/품질")
            )]))
        };
        let (api, seen) = serve(vec![
            user(json!({"display_name":"metadata is ignored"})),
            before(),
        ])
        .await;
        let read = own(&api, ALIVE, LOAD).read().await.unwrap();
        assert_eq!(
            serde_json::to_value(&read).unwrap(),
            json!({"name":"홍길동","phone":"010-1234-5678","jobTitle":"생산/품질","source":"profile"})
        );
        assert_eq!(seen.lock().unwrap().len(), 2);
        let lookup =
            format!("GET /rest/v1/profiles?select=id,full_name,phone,job_title,is_active&id=eq.{UID}&limit=1");
        for (sent, columns) in [
            (
                json!({"expect":"profile","name":" 홍길순 "}),
                json!({"full_name":"홍길순","name":"홍길순"}),
            ),
            (
                json!({"expect":"profile","phone":"  "}),
                json!({"phone":null}),
            ),
            (
                json!({"expect":"profile","jobTitle":" 생산관리 "}),
                json!({"job_title":"생산관리"}),
            ),
            (
                json!({"expect":"profile","name":"홍길순","phone":"02-123-4567","jobTitle":""}),
                json!({"full_name":"홍길순","name":"홍길순","phone":"02-123-4567","job_title":null}),
            ),
        ] {
            let (api, seen) = serve(vec![
                user(json!({})),
                before(),
                ok(json!([stored("홍길순", json!(null), json!("생산관리"))])),
            ])
            .await;
            let after = own(&api, ALIVE, SAVE).write(update(sent)).await.unwrap();
            assert_eq!(
                serde_json::to_value(&after).unwrap(),
                json!({"name":"홍길순","phone":"","jobTitle":"생산관리","source":"profile"})
            );
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 3);
            for (asked, line) in seen.iter().zip(["GET /auth/v1/user", lookup.as_str()]) {
                let (request, headers, body) = parts(asked);
                assert_eq!(request, line);
                assert!(headers.contains("apikey: public-test"));
                assert!(headers.contains("authorization: bearer sample-access"));
                assert_eq!(body, Value::Null);
            }
            let (request, headers, body) = parts(&seen[2]);
            assert_eq!(
                request,
                format!(
                    "PATCH /rest/v1/profiles?id=eq.{UID}&select=id,full_name,phone,job_title,is_active"
                )
            );
            assert!(headers.contains("prefer: return=representation"));
            assert!(headers.contains("content-type: application/json"));
            assert!(headers.contains("apikey: public-test"));
            assert!(headers.contains("authorization: bearer sample-access"));
            assert_eq!(body, columns);
        }
    }
    #[tokio::test]
    async fn an_account_without_a_row_keeps_only_a_name_in_auth_metadata() {
        let none = || ok(json!([]));
        // The provider's own name stays where the next social sign-in rewrites it.
        let provided = || user(json!({"full_name":"Hana Kim","name":"Hana Kim"}));
        let (api, seen) = serve(vec![
            provided(),
            none(),
            provided(),
            none(),
            user(json!({"full_name":"Hana Kim","name":"Hana Kim","display_name":"김하나"})),
            provided(),
            none(),
            provided(),
            none(),
            provided(),
            none(),
        ])
        .await;
        let before = own(&api, ALIVE, LOAD).read().await.unwrap();
        assert_eq!(
            serde_json::to_value(&before).unwrap(),
            json!({"name":"Hana Kim","phone":"","jobTitle":"","source":"account"})
        );
        let after = own(&api, ALIVE, SAVE)
            .write(update(json!({"expect":"account","name":" 김하나 "})))
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(&after).unwrap(),
            json!({"name":"김하나","phone":"","jobTitle":"","source":"account"})
        );
        // Nothing but a name can be kept without a work profile.
        for sent in [
            json!({"expect":"account","phone":"010-1234-5678"}),
            json!({"expect":"account","jobTitle":"생산관리"}),
            json!({"expect":"account","name":"김하나","phone":""}),
        ] {
            let refused = own(&api, ALIVE, SAVE).write(update(sent)).await;
            assert_eq!(refused.unwrap_err(), UNLINKED);
        }
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 11);
        assert_eq!(seen.iter().filter(|r| r.starts_with("PUT ")).count(), 1);
        let (request, headers, body) = parts(&seen[4]);
        assert_eq!(request, "PUT /auth/v1/user");
        assert!(headers.contains("authorization: bearer sample-access"));
        assert!(headers.contains("content-type: application/json"));
        assert_eq!(body, json!({"data":{"display_name":"김하나"}}));
        assert!(seen
            .iter()
            .all(|r| !r.starts_with("POST ") && !r.starts_with("PATCH ")));
    }
    #[tokio::test]
    async fn a_save_for_another_account_kind_is_refused_and_writes_nothing() {
        // factor-profile.ts reads the profile again on this text.
        assert_eq!(CHANGED, "프로필 항목 변경됨 · 확인 후 다시 저장");
        let mine = || {
            ok(json!([stored(
                "홍길동",
                json!("010-1234-5678"),
                json!("생산관리")
            )]))
        };
        // A row appeared after the name-only form was shown, or the row that
        // was shown is gone.
        for (found, sent) in [
            (mine(), json!({"expect":"account","name":"김하나"})),
            (ok(json!([])), json!({"expect":"profile","name":"김하나"})),
            (ok(json!([])), json!({"expect":"profile","phone":""})),
        ] {
            let (api, seen) = serve(vec![user(json!({})), found]).await;
            let result = own(&api, ALIVE, SAVE).write(update(sent)).await;
            assert_eq!(result.unwrap_err(), CHANGED);
            let seen = seen.lock().unwrap();
            assert_eq!(seen.len(), 2);
            assert!(seen.iter().all(|r| r.starts_with("GET ")));
        }
    }
    #[tokio::test]
    async fn a_patch_that_changes_no_own_row_is_an_error() {
        let mine = || ok(json!([stored("홍길동", json!(null), json!(null))]));
        let other = json!({"id":"00000000-0000-4000-8000-000000000002","full_name":"x","phone":null,"job_title":null,"is_active":true});
        for patched in [
            json!([]),
            json!([other]),
            json!([
                stored("a", json!(null), json!(null)),
                stored("b", json!(null), json!(null))
            ]),
        ] {
            let (api, seen) = serve(vec![user(json!({})), mine(), ok(patched)]).await;
            let result = own(&api, ALIVE, SAVE).write(rename("홍길순")).await;
            assert_eq!(result.unwrap_err(), SAVE);
            assert_eq!(seen.lock().unwrap().len(), 3);
        }
        // An inactive or foreign row is never written to.
        let inactive =
            json!({"id":UID,"full_name":"홍길동","phone":null,"job_title":null,"is_active":false});
        for (found, error) in [(inactive, INACTIVE), (other, SAVE)] {
            let (api, seen) = serve(vec![user(json!({})), ok(json!([found]))]).await;
            let result = own(&api, ALIVE, SAVE).write(rename("홍길순")).await;
            assert_eq!(result.unwrap_err(), error);
            assert_eq!(seen.lock().unwrap().len(), 2);
        }
    }
    #[tokio::test]
    async fn invalid_input_is_refused_before_any_request() {
        let (api, seen) = serve(vec![]).await;
        for (sent, error) in [
            (json!({"expect":"profile","name":""}), NAME),
            (
                json!({"expect":"profile","name":"홍길동","jobTitle":"생산/품질"}),
                JOB,
            ),
            (json!({"expect":"profile"}), NOTHING),
        ] {
            let result = own(&api, ALIVE, SAVE).write(update(sent)).await;
            assert_eq!(result.unwrap_err(), error);
        }
        assert!(seen.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn a_rejected_session_reads_as_expired() {
        let denied = || reply("401 Unauthorized", json!({"msg":"private server message"}));
        let (api, _) = serve(vec![denied()]).await;
        assert_eq!(own(&api, ALIVE, LOAD).read().await.unwrap_err(), EXPIRED);
        let (api, _) = serve(vec![reply(
            "403 Forbidden",
            json!({"code":"session_not_found"}),
        )])
        .await;
        assert_eq!(own(&api, ALIVE, LOAD).read().await.unwrap_err(), EXPIRED);
        let (api, _) = serve(vec![user(json!({})), denied()]).await;
        assert_eq!(own(&api, ALIVE, LOAD).read().await.unwrap_err(), EXPIRED);
        let mine = || ok(json!([stored("홍길동", json!(null), json!(null))]));
        let (api, seen) = serve(vec![user(json!({})), mine(), denied()]).await;
        let result = own(&api, ALIVE, SAVE).write(rename("홍길순")).await;
        assert_eq!(result.unwrap_err(), EXPIRED);
        assert_eq!(seen.lock().unwrap().len(), 3);
        let (api, _) = serve(vec![user(json!({})), ok(json!([])), denied()]).await;
        let result = own(&api, ALIVE, SAVE)
            .write(update(json!({"expect":"account","name":"홍길순"})))
            .await;
        assert_eq!(result.unwrap_err(), EXPIRED);
        // Other refusals keep their own short message and no server text.
        for (status, error) in [
            ("403 Forbidden", DENIED),
            ("429 Too Many Requests", BUSY),
            ("400 Bad Request", LOAD),
            ("500 Internal Server Error", LOAD),
            ("302 Found", LOAD),
        ] {
            let (api, _) = serve(vec![
                user(json!({})),
                reply(status, json!({"message":"private server message"})),
            ])
            .await;
            assert_eq!(own(&api, ALIVE, LOAD).read().await.unwrap_err(), error);
        }
    }
    #[tokio::test]
    async fn oversized_malformed_and_unreachable_replies_fail_closed() {
        let large = format!("[{}]", " ".repeat(LIMIT));
        let cases = [
            ("application/json", large.clone(), true),
            ("application/json", large, false),
            ("text/html", "[]".to_owned(), true),
            ("application/json", "<html>".to_owned(), true),
            ("application/json", "{\"id\":7}".to_owned(), true),
        ];
        for (kind, body, sized) in cases {
            let unusable = Reply {
                status: "200 OK",
                kind,
                body,
                sized,
            };
            let (api, _) = serve(vec![user(json!({})), unusable]).await;
            assert_eq!(own(&api, ALIVE, LOAD).read().await.unwrap_err(), LOAD);
        }
        for id in [
            "not-a-uuid",
            "00000000-0000-4000-8000-000000000001&select=*",
        ] {
            let (api, seen) = serve(vec![ok(json!({"id":id}))]).await;
            assert_eq!(own(&api, ALIVE, LOAD).read().await.unwrap_err(), LOAD);
            assert_eq!(seen.lock().unwrap().len(), 1);
        }
        let (api, _) = serve(vec![]).await;
        assert_eq!(own(&api, ALIVE, LOAD).read().await.unwrap_err(), NETWORK);
    }
    #[tokio::test]
    async fn a_session_that_changed_during_a_request_stops_the_call() {
        let mine = || ok(json!([stored("홍길동", json!(null), json!(null))]));
        // The session is replaced after the n-th reply arrives.
        for (replies, alive, requests) in [
            (vec![user(json!({})), mine()], 0, 1),
            (vec![user(json!({})), mine()], 1, 2),
            (vec![user(json!({})), mine(), mine()], 2, 3),
        ] {
            let (api, seen) = serve(replies).await;
            let checks = AtomicUsize::new(0);
            let live = || {
                if checks.fetch_add(1, Ordering::SeqCst) < alive {
                    Ok(())
                } else {
                    Err(EXPIRED.to_owned())
                }
            };
            let result = own(&api, &live, SAVE).write(rename("홍길순")).await;
            assert_eq!(result.unwrap_err(), EXPIRED);
            assert_eq!(seen.lock().unwrap().len(), requests);
        }
    }
}

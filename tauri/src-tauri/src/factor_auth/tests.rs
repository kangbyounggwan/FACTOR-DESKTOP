use super::*;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn session(generation: u64) -> Session {
    Session {
        subject: "00000000-0000-0000-0000-000000000001".into(),
        access: Zeroizing::new("test_access_only".into()),
        refresh: Zeroizing::new("test_refresh_only".into()),
        expires: Instant::now() + Duration::from_secs(600),
        scope: "partition".into(),
        account: Account {
            email: "one@example.invalid".into(),
            provider: "google".into(),
            generation,
        },
    }
}
fn setup() -> Accounts {
    let a = Accounts::default();
    a.lock().unwrap().options = Options {
        email_enabled: true,
        signup_enabled: false,
        providers: vec!["google".into()],
    };
    a
}
#[test]
fn discovered_policy_is_session_scoped_and_rejects_late_results() {
    let accounts = setup();
    accounts.lock().unwrap().session = Some(session(7));
    accounts.update_signed_policy(7, Some(vec![1])).unwrap();
    assert_eq!(accounts.lock().unwrap().company_policy, Some(vec![1]));
    accounts.clear();
    accounts.lock().unwrap().session = Some(session(8));
    assert!(accounts.update_signed_policy(7, Some(vec![2])).is_err());
    assert!(accounts.lock().unwrap().company_policy.is_none());
}
#[test]
fn cached_affiliation_expires_and_cannot_outlive_the_login() {
    let accounts = setup();
    accounts.lock().unwrap().session = Some(session(7));
    let profile = || WorkProfile {
        scope: "dept-a".into(),
        department: "A".into(),
        job_title: String::new(),
        personal: false,
    };
    assert!(accounts.current_work_profile(7).is_none());
    accounts.lock().unwrap().work = Some((profile(), Instant::now()));
    assert_eq!(accounts.current_work_profile(7).unwrap().scope, "dept-a");
    assert!(accounts.current_work_profile(8).is_none());
    accounts.lock().unwrap().work = Some((profile(), Instant::now() - Duration::from_secs(901)));
    assert!(accounts.current_work_profile(7).is_none());
    accounts.lock().unwrap().work = Some((profile(), Instant::now()));
    accounts.clear();
    accounts.lock().unwrap().session = Some(session(8));
    assert!(accounts.current_work_profile(8).is_none());
}
#[test]
fn settings_deny_unlisted_providers_and_disabled_signup() {
    let a = setup();
    let mut s = a.lock().unwrap();
    for req in [
        Login::Social {
            provider: "github".into(),
        },
        Login::Password {
            email: "one@example.invalid".into(),
            password: "demo-only".into(),
            signup: true,
        },
    ] {
        assert!(s.start(&req).is_err());
    }
    assert!(serde_json::from_value::<Login>(
        json!({"kind":"social","provider":"google","url":"https://example.invalid"})
    )
    .is_err());
}
#[test]
fn cancelled_attempts_cannot_replace_new_account_or_reuse_previous_tasks() {
    let a = setup();
    let login = Login::Social {
        provider: "google".into(),
    };
    let (first, mut cancel) = a.lock().unwrap().start(&login).unwrap();
    assert!(a.lock().unwrap().start(&login).is_err());
    a.clear();
    assert!(cancel.try_recv().is_ok());
    let (second, _) = a.lock().unwrap().start(&login).unwrap();
    assert!(a
        .lock()
        .unwrap()
        .accept(first, Ok(Some(session(first))))
        .is_err());
    let accepted = a
        .lock()
        .unwrap()
        .accept(second, Ok(Some(session(second))))
        .unwrap();
    assert_eq!(
        serde_json::to_value(accepted).unwrap(),
        json!({"email":"one@example.invalid","provider":"google","generation":second})
    );
    assert!(a.schedule_scope(Some(first)).is_err());
    assert!(a.schedule_scope(None).is_err());
    assert_eq!(a.schedule_scope(Some(second)).unwrap(), "partition");
    a.lock().unwrap().session.as_mut().unwrap().expires = Instant::now();
    assert!(a.schedule_scope(Some(second)).is_err());
    assert!(a.generation().is_err());
    a.clear();
    assert!(a.generation().is_err());
}

async fn server(
    replies: Vec<(&'static str, serde_json::Value)>,
) -> (AuthApi, tokio::task::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/auth/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let mut captured = Vec::new();
        for (status, body) in replies {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = vec![];
            let mut tmp = [0; 4096];
            loop {
                let n = stream.read(&mut tmp).await.unwrap();
                assert!(n > 0);
                buffer.extend_from_slice(&tmp[..n]);
                if let Some(end) = buffer.windows(4).position(|b| b == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&buffer[..end]).to_lowercase();
                    let len = headers
                        .lines()
                        .find_map(|v| {
                            v.strip_prefix("content-length: ")
                                .map(|v| v.parse::<usize>().unwrap())
                        })
                        .unwrap_or(0);
                    if buffer.len() >= end + 4 + len {
                        break;
                    }
                }
            }
            captured.push(String::from_utf8(buffer).unwrap());
            let data = body.to_string();
            let reply=format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",data.len());
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
        captured
    });
    (
        AuthApi {
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .build()
                .unwrap(),
            base,
            key: "public-test".into(),
            custom: "".into(),
        },
        server,
    )
}
fn grant() -> serde_json::Value {
    json!({"token_type":"bearer","access_token":"sample-access","refresh_token":"sample-refresh","expires_in":3600})
}
fn user() -> serde_json::Value {
    json!({"factors":null,"role":"authenticated","email":"member@example.invalid","id":"00000000-0000-0000-0000-000000000001","is_anonymous":false})
}

#[tokio::test]
async fn email_flow_verified_user_refresh_and_local_logout() {
    let (api, server) = server(vec![
        ("200 OK", grant()),
        ("200 OK", user()),
        ("200 OK", grant()),
        ("200 OK", user()),
        ("200 OK", json!({})),
    ])
    .await;
    let session = login(
        &api,
        Login::Password {
            email: "member@example.invalid".into(),
            password: "dummy-password".into(),
            signup: false,
        },
        42,
    )
    .await
    .unwrap()
    .unwrap();
    let renewed = api
        .session(
            api.refresh(&session.refresh).await.unwrap(),
            "email".into(),
            42,
        )
        .await
        .unwrap();
    assert_eq!(renewed.scope, session.scope);
    api.revoke(&renewed.access).await;
    let requests = server.await.unwrap();
    assert!(requests[0].starts_with("POST /auth/v1/token?grant_type=password "));
    assert!(requests[1].starts_with("GET /auth/v1/user "));
    assert!(requests[1].contains("Bearer sample-access"));
    assert!(requests[2].starts_with("POST /auth/v1/token?grant_type=refresh_token "));
    assert!(requests[4].starts_with("POST /auth/v1/logout?scope=local "));
    assert!(requests.iter().all(|r| r.contains("apikey: public-test")));
    assert!(requests[1..].iter().all(|s| !s.contains("dummy-password")));
}
#[tokio::test]
async fn failure_is_safe_and_signup_awaits_confirmation() {
    let (api,server)=server(vec![("400 Bad Request",json!({"msg":"private server message"})),("200 OK",user()),("200 OK",grant()),("200 OK",json!({"is_anonymous":true,"role":"authenticated","email":"x@y","id":"00000000-0000-0000-0000-000000000001"}))]).await;
    let check = |signup| api.credentials("a@example.invalid", "dummy-password", signup);
    assert!(matches!(check(false).await, Err(e) if e==AUTH));
    assert!(check(true).await.unwrap().is_none());
    let invalid = check(false).await.unwrap().unwrap();
    assert!(api.session(invalid, "email".into(), 1).await.is_err());
    assert!(server.await.unwrap()[1].starts_with("POST /auth/v1/signup "));
}
#[tokio::test]
async fn browser_loopback_s256_and_exchange_on_correct_callback_only() {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use sha2::{Digest, Sha256};
    let (api, server) = server(vec![("200 OK", grant()), ("200 OK", user())]).await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (tx, rx) = oneshot::channel();
    let g = browser::authorize(&api, "azure", listener, |url| {
        assert!(
            !url.contains("sample-access")
                && !url.contains("verifier")
                && !url.contains("public-test")
        );
        let url = url.parse::<url::Url>().unwrap();
        let params = url
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(params["provider"], "azure");
        assert_eq!(params["scopes"], "email");
        assert_eq!(params["code_challenge_method"], "s256");
        tx.send(params["code_challenge"].to_string()).unwrap();
        let target = params["redirect_to"].to_string();
        tokio::spawn(async move {
            let c = reqwest::Client::builder().no_proxy().build().unwrap();
            let bad = target.rsplit_once('/').unwrap().0;
            let status = c
                .get(format!("{bad}/wrong?code=abcd0123"))
                .send()
                .await
                .unwrap()
                .status();
            assert_eq!(status, 404);
            let status = c
                .get(format!("{target}?code=ok123456"))
                .send()
                .await
                .unwrap()
                .status();
            assert_eq!(status, 200);
        });
        Ok(())
    })
    .await
    .unwrap();
    let session = api.session(g, "azure".into(), 10).await.unwrap();
    assert_eq!(session.account.provider, "azure");
    let requests = server.await.unwrap();
    assert!(requests[0].starts_with("POST /auth/v1/token?grant_type=pkce "));
    let data: serde_json::Value =
        serde_json::from_str(requests[0].split_once("\r\n\r\n").unwrap().1).unwrap();
    assert_eq!(data["auth_code"], "ok123456");
    assert_eq!(
        rx.await.unwrap(),
        URL_SAFE_NO_PAD.encode(Sha256::digest(
            data["code_verifier"].as_str().unwrap().as_bytes()
        ))
    );
}

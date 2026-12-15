use super::*;
use std::io::{BufRead, BufReader, Write};
use std::sync::Arc;

fn read(path: &str) -> Request {
    serde_json::from_value(json!({"service":"report","path":path,"method":"GET","authorization":"Bearer offline-test"})).unwrap()
}
#[test]
fn only_the_site_profile_and_matching_pair_enable_transport() {
    let mut p: Profile =
        serde_json::from_str(include_str!("../../../profiles/seohan.json")).unwrap();
    p.verification = true;
    p.site = true;
    p.identifier = IDENTIFIER.into();
    let preset: Endpoints =
        serde_json::from_str(include_str!("../../../profiles/seohan.site.json")).unwrap();
    #[cfg(feature = "seohan-local")]
    let preset = {
        preset.apply(&mut p);
        assert!(Endpoints::from_profile(&p).is_err());
        p.identifier = crate::field::ID.into();
        p.product = crate::field::PRODUCT.into();
        Endpoints {
            api: REPORT.into(),
            chat: CHAT.into(),
            storage: preset.storage,
        }
    };
    assert_eq!(preset.api, REPORT);
    assert_eq!(preset.chat, CHAT);
    assert_eq!(preset.storage.as_deref(), Some(STORAGE));
    preset.apply(&mut p);
    assert!(Endpoints::from_profile(&p).is_ok());
    p.site = false;
    assert!(Endpoints::from_profile(&p).is_err());
    p.site = true;
    p.chat = Some("https://other.invalid".into());
    assert!(Endpoints::from_profile(&p).is_err());
}
#[test]
fn fixed_destinations_and_minimum_headers() {
    let c = client().unwrap();
    let mut login = read("/api/reports/v1/auth/login");
    login.method = "POST".into();
    login.authorization = None;
    login.content_type = Some("application/json".into());
    login.body = Some(r#"{"sabun":"fixture","password":"not-a-password"}"#.into());
    let request = login.prepare(&c).unwrap();
    assert_eq!(
        request.url().as_str(),
        format!("{REPORT}/api/reports/v1/auth/login")
    );
    assert_eq!(request.headers().len(), 1);
    assert_eq!(request.headers()["Content-Type"], "application/json");
    let mut get = read("/api/reports/v1/auth/methods");
    get.authorization = None;
    assert!(get.prepare(&c).is_ok());
    let mut stream = read("/api/chat/v2/stream");
    stream.service = "chat".into();
    stream.method = "POST".into();
    stream.content_type = Some("application/json".into());
    stream.body = Some(r#"{"message":"상태 확인"}"#.into());
    stream.accept = Some("text/event-stream".into());
    let chat = stream.prepare(&c).unwrap();
    assert_eq!(chat.url().as_str(), format!("{CHAT}/api/chat/v2/stream"));
    assert!(chat.headers()["Authorization"].is_sensitive());
    assert!(!chat.headers().contains_key("origin") && !chat.headers().contains_key("cookie"));
    let mut events = read("/api/reports/v1/runs/001/events?after=27");
    events.last_event_id = Some("27".into());
    assert_eq!(events.prepare(&c).unwrap().headers()["Last-Event-ID"], "27");
    assert!(read("/api/reports/v1/runs?limit=20&q=%EC%84%9C%ED%95%9C")
        .prepare(&c)
        .is_ok());
}
#[test]
fn local_report_store_only_allows_one_authenticated_document_get() {
    let c = client().unwrap();
    let id = "fedcba98765432100123456789abcdef";
    let path = format!("/reports/{id}");
    let chat = |path: &str| {
        let mut req = read(path);
        req.service = "chat".into();
        req
    };
    let prepared = chat(&path).prepare(&c);
    if cfg!(feature = "seohan-local") {
        let request = prepared.unwrap();
        assert_eq!(request.url().as_str(), format!("{CHAT}{path}"));
        assert!(request.headers()["Authorization"].is_sensitive());
        assert_eq!(request.method(), Method::GET);
    } else {
        assert!(prepared.is_err());
    }
    assert!(chat(&format!("/api/chat/v2{path}")).prepare(&c).is_ok());
    assert!(read(&path).prepare(&c).is_err());
    for suffix in [
        "",
        "a",
        &id[..31],
        &id.to_uppercase(),
        "1234567890123456789012345678901z",
    ] {
        assert!(chat(&format!("/reports/{suffix}")).prepare(&c).is_err());
    }
    for suffix in ["?", "?q=1", "#part", "/", "/more", "/../x", "%2f", "0"] {
        assert!(chat(&format!("{path}{suffix}")).prepare(&c).is_err());
    }
    for method in ["POST", "PUT", "PATCH", "DELETE", "HEAD"] {
        let mut request = chat(&path);
        request.method = method.into();
        assert!(request.prepare(&c).is_err());
    }
    let mut unsigned = chat(&path);
    unsigned.authorization = None;
    assert!(unsigned.prepare(&c).is_err());
    let mut body = chat(&path);
    body.content_type = Some("application/json".into());
    body.body = Some("{}".into());
    assert!(body.prepare(&c).is_err());
    let mut stream = chat(&path);
    stream.last_event_id = Some("1".into());
    assert!(stream.prepare(&c).is_err());
}

#[test]
fn no_anonymous_reads_no_unrestricted_url_or_credential_boundary_crossing() {
    let c = client().unwrap();
    for p in [
        "/api/chat/v2/stream",
        "https://other.invalid/api/reports/v1/runs",
        "/api/reports/v1/../../secret",
        "/api/reports/v1/%2E%2E/secret",
        "/api/reports/v1/%252e/secret",
        "/api/reports/v1/%2Fsecret",
        "/api/reports/v1//host",
        "/api/reports/v1/a\\b",
        "/api/reports/v1/runs?%61ccess_token=bad",
        "/api/reports/v1/runs#bad",
        "/api/reports/v1/runs?password=bad",
        "/api/reports/v1/runs\r\nx:y",
    ] {
        assert!(read(p).prepare(&c).is_err(), "{p}");
    }
    for auth in [
        None,
        Some("Bearer "),
        Some("Basic no"),
        Some("Bearer a\r\nx: bad"),
    ] {
        let mut r = read("/api/reports/v1/runs");
        r.authorization = auth.map(str::to_string);
        assert!(r.prepare(&c).is_err());
    }
    let mut r = read("/api/reports/v1/auth/login");
    r.authorization = None;
    r.method = "POST".into();
    r.body = Some("{}".into());
    assert!(r.prepare(&c).is_err());
    let mut r = read("/api/reports/v1/runs");
    r.method = "CONNECT".into();
    assert!(r.prepare(&c).is_err());
    let mut r = read("/api/reports/v1/runs");
    r.last_event_id = Some("1\n".into());
    assert!(r.prepare(&c).is_err());
}

// The HTTP fixture is bound to this machine. Only the stream reader uses its
// URL; neither the request validator nor the production client permits HTTP.
async fn fixture(status: &str, body: &str, extra: usize) -> (Result<(), ()>, Vec<Value>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let response=format!("HTTP/1.1 {status}\r\nContent-Type: text/event-stream\r\nSet-Cookie: private=session\r\nX-Conversation-Id: offline-id\r\nX-Factor-Harness: 3\r\nLocation: /skip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()+extra);
    let service = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        for line in BufReader::new(&socket).lines() {
            if line.unwrap().is_empty() {
                break;
            }
        }
        for chunk in response.as_bytes().chunks(13) {
            socket.write_all(chunk).unwrap()
        }
    });
    let c = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let request = c.get(format!("http://{address}/test")).build().unwrap();
    let out = Arc::new(Mutex::new(Vec::new()));
    let result = transfer(c, request, |e| {
        out.lock().unwrap().push(e);
        Ok(())
    })
    .await;
    service.join().unwrap();
    let frames = Arc::try_unwrap(out).unwrap().into_inner().unwrap();
    (result, frames)
}
#[tokio::test]
async fn stream_preserves_only_expected_headers_and_distinguishes_failure() {
    let body = "data: 한글\n\ndata: [DONE]\n\n";
    let (r, v) = fixture("200 OK", body, 0).await;
    r.unwrap();
    assert_eq!(v[0]["headers"]["x-conversation-id"], "offline-id");
    assert_eq!(v[0]["headers"]["x-factor-harness"], "3");
    assert!(v[0]["headers"]["location"].is_null() && v[0]["headers"]["set-cookie"].is_null());
    let raw: Vec<u8> = v[1..]
        .iter()
        .flat_map(|f| STANDARD.decode(f["data"].as_str().unwrap()).unwrap())
        .collect();
    assert_eq!(raw, body.as_bytes());
    let (r, v) = fixture("302 Found", "", 0).await;
    assert!(r.is_err() && v.is_empty());
    assert!(fixture("200 OK", body, 6).await.0.is_err());
    let (r, v) = fixture("401 Unauthorized", "{}", 0).await;
    assert!(r.is_ok());
    assert_eq!(v[0]["status"], 401);
}
#[tokio::test]
async fn requests_are_unique_bounded_and_cancelled_on_session_close() {
    let requests = Requests::default();
    let mut running = Vec::new();
    assert!(requests.insert("invalid").is_err());
    for i in 0..32 {
        running.push(requests.insert(&format!("{i:036}")).unwrap());
        assert!(requests.insert(&format!("{i:036}")).is_err());
    }
    assert!(requests.insert(&format!("{:036}", 33)).is_err());
    requests.close();
    for mut watcher in running {
        assert!(watcher.has_changed().unwrap());
        assert!(*watcher.borrow_and_update());
    }
}

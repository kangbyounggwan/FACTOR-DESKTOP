//! An explicit, credential-free readiness check. It never accepts a tool name,
//! follows a redirect or requests an address learned from returned metadata.
use super::{auth, mcp, Profile, Url, PATH};
use reqwest::{header, Client, StatusCode};
use serde_json::json;
use std::time::Duration;

#[repr(i32)]
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(super) enum Failure {
    Address = 11,
    Network = 12,
    WebPage = 13,
    Route = 14,
    Challenge = 15,
    Resource = 16,
    Issuer = 17,
    Login = 18,
}
impl Failure {
    pub(super) fn message(self) -> &'static str {
        use Failure::*;
        match self {
            Address => "승인한 서한 MCP 주소와 인증 서버 주소를 확인하세요.",
            Network => "서한 MCP에 연결하지 못했습니다. 사내망과 인증서를 확인하세요.",
            WebPage => "MCP 주소에서 웹 페이지 또는 화면 이동을 반환했습니다. 관리자에게 게이트웨이 경로 확인을 요청하세요.",
            Route => "서한 MCP 경로를 찾을 수 없습니다. 서버 배포와 경로 설정을 확인하세요.",
            Challenge => "서한 MCP 인증 안내를 확인하지 못했습니다. 서버와 인증 설정을 확인하세요.",
            Resource => "서한 MCP 인증 문서의 주소 또는 읽기 권한이 맞지 않습니다.",
            Issuer => "서한 MCP에 등록된 인증 서버와 승인 설정이 다릅니다.",
            Login => "인증 서버의 로그인 주소 또는 PKCE 지원을 확인하지 못했습니다.",
        }
    }
}
fn origin(s: &str) -> bool {
    s.len() <= 256
        && s.starts_with("https://")
        && Url::parse(s).is_ok_and(|u| u.origin().ascii_serialization() == s)
}
fn challenge(status: StatusCode, media: &str, header: &str, metadata: &str) -> Result<(), Failure> {
    if status == StatusCode::NOT_FOUND {
        return Err(Failure::Route);
    }
    if status.is_redirection()
        || media
            .split(';')
            .next()
            .is_some_and(|s| s.trim().eq_ignore_ascii_case("text/html"))
    {
        return Err(Failure::WebPage);
    }
    let valid = header.split_once(' ').is_some_and(|(kind, params)| {
        kind.eq_ignore_ascii_case("bearer")
            && params.split(',').any(|field| {
                field
                    .trim()
                    .strip_prefix("resource_metadata=")
                    .is_some_and(|v| v == format!("\"{metadata}\""))
            })
    });
    if status != StatusCode::UNAUTHORIZED || !valid {
        return Err(Failure::Challenge);
    }
    Ok(())
}
pub(super) async fn probe(
    client: &Client,
    resource: &str,
    issuer: Option<&str>,
) -> Result<(), Failure> {
    tokio::time::timeout(Duration::from_secs(18), check(client, resource, issuer))
        .await
        .map_err(|_| Failure::Network)?
}
async fn check(client: &Client, resource: &str, issuer: Option<&str>) -> Result<(), Failure> {
    let base = resource
        .strip_suffix(PATH)
        .filter(|s| origin(s))
        .ok_or(Failure::Address)?;
    if issuer.is_some_and(|s| !origin(s)) {
        return Err(Failure::Address);
    }
    let metadata = format!("{base}/.well-known/oauth-protected-resource{PATH}");
    let msg = json!({"jsonrpc":"2.0","method":"initialize","id":1,
        "params":{"protocolVersion":"2025-06-18","capabilities":{},
        "clientInfo":{"name":"factor-desktop-check","version":env!("CARGO_PKG_VERSION")}}});
    let r = client
        .post(resource)
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header(header::CONTENT_TYPE, "application/json")
        .body(msg.to_string())
        .timeout(Duration::from_secs(7))
        .send()
        .await
        .map_err(|_| Failure::Network)?;
    let get = |k| {
        r.headers()
            .get(k)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
    };
    challenge(
        r.status(),
        get(header::CONTENT_TYPE),
        get(header::WWW_AUTHENTICATE),
        &metadata,
    )?;
    drop(r);
    let doc = auth::document(client.get(&metadata), "metadata")
        .await
        .map_err(|_| Failure::Resource)?;
    let list = doc["authorization_servers"]
        .as_array()
        .ok_or(Failure::Resource)?;
    let matches = |s: &str| {
        list.iter().any(|v| {
            v.as_str()
                .is_some_and(|url| url == s || url.strip_suffix('/') == Some(s))
        })
    };
    if issuer.is_some_and(|s| !matches(s)) {
        return Err(Failure::Issuer);
    }
    let supported = list
        .iter()
        .filter_map(|v| v.as_str())
        .map(|url| url.strip_suffix('/').unwrap_or(url))
        .any(|url| origin(url) && auth::resource_ok(&doc, resource, url));
    if !supported || issuer.is_some_and(|s| !auth::resource_ok(&doc, resource, s)) {
        return Err(Failure::Resource);
    }
    // Only connect to the explicitly supplied issuer. Omitted means resource-only.
    if let Some(s) = issuer {
        auth::discover(client, s)
            .await
            .map_err(|_| Failure::Login)?;
    }
    Ok(())
}

// For administrators commissioning the Windows verification build before a
// policy has been signed. No profile is written, and no provider is registered.
pub fn check_cli(args: Vec<String>) -> i32 {
    let profile: Profile =
        serde_json::from_str(include_str!("../../../dist/profile.json")).expect("profile");
    if !profile.verification || profile.track != "seohan" || !(1..=2).contains(&args.len()) {
        return Failure::Address as i32;
    }
    let (Ok(rt), Ok(client)) = (tokio::runtime::Runtime::new(), mcp::https_client()) else {
        return Failure::Network as i32;
    };
    let issuer = args.get(1).map(String::as_str);
    match rt.block_on(probe(&client, &args[0], issuer)) {
        Ok(()) if issuer.is_some() => 0,
        Ok(()) => 10,
        Err(f) => f as i32,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn check_needs_exact_anonymous_challenge_not_erp_html() {
        let url = "https://m.example/.well-known/oauth-protected-resource/api/chat/seohan-mcp";
        let h = format!("Bearer error=\"invalid_token\", resource_metadata=\"{url}\"");
        let run = |s, m, h| challenge(s, m, h, url);
        assert_eq!(
            run(StatusCode::UNAUTHORIZED, "application/json", &h),
            Ok(())
        );
        assert_eq!(
            run(StatusCode::OK, "text/html; charset=UTF-8", ""),
            Err(Failure::WebPage)
        );
        assert_eq!(run(StatusCode::FOUND, "", ""), Err(Failure::WebPage));
        assert_eq!(
            run(StatusCode::NOT_FOUND, "application/json", ""),
            Err(Failure::Route)
        );
        assert_eq!(
            run(StatusCode::OK, "application/json", &h),
            Err(Failure::Challenge)
        );
        for s in [
            "",
            "Basic realm=x",
            "Bearer resource_metadata=\"https://wrong.invalid/\"",
        ] {
            assert_eq!(
                run(StatusCode::UNAUTHORIZED, "", s),
                Err(Failure::Challenge)
            );
        }
        assert!(origin("https://example.invalid:9012"));
        for s in [
            "http://m.example",
            "https://m.example/",
            "https://a@b",
            "https://m.example?token=abc",
            "https://m.example/#foo",
        ] {
            assert!(!origin(s));
        }
    }
}

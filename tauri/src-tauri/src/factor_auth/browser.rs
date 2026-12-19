use super::{
    client::{AuthApi, Grant},
    AUTH,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::{net::Ipv4Addr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use url::form_urlencoded;
use zeroize::Zeroizing;

const PORT: u16 = 41792;
const CANCELLED: &str = "브라우저에서 로그인을 취소했거나 접근을 허용하지 않았습니다.";
const INVALID: &str = "로그인 응답을 확인하지 못했습니다. 브라우저에서 다시 시작해 주세요.";

fn random() -> Result<String, String> {
    let mut data = [0; 32];
    getrandom::fill(&mut data).map_err(|_| AUTH)?;
    Ok(URL_SAFE_NO_PAD.encode(data))
}

// The nonce is a fresh redirect path component. Supabase itself handles the
// provider's OAuth state. A stray request, e.g. a favicon, cannot consume it.
fn parse(bytes: &[u8], host: &str, path: &str) -> Option<Result<String, String>> {
    let text = std::str::from_utf8(bytes).ok()?;
    let mut lines = text.split("\r\n");
    let target = lines
        .next()?
        .strip_prefix("GET ")?
        .strip_suffix(" HTTP/1.1")?;
    let mut hosts = lines.take_while(|v| !v.is_empty()).filter_map(|line| {
        let (k, v) = line.split_once(':')?;
        k.eq_ignore_ascii_case("host").then(|| v.trim())
    });
    if hosts.next() != Some(host) || hosts.next().is_some() || target.contains('#') {
        return None;
    }
    let (route, query) = target.split_once('?')?;
    if route != path {
        return None;
    }
    let mut result = None;
    for (k, v) in form_urlencoded::parse(query.as_bytes()) {
        match k.as_ref() {
            "error" | "error_code" => return Some(Err(CANCELLED.into())),
            "code"
                if result.is_none()
                    && (8..=512).contains(&v.len())
                    && v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')) =>
            {
                result = Some(Ok(v.into_owned()))
            }
            _ => return Some(Err(INVALID.into())),
        }
    }
    result
}
async fn read(mut stream: TcpStream, host: &str, path: &str) -> Option<Result<String, String>> {
    let mut buf = [0u8; 8192];
    let mut end = 0;
    while end < buf.len() && !buf[..end].windows(4).any(|p| p == b"\r\n\r\n") {
        let n = stream.read(&mut buf[end..]).await.ok()?;
        if n == 0 {
            return None;
        }
        end += n;
    }
    let res = if buf[..end].windows(4).any(|p| p == b"\r\n\r\n") {
        parse(&buf[..end], host, path)
    } else {
        None
    };
    let (status, text) = match &res {
        Some(Ok(_)) => (
            "200 OK",
            "인증 응답을 받았습니다. FACTOR Desktop으로 돌아가 로그인을 확인해 주세요.",
        ),
        Some(Err(_)) => (
            "400 Bad Request",
            "인증을 마치지 못했습니다. FACTOR Desktop에서 다시 시도해 주세요.",
        ),
        None => ("404 Not Found", "이 창을 닫아 주세요."),
    };
    let content=format!("<!doctype html><html lang=ko><meta charset=utf-8><title>FACTOR Desktop</title><main><h1>FACTOR Desktop</h1><p>{text}</p></main></html>");
    let response=format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{content}",content.len());
    let _ = stream.write_all(response.as_bytes()).await;
    res
}
pub(super) async fn sign_in(api: &AuthApi, provider: &str) -> Result<Grant, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, PORT))
        .await
        .map_err(|_| {
            "로그인 응답 포트가 사용 중입니다. 다른 로그인 창을 닫고 다시 시도해 주세요."
        })?;
    authorize(api, provider, listener, |url| {
        // Only the cargo integration test has a synthetic, loopback issuer.
        // Hand its request to the test instead of opening a personal browser.
        #[cfg(test)]
        if let Some(port) = super::TEST_PORT.get() {
            if !url.starts_with(&format!("http://127.0.0.1:{port}/auth/v1/authorize?")) {
                return Err(INVALID.into());
            }
            let open = api.client.get(url);
            tokio::spawn(async move {
                let _ = open.send().await;
            });
            return Ok(());
        }
        crate::relay::plugins::open_login(url)
            .map_err(|_| "기본 브라우저를 열지 못했습니다.".to_string())
    })
    .await
}
pub(super) async fn authorize(
    api: &AuthApi,
    provider: &str,
    listener: TcpListener,
    open: impl FnOnce(String) -> Result<(), String>,
) -> Result<Grant, String> {
    let host = listener.local_addr().map_err(|_| AUTH)?.to_string();
    let path = format!("/factor/desktop/{}", random()?);
    let verifier = Zeroizing::new(random()?);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let url = api.url(provider, &format!("http://{host}{path}"), &challenge)?;
    open(url)?;
    let code = loop {
        let (stream, peer) = listener.accept().await.map_err(|_| INVALID)?;
        if !peer.ip().is_loopback() {
            continue;
        }
        if let Ok(Some(res)) = timeout(Duration::from_secs(2), read(stream, &host, &path)).await {
            break Zeroizing::new(res?);
        }
    };
    drop(listener);
    api.exchange(&code, &verifier).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn callback_accepts_exact_nonce_and_host_once() {
        let parse_request = |uri: &str, host: &str| {
            parse(
                format!("GET {uri} HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes(),
                "127.0.0.1:41792",
                "/nonce",
            )
        };
        let get = |v: &str| parse_request(v, "127.0.0.1:41792");
        assert_eq!(get("/nonce?code=12345678"), Some(Ok("12345678".into())));
        assert!(get("/other?code=12345678").is_none());
        assert!(get("/favicon.ico").is_none());
        assert!(parse_request("/nonce?code=12345678", "localhost:41792").is_none());
        assert!(parse_request(
            "/nonce?code=12345678",
            "127.0.0.1:41792\r\nHost: evil.invalid"
        )
        .is_none());
        for uri in [
            "/nonce?code=12345678&code=abcd5678",
            "/nonce?code=ab",
            "/nonce?access_token=no",
            "/nonce?error=denied",
            "/nonce?code=abcd5678&error=denied",
            "/nonce?code=abcd5678&next=foo",
        ] {
            assert!(get(uri).unwrap().is_err());
        }
    }
    #[test]
    fn verifier_is_fresh_and_never_a_browser_parameter() {
        let v = random().unwrap();
        assert_ne!(v, random().unwrap());
        assert_eq!(v.len(), 43);
        assert_eq!(
            URL_SAFE_NO_PAD.encode(Sha256::digest(
                b"dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
            )),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }
}

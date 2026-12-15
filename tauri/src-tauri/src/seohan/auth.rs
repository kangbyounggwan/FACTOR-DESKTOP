//! Public client, authorization code + S256 PKCE. The issuer, resource, client
//! and loopback redirect are pinned by policy. No renderer-supplied endpoints,
//! refresh tokens, disk storage, or report credentials.
use super::{OAuth, PATH};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, RequestBuilder};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use url::{form_urlencoded, Url};

const SCOPE: &str = "catalog:read metrics:read evidence:read";
const META: &str =
    "서한 MCP의 인증 정보를 확인하지 못했습니다. 사내망과 게이트웨이 설정을 확인하세요.";
const AUTH: &str = "서한 MCP 로그인에 실패했습니다. 계정과 조회 권한을 확인하세요.";
const DENIED: &str = "MCP_CANCELLED: 브라우저에서 서한 MCP 로그인을 취소했습니다.";
const CALLBACK: &str = "/factor/seohan/callback";
#[cfg(test)]
mod tests;

fn random() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| AUTH)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}
pub(super) async fn document(req: RequestBuilder, error: &str) -> Result<Value, String> {
    let mut r = req
        .timeout(Duration::from_secs(10))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| error)?;
    if r.status() != 200
        || !r
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| {
                s.split(';')
                    .next()
                    .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"))
            })
    {
        return Err(error.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| error)? {
        if bytes.len() + chunk.len() > 65536 {
            return Err(error.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| error.into())
}
fn issuer_match(s: &str, issuer: &str) -> bool {
    s == issuer || s.strip_suffix('/') == Some(issuer)
}
pub(super) fn resource_ok(doc: &Value, resource: &str, issuer: &str) -> bool {
    doc["resource"] == resource
        && doc["authorization_servers"]
            .as_array()
            .is_some_and(|items| {
                items
                    .iter()
                    .any(|v| v.as_str().is_some_and(|s| issuer_match(s, issuer)))
            })
        && doc["scopes_supported"].as_array().is_some_and(|scopes| {
            SCOPE
                .split_whitespace()
                .all(|s| scopes.iter().any(|v| v == s))
        })
}
fn endpoints(doc: &Value, issuer: &str) -> Result<(Url, Url), String> {
    if !doc["issuer"]
        .as_str()
        .is_some_and(|s| issuer_match(s, issuer))
        || !doc["code_challenge_methods_supported"]
            .as_array()
            .is_some_and(|a| a.iter().any(|s| s == "S256"))
    {
        return Err(META.into());
    }
    let endpoint = |key: &str| -> Result<Url, String> {
        let raw = doc[key].as_str().ok_or(META)?;
        let u = Url::parse(raw).map_err(|_| META)?;
        if u.origin().ascii_serialization() != issuer
            || u.scheme() != "https"
            || u.as_str() != raw
            || !u.username().is_empty()
            || u.password().is_some()
            || u.fragment().is_some()
            || u.query().is_some()
            || u.path() == "/"
        {
            return Err(META.into());
        }
        Ok(u)
    };
    Ok((
        endpoint("authorization_endpoint")?,
        endpoint("token_endpoint")?,
    ))
}

fn read_code(
    header: &str,
    host: &str,
    state: &str,
    issuer: &str,
) -> Option<Result<String, String>> {
    let mut lines = header.split("\r\n");
    let mut parts = lines.next()?.split(' ');
    if parts.next()? != "GET" {
        return None;
    }
    let q = parts.next()?.strip_prefix(CALLBACK)?.strip_prefix('?')?;
    if parts.next()? != "HTTP/1.1" || parts.next().is_some() {
        return None;
    }
    let mut hosts = lines
        .filter_map(|line| line.split_once(':'))
        .filter(|(k, _)| k.eq_ignore_ascii_case("host"));
    if hosts.next()?.1.trim() != host || hosts.next().is_some() {
        return None;
    }
    let mut params = HashMap::new();
    for (k, v) in form_urlencoded::parse(q.as_bytes()) {
        if params.insert(k, v).is_some() {
            return None;
        }
    }
    if params.get("state")? != state {
        return None;
    }
    if params.get("iss").is_some_and(|s| !issuer_match(s, issuer)) {
        return Some(Err(AUTH.into()));
    }
    if let Some(problem) = params.get("error") {
        return Some(Err(if problem == "access_denied" {
            DENIED
        } else {
            AUTH
        }
        .into()));
    }
    let code = params.get("code")?;
    if code.is_empty() || code.len() > 4096 || !code.bytes().all(|b| b.is_ascii_graphic()) {
        return Some(Err(AUTH.into()));
    }
    Some(Ok(code.to_string()))
}

async fn callback(
    mut socket: TcpStream,
    host: &str,
    state: &str,
    issuer: &str,
) -> Option<Result<String, String>> {
    let mut data = [0u8; 8192];
    let mut n = 0;
    while n < data.len() {
        let count = socket.read(&mut data[n..]).await.ok()?;
        if count == 0 {
            return None;
        }
        n += count;
        if data[..n].windows(4).any(|s| s == b"\r\n\r\n") {
            break;
        }
    }
    let (header, _) = std::str::from_utf8(&data[..n])
        .ok()?
        .split_once("\r\n\r\n")?;
    let result = read_code(header, host, state, issuer);
    let (status, msg) = match &result {
        Some(Ok(_)) => (
            "200 OK",
            "로그인 응답을 받았습니다. FACTOR Desktop 업무 대화에서 조회 결과를 확인하세요.",
        ),
        Some(Err(_)) => (
            "400 Bad Request",
            "로그인을 마치지 못했습니다. FACTOR Desktop으로 돌아가세요.",
        ),
        None => ("400 Bad Request", "요청을 확인할 수 없습니다."),
    };
    let response=format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nCache-Control: no-store\r\n\r\n{msg}",msg.len());
    let _ = socket.write_all(response.as_bytes()).await;
    result
}
fn access(doc: &Value) -> Result<String, String> {
    if !doc["token_type"]
        .as_str()
        .is_some_and(|t| t.eq_ignore_ascii_case("bearer"))
        || doc.get("scope").is_some_and(|s| {
            !s.as_str().is_some_and(|scope| {
                SCOPE
                    .split_whitespace()
                    .all(|name| scope.split_whitespace().any(|v| v == name))
            })
        })
        || doc
            .get("expires_in")
            .is_some_and(|t| t.as_u64().unwrap_or(0) == 0)
    {
        return Err(AUTH.into());
    }
    let value = doc["access_token"].as_str().ok_or(AUTH)?;
    if value.is_empty() || value.len() > 8192 || !value.bytes().all(|c| c.is_ascii_graphic()) {
        return Err(AUTH.into());
    }
    Ok(value.into())
}

pub(super) async fn discover(client: &Client, issuer: &str) -> Result<(Url, Url), String> {
    let doc = match document(
        client.get(format!("{issuer}/.well-known/oauth-authorization-server")),
        META,
    )
    .await
    {
        Ok(doc) => doc,
        Err(_) => {
            document(
                client.get(format!("{issuer}/.well-known/openid-configuration")),
                META,
            )
            .await?
        }
    };
    endpoints(&doc, issuer)
}

pub(super) async fn authorize(
    client: &Client,
    resource: &str,
    auth: &OAuth,
    open: impl FnOnce(String) -> Result<(), String>,
) -> Result<String, String> {
    let origin = resource.strip_suffix(PATH).ok_or(META)?;
    let meta = document(
        client.get(format!(
            "{origin}/.well-known/oauth-protected-resource{PATH}"
        )),
        META,
    )
    .await?;
    if !resource_ok(&meta, resource, &auth.issuer) {
        return Err(META.into());
    }
    let issuer = &auth.issuer;
    let (mut authorize, token) = discover(client, issuer).await?;
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, auth.port))
        .await
        .map_err(|_| "로그인 응답을 받을 수 없습니다. 다른 로그인 창이 열려 있는지 확인하세요.")?;
    let host = format!("127.0.0.1:{}", auth.port);
    let redirect = format!("http://{host}{CALLBACK}");
    let state = random()?;
    let verifier = random()?;
    authorize
        .query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &auth.client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("resource", resource)
        .append_pair("scope", SCOPE)
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", &challenge(&verifier))
        .append_pair("state", &state);
    open(authorize.into())?;
    let code = loop {
        let (socket, peer) = listener.accept().await.map_err(|_| AUTH)?;
        if !peer.ip().is_loopback() {
            continue;
        }
        if let Ok(Some(value)) = timeout(
            Duration::from_secs(2),
            callback(socket, &host, &state, issuer),
        )
        .await
        {
            break value?;
        }
    };
    drop(listener);
    let body = form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "authorization_code")
        .append_pair("client_id", &auth.client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("code", &code)
        .append_pair("code_verifier", &verifier)
        .append_pair("resource", resource)
        .finish();
    access(
        &document(
            client
                .post(token)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(body),
            AUTH,
        )
        .await?,
    )
}

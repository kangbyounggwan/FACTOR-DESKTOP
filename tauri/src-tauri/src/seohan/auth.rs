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
const REPORT_SCOPE: &str = "report:read";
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
    let r = req
        .timeout(Duration::from_secs(10))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| error)?;
    read_document(r, error).await
}

async fn read_document(mut r: reqwest::Response, error: &str) -> Result<Value, String> {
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
fn access(doc: &Value, required: &str) -> Result<String, String> {
    if !doc["token_type"]
        .as_str()
        .is_some_and(|t| t.eq_ignore_ascii_case("bearer"))
        || doc.get("scope").is_some_and(|s| {
            !s.as_str().is_some_and(|scope| {
                required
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
) -> Result<(String, Duration), String> {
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
    let urls = discover(client, &auth.issuer).await?;
    exchange(client, resource, auth, urls, SCOPE, open).await
}

/// Report uses a dedicated authorization service below the signed MCP path.
/// Do not follow an arbitrary URL from a challenge, issuer or renderer.
async fn report_metadata(
    client: &Client,
    resource: &str,
    challenge: &str,
) -> Result<((Url, Url), bool), String> {
    let metadata = format!("{resource}/protected-resource");
    if challenge != format!("Bearer resource_metadata=\"{metadata}\", scope=\"{REPORT_SCOPE}\"") {
        return Err(META.into());
    }
    let meta = document(client.get(metadata), META).await?;
    let supported = |field: &Value, value: &str| {
        field
            .as_array()
            .is_some_and(|items| items.iter().any(|s| s == value))
    };
    if meta["resource"] != resource
        || !supported(&meta["authorization_servers"], resource)
        || !supported(&meta["scopes_supported"], REPORT_SCOPE)
    {
        return Err(META.into());
    }
    let issuer = document(client.get(format!("{resource}/authorization-server")), META).await?;
    let endpoint = |name: &str, path: &str| -> Result<Url, String> {
        let expected = format!("{resource}/{path}");
        if issuer[name] != expected {
            return Err(META.to_owned());
        }
        Url::parse(&expected).map_err(|_| META.into())
    };
    if issuer["issuer"] != resource
        || !supported(&issuer["code_challenge_methods_supported"], "S256")
        || !supported(&issuer["response_types_supported"], "code")
        || !supported(&issuer["scopes_supported"], REPORT_SCOPE)
    {
        return Err(META.into());
    }
    let urls = (
        endpoint("authorization_endpoint", "authorize")?,
        endpoint("token_endpoint", "token")?,
    );
    Ok((urls, issuer["factor_session_supported"] == true))
}

const FACTOR_CODE: &str = "https://report-api.factor.io.kr/api/reports/v1/auth/desktop/code";
const FACTOR_UNAVAILABLE: &str = "FACTOR_AUTH_UNAVAILABLE";
const FACTOR_UPDATE: &str = "FACTOR_AUTH_UPDATE";

fn code_error(status: u16) -> &'static str {
    match status {
        401 => "FACTOR_AUTH_EXPIRED",
        403 => "FACTOR_AUTH_FORBIDDEN",
        404 | 405 => FACTOR_UPDATE,
        429 => "FACTOR_AUTH_BUSY",
        _ => FACTOR_UNAVAILABLE,
    }
}

fn proof_code(doc: &Value) -> Result<&str, String> {
    let code = doc["code"].as_str().ok_or(FACTOR_UNAVAILABLE)?;
    if doc.as_object().is_none_or(|fields| fields.len() != 2)
        || doc["expires_in"] != 30
        || code.len() != 43
        || !code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(FACTOR_UNAVAILABLE.into());
    }
    Ok(code)
}

// The only recipient of the Supabase access token is first-party FACTOR.
// Neither the signed company URL nor its metadata can select that recipient.
pub(crate) async fn factor_authorize_report(
    client: &Client,
    resource: &str,
    login: &crate::policy::ReportLogin,
    header: &str,
    session: &str,
) -> Result<(String, Duration), String> {
    let account = Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .build()
        .map_err(|_| FACTOR_UNAVAILABLE)?;
    factor_exchange(
        client,
        resource,
        login,
        header,
        session,
        account.post(FACTOR_CODE),
    )
    .await
}

pub(crate) async fn factor_exchange(
    client: &Client,
    resource: &str,
    login: &crate::policy::ReportLogin,
    header: &str,
    session: &str,
    code_request: RequestBuilder,
) -> Result<(String, Duration), String> {
    let ((_, token), supported) = report_metadata(client, resource, header).await?;
    if !supported {
        return Err(FACTOR_UPDATE.into());
    }
    let verifier = random()?;
    let payload = serde_json::json!({
        "client_id": login.client_id, "resource": resource,
        "scope": REPORT_SCOPE, "code_challenge_method": "S256",
        "code_challenge": challenge(&verifier)
    });
    let response = code_request
        .timeout(Duration::from_secs(20))
        .header("accept", "application/json")
        .header("content-type", "application/json")
        .bearer_auth(session)
        .body(payload.to_string())
        .send()
        .await
        .map_err(|_| FACTOR_UNAVAILABLE)?;
    if response.status() != 200 {
        return Err(code_error(response.status().as_u16()).into());
    }
    let reply = read_document(response, FACTOR_UNAVAILABLE).await?;
    let code = proof_code(&reply)?;
    let auth = OAuth {
        issuer: resource.to_owned(),
        client_id: login.client_id.clone(),
        port: login.port,
    };
    redeem(
        client,
        resource,
        &auth,
        token,
        REPORT_SCOPE,
        code,
        &verifier,
    )
    .await
}

// Retain the old browser protocol only for compatibility tests of earlier site builds.
#[cfg(test)]
pub(crate) async fn authorize_report(
    client: &Client,
    resource: &str,
    login: &crate::policy::ReportLogin,
    header: &str,
    open: impl FnOnce(String) -> Result<(), String>,
) -> Result<(String, Duration), String> {
    let (urls, _) = report_metadata(client, resource, header).await?;
    let config = OAuth {
        issuer: resource.into(),
        client_id: login.client_id.clone(),
        port: login.port,
    };
    exchange(client, resource, &config, urls, REPORT_SCOPE, open).await
}

async fn exchange(
    client: &Client,
    resource: &str,
    auth: &OAuth,
    (mut authorize, token): (Url, Url),
    scope: &str,
    open: impl FnOnce(String) -> Result<(), String>,
) -> Result<(String, Duration), String> {
    let issuer = &auth.issuer;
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
        .append_pair("scope", scope)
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
    redeem(client, resource, auth, token, scope, &code, &verifier).await
}

async fn redeem(
    client: &Client,
    resource: &str,
    auth: &OAuth,
    token: Url,
    scope: &str,
    code: &str,
    verifier: &str,
) -> Result<(String, Duration), String> {
    let redirect = format!("http://127.0.0.1:{}{CALLBACK}", auth.port);
    let body = form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "authorization_code")
        .append_pair("client_id", &auth.client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("code", code)
        .append_pair("code_verifier", verifier)
        .append_pair("resource", resource)
        .finish();
    let doc = document(
        client
            .post(token)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(body),
        AUTH,
    )
    .await?;
    let token = access(&doc, scope)?;
    if scope == REPORT_SCOPE
        && (doc["scope"] != REPORT_SCOPE
            || doc["expires_in"].as_u64().is_none()
            || doc.get("refresh_token").is_some()
            || token.len() != 43
            || !token
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c)))
    {
        return Err(AUTH.into());
    }
    // Unspecified lifetimes are short and bounded. Refresh credentials never
    // leave the issuer and the registration cannot outlive the FACTOR account.
    let seconds = doc["expires_in"].as_u64().unwrap_or(300).min(3600);
    if seconds < 10 {
        return Err(AUTH.into());
    }
    Ok((token, Duration::from_secs(seconds.saturating_sub(5))))
}

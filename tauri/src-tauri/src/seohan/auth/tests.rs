use super::*;
use serde_json::json;

#[test]
fn report_login_accepts_only_a_one_use_code_from_factor() {
    let proof = "v".repeat(43);
    let reply = json!({"code":proof, "expires_in":30});
    assert_eq!(proof_code(&reply).unwrap(), proof);
    for (name, value) in [
        ("expires_in", json!(3600)),
        ("code", json!("v".repeat(42))),
        ("code", json!(".".repeat(43))),
        ("redirect", json!("https://else.invalid/")),
        ("access_token", json!("not-expected")),
        ("refresh_token", json!("not-expected")),
    ] {
        let mut modified = reply.clone();
        modified[name] = value;
        assert!(proof_code(&modified).is_err());
    }
    assert_eq!(code_error(401), "FACTOR_AUTH_EXPIRED");
    assert_eq!(code_error(403), "FACTOR_AUTH_FORBIDDEN");
    assert_eq!(code_error(404), FACTOR_UPDATE);
    assert_eq!(code_error(429), "FACTOR_AUTH_BUSY");
    assert_eq!(code_error(302), FACTOR_UNAVAILABLE);
}

#[test]
fn challenge_and_exchange_refuse_incomplete_grants() {
    assert_eq!(
        challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
    let doc = json!({"access_token":"a.b.c","refresh_token":"must-not-return","token_type":"Bearer","expires_in":5,"scope":SCOPE});
    assert_eq!(access(&doc, SCOPE).unwrap(), "a.b.c");
    for (k, v) in [
        ("scope", json!("metrics:read")),
        ("token_type", json!("Basic")),
        ("access_token", json!("a\nb")),
        ("expires_in", json!(0)),
    ] {
        let mut d = doc.clone();
        d[k] = v;
        assert!(access(&d, SCOPE).is_err());
    }
}

#[test]
fn signed_issuer_resource_and_s256_must_match_before_login() {
    let resource = "https://sample.invalid/api/chat/seohan-mcp";
    let issuer = "https://issuer.invalid";
    let m = json!({"resource":resource,"authorization_servers":["https://issuer.invalid/"],"scopes_supported": SCOPE.split_whitespace().collect::<Vec<_>>()});
    assert!(resource_ok(&m, resource, issuer));
    assert!(!resource_ok(&m, resource, "https://other.invalid"));
    assert!(!resource_ok(&m, "https://sample.invalid", issuer));
    let d = json!({"issuer":issuer,"code_challenge_methods_supported":["S256"],"authorization_endpoint":"https://issuer.invalid/authorize","token_endpoint":"https://issuer.invalid/token"});
    assert!(endpoints(&d, issuer).is_ok());
    for (k, v) in [
        ("issuer", json!("https://other.invalid")),
        (
            "authorization_endpoint",
            json!("https://other.invalid/oauth"),
        ),
        ("token_endpoint", json!("http://issuer.invalid/token")),
        ("token_endpoint", json!("https://issuer.invalid/token?q=1")),
        ("code_challenge_methods_supported", json!(["plain"])),
    ] {
        let mut c = d.clone();
        c[k] = v;
        assert!(endpoints(&c, issuer).is_err());
    }
}

#[test]
fn callback_is_single_use_local_and_state_bound() {
    let read = |req: &str| read_code(req, "127.0.0.1:42111", "expected", "https://issuer.invalid");
    let valid =
        "GET /factor/seohan/callback?code=test&state=expected HTTP/1.1\r\nHost: 127.0.0.1:42111";
    assert_eq!(read(valid).unwrap().unwrap(), "test");
    for (s, replacement) in [
        ("expected", "wrong"),
        ("test", "test&code=other"),
        ("GET", "POST"),
        ("callback", "wrong"),
        ("42111", "42112"),
        ("42111", "42111\r\nHost: other"),
    ] {
        assert!(read(&valid.replace(s, replacement)).is_none());
    }
    assert!(
        read(&valid.replace("code=test", "code=x&iss=https://different.invalid"))
            .unwrap()
            .is_err()
    );
    assert_eq!(
        read(&valid.replace("code=test", "error=access_denied"))
            .unwrap()
            .unwrap_err(),
        DENIED
    );
}

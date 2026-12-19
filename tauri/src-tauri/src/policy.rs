use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Server {
    Builtin,
    Http {
        url: String,
    },
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        sha256: String,
    },
}
#[derive(Deserialize, Serialize, Clone, Debug, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportLogin {
    pub client_id: String,
    pub port: u16,
}
impl ReportLogin {
    pub fn valid(&self, server: &Server) -> bool {
        let Server::Http { url } = server else {
            return false;
        };
        let Ok(u) = url::Url::parse(url) else {
            return false;
        };
        // The signed MCP address is also the issuer. Never resolve an
        // authorization or token endpoint from untrusted renderer input.
        self.port >= 1024
            && (1..=128).contains(&self.client_id.len())
            && self
                .client_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && u.scheme() == "https"
            && u.as_str() == url
            && u.path().ends_with("/mcp")
            && u.path()[1..].split('/').all(|segment| {
                !segment.is_empty()
                    && segment
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            })
    }
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub name: String,
    pub server: Server,
    #[serde(default, rename = "readOnlyTools")]
    pub read_only_tools: Vec<String>,
    /// Read tools of a company connection that the user's own Claude may
    /// call through FACTOR, each call allowed by the user. Company data
    /// reaches Claude only through the tools a signed policy names here.
    #[serde(default, rename = "claudeTools", skip_serializing_if = "Vec::is_empty")]
    pub claude_tools: Vec<String>,
    #[serde(
        default,
        rename = "seohanOAuth",
        skip_serializing_if = "Option::is_none"
    )]
    pub seohan_oauth: Option<crate::seohan::OAuth>,
    #[serde(
        default,
        rename = "reportLogin",
        skip_serializing_if = "Option::is_none"
    )]
    pub report_login: Option<ReportLogin>,
}
/// Claude tools one company connection may open.
pub const CLAUDE_TOOLS: usize = 8;
/// A Claude tool name: a letter, then letters, digits, `_` or `-`, short
/// enough that `mcp__factor__` and the name stay a valid model tool name.
pub fn claude_tool_name(name: &str) -> bool {
    let b = name.as_bytes();
    (1..=48).contains(&b.len())
        && b[0].is_ascii_alphabetic()
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    #[serde(default)]
    pub verification: bool,
    #[serde(default)]
    pub managed_companies: bool,
    #[serde(default)]
    pub site: bool,
    pub storage: Option<String>,
    pub track: String,
    pub name: String,
    pub identifier: String,
    pub product: String,
    pub api: Option<String>,
    pub chat: Option<String>,
    pub approved: Vec<Entry>,
    pub policy_key: Option<String>,
    #[serde(default)]
    pub policy_status: String,
    #[serde(skip_deserializing)]
    pub policy_expires_at: Option<u64>,
    #[serde(default)]
    pub agent_link: AgentTools,
}
/// The vendor programs a build may open from AI 공급자 계정. Off unless the
/// build profile turns them on.
#[derive(Deserialize, Serialize, Clone, Copy, Default, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct AgentTools {
    pub claude: bool,
    pub codex: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
struct Policy {
    track: String,
    expires: u64,
    approved: Vec<Entry>,
}

const POLICY_LIMIT: usize = 262144;
/// UTF-16 units of a program path plus its JSON-encoded arguments that the native
/// confirmation shows in full. scripts/mcp-admin.mjs applies the same bound when signing.
pub const DISPLAY_LIMIT: usize = 2000;
/// Invisible and direction-changing characters that could misrepresent an approval.
pub fn hidden(c: char) -> bool {
    matches!(c, '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}
fn unclear(s: &str) -> bool {
    s.chars().any(|c| c.is_control() || hidden(c))
}
/// Claude Code or Codex as a server would let FACTOR's chat drive a
/// signed-in vendor program. scripts/mcp-admin.mjs refuses the same entries.
pub(crate) fn vendor_program(command: &str, args: &[String]) -> bool {
    let file = |s: &str| s.rsplit(['\\', '/']).next().unwrap_or(s).to_lowercase();
    let named = [
        "claude.exe",
        "claude.cmd",
        "claude.ps1",
        "codex.exe",
        "codex.cmd",
        "codex.ps1",
        "codex.js",
    ];
    let shell = [
        "cmd.exe",
        "cmd",
        "powershell.exe",
        "powershell",
        "pwsh.exe",
        "pwsh",
        "node.exe",
        "node",
    ];
    // The npm packages, whatever file inside them is started, and their
    // bare names as npx or npm exec take them, with a version or without.
    let package = |s: &str| {
        let s = s.to_lowercase().replace('\\', "/");
        let bare = |name: &str| {
            s.strip_prefix(name)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('@'))
        };
        s.contains("/@anthropic-ai/claude-code/")
            || s.contains("/@openai/codex/")
            || bare("@anthropic-ai/claude-code")
            || bare("@openai/codex")
    };
    // A shell takes a whole command line in one argument: each of its
    // words counts, its quotes aside.
    let words: Vec<&str> = args
        .iter()
        .flat_map(|a| a.split_whitespace())
        .map(|w| w.trim_matches(['"', '\'', '`']))
        .collect();
    let wrapped = shell.contains(&file(command).as_str())
        || words.iter().any(|w| shell.contains(&file(w).as_str()));
    named.contains(&file(command).as_str())
        || package(command)
        || words
            .iter()
            .any(|w| named.contains(&file(w).as_str()) || package(w))
        || (wrapped
            && words
                .iter()
                .any(|w| ["claude", "codex"].contains(&file(w).as_str())))
}
fn validate_server(s: &Server, require_hash: bool) -> Result<(), String> {
    match s {
        Server::Builtin => (),
        Server::Http { url } => {
            let u = url::Url::parse(url).map_err(|_| "서버 주소를 확인하세요.")?;
            if url.len() > 2048
                || !url.starts_with("https://")
                || u.scheme() != "https"
                || !u.username().is_empty()
                || u.password().is_some()
                || u.query().is_some()
                || u.fragment().is_some()
                || u.host().is_none()
                || url.contains(['\\', '@'])
                || url
                    .chars()
                    .any(|c| c.is_whitespace() || c.is_control() || hidden(c))
            {
                return Err("인증 정보와 쿼리 없는 HTTPS 주소만 허용합니다.".into());
            }
        }
        Server::Stdio {
            command,
            args,
            sha256,
        } => {
            let bytes = command.as_bytes();
            if bytes.len() < 4
                || !bytes[0].is_ascii_alphabetic()
                || bytes[1] != b':'
                || !matches!(bytes[2], b'\\' | b'/')
                || command.len() > 2048
                || !command.to_lowercase().ends_with(".exe")
                || unclear(command)
                || args.len() > 48
                || args.iter().any(|a| a.len() > 1024 || unclear(a))
                || command.encode_utf16().count()
                    + serde_json::to_string(args).map_or(usize::MAX, |s| s.encode_utf16().count())
                    > DISPLAY_LIMIT
            {
                return Err("로컬 실행 파일의 절대 경로와 인수를 확인하세요.".into());
            }
            if vendor_program(command, args) {
                return Err("Claude Code와 Codex는 MCP 서버로 연결할 수 없습니다.".into());
            }
            if (require_hash || !sha256.is_empty())
                && (sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err("실행 파일 SHA-256은 64자리 16진수여야 합니다.".into());
            }
        }
    }
    Ok(())
}
fn validate_entries(entries: &[Entry]) -> Result<(), String> {
    if entries.len() > 128 {
        return Err("승인 서버는 최대 128개입니다.".into());
    }
    let mut names = std::collections::HashSet::new();
    let mut has_seohan = false;
    for e in entries {
        if e.name.trim().is_empty()
            || e.name.len() > 192
            || unclear(&e.name)
            || !names.insert(&e.name)
        {
            return Err("서버 이름이 잘못되었거나 중복되었습니다.".into());
        }
        validate_server(&e.server, true)?;
        if e.read_only_tools.iter().any(|t| t == "ask_factory")
            && (e.read_only_tools.len() != 1
                || !matches!(e.server, Server::Http { .. })
                || e.seohan_oauth.is_some()
                || entries.iter().filter(|r| r.server == e.server).count() != 1)
        {
            return Err("기업 조회는 기업별 HTTPS 주소와 단독 조회 권한이 필요합니다.".into());
        }
        if let Some(login) = &e.report_login {
            if e.read_only_tools != ["ask_factory"] || !login.valid(&e.server) {
                return Err("리포트 MCP 연결 설정을 확인하세요.".into());
            }
        }
        // Claude reads company data through the company's own connection
        // only, never through its whole-answer tool.
        if !e.claude_tools.is_empty() {
            let mut seen = std::collections::HashSet::new();
            if e.read_only_tools != ["ask_factory"]
                || e.claude_tools.len() > CLAUDE_TOOLS
                || e.claude_tools
                    .iter()
                    .any(|t| t == "ask_factory" || !claude_tool_name(t) || !seen.insert(t))
            {
                return Err("Claude 조회 도구는 기업 조회 연결에 이름으로만 지정합니다.".into());
            }
        }
        if let Some(auth) = &e.seohan_oauth {
            if has_seohan
                || !auth.valid(e)
                || entries.iter().filter(|r| r.server == e.server).count() != 1
            {
                return Err("서한 MCP 연결 설정을 확인하세요.".into());
            }
            has_seohan = true;
        }
        if matches!(e.server, Server::Builtin) {
            return Err("기본 도구는 외부 승인 목록에 등록할 수 없습니다.".into());
        }
        let mut tools = std::collections::HashSet::new();
        if e.read_only_tools.len() > 128
            || e.read_only_tools.iter().any(|t| {
                t.is_empty()
                    || t.len() > 128
                    || !t
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                    || !tools.insert(t)
            })
        {
            return Err("readOnlyTools 도구 이름이 잘못되었거나 중복되었습니다.".into());
        }
    }
    Ok(())
}
fn verify(bytes: &[u8], key: &str, now: u64, track: &str) -> Result<Policy, String> {
    if bytes.len() > POLICY_LIMIT {
        return Err("tooLarge".into());
    }
    let env: Envelope = serde_json::from_slice(bytes).map_err(|_| "invalidFormat")?;
    let key: [u8; 32] = hex::decode(key)
        .map_err(|_| "invalidKey")?
        .try_into()
        .map_err(|_| "invalidKey")?;
    let public = VerifyingKey::from_bytes(&key).map_err(|_| "invalidKey")?;
    let sig = Signature::from_slice(&hex::decode(env.signature).map_err(|_| "invalidSignature")?)
        .map_err(|_| "invalidSignature")?;
    public
        .verify_strict(env.payload.as_bytes(), &sig)
        .map_err(|_| "invalidSignature")?;
    let policy: Policy = serde_json::from_str(&env.payload).map_err(|_| "invalidFormat")?;
    if policy.expires > 9_007_199_254_740_991 {
        return Err("invalidFormat".into());
    }
    if policy.track != track {
        return Err("wrongTrack".into());
    }
    if policy.expires <= now {
        return Err("expired".into());
    }
    validate_entries(&policy.approved).map_err(|_| "invalidEntries")?;
    if track != "cloud" && policy.approved.iter().any(|e| e.report_login.is_some()) {
        return Err("invalidEntries".into());
    }
    if track == "cloud"
        && policy
            .approved
            .iter()
            .any(|e| e.seohan_oauth.is_none() && e.read_only_tools != ["ask_factory"])
    {
        return Err("invalidEntries".into());
    }
    Ok(policy)
}
fn read_policy(path: &Path, key: &str, now: u64, track: &str) -> Result<Policy, String> {
    let file = fs::File::open(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "missing"
        } else {
            "unreadable"
        }
    })?;
    let mut bytes = Vec::new();
    file.take((POLICY_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "unreadable")?;
    verify(&bytes, key, now, track)
}

/// Account discovery can supply one signed report connector. A device policy,
/// even an empty, malformed or expired one, remains authoritative.
pub(crate) fn accepts_account_policy(p: &Profile) -> bool {
    p.track == "cloud"
        && p.managed_companies
        && p.policy_key.is_some()
        && p.policy_status == "missing"
        && p.approved.is_empty()
}

pub(crate) fn apply_account_policy(p: &mut Profile, bytes: &[u8], now: u64) -> Result<(), String> {
    if !accepts_account_policy(p) {
        return Err("devicePolicy".into());
    }
    let policy = verify(
        bytes,
        p.policy_key.as_deref().ok_or("missingKey")?,
        now,
        "cloud",
    )?;
    let [entry] = policy.approved.as_slice() else {
        return Err("invalidEntries".into());
    };
    if !matches!(entry.server, Server::Http { .. })
        || entry.report_login.is_none()
        || entry.seohan_oauth.is_some()
        || entry.read_only_tools != ["ask_factory"]
    {
        return Err("invalidEntries".into());
    }
    p.approved = policy.approved;
    p.policy_expires_at = Some(policy.expires);
    p.policy_status = "valid".into();
    Ok(())
}

// The deployed policy has precedence, even if it expired or was revoked by
// replacing it with an empty list. A portable policy never enables programs
// or generic servers. Only one signed, read-only Seohan OAuth server is valid.
fn deployed_policy(
    directory: &Path,
    portable: Option<&Path>,
    key: &str,
    now: u64,
    track: &str,
) -> Result<Policy, String> {
    let path = directory.join("mcp-policy.json");
    let primary = read_policy(&path, key, now, track);
    let Some(fallback) = portable else {
        return primary;
    };
    if primary.as_ref().err().map(String::as_str) != Some("missing")
        || track != "seohan"
        || fs::symlink_metadata(&path).is_ok()
    {
        return primary;
    }
    let policy = read_policy(&fallback.join("seohan-policy.json"), key, now, track)?;
    if policy.approved.len() != 1 || policy.approved[0].seohan_oauth.is_none() {
        return Err("invalidEntries".into());
    }
    Ok(policy)
}
impl Profile {
    pub fn load(directory: &Path) -> Self {
        let mut p: Self =
            serde_json::from_str(include_str!("../../dist/profile.json")).expect("profile");
        // Keep the synthetic issuer in its own profile. Native tests must
        // never discover a device's real enterprise policy on the host PC.
        #[cfg(test)]
        let fixture = crate::factor_auth::TEST_PORT.get().map(|_| {
            std::path::PathBuf::from(std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").unwrap())
                .join(&p.identifier)
                .join("test-config")
        });
        #[cfg(test)]
        let directory = fixture.as_deref().unwrap_or(directory);
        p.policy_status = "notRequired".into();
        if let Some(key) = &p.policy_key {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(u64::MAX, |t| t.as_secs());
            let exe = std::env::current_exe().ok();
            let fallback = exe
                .as_deref()
                .and_then(Path::parent)
                .filter(|_| crate::site::endpoints(&p).is_ok());
            let result = deployed_policy(directory, fallback, key, now, &p.track);
            p.approved.clear();
            match result {
                Ok(policy)
                    if p.track == "cloud"
                        && !p.managed_companies
                        && policy.approved.iter().any(|e| e.seohan_oauth.is_some()) =>
                {
                    p.policy_status = "invalidEntries".into();
                }
                Ok(policy) => {
                    p.policy_expires_at = Some(policy.expires);
                    p.policy_status = if policy.approved.is_empty() {
                        "validEmpty"
                    } else {
                        "valid"
                    }
                    .into();
                    p.approved = policy.approved;
                }
                Err(status) => p.policy_status = status,
            }
        } else if p.track != "cloud" || p.managed_companies {
            p.approved.clear();
            p.policy_status = "missingKey".into();
        }
        p
    }
    /// Only a verified signed policy grants AI read-only eligibility; annotations are never consulted.
    /// Manual callers must still use the existing native confirmation flow.
    pub fn authorize_read_only(
        &self,
        server: &Server,
        tool: &str,
    ) -> Result<Option<fs::File>, String> {
        let file = self.authorize(server)?;
        if self.policy_key.is_some()
            && self.policy_status == "valid"
            && self
                .approved
                .iter()
                .any(|e| &e.server == server && e.read_only_tools.iter().any(|t| t == tool))
        {
            Ok(file)
        } else {
            Err("AI 읽기 전용 실행은 서명된 정책에 지정된 도구만 허용합니다.".into())
        }
    }
    pub fn authorize(&self, s: &Server) -> Result<Option<fs::File>, String> {
        if matches!(s, Server::Builtin) {
            return Ok(None);
        }
        if self
            .approved
            .iter()
            .any(|e| e.seohan_oauth.is_some() && &e.server == s)
        {
            return Err("서한 지표는 업무 대화에서 브라우저 로그인 후 조회하세요.".into());
        }
        let managed = self.track != "cloud" || self.policy_key.is_some() || self.managed_companies;
        if managed && !self.approved.iter().any(|e| &e.server == s) {
            return Err("관리자가 승인한 서버만 연결할 수 있습니다.".into());
        }
        validate_server(s, managed)?;
        if let Server::Stdio {
            command, sha256, ..
        } = s
        {
            let path = Path::new(command);
            if !sha256.is_empty() {
                return lock_program(path, sha256).map(Some);
            }
        }
        Ok(None)
    }
}

/// Both signed extensions and the hash-pinned on-site component hold this file until exit.
pub(crate) fn lock_program(path: &Path, sha256: &str) -> Result<fs::File, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ only
    }
    let mut file = options
        .open(path)
        .map_err(|_| "승인 파일을 열 수 없습니다. 경로와 쓰기 잠금을 확인하세요.")?;
    let mut digest = Sha256::new();
    let mut buf = [0; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| "실행 파일을 읽을 수 없습니다.")?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
    }
    if hex::encode(digest.finalize()) != sha256.to_lowercase() {
        return Err("승인한 실행 파일과 다릅니다.".into());
    }
    Ok(file)
}
#[cfg(test)]
pub(crate) fn verified_test_policy(
    bytes: &[u8],
    key: &str,
    track: &str,
) -> Result<Profile, String> {
    let mut p: Profile = serde_json::from_str(if track == "cloud" {
        include_str!("../../profiles/cloud.json")
    } else {
        include_str!("../../profiles/seohan.json")
    })
    .unwrap();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let policy = verify(bytes, key, now, &p.track)?;
    p.managed_companies = track == "cloud";
    p.policy_key = Some(key.into());
    p.approved = policy.approved;
    p.policy_status = "valid".into();
    p.policy_expires_at = Some(policy.expires);
    Ok(p)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn isolated_profile() -> Profile {
        serde_json::from_str(include_str!("../../profiles/seohan.json")).unwrap()
    }
    use ed25519_dalek::{Signer, SigningKey};
    fn signed(value: serde_json::Value) -> (Vec<u8>, String) {
        let key = SigningKey::from_bytes(&[33; 32]);
        let payload = value.to_string();
        let signature = hex::encode(key.sign(payload.as_bytes()).to_bytes());
        (
            serde_json::to_vec(&serde_json::json!({"payload":payload,"signature":signature}))
                .unwrap(),
            hex::encode(key.verifying_key().as_bytes()),
        )
    }
    #[test]
    fn account_discovery_keeps_device_policy_precedence_and_verifies_signatures() {
        let entry = serde_json::json!({
            "name":"Report","server":{"type":"http","url":"https://example.invalid/report/mcp"},
            "readOnlyTools":["ask_factory"],
            "reportLogin":{"clientId":"factor-desktop","port":41792}
        });
        let (raw, key) =
            signed(serde_json::json!({"track":"cloud","expires":500,"approved":[entry.clone()]}));
        let mut p = isolated_profile();
        p.track = "cloud".into();
        p.managed_companies = true;
        p.policy_key = Some(key);
        p.approved.clear();
        for status in [
            "invalidFormat",
            "validEmpty",
            "expired",
            "unreadable",
            "invalidSignature",
        ] {
            p.policy_status = status.into();
            assert!(apply_account_policy(&mut p, &raw, 100).is_err());
        }
        p.policy_status = "missing".into();
        let mut modified = raw.clone();
        modified[15] ^= 1;
        assert!(apply_account_policy(&mut p, &modified, 100).is_err());
        assert!(apply_account_policy(&mut p, &raw, 500).is_err());
        let mut generic = entry;
        generic.as_object_mut().unwrap().remove("reportLogin");
        let (generic, _) =
            signed(serde_json::json!({"track":"cloud","expires":500,"approved":[generic]}));
        assert!(apply_account_policy(&mut p, &generic, 100).is_err());
        apply_account_policy(&mut p, &raw, 100).unwrap();
        assert_eq!(p.approved.len(), 1);
        assert_eq!(p.policy_status, "valid");
        assert_eq!(p.policy_expires_at, Some(500));
    }
    #[test]
    fn report_login_is_cloud_only_pinned_and_dedicated() {
        use serde_json::json;
        let entry = json!({
            "name":"서한 리포트",
            "server":{"type":"http","url":"https://example.invalid/report/mcp"},
            "readOnlyTools":["ask_factory"],
            "reportLogin":{"clientId":"factor-desktop","port":41792}
        });
        let check = |entry: serde_json::Value, track: &str| {
            let (raw, key) = signed(json!({"track":track,"expires":500,"approved":[entry]}));
            verify(&raw, &key, 100, track).is_ok()
        };
        assert!(check(entry.clone(), "cloud"));
        assert!(!check(entry.clone(), "seohan"));
        for (path, value) in [
            ("/server/url", json!("http://example.invalid/report/mcp")),
            ("/server/url", json!("https://example.invalid/report/mcp/")),
            (
                "/server/url",
                json!("https://example.invalid/report/mcp?x=1"),
            ),
            ("/server/url", json!("https://example.invalid/%2e/mcp")),
            ("/server/url", json!("https://example.invalid/report")),
            ("/readOnlyTools", json!(["ask_factory", "extra"])),
            ("/readOnlyTools", json!(["extra"])),
            ("/reportLogin/clientId", json!("has space")),
            ("/reportLogin/port", json!(80)),
            (
                "/reportLogin",
                json!({"clientId":"company","port":41792,"token":"forbidden"}),
            ),
        ] {
            let mut changed = entry.clone();
            *changed.pointer_mut(path).unwrap() = value;
            assert!(!check(changed, "cloud"), "{path}");
        }
    }
    #[test]
    fn portable_policy_is_signed_restricted_and_never_masks_a_deployed_policy() {
        let dir = std::env::temp_dir().join(format!("factor-site-policy-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let fallback = dir.join("seohan-policy.json");
        let main = dir.join("mcp-policy.json");
        let (valid, key) = signed(serde_json::json!({"track":"seohan","expires":500,
            "approved":[{"name":"read","server":{"type":"http","url":"https://pilot.invalid/api/chat/seohan-mcp"},
            "readOnlyTools":["seohan_catalog"],"seohanOAuth":{"issuer":"https://login.invalid","clientId":"client_1","port":41791}}]}));
        let read = || deployed_policy(&dir, Some(&dir), &key, 100, "seohan");
        assert_eq!(read().unwrap_err(), "missing");
        fs::write(&fallback, &valid).unwrap();
        assert!(read().unwrap().approved[0].seohan_oauth.is_some());
        assert_eq!(
            deployed_policy(&dir, None, &key, 100, "seohan").unwrap_err(),
            "missing"
        );
        assert_eq!(
            deployed_policy(&dir, Some(&dir), &key, 510, "seohan").unwrap_err(),
            "expired"
        );
        let other = hex::encode(SigningKey::from_bytes(&[54; 32]).verifying_key().as_bytes());
        assert_eq!(
            deployed_policy(&dir, Some(&dir), &other, 100, "seohan").unwrap_err(),
            "invalidSignature"
        );
        fs::write(&main, b"bad").unwrap();
        assert_eq!(read().unwrap_err(), "invalidFormat");
        fs::write(
            &main,
            signed(serde_json::json!({"track":"seohan","expires":500,"approved":[]})).0,
        )
        .unwrap();
        assert!(read().unwrap().approved.is_empty());
        fs::remove_file(main).unwrap();
        fs::write(&fallback,signed(serde_json::json!({"track":"seohan","expires":500,
            "approved":[{"name":"generic","server":{"type":"http","url":"https://pilot.invalid/mcp"}}]})).0).unwrap();
        assert_eq!(read().unwrap_err(), "invalidEntries");
        fs::remove_file(fallback).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn policy_diagnostics_and_closed_validation() {
        let base = serde_json::json!({"track":"seohan","expires":4000,"approved":[]});
        let (bytes, key) = signed(base.clone());
        let valid = verify(&bytes, &key, 1, "seohan").unwrap();
        assert!(valid.approved.is_empty());
        assert_eq!(valid.expires, 4000);
        assert_eq!(verify(&bytes, &key, 4000, "seohan").unwrap_err(), "expired");
        assert_eq!(verify(&bytes, &key, 1, "cloud").unwrap_err(), "wrongTrack");
        assert_eq!(
            verify(&vec![b' '; POLICY_LIMIT + 1], &key, 1, "seohan").unwrap_err(),
            "tooLarge"
        );
        let mut extra = base.clone();
        extra["approved"] = serde_json::json!([{"name":"test","extra":true,"server":{"type":"http","url":"https://example.org"}}]);
        let (bytes, key) = signed(extra);
        assert_eq!(
            verify(&bytes, &key, 1, "seohan").unwrap_err(),
            "invalidFormat"
        );
        let mut bad_args = base;
        bad_args["approved"] = serde_json::json!([{"name":"test","server":{"type":"stdio","command":"C:\\mcp.exe","args":vec!["x";49],"sha256":"a".repeat(64)}}]);
        let (bytes, key) = signed(bad_args);
        assert_eq!(
            verify(&bytes, &key, 1, "seohan").unwrap_err(),
            "invalidEntries"
        );
    }
    #[test]
    fn read_only_permission_requires_signed_exact_tool_and_never_changes_manual_authorization() {
        let mut p = isolated_profile();
        p.track = "seohan".into();
        p.policy_key = Some("test".into());
        p.policy_status = "valid".into();
        let server = Server::Http {
            url: "https://example.org/mcp".into(),
        };
        let entry: Entry =
            serde_json::from_value(serde_json::json!({"name":"test","server":server})).unwrap();
        assert!(entry.read_only_tools.is_empty());
        p.approved = vec![entry];
        assert!(p.authorize(&server).is_ok());
        assert!(p.authorize_read_only(&server, "read").is_err());
        p.approved[0].read_only_tools = vec!["read".into()];
        assert!(p.authorize_read_only(&server, "read").is_ok());
        assert!(p.authorize_read_only(&server, "write").is_err());
        p.policy_status = "expired".into();
        assert!(p.authorize_read_only(&server, "read").is_err());
        p.policy_key = None;
        assert!(p.authorize_read_only(&server, "read").is_err());
    }
    #[test]
    fn claude_tools_open_named_reads_of_a_company_connection_only() {
        let company = |tools: serde_json::Value| -> Vec<Entry> {
            serde_json::from_value(serde_json::json!([{"name":"회사",
                "server":{"type":"http","url":"https://org.invalid/mcp"},
                "readOnlyTools":["ask_factory"],"claudeTools":tools}]))
            .unwrap()
        };
        let ok = company(serde_json::json!(["metric_catalog", "query_metric"]));
        assert!(validate_entries(&ok).is_ok());
        assert_eq!(ok[0].claude_tools, ["metric_catalog", "query_metric"]);
        assert!(validate_entries(&company(serde_json::json!([]))).is_ok());
        for bad in [
            serde_json::json!(["ask_factory"]),
            serde_json::json!(["query_metric", "query_metric"]),
            serde_json::json!(["query.metric"]),
            serde_json::json!(["9metric"]),
            serde_json::json!(["x".repeat(49)]),
            serde_json::json!((0..9).map(|i| format!("t{i}")).collect::<Vec<_>>()),
        ] {
            assert!(validate_entries(&company(bad.clone())).is_err(), "{bad}");
        }
        // Not on a generic, a program or a Seohan OAuth entry.
        let generic: Vec<Entry> = serde_json::from_value(serde_json::json!([{"name":"ERP",
            "server":{"type":"http","url":"https://erp.invalid/mcp"},
            "readOnlyTools":["read"],"claudeTools":["read"]}]))
        .unwrap();
        assert!(validate_entries(&generic).is_err());
        let seohan: Vec<Entry> = serde_json::from_value(serde_json::json!([{"name":"pilot",
            "server":{"type":"http","url":"https://pilot.invalid/api/chat/seohan-mcp"},
            "readOnlyTools":["seohan_catalog"],"claudeTools":["seohan_catalog"],
            "seohanOAuth":{"issuer":"https://login.invalid","clientId":"client_1","port":41791}}]))
        .unwrap();
        assert!(validate_entries(&seohan).is_err());
        // A signed cloud policy carries them; the renderer sees the names.
        let (bytes, key) = signed(
            serde_json::json!({"track":"cloud","expires":4000,"approved":[
            {"name":"회사","server":{"type":"http","url":"https://org.invalid/mcp"},
             "readOnlyTools":["ask_factory"],"claudeTools":["query_metric"]}]}),
        );
        let policy = verify(&bytes, &key, 1, "cloud").unwrap();
        assert_eq!(policy.approved[0].claude_tools, ["query_metric"]);
        let shown = serde_json::to_value(&policy.approved[0]).unwrap();
        assert_eq!(shown["claudeTools"], serde_json::json!(["query_metric"]));
        let plain = serde_json::to_value(&ok[0]).unwrap();
        assert!(
            serde_json::to_value(company(serde_json::json!([])).remove(0))
                .unwrap()
                .get("claudeTools")
                .is_none()
        );
        assert!(plain.get("claudeTools").is_some());
    }
    #[test]
    fn server_validation_matches_signer_boundaries() {
        for url in [
            "https://example.org?",
            "https://example.org#",
            "HTTPS://example.org",
            "https://example.org/@x",
            "https://example.org/ x",
        ] {
            assert!(validate_server(&Server::Http { url: url.into() }, true).is_err());
        }
        let mut server = Server::Stdio {
            command: "C:\\mcp.exe".into(),
            args: vec!["x".repeat(38); 48],
            sha256: "F".repeat(64),
        };
        assert!(validate_server(&server, true).is_ok());
        // 10 + 48 * 40 + 49 = 1979 units are shown; one more character per argument exceeds 2000.
        for (args, ok) in [
            (vec!["x".repeat(1024)], true),
            (vec!["x".repeat(1025)], false),
            (vec!["x".repeat(39); 48], false),
            (vec!["a\tb".to_owned()], false),
            (vec!["a\u{202e}b".to_owned()], false),
            (vec!["a\u{200b}b".to_owned()], false),
        ] {
            let s = Server::Stdio {
                command: "C:\\mcp.exe".into(),
                args,
                sha256: "a".repeat(64),
            };
            assert_eq!(validate_server(&s, true).is_ok(), ok);
        }
        for command in ["C:\\a\u{200f}.exe", "C:\\a\u{1b}.exe"] {
            let s = Server::Stdio {
                command: command.into(),
                args: vec![],
                sha256: "a".repeat(64),
            };
            assert!(validate_server(&s, true).is_err());
        }
        assert!(validate_server(
            &Server::Http {
                url: "https://example.org/\u{2066}x".into()
            },
            true
        )
        .is_err());
        if let Server::Stdio { sha256, .. } = &mut server {
            *sha256 = "g".repeat(64);
        }
        assert!(validate_server(&server, true).is_err());
    }
    fn program(path: &Path, sha256: String) -> (Profile, Server) {
        let server = Server::Stdio {
            command: path.to_str().unwrap().into(),
            args: vec![],
            sha256,
        };
        let mut p = isolated_profile();
        p.track = "seohan".into();
        p.policy_key = Some("test".into());
        p.policy_status = "valid".into();
        p.approved = vec![Entry {
            name: "local".into(),
            server: server.clone(),
            read_only_tools: vec!["read".into()],
            claude_tools: vec![],
            seohan_oauth: None,
            report_login: None,
        }];
        (p, server)
    }
    #[test]
    fn approved_program_is_hashed_and_locked_until_the_handle_is_released() {
        let path = std::env::temp_dir().join(format!("factor-mcp-lock-{}.exe", std::process::id()));
        fs::write(&path, b"approved program").unwrap();
        let hash = hex::encode(Sha256::digest(b"approved program"));
        let (p, server) = program(&path, hash.to_uppercase());
        let held = p.authorize(&server).unwrap();
        assert!(held.is_some());
        // The verified bytes cannot be replaced, removed or moved while the handle is open.
        #[cfg(windows)]
        {
            assert!(fs::OpenOptions::new().write(true).open(&path).is_err());
            assert!(fs::remove_file(&path).is_err());
            assert!(fs::rename(&path, path.with_extension("moved")).is_err());
            assert!(fs::read(&path).is_ok());
        }
        assert!(p.authorize_read_only(&server, "read").unwrap().is_some());
        assert!(p.authorize_read_only(&server, "write").is_err());
        drop(held);
        fs::write(&path, b"replaced program").unwrap();
        assert_eq!(
            p.authorize(&server).unwrap_err(),
            "승인한 실행 파일과 다릅니다."
        );
        fs::remove_file(&path).unwrap();
        assert!(p.authorize(&server).is_err());
        // The hash is part of the approved identity: another hash is another, unapproved server.
        let (_, other) = program(&path, "b".repeat(64));
        assert!(p.authorize(&other).unwrap_err().contains("승인한 서버만"));
    }
    #[test]
    fn signed_policy_bound_to_key_and_time() {
        let key = SigningKey::from_bytes(&[33; 32]);
        let public = hex::encode(key.verifying_key().as_bytes());
        let payload = r#"{"track":"seohan","expires":4000,"approved":[]}"#;
        let sig = hex::encode(key.sign(payload.as_bytes()).to_bytes());
        let env = serde_json::json!({"payload":payload,"signature":sig}).to_string();
        assert!(verify(env.as_bytes(), &public, 3999, "seohan").is_ok());
        assert!(verify(env.as_bytes(), &public, 4000, "seohan").is_err());
        assert!(verify(
            env.replace("4000", "5000").as_bytes(),
            &public,
            1000,
            "seohan"
        )
        .is_err());
    }
    #[test]
    fn separation() {
        let mut p = isolated_profile();
        p.track = "seohan".into();
        p.approved.clear();
        let good = Server::Http {
            url: "https://example.org/mcp".into(),
        };
        assert!(p.authorize(&good).is_err());
        p.approved.push(Entry {
            name: "ERP".into(),
            server: good.clone(),
            read_only_tools: vec![],
            claude_tools: vec![],
            seohan_oauth: None,
            report_login: None,
        });
        assert!(p.authorize(&good).is_ok());
        assert!(p
            .authorize(&Server::Http {
                url: "https://example.org/mcp/other".into()
            })
            .is_err());
        p.track = "cloud".into();
        p.policy_key = None;
        p.approved.clear();
        p.managed_companies = true;
        assert!(p.authorize(&good).is_err());
        assert!(p.authorize(&Server::Builtin).is_ok());
        p.managed_companies = false;
        assert!(p.authorize(&good).is_ok());
        for s in [
            "http://example.org",
            "https://a@b",
            "https://a?key=b",
            "file:///example",
            "https://foo/#token",
        ] {
            assert!(p.authorize(&Server::Http { url: s.into() }).is_err());
        }
    }
}

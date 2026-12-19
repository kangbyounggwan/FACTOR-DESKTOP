//! Finding a vendor program, checking the vendor's signature on it and
//! reading its sign-in state from the vendor's own status command. Only
//! enums and the version survive; account names, ids and paths printed by a
//! status command are never kept.
use super::{
    launch::{self, Environment, Program, Shape},
    Account, Info, Install, Plan, Reason, State, Tool,
};
use serde::Deserialize;
use std::{
    ffi::c_void,
    fs::{self, File, OpenOptions},
    mem::{size_of, zeroed},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::{Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{
        CERT_E_CHAINING, CERT_E_EXPIRED, CERT_E_UNTRUSTEDCA, CERT_E_UNTRUSTEDROOT,
        CERT_E_UNTRUSTEDTESTROOT, CERT_E_WRONG_USAGE, CRYPT_E_SECURITY_SETTINGS, HANDLE,
        INVALID_HANDLE_VALUE, TRUST_E_BAD_DIGEST, TRUST_E_NOSIGNATURE,
        TRUST_E_SUBJECT_FORM_UNKNOWN, TRUST_E_SUBJECT_NOT_TRUSTED,
    },
    Security::{
        Cryptography::{szOID_ORGANIZATION_NAME, CertGetNameStringW, CERT_NAME_ATTR_TYPE},
        WinTrust::{
            WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust,
            WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_FILE_INFO,
            WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE,
            WTD_STATEACTION_VERIFY, WTD_UI_NONE,
        },
    },
};
/// FILE_SHARE_READ: others may read the file, but not write, rename or delete it.
const SHARE_READ: u32 = 1;

/// Whose signature node.exe must carry, which runs Codex's npm launcher.
pub(super) const NODE: [&str; 1] = ["OpenJS Foundation"];
/// Whose signature a vendor program must carry.
pub(super) fn publishers(tool: Tool) -> &'static [&'static str] {
    match tool {
        Tool::Claude => &["Anthropic, PBC"],
        Tool::Codex => &["OpenAI OpCo, LLC"],
    }
}

/// Where FACTOR looks, from the user's environment.
#[derive(Default, Debug)]
pub(super) struct Places {
    pub(super) home: Option<PathBuf>,
    pub(super) local: Option<PathBuf>,
    pub(super) roaming: Option<PathBuf>,
    /// PATH folders in order: absolute folders on a drive only, without app
    /// execution aliases and without FACTOR's own folders.
    pub(super) path: Vec<PathBuf>,
}
fn lower(path: &Path) -> String {
    path.to_string_lossy().trim_end_matches('\\').to_lowercase()
}
/// `path` is `folder` or lies inside it.
pub(super) fn under(path: &Path, folder: &Path) -> bool {
    let (path, folder) = (lower(path), lower(folder));
    path == folder || path.starts_with(&(folder + "\\"))
}
impl Places {
    pub(super) fn of(env: &Environment, own: &[PathBuf]) -> Self {
        let dir = |name: &str| {
            env.get(name)
                .map(PathBuf::from)
                .filter(|p| launch::plain(p))
        };
        let mut path: Vec<PathBuf> = Vec::new();
        for entry in env
            .get("PATH")
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default()
            .split(';')
        {
            let dir = PathBuf::from(entry.trim().trim_matches('"'));
            let alias = lower(&dir).split('\\').any(|part| part == "windowsapps");
            if !launch::plain(&dir)
                || alias
                || own.iter().any(|o| under(&dir, o))
                || path.iter().any(|p| lower(p) == lower(&dir))
            {
                continue;
            }
            path.push(dir);
        }
        Self {
            home: dir("USERPROFILE"),
            local: dir("LOCALAPPDATA"),
            roaming: dir("APPDATA"),
            path,
        }
    }
}

/// A vendor program on this PC.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Found {
    pub(super) program: Program,
    /// The vendor binary whose signature decides: claude.exe, or the
    /// codex.exe that codex.js starts.
    pub(super) binary: PathBuf,
    pub(super) install: Install,
    /// The folder the user knows it by.
    pub(super) folder: PathBuf,
}
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Missing {
    Program,
    /// The npm launcher is there but no node.exe to run it.
    Node,
}

fn file(path: &Path) -> bool {
    launch::plain(path) && fs::metadata(path).is_ok_and(|m| m.is_file())
}
/// The file a link such as a WinGet link points at.
fn resolve(path: &Path) -> Option<PathBuf> {
    let real = fs::canonicalize(path).ok()?;
    let text = real.to_str()?;
    let real = PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text));
    launch::plain(&real).then_some(real)
}
fn exe(path: PathBuf, install: Install, folder: PathBuf) -> Found {
    Found {
        program: Program::Exe(path.clone()),
        binary: path,
        install,
        folder,
    }
}

pub(super) fn find(tool: Tool, places: &Places) -> Result<Found, Missing> {
    match tool {
        Tool::Claude => claude(places).ok_or(Missing::Program),
        Tool::Codex => codex(places),
    }
}

/// The native installer's copy, then the WinGet link, then PATH in order:
/// claude.exe, or the npm package behind claude.cmd. Claude Desktop's own
/// private copy is never used.
fn claude(places: &Places) -> Option<Found> {
    let private = |path: &Path| {
        places
            .roaming
            .as_ref()
            .is_some_and(|r| under(path, &r.join("Claude")))
            || places
                .local
                .as_ref()
                .is_some_and(|l| under(path, &l.join("AnthropicClaude")))
    };
    if let Some(home) = &places.home {
        let dir = home.join(r".local\bin");
        let path = dir.join("claude.exe");
        if file(&path) {
            return Some(exe(path, Install::Native, dir));
        }
    }
    if let Some(local) = &places.local {
        let link = local.join(r"Microsoft\WinGet\Links\claude.exe");
        if let Some(target) = resolve(&link).filter(|t| file(t) && !private(t)) {
            let folder = target.parent()?.to_path_buf();
            return Some(exe(target, Install::Winget, folder));
        }
    }
    for dir in &places.path {
        if private(dir) {
            continue;
        }
        let path = dir.join("claude.exe");
        if file(&path) {
            return Some(exe(path, Install::Standalone, dir.clone()));
        }
        let package = dir.join(r"node_modules\@anthropic-ai\claude-code\bin\claude.exe");
        if file(&dir.join("claude.cmd")) && file(&package) {
            return Some(exe(package, Install::Npm, dir.clone()));
        }
    }
    None
}

/// The standalone installer's codex.exe, then PATH in order: codex.exe, or
/// the npm launcher behind codex.cmd run by node.exe as the shim runs it.
fn codex(places: &Places) -> Result<Found, Missing> {
    if let Some(local) = &places.local {
        let dir = local.join(r"Programs\OpenAI\Codex\bin");
        let path = dir.join("codex.exe");
        if file(&path) {
            return Ok(exe(path, Install::Standalone, dir));
        }
    }
    let mut node_missing = false;
    for dir in &places.path {
        let path = dir.join("codex.exe");
        if file(&path) {
            return Ok(exe(path, Install::Standalone, dir.clone()));
        }
        if !file(&dir.join("codex.cmd")) {
            continue;
        }
        let package = dir.join(r"node_modules\@openai\codex");
        let script = package.join(r"bin\codex.js");
        let Some(binary) = native_codex(&package) else {
            continue;
        };
        if !file(&script) {
            continue;
        }
        // The shim prefers node.exe beside itself, then node on PATH.
        let node = Some(dir.join("node.exe")).filter(|n| file(n)).or_else(|| {
            places
                .path
                .iter()
                .map(|d| d.join("node.exe"))
                .find(|n| file(n))
        });
        match node {
            Some(node) => {
                return Ok(Found {
                    program: Program::Node { node, script },
                    binary,
                    install: Install::Npm,
                    folder: dir.clone(),
                })
            }
            None => node_missing = true,
        }
    }
    Err(if node_missing {
        Missing::Node
    } else {
        Missing::Program
    })
}

/// The codex.exe that codex.js resolves inside its own package: the
/// platform package in the launcher's package, then the launcher's own
/// vendor folder. One beside the package is never taken: the launcher that
/// runs must sit in the package whose binary's signature was checked.
fn native_codex(package: &Path) -> Option<PathBuf> {
    let platforms = [
        ("codex-win32-x64", "x86_64-pc-windows-msvc"),
        ("codex-win32-arm64", "aarch64-pc-windows-msvc"),
    ];
    for (name, triple) in platforms {
        let path = package
            .join(r"node_modules\@openai")
            .join(name)
            .join("vendor")
            .join(triple)
            .join(r"bin\codex.exe");
        if file(&path) {
            return Some(path);
        }
    }
    Some(package.join(r"vendor\x86_64-pc-windows-msvc\bin\codex.exe")).filter(|p| file(p))
}

/// The binary held open for reading only, so it cannot be replaced between
/// its check and its start.
pub(super) fn pin(path: &Path) -> Option<File> {
    OpenOptions::new()
        .read(true)
        .share_mode(SHARE_READ)
        .open(path)
        .ok()
}

/// What WinVerifyTrust says about an embedded signature.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Trust {
    /// Valid, with the organisation of the signing certificate.
    Valid(String),
    Unsigned,
    Tampered,
    /// The chain does not reach a trusted root, often a company's TLS
    /// inspection or certificate settings.
    Certificate,
    Failed,
}

/// Checks the signature of the opened file without any network access.
pub(super) fn trust(file: &File, path: &Path) -> Trust {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: the structures live until the closing call, which releases
    // the state the verifying call made.
    unsafe {
        let mut info = WINTRUST_FILE_INFO {
            cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
            pcwszFilePath: name.as_ptr(),
            hFile: file.as_raw_handle(),
            pgKnownSubject: null_mut(),
        };
        let mut data: WINTRUST_DATA = zeroed();
        data.cbStruct = size_of::<WINTRUST_DATA>() as u32;
        data.dwUIChoice = WTD_UI_NONE;
        data.fdwRevocationChecks = WTD_REVOKE_NONE;
        data.dwUnionChoice = WTD_CHOICE_FILE;
        data.Anonymous.pFile = &mut info;
        data.dwStateAction = WTD_STATEACTION_VERIFY;
        data.dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL;
        let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        let status = WinVerifyTrust(
            INVALID_HANDLE_VALUE,
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast::<c_void>(),
        );
        let signer = (status == 0)
            .then(|| organisation(data.hWVTStateData))
            .flatten();
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(
            INVALID_HANDLE_VALUE,
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast::<c_void>(),
        );
        match status {
            0 => signer.map_or(Trust::Failed, Trust::Valid),
            TRUST_E_NOSIGNATURE | TRUST_E_SUBJECT_FORM_UNKNOWN => Trust::Unsigned,
            TRUST_E_BAD_DIGEST => Trust::Tampered,
            CERT_E_UNTRUSTEDROOT
            | CERT_E_CHAINING
            | CERT_E_UNTRUSTEDCA
            | CERT_E_UNTRUSTEDTESTROOT
            | CERT_E_EXPIRED
            | CERT_E_WRONG_USAGE
            | CRYPT_E_SECURITY_SETTINGS
            | TRUST_E_SUBJECT_NOT_TRUSTED => Trust::Certificate,
            _ => Trust::Failed,
        }
    }
}

/// The O= of the leaf certificate of the first signer.
///
/// # Safety
/// `state` is the state of a successful verification not yet closed.
unsafe fn organisation(state: HANDLE) -> Option<String> {
    let data = WTHelperProvDataFromStateData(state);
    if data.is_null() {
        return None;
    }
    let signer = WTHelperGetProvSignerFromChain(data, 0, 0, 0);
    if signer.is_null() || (*signer).csCertChain == 0 || (*signer).pasCertChain.is_null() {
        return None;
    }
    let cert = (*(*signer).pasCertChain).pCert;
    if cert.is_null() {
        return None;
    }
    let mut name = [0u16; 256];
    let len = CertGetNameStringW(
        cert,
        CERT_NAME_ATTR_TYPE,
        0,
        szOID_ORGANIZATION_NAME.cast(),
        name.as_mut_ptr(),
        name.len() as u32,
    ) as usize;
    (len > 1).then(|| String::from_utf16_lossy(&name[..len - 1]))
}

/// The signer when it is one of `allowed`, or why the program is refused.
pub(super) fn accepted(trust: Trust, allowed: &[&str]) -> Result<String, Reason> {
    match trust {
        Trust::Valid(signer) if allowed.contains(&signer.as_str()) => Ok(signer),
        Trust::Certificate => Err(Reason::Certificate),
        _ => Err(Reason::Signature),
    }
}

/// node.exe for Codex through npm, held open once its signature holds: it
/// runs the launcher script, so it is checked before anything starts, as
/// the vendor's binary is. Err(None) when it cannot be opened.
pub(super) fn runner(found: &Found) -> Result<Option<File>, Option<Reason>> {
    let Program::Node { node, .. } = &found.program else {
        return Ok(None);
    };
    let pin = pin(node).ok_or(None)?;
    accepted(trust(&pin, node), &NODE).map_err(Some)?;
    Ok(Some(pin))
}
/// The program to start for sign-in or a session, with its binaries held
/// open, when their signatures hold. Errors are reply codes.
pub(super) fn verified(tool: Tool, places: &Places) -> Result<(Found, Vec<File>), &'static str> {
    let found = find(tool, places).map_err(|_| super::NOT_READY)?;
    let pin = pin(&found.binary).ok_or(super::NOT_READY)?;
    accepted(trust(&pin, &found.binary), publishers(tool)).map_err(|_| super::UNTRUSTED)?;
    let node = runner(&found).map_err(|reason| match reason {
        Some(_) => super::UNTRUSTED,
        None => super::NOT_READY,
    })?;
    Ok((found, [pin].into_iter().chain(node).collect()))
}

#[derive(Deserialize)]
struct ClaudeStatus {
    #[serde(rename = "authMethod")]
    auth_method: Option<String>,
    email: Option<String>,
    #[serde(rename = "subscriptionType")]
    subscription: Option<String>,
    #[serde(rename = "planTier")]
    tier: Option<String>,
}
/// Who is signed in to Claude Code, for the user's own screen: the address
/// and the plan from the documented status. Shown and kept nowhere else.
pub(super) fn claude_who(stdout: &[u8]) -> (Option<String>, Option<Plan>) {
    let Ok(status) = serde_json::from_slice::<ClaudeStatus>(stdout) else {
        return (None, None);
    };
    if status.auth_method.as_deref() != Some("claude.ai") {
        return (None, None);
    }
    let plan = match (status.subscription.as_deref(), status.tier.as_deref()) {
        (Some("pro"), _) => Some(Plan::Pro),
        (Some("max"), Some("max_20x")) => Some(Plan::Max20x),
        (Some("max"), Some("max_5x")) => Some(Plan::Max5x),
        (Some("max"), _) => Some(Plan::Max),
        (Some("team"), _) => Some(Plan::Team),
        (Some("enterprise"), _) => Some(Plan::Enterprise),
        _ => None,
    };
    (status.email.as_deref().and_then(address), plan)
}
/// An email address as one plain word, or nothing.
fn address(text: &str) -> Option<String> {
    let text = text.trim();
    let (name, domain) = text.split_once('@')?;
    let plain = text.len() <= 254
        && !name.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !domain.contains('@')
        && text
            .chars()
            .all(|c| c.is_ascii_graphic() && !matches!(c, '"' | '<' | '>' | '\\' | '`'));
    plain.then(|| text.to_owned())
}
/// `claude auth status --json`: exit 0 when signed in, 1 when not. Only the
/// documented authMethod is read.
pub(super) fn claude_status(code: Option<u32>, stdout: &[u8]) -> (State, Option<Account>) {
    match code {
        Some(0) => {
            let method = serde_json::from_slice::<ClaudeStatus>(stdout)
                .ok()
                .and_then(|s| s.auth_method);
            match method.as_deref() {
                Some("none") => (State::SignedOut, None),
                Some("claude.ai") => (State::Ready, Some(Account::Claude)),
                Some("api_key" | "api_key_helper") => (State::Ready, Some(Account::ApiKey)),
                Some(_) => (State::Ready, Some(Account::Other)),
                None => (State::Ready, None),
            }
        }
        Some(1) => (State::SignedOut, None),
        _ => (State::Unknown, None),
    }
}

fn lines(text: &[u8]) -> impl Iterator<Item = &[u8]> {
    text.split(|&b| b == b'\n')
        .map(|line| line.trim_ascii())
        .filter(|line| !line.is_empty())
}
/// `codex login status` prints to stderr: exit 0 when signed in, 1 with
/// 'Not logged in' when not. Only the start of the first line is read.
pub(super) fn codex_status(
    code: Option<u32>,
    stdout: &[u8],
    stderr: &[u8],
) -> (State, Option<Account>) {
    let text = if lines(stderr).next().is_some() {
        stderr
    } else {
        stdout
    };
    match code {
        Some(0) => {
            let first = lines(text).next().unwrap_or_default();
            let account = if first.starts_with(b"Logged in using ChatGPT") {
                Account::Chatgpt
            } else if first.starts_with(b"API key configured") {
                Account::ApiKey
            } else {
                Account::Other
            };
            (State::Ready, Some(account))
        }
        Some(1) if lines(text).any(|line| line.starts_with(b"Not logged in")) => {
            (State::SignedOut, None)
        }
        _ => (State::Unknown, None),
    }
}

/// The first word that reads as a version, such as 2.1.346 in
/// `2.1.346 (Claude Code)` or 0.177.4 in `codex-cli 0.177.4`.
pub(super) fn version(out: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(out).ok()?;
    text.split_whitespace().find_map(|word| {
        let word = word.strip_prefix('v').unwrap_or(word);
        let (core, extra) = word.split_once(['-', '+']).unwrap_or((word, ""));
        let parts: Vec<&str> = core.split('.').collect();
        let numeric = (2..=4).contains(&parts.len())
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.len() <= 9 && p.bytes().all(|b| b.is_ascii_digit()));
        let tidy = extra
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.');
        (numeric && tidy && word.len() <= 32).then(|| word.to_owned())
    })
}
/// `version` is lower than `tested`, by its numbers.
pub(super) fn older(version: &str, tested: &str) -> bool {
    let numbers = |v: &str| -> Vec<u64> {
        v.split(['-', '+'])
            .next()
            .unwrap_or_default()
            .split('.')
            .map(|p| p.parse().unwrap_or(0))
            .collect()
    };
    numbers(version) < numbers(tested)
}

/// Locates, checks the signature, then runs the version and status checks
/// of one program. A program whose signature fails is never run.
pub(super) fn examine(tool: Tool, places: &Places, env: &Environment, cwd: Option<&Path>) -> Info {
    let found = match find(tool, places) {
        Ok(found) => found,
        Err(missing) => {
            let mut info = Info::new(tool, State::Missing);
            info.reason = (missing == Missing::Node).then_some(Reason::Node);
            return info;
        }
    };
    let mut info = Info::new(tool, State::Unknown);
    info.install = Some(found.install);
    info.folder = Some(found.folder.to_string_lossy().into_owned());
    let Some(pin) = pin(&found.binary) else {
        return info;
    };
    let checked = accepted(trust(&pin, &found.binary), publishers(tool)).map_err(Some);
    let node = checked.and_then(|signer| {
        info.publisher = Some(signer);
        runner(&found)
    });
    let node = match node {
        Ok(node) => node,
        Err(Some(reason)) => {
            info.state = State::Untrusted;
            info.reason = Some(reason);
            return info;
        }
        Err(None) => return info,
    };
    let Some(cwd) = cwd else {
        return info;
    };
    if let Some(out) = launch::check(tool, &found.program, Shape::Version, env, cwd) {
        info.version = version(&out.stdout);
    }
    info.outdated = info
        .version
        .as_deref()
        .is_some_and(|v| older(v, info.tested));
    if let Some(out) = launch::check(tool, &found.program, Shape::Status, env, cwd) {
        (info.state, info.account) = match tool {
            Tool::Claude => claude_status(out.code, &out.stdout),
            Tool::Codex => codex_status(out.code, &out.stdout, &out.stderr),
        };
        if tool == Tool::Claude && info.state == State::Ready {
            (info.email, info.plan) = claude_who(&out.stdout);
        }
    }
    drop((pin, node));
    info
}

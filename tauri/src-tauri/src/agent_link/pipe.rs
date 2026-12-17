//! The pipe between FACTOR and the `--agent-mcp` stub a session starts.
//! The pipe has a name of this process alone, takes no remote client and
//! opens only for this Windows user. A client is admitted when it runs this
//! very FACTOR executable and its direct parent is a program FACTOR started
//! for a session: claude.exe, or the codex.exe that FACTOR's node.exe
//! started; or the claude.exe of the chat answer that reads company data
//! (data.rs). One connection per session or answer; FACTOR answers, it
//! never asks.
use super::{
    data,
    item::LINE,
    serve::{self, Desk},
    Board, Shared,
};
use crate::{factor_auth::Accounts, logins::Guard};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    ffi::OsString,
    io,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::null_mut,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::windows::named_pipe::{NamedPipeServer, PipeMode, ServerOptions},
    sync::watch,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        },
        GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
        TOKEN_USER,
    },
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        Pipes::GetNamedPipeClientProcessId,
        Threading::{
            GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
            PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

/// The first line FACTOR writes to a client it admitted.
pub(super) const HELLO: &[u8] = b"{\"factor\":\"ready\"}";
/// The start of every pipe name FACTOR makes.
pub(super) const PREFIX: &str = r"\\.\pipe\factor-agent-";

/// What a connection needs from the app: the signed-in account and the
/// login values to keep out of proposals.
pub(super) trait Host: Send + Sync + 'static {
    fn generation(&self) -> Result<u64, ()>;
    fn guard(&self) -> Guard;
}
pub(super) struct App(pub(super) AppHandle);
impl Host for App {
    fn generation(&self) -> Result<u64, ()> {
        let accounts = self.0.try_state::<Accounts>().ok_or(())?;
        accounts.generation().map_err(|_| ())
    }
    fn guard(&self) -> Guard {
        crate::logins::guard(&self.0)
    }
}

/// A process table: who started whom, and from which executable.
pub(super) trait Processes {
    fn parent(&self, pid: u32) -> Option<u32>;
    fn image(&self, pid: u32) -> Option<PathBuf>;
}
/// The processes of this PC at one moment.
pub(super) struct Live(HashMap<u32, u32>);
impl Live {
    pub(super) fn snapshot() -> Self {
        let mut parents = HashMap::new();
        // SAFETY: the snapshot handle is owned at once; the entry is sized
        // as the calls require.
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap.is_null() || snap as isize == -1 {
                return Self(parents);
            }
            let snap = OwnedHandle::from_raw_handle(snap);
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snap.as_raw_handle(), &mut entry) != 0;
            while more {
                parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                more = Process32NextW(snap.as_raw_handle(), &mut entry) != 0;
            }
        }
        Self(parents)
    }
}
impl Processes for Live {
    fn parent(&self, pid: u32) -> Option<u32> {
        self.0.get(&pid).copied()
    }
    fn image(&self, pid: u32) -> Option<PathBuf> {
        image_of(pid)
    }
}
/// The full path of a running process's executable.
pub(super) fn image_of(pid: u32) -> Option<PathBuf> {
    // SAFETY: the process handle is owned at once; the buffer outlives the
    // call that fills it.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(process);
        let mut buf = vec![0u16; 32_768];
        let mut len = buf.len() as u32;
        if QueryFullProcessImageNameW(
            process.as_raw_handle(),
            PROCESS_NAME_WIN32,
            buf.as_mut_ptr(),
            &mut len,
        ) == 0
        {
            return None;
        }
        Some(PathBuf::from(OsString::from_wide(&buf[..len as usize])))
    }
}
/// Two paths name the same file, compared the way Windows compares names.
pub(super) fn same(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        let text = p.to_string_lossy();
        text.strip_prefix(r"\\?\")
            .unwrap_or(&text)
            .replace('/', "\\")
            .to_lowercase()
    };
    norm(a) == norm(b)
}

/// One session as admission sees it.
pub(super) struct Key<'a> {
    /// The process FACTOR started; zero while it starts.
    pub(super) pid: u32,
    pub(super) launched: &'a Path,
    /// The codex.exe between FACTOR's node.exe and the stub.
    pub(super) via: Option<&'a Path>,
}
/// The session whose program started `client`, when `client` runs `exe`.
pub(super) fn admit(client: u32, procs: &dyn Processes, exe: &Path, keys: &[Key]) -> Option<usize> {
    if !same(&procs.image(client)?, exe) {
        return None;
    }
    let parent = procs.parent(client)?;
    let is = |pid: u32, path: &Path| procs.image(pid).is_some_and(|image| same(&image, path));
    keys.iter().position(|key| {
        key.pid != 0
            && match key.via {
                None => parent == key.pid && is(parent, key.launched),
                Some(codex) => {
                    procs.parent(parent) == Some(key.pid)
                        && is(parent, codex)
                        && is(key.pid, key.launched)
                }
            }
    })
}

/// The SID of this Windows user, as text.
fn user_sid() -> io::Result<String> {
    // SAFETY: the token handle is owned at once; the buffer is sized by the
    // first call and aligned for TOKEN_USER; the SID text is freed once.
    unsafe {
        let mut token = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let token = OwnedHandle::from_raw_handle(token);
        let mut len = 0u32;
        GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut len);
        let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buf.as_mut_ptr().cast(),
            len,
            &mut len,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut text = null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 || text.is_null() {
            return Err(io::Error::last_os_error());
        }
        let len = (0..).take_while(|&i| *text.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
        LocalFree(text.cast());
        Ok(sid)
    }
}
/// A security descriptor that lets this Windows user alone open the pipe.
pub(super) struct OwnerOnly(PSECURITY_DESCRIPTOR);
// SAFETY: the descriptor is read-only after it is made and freed once.
unsafe impl Send for OwnerOnly {}
unsafe impl Sync for OwnerOnly {}
impl OwnerOnly {
    pub(super) fn sddl(sid: &str) -> String {
        format!("D:P(A;;GA;;;{sid})")
    }
    fn new(sid: &str) -> io::Result<Self> {
        let text: Vec<u16> = Self::sddl(sid).encode_utf16().chain([0]).collect();
        let mut sd = null_mut();
        // SAFETY: the text ends with a NUL; the descriptor is freed on drop.
        unsafe {
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                null_mut(),
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(Self(sd))
    }
}
impl Drop for OwnerOnly {
    fn drop(&mut self) {
        // SAFETY: made by ConvertStringSecurityDescriptorToSecurityDescriptorW.
        unsafe { LocalFree(self.0) };
    }
}
/// A name of this process alone: the user, the process and a random part.
pub(super) fn name_for(sid: &str) -> io::Result<String> {
    use sha2::{Digest, Sha256};
    let user = hex::encode(Sha256::digest(sid.as_bytes()));
    let nonce = getrandom::u64().map_err(|_| io::Error::other("random"))?;
    Ok(format!(
        "{PREFIX}{}-{}-{nonce:016x}",
        &user[..8],
        std::process::id()
    ))
}
fn instance(name: &str, sd: &OwnerOnly, first: bool) -> io::Result<NamedPipeServer> {
    let mut attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.0,
        bInheritHandle: 0,
    };
    // SAFETY: the attributes and the descriptor outlive the call.
    unsafe {
        ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .pipe_mode(PipeMode::Byte)
            .max_instances(16)
            .create_with_security_attributes_raw(
                name,
                (&mut attributes as *mut SECURITY_ATTRIBUTES).cast(),
            )
    }
}

/// The running pipe of this FACTOR process.
pub(super) struct Server {
    pub(super) name: String,
    stop: watch::Sender<bool>,
}
impl Server {
    /// Closes the pipe and every connection. Programs keep running.
    pub(super) fn stop(&self) {
        let _ = self.stop.send(true);
    }
}
/// Starts the pipe inside the current Tokio runtime.
pub(super) fn start(shared: Arc<Shared>, host: Arc<dyn Host>) -> io::Result<Server> {
    let sid = user_sid()?;
    let name = name_for(&sid)?;
    let sd = Arc::new(OwnerOnly::new(&sid)?);
    let first = instance(&name, &sd, true)?;
    let exe = std::env::current_exe()?;
    let (stop, stopped) = watch::channel(false);
    tokio::spawn(accept(first, name.clone(), sd, shared, host, exe, stopped));
    Ok(Server { name, stop })
}
async fn accept(
    mut server: NamedPipeServer,
    name: String,
    sd: Arc<OwnerOnly>,
    shared: Arc<Shared>,
    host: Arc<dyn Host>,
    exe: PathBuf,
    mut stopped: watch::Receiver<bool>,
) {
    loop {
        let connected = tokio::select! {
            connected = server.connect() => connected.is_ok(),
            _ = stopped.changed() => return,
        };
        let Ok(next) = instance(&name, &sd, false) else {
            return;
        };
        let client = std::mem::replace(&mut server, next);
        if connected {
            let (shared, host, exe) = (shared.clone(), host.clone(), exe.clone());
            tokio::spawn(welcome(client, shared, host, exe, stopped.clone()));
        }
    }
}

fn client_pid(pipe: &NamedPipeServer) -> Option<u32> {
    let mut pid = 0;
    // SAFETY: the handle belongs to the connected pipe instance.
    let ok = unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } != 0;
    (ok && pid != 0).then_some(pid)
}

/// One line without its end, at most `cap` bytes; none at the end.
pub(super) async fn read_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    cap: usize,
) -> io::Result<Option<Vec<u8>>> {
    let mut line = Vec::new();
    let n = (&mut *reader)
        .take(cap as u64 + 1)
        .read_until(b'\n', &mut line)
        .await?;
    if n == 0 {
        return Ok(None);
    }
    if line.last() == Some(&b'\n') {
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
    } else if line.len() > cap {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "line"));
    }
    Ok(Some(line))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |t| t.as_millis() as u64)
}

/// Whom a connection serves.
enum Claimed {
    Session(String),
    /// The chat answer of this turn.
    Answer(String),
}
/// Admits a client and answers its requests until it leaves, the session
/// is revoked or FACTOR closes the pipe.
async fn welcome(
    pipe: NamedPipeServer,
    shared: Arc<Shared>,
    host: Arc<dyn Host>,
    exe: PathBuf,
    mut stopped: watch::Receiver<bool>,
) {
    let Some(pid) = client_pid(&pipe) else {
        return;
    };
    let procs = Live::snapshot();
    let claimed = match claim(&shared, pid, &procs, &exe) {
        Some(session) => Claimed::Session(session),
        None => match data::claim(&shared, pid, &procs, &exe) {
            Some(run) => Claimed::Answer(run),
            None => return,
        },
    };
    let (read, mut write) = tokio::io::split(pipe);
    let mut reader = BufReader::new(read);
    let mut hello = HELLO.to_vec();
    hello.push(b'\n');
    if write.write_all(&hello).await.is_ok() {
        loop {
            let line = tokio::select! {
                line = read_line(&mut reader, LINE) => line,
                _ = stopped.changed() => break,
            };
            let Ok(Some(line)) = line else {
                break;
            };
            let Ok(req) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            let (answer, close) = match &claimed {
                Claimed::Session(session) => answer(&shared, &*host, session, &req),
                Claimed::Answer(run) => (data::answer(&shared, run, &req).await, false),
            };
            if let Some(answer) = answer {
                let mut out = answer.to_string().into_bytes();
                out.push(b'\n');
                if write.write_all(&out).await.is_err() {
                    break;
                }
            }
            if close {
                break;
            }
        }
    }
    match claimed {
        Claimed::Session(session) => {
            if let Ok(mut board) = shared.board.lock() {
                if let Some(s) = board.sessions.iter_mut().find(|s| s.id == session) {
                    s.connected = false;
                }
            }
        }
        Claimed::Answer(run) => data::release(&shared, &run),
    }
}

/// The session a client belongs to, now held by this connection.
pub(super) fn claim(
    shared: &Shared,
    pid: u32,
    procs: &dyn Processes,
    exe: &Path,
) -> Option<String> {
    let mut board = shared.board.lock().ok()?;
    let keys: Vec<Key> = board
        .sessions
        .iter()
        .map(|s| Key {
            pid: s.pid,
            launched: &s.launched,
            via: s.via.as_deref(),
        })
        .collect();
    let index = admit(pid, procs, exe, &keys)?;
    let session = &mut board.sessions[index];
    if session.connected || session.revoked || session.shared.is_none() {
        return None;
    }
    session.connected = true;
    Some(session.id.clone())
}

/// The answer to one request of a session's connection, and whether the
/// connection ends after it. A tool call reads the account first: another
/// account revokes the session, an account in renewal is asked to wait.
pub(super) fn answer(
    shared: &Shared,
    host: &dyn Host,
    session: &str,
    req: &Value,
) -> (Option<Value>, bool) {
    let calling = req.get("method").and_then(Value::as_str) == Some("tools/call");
    let generation = calling.then(|| host.generation());
    let guard = if calling {
        host.guard()
    } else {
        Guard::default()
    };
    let Ok(mut board) = shared.board.lock() else {
        return (None, true);
    };
    let Board {
        sessions, inbox, ..
    } = &mut *board;
    let Some(index) = sessions.iter().position(|s| s.id == session) else {
        return (serve::outside(req), true);
    };
    let held = sessions[index].generation;
    let mut close = false;
    let blocked = match generation {
        Some(Ok(g)) if g != held => {
            let s = &mut sessions[index];
            s.revoked = true;
            s.shared = None;
            inbox.retain(|p| p.session != session);
            close = true;
            Some("FACTOR 계정이 바뀌어 이 세션의 연결 끊음")
        }
        Some(Err(())) => Some("FACTOR 로그인 확인 중 · FACTOR 창을 연 뒤 다시 시도"),
        _ => None,
    };
    let s = &mut sessions[index];
    // The call that found another account is told so, not that it is outside.
    let live = blocked.is_some() || (!s.revoked && s.shared.is_some());
    let reply = serve::dispatch(req, live, &mut |name, args| {
        if let Some(why) = blocked {
            return json!({"isError": true, "content": [{"type": "text", "text": why}]});
        }
        serve::call(
            name,
            args,
            Desk {
                session: &mut *s,
                inbox: &mut *inbox,
                guard: &guard,
                now: now(),
            },
        )
    });
    (reply, close)
}

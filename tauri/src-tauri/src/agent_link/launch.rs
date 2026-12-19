//! Starting a vendor program. Five launch shapes exist and nothing else
//! reaches CreateProcessW. The version and sign-in checks run without a
//! window, inside a job that ends every process they start. Sign-in and a
//! session open in a new console window of their own that the user types in.
//! FACTOR's chat box runs Claude Code without a window in a job as well: the
//! user's question goes in on standard input and the answer comes back on
//! standard output. Every program gets the user's own environment, the one a
//! fresh terminal gets, minus FACTOR's internal names. FACTOR adds nothing to
//! it and passes no handle of its own.
use super::Tool;
use serde::Deserialize;
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    io::Read,
    mem::{size_of, size_of_val, zeroed},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    thread,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0},
    Security::{SECURITY_ATTRIBUTES, TOKEN_DUPLICATE, TOKEN_QUERY},
    System::{
        Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock},
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        Pipes::CreatePipe,
        Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetExitCodeProcess,
            GetProcessId, InitializeProcThreadAttributeList, OpenProcessToken, ResumeThread,
            TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject, CREATE_NEW_CONSOLE,
            CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
            EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST,
            PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES,
            STARTUPINFOEXW, STARTUPINFOW,
        },
    },
};
use zeroize::Zeroizing;

/// How a vendor program starts: its own executable, or its npm launcher
/// script run by node.exe the way the npm shim runs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Program {
    Exe(PathBuf),
    Node { node: PathBuf, script: PathBuf },
}

/// The only command lines FACTOR runs. A session gets no argument at all.
/// The chat gets fixed words, from its second question on the id of the
/// conversation Claude Code itself gave, and the model and effort the user
/// picked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Shape {
    Version,
    Status,
    SignIn,
    Session,
    Chat(Option<Resume>, Option<Model>, Option<Effort>),
}

/// The model of a chat answer, picked in the composer: a closed list of
/// full model names, which Claude Code takes as they are. None leaves the
/// choice to the user's Claude Code settings.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Model {
    #[serde(rename = "claude-opus-5-5")]
    Opus55,
    #[serde(rename = "claude-fable-5-2")]
    Fable52,
    #[serde(rename = "claude-sonnet-5-5")]
    Sonnet55,
    #[serde(rename = "claude-haiku-5-5")]
    Haiku55,
    #[serde(rename = "claude-fable-5-1")]
    Fable51,
    #[serde(rename = "claude-haiku-4-5")]
    Haiku45,
}
impl Model {
    pub(super) fn name(self) -> &'static str {
        match self {
            Model::Opus55 => "claude-opus-5-5",
            Model::Fable52 => "claude-fable-5-2",
            Model::Sonnet55 => "claude-sonnet-5-5",
            Model::Haiku55 => "claude-haiku-5-5",
            Model::Fable51 => "claude-fable-5-1",
            Model::Haiku45 => "claude-haiku-4-5",
        }
    }
    /// Whether the model takes an effort level; Haiku 4.5 takes none.
    pub(super) fn effort(self) -> bool {
        self != Model::Haiku45
    }
}
/// How much the model thinks before it answers, as Claude Code's --effort
/// names the levels.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Effort {
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}
impl Effort {
    pub(super) fn level(self) -> &'static str {
        match self {
            Effort::Low => "low",
            Effort::Medium => "medium",
            Effort::High => "high",
            Effort::Xhigh => "xhigh",
            Effort::Max => "max",
        }
    }
}

/// The id of a Claude Code conversation, as the program printed it: a UUID,
/// checked letter by letter. The one word of the Chat shape that is not
/// fixed; the renderer never sends it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Resume([u8; 36]);
impl Resume {
    pub(super) fn parse(text: &str) -> Option<Self> {
        let bytes: [u8; 36] = text.as_bytes().try_into().ok()?;
        let fits = bytes.iter().enumerate().all(|(at, &b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
        fits.then_some(Self(bytes))
    }
    pub(super) fn as_str(&self) -> &str {
        std::str::from_utf8(&self.0).unwrap_or_default()
    }
}

/// The whole argument list of one launch shape, program first.
pub(super) fn argv(tool: Tool, program: &Program, shape: Shape) -> Vec<OsString> {
    let mut args: Vec<OsString> = match program {
        Program::Exe(exe) => vec![exe.into()],
        Program::Node { node, script } => vec![node.into(), script.into()],
    };
    let rest: &[&str] = match (tool, shape) {
        (_, Shape::Version) => &["--version"],
        (Tool::Claude, Shape::Status) => &["auth", "status", "--json"],
        // The Claude subscription sign-in, named so that the program goes
        // straight to claude.ai's own login page in the browser.
        (Tool::Claude, Shape::SignIn) => &["auth", "login", "--claudeai"],
        (Tool::Codex, Shape::Status) => &["login", "status"],
        (Tool::Codex, Shape::SignIn) => &["login"],
        (_, Shape::Session) => &[],
        // One answer as JSON lines with its text as it comes, no built-in
        // tool, no MCP server and no command or skill.
        (Tool::Claude, Shape::Chat(..)) => &[
            "--print",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--tools",
            "",
            "--strict-mcp-config",
            "--disable-slash-commands",
        ],
        // Codex answers no chat.
        (Tool::Codex, Shape::Chat(..)) => return Vec::new(),
    };
    args.extend(rest.iter().map(OsString::from));
    if let (Tool::Claude, Shape::Chat(resume, model, effort)) = (tool, shape) {
        if let Some(id) = resume {
            args.extend(["--resume", id.as_str()].map(OsString::from));
        }
        if let Some(model) = model {
            args.extend(["--model", model.name()].map(OsString::from));
        }
        // A model without effort levels gets none.
        if let Some(effort) = effort.filter(|_| model.is_none_or(Model::effort)) {
            args.extend(["--effort", effort.level()].map(OsString::from));
        }
    }
    args
}

/// A path FACTOR may pass as an argument: absolute, on a drive, and free of
/// quotes and control characters.
pub(super) fn plain(path: &Path) -> bool {
    let units: Vec<u16> = path.as_os_str().encode_wide().collect();
    units.len() > 3
        && units.len() < 32_000
        && units[0] < 0x80
        && (units[0] as u8).is_ascii_alphabetic()
        && units[1] == b':' as u16
        && units[2] == b'\\' as u16
        && !units.iter().any(|&c| c < 0x20 || c == b'"' as u16)
}

/// One command line, quoted the way the Microsoft C runtime and
/// CommandLineToArgvW read it back. The program comes first and is always
/// quoted whole, since it is read up to the next quote with no escapes.
pub(super) fn command_line(args: &[OsString]) -> Vec<u16> {
    let mut line = Vec::new();
    for (i, arg) in args.iter().enumerate() {
        let units: Vec<u16> = arg.encode_wide().collect();
        if i == 0 {
            line.push(b'"' as u16);
            line.extend(&units);
            line.push(b'"' as u16);
            continue;
        }
        line.push(b' ' as u16);
        let special = |c: &u16| {
            [b' ', b'\t', b'\n', 0x0b, b'"']
                .iter()
                .any(|&s| *c == s as u16)
        };
        if !units.is_empty() && !units.iter().any(special) {
            line.extend(&units);
            continue;
        }
        line.push(b'"' as u16);
        let mut slashes = 0;
        for &c in &units {
            if c == b'\\' as u16 {
                slashes += 1;
                continue;
            }
            let escaped = if c == b'"' as u16 {
                slashes * 2 + 1
            } else {
                slashes
            };
            line.extend(std::iter::repeat_n(b'\\' as u16, escaped));
            slashes = 0;
            line.push(c);
        }
        line.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2));
        line.push(b'"' as u16);
    }
    line.push(0);
    line
}

/// FACTOR's own variables never reach a vendor program.
pub(super) fn kept(name: &OsStr) -> bool {
    let name = name.to_string_lossy().to_ascii_uppercase();
    !["FACTOR_", "TAURI_", "WEBVIEW2_"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
}

/// The user's own environment for a vendor program.
#[derive(Clone, Default, Debug)]
pub(super) struct Environment(Vec<(OsString, OsString)>);
impl Environment {
    /// What a fresh terminal of this Windows user gets: the user's and the
    /// system's variables, not FACTOR's process environment.
    pub(super) fn user() -> Option<Self> {
        let mut token: HANDLE = null_mut();
        let mut block: *mut core::ffi::c_void = null_mut();
        // SAFETY: the token handle is owned right after it is opened. The
        // block is read up to its double NUL and destroyed exactly once.
        unsafe {
            if OpenProcessToken(
                GetCurrentProcess(),
                TOKEN_QUERY | TOKEN_DUPLICATE,
                &mut token,
            ) == 0
            {
                return None;
            }
            let token = OwnedHandle::from_raw_handle(token);
            if CreateEnvironmentBlock(&mut block, token.as_raw_handle(), 0) == 0 || block.is_null()
            {
                return None;
            }
            let pairs = parse_block(block as *const u16);
            DestroyEnvironmentBlock(block);
            Some(Self::from_pairs(pairs))
        }
    }
    /// The pairs without FACTOR's internal names, in their order.
    pub(super) fn from_pairs(pairs: impl IntoIterator<Item = (OsString, OsString)>) -> Self {
        Self(pairs.into_iter().filter(|(name, _)| kept(name)).collect())
    }
    /// A variable by its name, which Windows compares without case.
    pub(super) fn get(&self, name: &str) -> Option<&OsStr> {
        self.0
            .iter()
            .find(|(n, _)| n.to_string_lossy().eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_os_str())
    }
    #[cfg(test)]
    pub(super) fn names(&self) -> impl Iterator<Item = &OsStr> {
        self.0.iter().map(|(n, _)| n.as_os_str())
    }
    /// The block CreateProcessW takes: NAME=value entries, each ended by a
    /// NUL, and one more NUL at the end.
    pub(super) fn block(&self) -> Vec<u16> {
        let mut block = Vec::new();
        for (name, value) in &self.0 {
            block.extend(name.encode_wide());
            block.push(b'=' as u16);
            block.extend(value.encode_wide());
            block.push(0);
        }
        if block.is_empty() {
            block.push(0);
        }
        block.push(0);
        block
    }
}

/// The NAME=value entries of an environment block. An entry that starts with
/// `=` keeps that sign in its name.
///
/// # Safety
/// `block` points to a block that ends with an empty entry.
unsafe fn parse_block(block: *const u16) -> Vec<(OsString, OsString)> {
    const LIMIT: usize = 1 << 20;
    let mut pairs = Vec::new();
    let mut at = 0;
    while at < LIMIT {
        let mut len = 0;
        while at + len < LIMIT && *block.add(at + len) != 0 {
            len += 1;
        }
        if len == 0 {
            break;
        }
        let entry = std::slice::from_raw_parts(block.add(at), len);
        if let Some(eq) = entry.iter().skip(1).position(|&c| c == b'=' as u16) {
            pairs.push((
                OsString::from_wide(&entry[..eq + 1]),
                OsString::from_wide(&entry[eq + 2..]),
            ));
        }
        at += len + 1;
    }
    pairs
}

/// What a check printed, at most `CAP` bytes of each stream, and how it
/// ended. Nothing here is logged; the caller keeps only what it parses.
pub(super) struct Output {
    pub(super) code: Option<u32>,
    pub(super) stdout: Zeroizing<Vec<u8>>,
    pub(super) stderr: Zeroizing<Vec<u8>>,
}
const CAP: usize = 16 * 1024;
/// How long a version or status check may take.
pub(super) const WAIT: Duration = Duration::from_secs(10);

/// Runs the version or the sign-in status check of a program, hidden.
pub(super) fn check(
    tool: Tool,
    program: &Program,
    shape: Shape,
    env: &Environment,
    cwd: &Path,
) -> Option<Output> {
    if !matches!(shape, Shape::Version | Shape::Status) {
        return None;
    }
    hidden(&argv(tool, program, shape), env, cwd, WAIT)
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

/// Closes on drop, so every early return cleans up.
struct List(Vec<u64>);
impl List {
    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }
}
impl Drop for List {
    fn drop(&mut self) {
        // SAFETY: the list was initialised before this value was made.
        unsafe { DeleteProcThreadAttributeList(self.ptr()) }
    }
}

/// A pipe whose read end stays with FACTOR. The write end can be inherited.
pub(super) fn pipe() -> Option<(File, OwnedHandle)> {
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    let (mut read, mut write): (HANDLE, HANDLE) = (null_mut(), null_mut());
    // SAFETY: both handles are owned right after a successful call.
    unsafe {
        if CreatePipe(&mut read, &mut write, &attributes, 0) == 0 {
            return None;
        }
        let read = File::from_raw_handle(read);
        let write = OwnedHandle::from_raw_handle(write);
        if SetHandleInformation(read.as_raw_handle(), HANDLE_FLAG_INHERIT, 0) == 0 {
            return None;
        }
        Some((read, write))
    }
}

/// Reads to the end and keeps the first `CAP` bytes. The rest is read and
/// dropped, so the program never stalls on a full pipe.
pub(super) fn drain(mut from: File) -> Zeroizing<Vec<u8>> {
    let mut kept = Zeroizing::new(Vec::with_capacity(CAP));
    let mut buf = Zeroizing::new([0u8; 4096]);
    while let Ok(n) = from.read(&mut buf[..]) {
        if n == 0 {
            break;
        }
        let room = CAP - kept.len();
        kept.extend_from_slice(&buf[..n.min(room)]);
    }
    kept
}

/// Runs `args` without a window inside a job. When the program ends or the
/// time runs out, the job ends whatever is left of it, so a launcher's child
/// never outlives the check.
pub(super) fn hidden(
    args: &[OsString],
    env: &Environment,
    cwd: &Path,
    wait: Duration,
) -> Option<Output> {
    let program = Path::new(args.first()?);
    if !plain(program) || !plain(cwd) {
        return None;
    }
    let (out, out_write) = pipe()?;
    let (err, err_write) = pipe()?;
    let input = File::open("NUL").ok()?;
    let mut line = command_line(args);
    let application = wide(program.as_os_str());
    let directory = wide(cwd.as_os_str());
    let block = env.block();
    // SAFETY: every pointer handed to the calls below outlives the call;
    // handles are owned and closed by their owners.
    unsafe {
        if SetHandleInformation(
            input.as_raw_handle(),
            HANDLE_FLAG_INHERIT,
            HANDLE_FLAG_INHERIT,
        ) == 0
        {
            return None;
        }
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return None;
        }
        let job = OwnedHandle::from_raw_handle(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
        {
            return None;
        }
        // Only the three standard handles are inherited, whatever else in
        // FACTOR happens to be inheritable.
        let inherited: [HANDLE; 3] = [
            input.as_raw_handle(),
            out_write.as_raw_handle(),
            err_write.as_raw_handle(),
        ];
        let mut size = 0usize;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        let mut list = vec![0u64; size.div_ceil(8)];
        if InitializeProcThreadAttributeList(list.as_mut_ptr().cast(), 1, 0, &mut size) == 0 {
            return None;
        }
        let mut list = List(list);
        if UpdateProcThreadAttribute(
            list.ptr(),
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            inherited.as_ptr().cast(),
            size_of_val(&inherited),
            null_mut(),
            null(),
        ) == 0
        {
            return None;
        }
        let mut startup: STARTUPINFOEXW = zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = inherited[0];
        startup.StartupInfo.hStdOutput = inherited[1];
        startup.StartupInfo.hStdError = inherited[2];
        startup.lpAttributeList = list.ptr();
        let mut info: PROCESS_INFORMATION = zeroed();
        let started = CreateProcessW(
            application.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_NO_WINDOW
                | CREATE_SUSPENDED
                | CREATE_UNICODE_ENVIRONMENT
                | EXTENDED_STARTUPINFO_PRESENT,
            block.as_ptr().cast(),
            directory.as_ptr(),
            &startup.StartupInfo,
            &mut info,
        ) != 0;
        drop(list);
        // The child holds its own copies. Closing these lets the reads end.
        drop((out_write, err_write, input));
        if !started {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(info.hProcess);
        let main = OwnedHandle::from_raw_handle(info.hThread);
        if AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle()) == 0 {
            TerminateProcess(process.as_raw_handle(), 1);
            return None;
        }
        ResumeThread(main.as_raw_handle());
        drop(main);
        let out = thread::spawn(move || drain(out));
        let err = thread::spawn(move || drain(err));
        let millis = wait.as_millis().min(u32::MAX as u128 - 1) as u32;
        let ended = WaitForSingleObject(process.as_raw_handle(), millis) == WAIT_OBJECT_0;
        TerminateJobObject(job.as_raw_handle(), 1);
        let mut code = 0u32;
        let code =
            (ended && GetExitCodeProcess(process.as_raw_handle(), &mut code) != 0).then_some(code);
        Some(Output {
            code,
            stdout: out.join().ok()?,
            stderr: err.join().ok()?,
        })
    }
}

/// Starts sign-in or a session in a new console window of its own. The
/// process handle and id come back.
pub(super) fn console(
    tool: Tool,
    program: &Program,
    shape: Shape,
    env: &Environment,
    cwd: &Path,
) -> Option<(OwnedHandle, u32)> {
    if !matches!(shape, Shape::SignIn | Shape::Session) {
        return None;
    }
    start(&argv(tool, program, shape), env, cwd, SHOWN)
}
/// A new console, and the environment block in UTF-16.
pub(super) const CONSOLE: u32 = CREATE_NEW_CONSOLE | CREATE_UNICODE_ENVIRONMENT;
/// The console a launch gets. The test binary's has no window, so that a
/// fake program runs end to end through the same start and nothing shows on
/// the desktop; no other build has this variant.
#[cfg(not(test))]
const SHOWN: u32 = CONSOLE;
#[cfg(test)]
const SHOWN: u32 = CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;

/// CreateProcessW with no inherited handle and no standard handles, so the
/// program owns the console it gets. The process handle and id are returned.
pub(super) fn start(
    args: &[OsString],
    env: &Environment,
    cwd: &Path,
    flags: u32,
) -> Option<(OwnedHandle, u32)> {
    let program = Path::new(args.first()?);
    if !plain(program) || !plain(cwd) {
        return None;
    }
    let mut line = command_line(args);
    let application = wide(program.as_os_str());
    let directory = wide(cwd.as_os_str());
    let block = env.block();
    // SAFETY: every pointer outlives the call; both returned handles are
    // owned at once.
    unsafe {
        let mut startup: STARTUPINFOW = zeroed();
        startup.cb = size_of::<STARTUPINFOW>() as u32;
        let mut info: PROCESS_INFORMATION = zeroed();
        if CreateProcessW(
            application.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            0,
            flags,
            block.as_ptr().cast(),
            directory.as_ptr(),
            &startup,
            &mut info,
        ) == 0
        {
            return None;
        }
        drop(OwnedHandle::from_raw_handle(info.hThread));
        Some((
            OwnedHandle::from_raw_handle(info.hProcess),
            info.dwProcessId,
        ))
    }
}

/// Waits on its own thread for a started program to end, then calls `done`
/// with its exit code, none when it could not be read. `pins` keep the
/// checked binaries from being replaced until a launcher has had time to
/// start them; the console itself is never closed by FACTOR.
pub(super) fn watch(
    process: OwnedHandle,
    pins: Vec<File>,
    done: impl FnOnce(Option<u32>) + Send + 'static,
) {
    thread::spawn(move || {
        let mut code = 0u32;
        // SAFETY: the handle is owned by this thread until it is dropped.
        let code = unsafe {
            WaitForSingleObject(process.as_raw_handle(), 5_000);
            drop(pins);
            let ended = WaitForSingleObject(process.as_raw_handle(), INFINITE) == WAIT_OBJECT_0;
            (ended && GetExitCodeProcess(process.as_raw_handle(), &mut code) != 0).then_some(code)
        };
        drop(process);
        done(code);
    });
}

// FACTOR's chat box. Claude Code runs without a window in a job of its
// own, as a check does, with a pipe for the question on standard input.

/// A pipe whose write end stays with FACTOR. The read end can be inherited.
fn feed() -> Option<(OwnedHandle, File)> {
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    let (mut read, mut write): (HANDLE, HANDLE) = (null_mut(), null_mut());
    // SAFETY: both handles are owned right after a successful call.
    unsafe {
        if CreatePipe(&mut read, &mut write, &attributes, 0) == 0 {
            return None;
        }
        let read = OwnedHandle::from_raw_handle(read);
        let write = File::from_raw_handle(write);
        if SetHandleInformation(write.as_raw_handle(), HANDLE_FLAG_INHERIT, 0) == 0 {
            return None;
        }
        Some((read, write))
    }
}

/// A job that ends every process in it when told, and when its handle
/// closes.
pub(super) struct Job(OwnedHandle);
impl Job {
    pub(super) fn end(&self) {
        // SAFETY: the handle is owned and open while `self` lives.
        unsafe {
            TerminateJobObject(self.0.as_raw_handle(), 1);
        }
    }
}
/// A program started without a window in a job of its own, with its three
/// standard handles as pipes FACTOR holds.
pub(super) struct Spawned {
    pub(super) job: Job,
    pub(super) process: OwnedHandle,
    pub(super) input: File,
    pub(super) output: File,
    pub(super) errors: File,
}

/// Whether a started process ended within `wait`.
pub(super) fn ended(process: &OwnedHandle, wait: Duration) -> bool {
    let millis = wait.as_millis().min(u32::MAX as u128 - 1) as u32;
    // SAFETY: the handle is owned by the caller and open during the wait.
    unsafe { WaitForSingleObject(process.as_raw_handle(), millis) == WAIT_OBJECT_0 }
}

/// Starts FACTOR's chat in Claude Code: the Chat shape, without a window, in
/// a job of its own. Only a program's own executable starts this way.
/// `extra` is FACTOR's server for an answer that reads company data, or
/// nothing.
pub(super) fn chat(
    program: &Program,
    resume: Option<Resume>,
    model: Option<Model>,
    effort: Option<Effort>,
    extra: &[OsString],
    env: &Environment,
    cwd: &Path,
) -> Option<Spawned> {
    if !matches!(program, Program::Exe(_)) {
        return None;
    }
    let shape = Shape::Chat(resume, model, effort);
    let mut args = argv(Tool::Claude, program, shape);
    args.extend(extra.iter().cloned());
    piped(&args, env, cwd)
}
/// The id of a process FACTOR started.
pub(super) fn pid_of(process: &OwnedHandle) -> u32 {
    // SAFETY: the handle is the process's own and open.
    unsafe { GetProcessId(process.as_raw_handle()) }
}

/// CreateProcessW without a window, suspended until the process is in its
/// job, as `hidden` starts a check. Only the three standard handles are
/// inherited, all of them pipes.
fn piped(args: &[OsString], env: &Environment, cwd: &Path) -> Option<Spawned> {
    let program = Path::new(args.first()?);
    if !plain(program) || !plain(cwd) {
        return None;
    }
    let (output, out_write) = pipe()?;
    let (errors, err_write) = pipe()?;
    let (in_read, input) = feed()?;
    let mut line = command_line(args);
    let application = wide(program.as_os_str());
    let directory = wide(cwd.as_os_str());
    let block = env.block();
    // SAFETY: every pointer handed to the calls below outlives the call;
    // handles are owned and closed by their owners.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return None;
        }
        let job = Job(OwnedHandle::from_raw_handle(job));
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.0.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
        {
            return None;
        }
        // Only the three standard handles are inherited, whatever else in
        // FACTOR happens to be inheritable.
        let inherited: [HANDLE; 3] = [
            in_read.as_raw_handle(),
            out_write.as_raw_handle(),
            err_write.as_raw_handle(),
        ];
        let mut size = 0usize;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
        let mut list = vec![0u64; size.div_ceil(8)];
        if InitializeProcThreadAttributeList(list.as_mut_ptr().cast(), 1, 0, &mut size) == 0 {
            return None;
        }
        let mut list = List(list);
        if UpdateProcThreadAttribute(
            list.ptr(),
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            inherited.as_ptr().cast(),
            size_of_val(&inherited),
            null_mut(),
            null(),
        ) == 0
        {
            return None;
        }
        let mut startup: STARTUPINFOEXW = zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = inherited[0];
        startup.StartupInfo.hStdOutput = inherited[1];
        startup.StartupInfo.hStdError = inherited[2];
        startup.lpAttributeList = list.ptr();
        let mut info: PROCESS_INFORMATION = zeroed();
        let started = CreateProcessW(
            application.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_NO_WINDOW
                | CREATE_SUSPENDED
                | CREATE_UNICODE_ENVIRONMENT
                | EXTENDED_STARTUPINFO_PRESENT,
            block.as_ptr().cast(),
            directory.as_ptr(),
            &startup.StartupInfo,
            &mut info,
        ) != 0;
        drop(list);
        // The child holds its own copies. Closing these lets the reads end.
        drop((out_write, err_write, in_read));
        if !started {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(info.hProcess);
        let main = OwnedHandle::from_raw_handle(info.hThread);
        if AssignProcessToJobObject(job.0.as_raw_handle(), process.as_raw_handle()) == 0 {
            TerminateProcess(process.as_raw_handle(), 1);
            return None;
        }
        ResumeThread(main.as_raw_handle());
        drop(main);
        Some(Spawned {
            job,
            process,
            input,
            output,
            errors,
        })
    }
}

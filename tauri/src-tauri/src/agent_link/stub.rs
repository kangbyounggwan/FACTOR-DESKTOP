//! `FACTOR.exe --agent-mcp`: the MCP server a session's program starts from
//! the folder settings FACTOR wrote. It relays lines between its standard
//! input and output and FACTOR's pipe, once that FACTOR process admitted it.
//! Started anywhere else it answers with an empty tool list. It reads two
//! environment variables and no other, keeps no key, reaches no network and
//! logs nothing.
use super::{
    item::LINE,
    pipe::{self, HELLO, PREFIX},
    serve,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    io::{self, BufRead, BufReader, Read, Write},
    os::windows::io::AsRawHandle,
    path::Path,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncWriteExt, BufReader as AsyncBufReader, ReadHalf, WriteHalf},
    net::windows::named_pipe::{ClientOptions, NamedPipeClient},
};
use windows_sys::Win32::{Foundation::ERROR_PIPE_BUSY, System::Pipes::GetNamedPipeServerProcessId};

/// The only environment the stub reads: the pipe of the FACTOR process that
/// opened the session, and that process's id.
pub(super) const PIPE_VAR: &str = "FACTOR_AGENT_PIPE";
pub(super) const HOST_VAR: &str = "FACTOR_AGENT_HOST";
/// How long FACTOR may take to admit the stub.
const WAIT: Duration = Duration::from_secs(3);

pub(super) type Input = Box<dyn BufRead + Send>;
pub(super) type Output = Box<dyn Write + Send>;

/// A pipe name FACTOR makes, and nothing else.
pub(super) fn valid_name(name: &str) -> bool {
    name.len() <= 120
        && name.strip_prefix(PREFIX).is_some_and(|rest| {
            !rest.is_empty()
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
        })
}

pub(super) fn serve() {
    let name = std::env::var(PIPE_VAR).ok().filter(|n| valid_name(n));
    let host = std::env::var(HOST_VAR)
        .ok()
        .and_then(|h| h.parse::<u32>().ok())
        .filter(|h| *h != 0);
    let input: Input = Box::new(BufReader::new(io::stdin()));
    let output: Output = Box::new(io::stdout());
    let (input, output) = match (name, host) {
        (Some(name), Some(host)) => match relay(&name, host, input, output, WAIT) {
            Ok(()) => return,
            Err(streams) => streams,
        },
        _ => (input, output),
    };
    outside(input, output);
}

/// One line without its end, at most `cap` bytes; none at the end of input
/// or on a line that is too long.
pub(super) fn read_line(input: &mut dyn BufRead, cap: usize) -> Option<Vec<u8>> {
    let mut line = Vec::new();
    let n = input
        .take(cap as u64 + 1)
        .read_until(b'\n', &mut line)
        .ok()?;
    if n == 0 {
        return None;
    }
    if line.last() == Some(&b'\n') {
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
    } else if line.len() > cap {
        return None;
    }
    Some(line)
}

/// Answers by itself: initialize, ping and an empty tool list.
pub(super) fn outside(mut input: Input, mut output: Output) {
    while let Some(line) = read_line(&mut input, LINE) {
        let Ok(req) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if let Some(answer) = serve::outside(&req) {
            if writeln!(output, "{answer}")
                .and_then(|_| output.flush())
                .is_err()
            {
                return;
            }
        }
    }
}

type Pipe = (
    AsyncBufReader<ReadHalf<NamedPipeClient>>,
    WriteHalf<NamedPipeClient>,
);

/// Relays between the streams and the pipe once FACTOR admitted this
/// process. The streams come back when it did not.
pub(super) fn relay(
    name: &str,
    host: u32,
    input: Input,
    output: Output,
    wait: Duration,
) -> Result<(), (Input, Output)> {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return Err((input, output));
    };
    let Some(pipe) = runtime.block_on(connect(name, host, wait)) else {
        return Err((input, output));
    };
    runtime.block_on(pump(pipe, input, output));
    Ok(())
}

async fn connect(name: &str, host: u32, wait: Duration) -> Option<Pipe> {
    let started = Instant::now();
    let client = loop {
        match ClientOptions::new().open(name) {
            Ok(client) => break client,
            Err(e)
                if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && started.elapsed() < wait =>
            {
                tokio::time::sleep(Duration::from_millis(50)).await
            }
            Err(_) => return None,
        }
    };
    // The other end is the FACTOR process that wrote the session settings,
    // running this same executable.
    let mut pid = 0;
    // SAFETY: the handle belongs to the open client.
    let ok = unsafe { GetNamedPipeServerProcessId(client.as_raw_handle(), &mut pid) } != 0;
    let exe = std::env::current_exe().ok()?;
    if !ok || pid != host || !pipe::same(&pipe::image_of(pid)?, Path::new(&exe)) {
        return None;
    }
    let (read, write) = tokio::io::split(client);
    let mut reader = AsyncBufReader::new(read);
    let hello = tokio::time::timeout(wait, pipe::read_line(&mut reader, 64))
        .await
        .ok()?
        .ok()??;
    (hello == HELLO).then_some((reader, write))
}

/// The id of a request, or of a response, as written.
fn id_of(line: &[u8], request: bool) -> Option<String> {
    let value: Value = serde_json::from_slice(line).ok()?;
    let id = value.get("id")?;
    (value.get("method").is_some() == request).then(|| id.to_string())
}

async fn pump(pipe: Pipe, input: Input, output: Output) {
    let (mut reader, mut writer) = pipe;
    let (to_pipe, mut from_input) = tokio::sync::mpsc::channel::<Vec<u8>>(32);
    std::thread::spawn(move || {
        let mut input = input;
        while let Some(line) = read_line(&mut input, LINE) {
            if to_pipe.blocking_send(line).is_err() {
                break;
            }
        }
    });
    let (to_output, from_pipe) = std::sync::mpsc::channel::<Vec<u8>>();
    let printer = std::thread::spawn(move || {
        let mut output = output;
        for line in from_pipe {
            let written = output
                .write_all(&line)
                .and_then(|_| output.write_all(b"\n"))
                .and_then(|_| output.flush());
            if written.is_err() {
                break;
            }
        }
    });
    let mut pending = BTreeSet::new();
    let mut input_open = true;
    let mut grace = None;
    loop {
        let deadline =
            grace.unwrap_or_else(|| tokio::time::Instant::now() + Duration::from_secs(3600));
        tokio::select! {
            line = from_input.recv(), if input_open => match line {
                Some(line) => {
                    if let Some(id) = id_of(&line, true) {
                        pending.insert(id);
                    }
                    let mut out = line;
                    out.push(b'\n');
                    if writer.write_all(&out).await.is_err() {
                        break;
                    }
                }
                None => {
                    // The program closed its side: wait briefly for the
                    // answers to what it already asked.
                    input_open = false;
                    if pending.is_empty() {
                        break;
                    }
                    grace = Some(tokio::time::Instant::now() + Duration::from_secs(2));
                }
            },
            line = pipe::read_line(&mut reader, LINE) => match line {
                Ok(Some(line)) => {
                    // Only answers reach the program: FACTOR asks it nothing.
                    let Some(id) = id_of(&line, false) else {
                        continue;
                    };
                    pending.remove(&id);
                    if to_output.send(line).is_err() {
                        break;
                    }
                    if !input_open && pending.is_empty() {
                        break;
                    }
                }
                _ => break,
            },
            _ = tokio::time::sleep_until(deadline), if grace.is_some() => break,
        }
    }
    // FACTOR is gone: what is still asked gets an answer, then the stub ends
    // so FACTOR's executable is not held open.
    for id in &pending {
        let id: Value = serde_json::from_str(id).unwrap_or(Value::Null);
        let answer = json!({"jsonrpc": "2.0", "id": id,
            "error": {"code": -32000, "message": "FACTOR 연결 끊김 · FACTOR에서 세션 다시 열기"}});
        let _ = to_output.send(answer.to_string().into_bytes());
    }
    drop(to_output);
    let _ = printer.join();
}

//! 메티스라이브 · Gemini Live 1. Screen access is never resumed on login.
//! WebView2 owns the user's window selection. Only this authenticated native
//! session can write to Google, and a ticket can only renew or stop its owner.
mod protocol;
mod ticket;

use crate::{api_provider::Place, factor_auth::Accounts, today};
use futures_util::{SinkExt, StreamExt};
use protocol::{Data, Failure, Link, Part};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};
use tauri::{ipc::Channel, AppHandle, Manager, Webview};
use tokio::{
    sync::{mpsc, oneshot},
    time::{interval, timeout, MissedTickBehavior},
};
use tokio_tungstenite::tungstenite::Message;
use zeroize::Zeroizing;

const PERIOD: u64 = 15 * 60;
const WARNING: u64 = 60;
const STALE: Duration = Duration::from_secs(12);
const BUSY: &str = "BUSY";
const ENDED: &str = "ENDED";
const EXPIRED: &str = "FACTOR_SESSION_EXPIRED";

fn place(window: &Webview, generation: u64) -> Result<Place, String> {
    let p = crate::profile(window)?;
    if p.track != "cloud" {
        return Err("OFF".into());
    }
    let account = window
        .state::<Accounts>()
        .schedule_scope(Some(generation))
        .map_err(|_| EXPIRED)?;
    Ok(Place::new(
        &today::storage_root(window)?,
        &p.identifier,
        &account,
    ))
}
fn authenticated(app: &AppHandle, generation: u64) -> Result<(), Failure> {
    if app.state::<Accounts>().generation() == Ok(generation) {
        Ok(())
    } else {
        Err(EXPIRED)
    }
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AccountRequest {
    Status,
    Studio,
    Connect { key: String },
    Verify,
    Sample,
    Disconnect,
}
#[derive(Serialize)]
pub struct AccountStatus {
    saved: bool,
    verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    sample: Option<String>,
}

#[tauri::command]
pub async fn gemini_account(
    window: Webview,
    generation: u64,
    request: AccountRequest,
) -> Result<AccountStatus, String> {
    let place = place(&window, generation)?;
    let state = window.state::<Sessions>();
    let _lock = state.changes.try_lock().map_err(|_| BUSY)?;
    let saved = place.has_live_key();
    match request {
        AccountRequest::Status => {
            return Ok(AccountStatus {
                saved,
                verified: false,
                sample: None,
            })
        }
        _ if state.running() => return Err(BUSY.into()),
        AccountRequest::Studio => {
            crate::relay::plugins::open_login("https://aistudio.google.com/api-keys".into())
                .map_err(|_| "BROWSER")?;
            return Ok(AccountStatus {
                saved,
                verified: false,
                sample: None,
            });
        }
        AccountRequest::Disconnect => {
            place.forget_live_key()?;
            return Ok(AccountStatus {
                saved: false,
                verified: false,
                sample: None,
            });
        }
        _ => (),
    };
    let save = matches!(request, AccountRequest::Connect { .. });
    let sample = matches!(request, AccountRequest::Sample);
    let key = match request {
        AccountRequest::Connect { key } => Zeroizing::new(key),
        AccountRequest::Verify | AccountRequest::Sample => {
            place.live_key().map_err(|_| "NO_KEY")?
        }
        _ => return Err("INPUT".into()),
    };
    // Registration & verification end at setupComplete. Only a separate
    // sample action sends a fixed text turn, never user or workspace data.
    let mut socket = protocol::open(key.trim()).await?;
    let response = if sample {
        authenticated(window.app_handle(), generation)?;
        protocol::sample(&mut socket).await.map(Some)
    } else {
        Ok(None)
    };
    protocol::close(&mut socket).await;
    authenticated(window.app_handle(), generation)?;
    if save {
        place.save_live_key(key.trim())?;
    }
    Ok(AccountStatus {
        saved: true,
        verified: true,
        sample: response?,
    })
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Input {
    Stop,
    Renew { cycle: u32, enabled: bool },
    Send { cycle: u32, packet: Data },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    cycle: u32,
    microphone: bool,
    remaining: u64,
    extend: bool,
    connecting: bool,
    caption: String,
}
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Time { snapshot: Snapshot },
    Caption { text: String },
    Audio { data: String },
    Interrupted,
    Turn,
}

struct Period {
    number: u32,
    started: Instant,
    wall: SystemTime,
    extend: bool,
}
impl Period {
    fn new(number: u32) -> Self {
        Self {
            number,
            started: Instant::now(),
            wall: SystemTime::now(),
            extend: false,
        }
    }
    // A suspended laptop must not resume sending after the wall-clock expiry.
    fn remaining(&self) -> u64 {
        let wall = self.wall.elapsed().unwrap_or_default();
        let elapsed = self.started.elapsed().max(wall).as_secs();
        #[cfg(test)]
        if elapsed >= 9
            && crate::factor_auth::TEST_PORT.get().is_some()
            && std::env::var("FACTOR_TEST_LIVE").as_deref() == Ok("short")
        {
            return 17u64.saturating_sub(elapsed);
        }
        PERIOD.saturating_sub(elapsed)
    }
    fn renew(&mut self, cycle: u32, enabled: bool) -> Result<(), Failure> {
        if cycle != self.number || !(1..=WARNING).contains(&self.remaining()) {
            return Err(ENDED);
        }
        self.extend = enabled;
        Ok(())
    }
}

struct Active {
    id: String,
    generation: u64,
    microphone: bool,
    events: mpsc::Sender<(u32, Message)>,
    _stop: oneshot::Sender<()>,
    period: Option<Period>,
    last_frame: Option<Instant>,
    frame_second: Option<u64>,
    // Only the fingerprint of a frame accepted into this session's queue.
    // Never hold a screenshot for replay.
    last_video: Option<(u32, u64, [u8; 32])>,
    caption: String,
    next: bool,
}
impl Active {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            cycle: self.period.as_ref().map_or(0, |p| p.number),
            remaining: self.period.as_ref().map_or(0, Period::remaining),
            microphone: self.microphone,
            connecting: self.period.is_none(),
            extend: self.period.as_ref().is_some_and(|p| p.extend),
            caption: self.caption.clone(),
        }
    }
    fn append(&mut self, text: &str) {
        if self.next {
            self.caption.clear();
            self.next = false;
        }
        self.caption.push_str(text);
        if self.caption.len() > 3200 {
            let start = self.caption.ceil_char_boundary(self.caption.len() - 2800);
            self.caption.drain(..start);
        }
    }
    fn send(&mut self, cycle: u32, packet: Data) -> Result<bool, Failure> {
        let Some(p) = &self.period else {
            return Ok(false);
        };
        let remaining = p.remaining();
        if cycle != p.number || remaining == 0 {
            return Ok(false);
        }
        let frame = matches!(packet, Data::Video { .. });
        // Pace frames by session second. JPEG encoding and IPC latency vary
        // slightly between ticks, so a sliding 1000ms gate drops good frames.
        if frame && self.frame_second == Some(remaining) {
            return Ok(false);
        }
        let video = match &packet {
            Data::Video { data } => {
                if data.len() > protocol::MAX_JPEG.div_ceil(3) * 4 {
                    return Err("INPUT");
                }
                let digest: [u8; 32] = Sha256::digest(data.as_bytes()).into();
                if self.last_video.is_some_and(|(last_cycle, sent, old)| {
                    last_cycle == cycle && old == digest && sent.saturating_sub(remaining) < 5
                }) {
                    // An identical frame was captured, so screen sharing is
                    // alive. Refresh periodically even on a static window.
                    self.last_frame = Some(Instant::now());
                    self.frame_second = Some(remaining);
                    return Ok(false);
                }
                Some((cycle, remaining, digest))
            }
            _ => None,
        };
        let outbound = packet.packet(self.microphone)?;
        match self.events.try_send((cycle, outbound)) {
            Ok(()) => {
                if frame {
                    self.last_frame = Some(Instant::now());
                    self.frame_second = Some(remaining);
                    self.last_video = video;
                } else if matches!(packet, Data::Question { .. }) {
                    self.last_video = None;
                }
                Ok(true)
            }
            Err(mpsc::error::TrySendError::Full(_)) => Ok(false),
            Err(_) => Err(ENDED),
        }
    }
}

type Pipes = (mpsc::Receiver<(u32, Message)>, oneshot::Receiver<()>);
#[derive(Default)]
struct Slot {
    active: Option<Active>,
    // Cover a stop that wins a race with the async command which opens
    // the socket. Only random session identifiers are kept.
    retired: VecDeque<String>,
}
impl Slot {
    fn begin(&mut self, id: &str, generation: u64, microphone: bool) -> Result<Pipes, Failure> {
        if self.retired.iter().any(|s| s == id) {
            return Err(ENDED);
        }
        if self.active.is_some() {
            return Err(BUSY);
        }
        let (tx, rx) = mpsc::channel(8);
        let (stop, cancel) = oneshot::channel();
        self.active = Some(Active {
            id: id.into(),
            generation,
            microphone,
            events: tx,
            _stop: stop,
            period: None,
            last_frame: None,
            frame_second: None,
            last_video: None,
            caption: String::new(),
            next: false,
        });
        Ok((rx, cancel))
    }
    fn stop(&mut self, id: &str) {
        if self.active.as_ref().is_some_and(|a| a.id == id) {
            self.active = None;
        }
        if !self.retired.iter().any(|s| s == id) {
            if self.retired.len() >= 32 {
                self.retired.pop_front();
            }
            self.retired.push_back(id.to_owned());
        }
    }
}
#[derive(Default)]
pub struct Sessions {
    slot: Mutex<Slot>,
    changes: tokio::sync::Mutex<()>,
    ticket: tokio::sync::Mutex<()>,
}
impl Sessions {
    fn running(&self) -> bool {
        self.slot.lock().map_or(true, |s| s.active.is_some())
    }
    fn stop(&self, id: &str) {
        if let Ok(mut s) = self.slot.lock() {
            s.stop(id);
        }
    }
    fn update<T>(
        &self,
        id: &str,
        action: impl FnOnce(&mut Active) -> Result<T, Failure>,
    ) -> Result<T, Failure> {
        let mut slot = self.slot.lock().map_err(|_| ENDED)?;
        let active = slot.active.as_mut().filter(|a| a.id == id).ok_or(ENDED)?;
        action(active)
    }
}
pub fn end(app: &AppHandle) {
    let state = app.state::<Sessions>();
    let active = state
        .slot
        .lock()
        .ok()
        .and_then(|mut s| s.active.take().map(|a| a.id));
    if active.is_some() {
        ticket::close(app);
    }
}
fn valid(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
#[tauri::command]
pub fn gemini_input(
    window: Webview,
    generation: u64,
    id: String,
    request: Input,
) -> Result<bool, String> {
    crate::workspace_only(&window)?;
    if !valid(&id) {
        return Err("INPUT".into());
    }
    let state = window.state::<Sessions>();
    if matches!(request, Input::Stop) {
        state.stop(&id);
        return Ok(true);
    }
    authenticated(window.app_handle(), generation)?;
    state
        .update(&id, |a| {
            if a.generation != generation {
                return Err(EXPIRED);
            }
            match request {
                Input::Renew { cycle, enabled } => {
                    a.period.as_mut().ok_or(ENDED)?.renew(cycle, enabled)?;
                    Ok(true)
                }
                Input::Send { cycle, packet } => a.send(cycle, packet),
                Input::Stop => unreachable!(),
            }
        })
        .map_err(str::to_owned)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Control {
    Read,
    Stop,
    Renew { cycle: u32, enabled: bool },
}

#[tauri::command]
pub fn gemini_ticket(window: Webview, id: String, request: Control) -> Result<Snapshot, String> {
    ticket::owner(&window, &id)?;
    let state = window.state::<Sessions>();
    let active = state.update(&id, |a| {
        authenticated(window.app_handle(), a.generation)?;
        if let Control::Renew { cycle, enabled } = request {
            a.period.as_mut().ok_or(ENDED)?.renew(cycle, enabled)?;
        }
        Ok(a.snapshot())
    })?;
    if matches!(request, Control::Stop) {
        state.stop(&id);
    }
    Ok(active)
}

struct Session<'a> {
    app: &'a AppHandle,
    state: &'a Sessions,
    sink: Channel<Event>,
    generation: u64,
    id: &'a str,
}
impl Session<'_> {
    fn check(&self) -> Result<(), Failure> {
        authenticated(self.app, self.generation)?;
        self.state.update(self.id, |_| Ok(()))
    }
    fn emit(&self, event: Event) -> Result<(), Failure> {
        self.sink.send(event).map_err(|_| ENDED)
    }
    fn tick(&self) -> Result<(), Failure> {
        let snapshot = self.state.update(self.id, |a| Ok(a.snapshot()))?;
        self.emit(Event::Time { snapshot })
    }
    fn receive(&self, message: serde_json::Value) -> Result<(), Failure> {
        for part in protocol::parts(&message) {
            match part {
                Part::Interrupted => {
                    self.state.update(self.id, |a| {
                        a.caption.clear();
                        a.next = true;
                        Ok(())
                    })?;
                    self.emit(Event::Interrupted)?;
                }
                Part::Audio(data) => self.emit(Event::Audio { data: data.into() })?,
                Part::Caption(text) => {
                    self.state.update(self.id, |a| {
                        a.append(text);
                        Ok(())
                    })?;
                    self.emit(Event::Caption { text: text.into() })?;
                }
                Part::Turn => {
                    self.state.update(self.id, |a| {
                        a.next = true;
                        Ok(())
                    })?;
                    self.emit(Event::Turn)?;
                }
            }
        }
        Ok(())
    }
    async fn review(
        &self,
        socket: &mut Link,
        queue: &mut mpsc::Receiver<(u32, Message)>,
        cycle: u32,
    ) -> Result<bool, Failure> {
        self.state.update(self.id, |a| {
            a.period = Some(Period::new(cycle));
            a.last_frame = None;
            a.frame_second = None;
            a.last_video = None;
            a.caption.clear();
            a.next = false;
            Ok(())
        })?;
        let mut pulse = interval(Duration::from_secs(1));
        pulse.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut warned = false;
        loop {
            self.check()?;
            let (remaining, extend, stale) = self.state.update(self.id, |a| {
                let p = a.period.as_ref().ok_or(ENDED)?;
                Ok((
                    p.remaining(),
                    p.extend,
                    a.last_frame.unwrap_or(p.started).elapsed() >= STALE,
                ))
            })?;
            if remaining == 0 {
                return Ok(extend && !stale);
            }
            if stale {
                return Err("CAPTURE");
            }
            tokio::select! {
                biased;
                _=pulse.tick()=>{
                    if !warned && self.state.update(self.id, |a| Ok(a.period.as_ref().is_some_and(|p| (1..=WARNING).contains(&p.remaining()))))? {
                        warned=true;
                        ticket::notice(self.app);
                    }
                    self.tick()?;
                }
                packet=queue.recv()=>{
                    let (no,body)=packet.ok_or(ENDED)?;
                    if no!=cycle{continue;}
                    // Re-check after awaiting. Old frames, voice and questions
                    // are never replayed into a fresh session.
                    self.check()?;
                    if !self.state.update(self.id,|a|Ok(a.period.as_ref().is_some_and(|p|p.number==no && p.remaining()>0)))?{continue;}
                    timeout(Duration::from_secs(3),socket.send(body)).await.map_err(|_|"TIMEOUT")?.map_err(|_|"NETWORK")?;
                }
                value=socket.next()=>{
                    if let Some(message)=protocol::unpack(value)?{self.receive(message)?;}
                }
            }
        }
    }
    async fn run(
        &self,
        key: &str,
        mut queue: mpsc::Receiver<(u32, Message)>,
        mut cancel: oneshot::Receiver<()>,
    ) -> Result<(), Failure> {
        for cycle in 1..=u32::MAX {
            self.check()?;
            let mut socket = tokio::select! {
                biased;
                _=&mut cancel=>return Ok(()),
                result=protocol::open(key)=>result?,
            };
            let result = tokio::select! {
                biased;
                _=&mut cancel=>Ok(false),
                result=self.review(&mut socket,&mut queue,cycle)=>result,
            };
            if matches!(result, Ok(true)) {
                self.state.update(self.id, |a| {
                    a.period = None;
                    a.caption.clear();
                    Ok(())
                })?;
                self.tick()?;
            }
            protocol::close(&mut socket).await;
            if !result? {
                return Ok(());
            }
            while queue.try_recv().is_ok() {}
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn gemini_stream(
    window: Webview,
    generation: u64,
    id: String,
    microphone: bool,
    sink: Channel<Event>,
) -> Result<(), String> {
    if !valid(&id) {
        return Err("INPUT".into());
    }
    let place = place(&window, generation)?;
    let app = window.app_handle();
    let state = window.state::<Sessions>();
    let _exclusive = state.ticket.try_lock().map_err(|_| BUSY)?;
    let (key, (queue, cancel)) = {
        let _lock = state.changes.try_lock().map_err(|_| BUSY)?;
        authenticated(app, generation)?;
        let key = place.live_key().map_err(|_| "NO_KEY")?;
        let pipes = state
            .slot
            .lock()
            .map_err(|_| ENDED)?
            .begin(&id, generation, microphone)?;
        (key, pipes)
    };
    let session = Session {
        app,
        state: &state,
        sink,
        generation,
        id: &id,
    };
    let result = match ticket::show(app, &id) {
        Ok(()) => session.run(&key, queue, cancel).await,
        Err(error) => Err(error),
    };
    state.stop(&id);
    ticket::close(app);
    result.map_err(str::to_owned)
}
#[cfg(test)]
mod tests;

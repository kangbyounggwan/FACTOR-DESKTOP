//! Workspace-only requests to the signed-in report service. Never accept a URL
//! from a webview or forward account credentials through IPC.
use super::{dispatch, network, profile, Relay, State};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tauri::{Manager, Webview};
use tokio::sync::oneshot;

pub(super) type Mailboxes = HashMap<String, oneshot::Sender<String>>;
pub(super) type PendingLogins = HashMap<String, PendingLogin>;
pub(super) struct PendingLogin {
    service: Service,
    address: String,
    expires: Instant,
}
const INVALID: &str = "invalid";
const CHANGED: &str = "changed";

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    Drive,
    Docs,
    Sheets,
    Slides,
    Gmail,
    Calendar,
    Chat,
    Tasks,
    People,
    Figma,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum Request {
    List {},
    Start {
        service: Service,
    },
    // Native-only acknowledgement from the still-open dialog. Never forward
    // this request to the web app or let the renderer supply a launch URL.
    #[serde(rename = "open_login", skip_serializing)]
    OpenLogin {
        service: Service,
        flow: String,
    },
    Poll {
        service: Service,
        flow: String,
    },
    Finish {
        service: Service,
        flow: String,
        proof: String,
    },
    Cancel {
        service: Service,
        flow: String,
    },
    Disconnect {
        service: Service,
    },
    Tools {
        service: Service,
    },
    Call {
        service: Service,
        tool: String,
        arguments: serde_json::Map<String, Value>,
    },
}
fn ticket(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
impl Request {
    fn check(&self) -> Result<(), &'static str> {
        let ok = match self {
            Self::Finish { flow, proof, .. } => {
                ticket(flow) && proof.len() == 6 && proof.bytes().all(|b| b.is_ascii_digit())
            }
            Self::Poll { flow, .. } | Self::Cancel { flow, .. } | Self::OpenLogin { flow, .. } => {
                ticket(flow)
            }
            Self::Call {
                tool, arguments, ..
            } => {
                !tool.is_empty()
                    && tool.len() <= 64
                    && tool.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
                    && serde_json::to_vec(arguments).is_ok_and(|v| v.len() <= 8192)
            }
            _ => true,
        };
        ok.then_some(()).ok_or(INVALID)
    }
}

impl State {
    fn prepare_login(
        &mut self,
        generation: u64,
        service: Service,
        api: &str,
        data: &Value,
    ) -> Result<Value, &'static str> {
        if !self.signed_in || generation != self.generation || self.binding.is_none() {
            return Err(CHANGED);
        }
        let (address, result) = browser_request(api, data)?;
        let flow = result["flow"].as_str().ok_or(INVALID)?;
        let now = Instant::now();
        self.logins.retain(|_, entry| entry.expires > now);
        if self.logins.len() >= 6 || self.logins.contains_key(flow) {
            return Err("busy");
        }
        self.logins.insert(
            flow.to_owned(),
            PendingLogin {
                service,
                address,
                expires: now + Duration::from_secs(25),
            },
        );
        Ok(result)
    }

    fn take_login(
        &mut self,
        generation: u64,
        service: &Service,
        flow: &str,
        api: &str,
    ) -> Result<String, &'static str> {
        if !self.signed_in || generation != self.generation || self.binding.is_none() {
            return Err(CHANGED);
        }
        let entry = self.logins.remove(flow).ok_or("expired")?;
        if entry.expires <= Instant::now() {
            return Err("expired");
        }
        let api = browser_api(api);
        if &entry.service != service
            || !entry
                .address
                .starts_with(&format!("{api}/api/reports/v1/plugins/authorize#"))
        {
            return Err(CHANGED);
        }
        Ok(entry.address)
    }

    fn register_plugin(
        &mut self,
        generation: u64,
        request: &Request,
    ) -> Result<(String, String, oneshot::Receiver<String>), String> {
        request.check()?;
        if !self.signed_in || generation != self.generation {
            return Err(CHANGED.into());
        }
        let binding = self.binding.as_deref().ok_or(CHANGED)?;
        match request {
            Request::OpenLogin { .. } => return Err(INVALID.into()),
            Request::Cancel { flow, .. } => {
                self.logins.remove(flow);
            }
            _ => {}
        }
        if self.plugins.len() >= 6 {
            return Err("busy".into());
        }
        self.seq += 1;
        let id = format!("plugin-{}", self.seq);
        let script = dispatch(
            "factor:plugin",
            json!({"id":id,"request":request,"binding":binding}),
        );
        let (send, answer) = oneshot::channel();
        self.plugins.insert(id.clone(), send);
        Ok((id, script, answer))
    }

    pub(super) fn deliver_plugin(&mut self, id: &str, binding: Option<&str>, text: Option<String>) {
        if self.signed_in && binding.is_some() && binding == self.binding.as_deref() {
            if let Some(send) = self.plugins.remove(id) {
                if let Some(body) = text.filter(|v| v.len() <= 256 * 1024) {
                    let _ = send.send(body);
                }
            }
        }
    }
}

// OAuth callbacks and browser POSTs use the registered public API origin.
// The ERP gateway routes the app's authenticated API calls to this same server.
fn browser_api(api: &str) -> &str {
    if api == crate::site::REPORT {
        "https://report-api.factor.io.kr"
    } else {
        api
    }
}
#[cfg(test)]
#[test]
fn registered_origin_only_for_site_browser_login() {
    let data = json!({"flow":"f".repeat(43),"launch":"a".repeat(43)});
    let (url, _) = browser_request(crate::site::REPORT, &data).unwrap();
    assert_eq!(
        url,
        format!(
            "https://report-api.factor.io.kr/api/reports/v1/plugins/authorize#{}",
            "a".repeat(43)
        )
    );
    assert!(browser_request(&format!("{}/wrong", crate::site::REPORT), &data).is_err());
}
fn browser_request(api: &str, data: &Value) -> Result<(String, Value), &'static str> {
    let api = browser_api(api);
    let launch = data["launch"]
        .as_str()
        .filter(|v| ticket(v))
        .ok_or(INVALID)?;
    let flow = data["flow"].as_str().filter(|v| ticket(v)).ok_or(INVALID)?;
    // api is already canonicalized by Endpoints::from_profile. Require an exact HTTPS origin again.
    let origin = url::Url::parse(api).map_err(|_| INVALID)?;
    if origin.scheme() != "https" || origin.origin().ascii_serialization() != api {
        return Err(INVALID);
    }
    Ok((
        format!("{api}/api/reports/v1/plugins/authorize#{launch}"),
        json!({"flow":flow}),
    ))
}

#[cfg(windows)]
pub(crate) fn open_login(address: String) -> Result<(), String> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let value: Vec<u16> = address.encode_utf16().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::w!("open"),
            value.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err("browser".into());
    }
    Ok(())
}
#[cfg(not(windows))]
pub(crate) fn open_login(_: String) -> Result<(), String> {
    Err("browser".into())
}

#[tauri::command]
pub async fn plugin_request(
    window: Webview,
    generation: u64,
    request: Request,
) -> Result<Value, String> {
    let p = profile(&window)?;
    if p.track != "seohan" {
        return Err("disabled".into());
    }
    let api = network::Endpoints::from_profile(&p)?.api;
    let report = window.get_webview("report").ok_or(CHANGED)?;
    if report
        .url()
        .map_err(|_| CHANGED)?
        .origin()
        .ascii_serialization()
        != network::ORIGIN
    {
        return Err(CHANGED.into());
    }
    let relay = window.state::<Relay>();
    if let Request::OpenLogin { service, flow } = &request {
        request.check()?;
        let address = relay
            .0
            .lock()
            .map_err(|_| CHANGED)?
            .take_login(generation, service, flow, &api)?;
        tauri::async_runtime::spawn_blocking(move || open_login(address))
            .await
            .map_err(|_| "browser")??;
        relay.check(generation).map_err(|_| CHANGED)?;
        return Ok(json!({"state":"opened"}));
    }
    let (id, script, answer) = relay
        .0
        .lock()
        .map_err(|_| CHANGED)?
        .register_plugin(generation, &request)?;
    let response = if report.eval(script).is_err() {
        Err("unavailable")
    } else {
        tokio::time::timeout(Duration::from_secs(25), answer)
            .await
            .map_err(|_| "unavailable")
            .and_then(|result| result.map_err(|_| CHANGED))
    };
    relay.0.lock().map_err(|_| CHANGED)?.plugins.remove(&id);
    relay.check(generation).map_err(|_| CHANGED)?;
    let data: Value = serde_json::from_str(&response?).map_err(|_| INVALID)?;
    if !data.is_object() {
        return Err(INVALID.into());
    }
    if let Some(code) = data.get("error") {
        return Ok(json!({"error":code.as_str().filter(|v|v.len()<=32).unwrap_or("unavailable")}));
    }
    if let Request::Start { service } = request {
        return Ok(relay
            .0
            .lock()
            .map_err(|_| CHANGED)?
            .prepare_login(generation, service, &api, &data)?);
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launch_has_a_fixed_origin_and_no_renderer_supplied_address() {
        let api = "https://report.example:8443";
        let mut data = json!({"launch":"T".repeat(43),"flow":"F".repeat(43),"url":"https://example.invalid/foo"});
        let (url, out) = browser_request(api, &data).unwrap();
        assert_eq!(
            url,
            format!("{api}/api/reports/v1/plugins/authorize#{}", "T".repeat(43))
        );
        assert_eq!(out, json!({"flow":"F".repeat(43)}));
        for invalid in [
            "http://example.test",
            "https://example.test/path",
            "https://a@b.test",
            "file:///secret",
        ] {
            assert!(browser_request(invalid, &data).is_err());
        }
        data["launch"] = json!("x".repeat(42) + "#");
        assert!(browser_request(api, &data).is_err());
    }
    #[test]
    fn browser_launch_needs_one_live_ack_for_the_same_service_and_origin() {
        let mut s = State {
            signed_in: true,
            generation: 4,
            binding: Some("test".into()),
            ..State::default()
        };
        let api = "https://report.example";
        let flow = "f".repeat(43);
        let data = json!({"flow":flow, "launch":"l".repeat(43)});
        let prepare = |s: &mut State| s.prepare_login(4, Service::Figma, api, &data).unwrap();
        let ack: Request =
            serde_json::from_value(json!({"action":"open_login","service":"figma","flow":flow}))
                .unwrap();
        assert!(s.register_plugin(4, &ack).is_err());
        assert!(serde_json::to_value(&ack).is_err());
        assert_eq!(prepare(&mut s), json!({"flow":flow}));
        assert!(s.take_login(3, &Service::Figma, &flow, api).is_err());
        assert!(s.take_login(4, &Service::Drive, &flow, api).is_err());
        prepare(&mut s);
        assert!(s
            .take_login(4, &Service::Figma, &flow, "https://different.example")
            .is_err());
        prepare(&mut s);
        assert_eq!(
            s.take_login(4, &Service::Figma, &flow, api).unwrap(),
            format!("{api}/api/reports/v1/plugins/authorize#{}", "l".repeat(43))
        );
        assert!(s.take_login(4, &Service::Figma, &flow, api).is_err());
        prepare(&mut s);
        s.logins.get_mut(&flow).unwrap().expires = Instant::now();
        assert!(s.take_login(4, &Service::Figma, &flow, api).is_err());
        prepare(&mut s);
        let cancel = Request::Cancel {
            service: Service::Figma,
            flow: flow.clone(),
        };
        let _ = s.register_plugin(4, &cancel).unwrap();
        assert!(s.take_login(4, &Service::Figma, &flow, api).is_err());
        prepare(&mut s);
        s.reconnect();
        assert!(s.logins.is_empty());
        assert!(s.prepare_login(4, Service::Figma, api, &data).is_err());
        s.prepare_login(5, Service::Figma, api, &data).unwrap();
        s.identity(false);
        assert!(s.logins.is_empty());
    }
    #[test]
    fn no_arbitrary_calls_or_credentials() {
        for invalid in [
            json!({"action":"list","authorization":"token"}),
            json!({"action":"tools","service":"https://external.invalid"}),
            json!({"action":"start","service":"drive","url":"x"}),
            json!({"action":"open_login","service":"drive","flow":"x".repeat(43),"url":"https://example.invalid"}),
            json!({"action":"finish","service":"drive","flow":"f".repeat(43),"proof":"12a456"}),
            json!({"action":"poll","service":"gmail","flow":"x"}),
            json!({"action":"call","service":"docs","tool":"read_doc","arguments":{"x":"한".repeat(3000)}}),
        ] {
            assert!(!serde_json::from_value::<Request>(invalid).is_ok_and(|r| r.check().is_ok()));
        }
    }
    #[test]
    fn replies_are_once_only_and_bound_to_a_live_report_session() {
        let mut s = State {
            signed_in: true,
            generation: 4,
            binding: Some("binding-1".into()),
            pending: Some("chat".into()),
            ..State::default()
        };
        let request = Request::Start {
            service: Service::Drive,
        };
        assert!(s.register_plugin(3, &request).is_err());
        let (id, script, mut answer) = s.register_plugin(4, &request).unwrap();
        assert!(script.contains("factor:plugin") && script.contains("binding-1"));
        for bad in [None, Some("binding-2")] {
            s.deliver_plugin(&id, bad, Some("bad".into()));
            assert_eq!(answer.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        }
        s.deliver_plugin(&id, Some("binding-1"), Some("ok".into()));
        s.deliver_plugin(&id, Some("binding-1"), Some("replay".into()));
        assert_eq!(answer.try_recv().unwrap(), "ok");
        let (id, _, mut answer) = s.register_plugin(4, &request).unwrap();
        s.deliver_plugin(&id, Some("binding-1"), Some("0".repeat(262145)));
        assert_eq!(answer.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        assert_eq!(s.pending.as_deref(), Some("chat"));
        let (_, _, mut answer) = s.register_plugin(4, &request).unwrap();
        s.reconnect();
        assert_eq!(answer.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        let (_, _, mut answer) = s.register_plugin(5, &request).unwrap();
        s.identity(false);
        assert_eq!(answer.try_recv(), Err(oneshot::error::TryRecvError::Closed));
    }
}

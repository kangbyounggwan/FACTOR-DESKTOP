//! The on-site MCP adapter exposes a single already-authorized Report turn,
//! never an arbitrary URL, SQL or a bearer token. The upstream is the running
//! Report LangGraph, including its own source selection, model and permissions.
//! This is distinct from the separate stdio worker querying LMS/SPC directly.
//!
//! A private duplex connection lives for one turn. Pulling one packet at a
//! time preserves SSE streaming and backpressure. Dropping dispatch cancels
//! both halves and the HTTP response, including during initial connection.
use super::ResponseReader;
use reqwest::{Client, Method, Request};
use rmcp::{model::CallToolRequestParams, ServiceExt};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};

const TOOL: &str = "seohan_report_chat";
const PATH: &str = "/chat-api/api/chat/v2/stream";
const TARGET: &str = "http://127.0.0.1:8765/chat-api/api/chat/v2/stream";

pub(super) fn handles(req: &Request) -> bool {
    req.url().path() == PATH
}

fn eligible(req: &Request) -> bool {
    req.url().as_str() == TARGET
        && req.method() == Method::POST
        && req.body().is_some()
        && req
            .headers()
            .get(reqwest::header::AUTHORIZATION)
            .is_some_and(|h| h.is_sensitive() && h.as_bytes().starts_with(b"Bearer "))
}

pub(super) async fn stream(
    c: Client,
    req: Request,
    send: impl Fn(Value) -> Result<(), ()> + Send + Sync,
) -> Result<(), ()> {
    if !eligible(&req) {
        return Err(());
    }
    exchange(c, req, send).await
}

async fn exchange(
    c: Client,
    req: Request,
    send: impl Fn(Value) -> Result<(), ()> + Send + Sync,
) -> Result<(), ()> {
    let (client, server) = tokio::io::duplex(128 * 1024);
    tokio::try_join!(serve(server, c, req), consume(client, send))?;
    Ok(())
}

async fn consume(
    socket: DuplexStream,
    send: impl Fn(Value) -> Result<(), ()> + Send + Sync,
) -> Result<(), ()> {
    let session = ().serve(socket).await.map_err(|_| ())?;
    let listed = session.list_tools(None).await.map_err(|_| ())?;
    if listed.tools.len() != 1 || listed.tools[0].name != TOOL || listed.next_cursor.is_some() {
        return Err(());
    }
    for cursor in 0u64.. {
        let args = [("cursor".to_owned(), json!(cursor))].into_iter().collect();
        let response = session
            .call_tool(CallToolRequestParams::new(TOOL).with_arguments(args))
            .await
            .map_err(|_| ())?;
        if response.is_error == Some(true) {
            return Err(());
        }
        let mut result = response.structured_content.ok_or(())?;
        if result["cursor"].as_u64() != Some(cursor) {
            return Err(());
        }
        let packet = result.get_mut("packet").ok_or(())?.take();
        if packet.is_null() {
            if cursor == 0 {
                return Err(());
            }
            let _ = session.cancel().await;
            return Ok(());
        }
        let expected = if cursor == 0 { "headers" } else { "data" };
        if packet["type"] != expected {
            return Err(());
        }
        send(packet)?;
    }
    Err(())
}

fn allowed(params: &Value, cursor: u64) -> bool {
    params["name"] == TOOL && params["arguments"] == json!({"cursor":cursor})
}

// This server has no listener and no ambient network authority. It consumes
// the prepared request once, on cursor zero, after MCP initialization.
async fn serve(socket: DuplexStream, c: Client, req: Request) -> Result<(), ()> {
    let (read, mut write) = tokio::io::split(socket);
    let mut read = BufReader::new(read);
    let mut active = false;
    let mut ready = false;
    let mut request = Some((c, req));
    let mut reader: Option<ResponseReader> = None;
    let mut cursor = 0u64;
    let mut line = String::new();
    loop {
        line.clear();
        if read.read_line(&mut line).await.map_err(|_| ())? == 0 || line.len() > 16384 {
            return Err(());
        }
        let msg: Value = serde_json::from_str(&line).map_err(|_| ())?;
        if msg["jsonrpc"] != "2.0" {
            return Err(());
        }
        let method = msg["method"].as_str().ok_or(())?;
        if method == "notifications/initialized" && active && !ready && msg.get("id").is_none() {
            ready = true;
            continue;
        }
        let id = msg.get("id").ok_or(())?;
        let params = &msg["params"];
        let mut done = false;
        let result = match method {
            "initialize" if !active => {
                active = true;
                json!({"protocolVersion":params["protocolVersion"],"capabilities":{"tools":{}},
                    "serverInfo":{"name":"factor-seohan-report","version":env!("CARGO_PKG_VERSION")}})
            }
            "ping" => json!({}),
            "tools/list" if ready => json!({"tools":[{"name":TOOL,
                "description":"현재 리포트 로그인으로 승인된 대화 응답을 순서대로 가져옵니다.",
                "inputSchema":{"type":"object","properties":{"cursor":{"type":"integer","minimum":0}},
                    "required":["cursor"],"additionalProperties":false}}]}),
            "tools/call" if ready && allowed(params, cursor) => {
                if let Some((client, prepared)) = request.take() {
                    reader = Some(ResponseReader::open(client, prepared).await?);
                }
                let packet = reader.as_mut().ok_or(())?.next().await?;
                done = packet.is_none();
                let result =
                    json!({"content":[],"structuredContent":{"cursor":cursor,"packet":packet}});
                cursor = cursor.checked_add(1).ok_or(())?;
                result
            }
            _ => return Err(()),
        };
        let mut wire = serde_json::to_vec(&json!({"jsonrpc":"2.0","id":id,"result":result}))
            .map_err(|_| ())?;
        wire.push(b'\n');
        write.write_all(&wire).await.map_err(|_| ())?;
        if done {
            // Keep the read half open until the client consumes the last reply.
            let _ = read.read_line(&mut line).await;
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{sync::Mutex, time::Duration};
    use tokio::{io::AsyncReadExt, net::TcpListener};

    #[test]
    fn one_endpoint_and_monotone_cursor_only() {
        let mut req = Request::new(Method::POST, TARGET.parse().unwrap());
        assert!(handles(&req));
        assert!(!eligible(&req));
        let mut auth = reqwest::header::HeaderValue::from_static("Bearer fixture");
        auth.set_sensitive(true);
        req.headers_mut()
            .insert(reqwest::header::AUTHORIZATION, auth);
        *req.body_mut() = Some("{}".into());
        assert!(eligible(&req));
        *req.method_mut() = Method::GET;
        assert!(!eligible(&req));
        *req.method_mut() = Method::POST;
        req.url_mut().set_query(Some("redirect=1"));
        assert!(!eligible(&req));
        req.url_mut().set_query(None);
        req.url_mut().set_port(Some(8764)).unwrap();
        assert!(!eligible(&req));
        let args = json!({"name":TOOL,"arguments":{"cursor":2}});
        assert!(allowed(&args, 2));
        assert!(!allowed(&args, 1));
        assert!(!allowed(
            &json!({"name":TOOL,"arguments":{"cursor":2,"url":"elsewhere"}}),
            2
        ));
    }

    async fn run(status: u16, cancel: bool) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let c = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let req = c
            .post(format!("http://{}{}", listener.local_addr().unwrap(), PATH))
            .body("{}")
            .build()
            .unwrap();
        let body = "data: 한글 표와 차트\n\n".repeat(4000);
        let packets = Mutex::new(Vec::new());
        let (tx, rx) = tokio::sync::oneshot::channel();
        let signal = Mutex::new(Some(tx));
        let upstream = async {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0; 4096];
            let n = stream.read(&mut buf).await.unwrap();
            assert!(buf[..n].starts_with(b"POST /chat-api/api/chat/v2/stream "));
            let header=format!("HTTP/1.1 {status} Status\r\nContent-Type: text/event-stream\r\nSet-Cookie: sensitive=1\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len());
            stream.write_all(header.as_bytes()).await.unwrap();
            if status == 302 {
                return;
            }
            // A single byte must arrive before the rest is available.
            stream.write_all(&body.as_bytes()[..1]).await.unwrap();
            let _ = rx.await;
            if cancel {
                return;
            }
            stream.write_all(&body.as_bytes()[1..]).await.unwrap();
        };
        let client = exchange(c, req, |v| {
            let data = v["type"] == "data";
            packets.lock().unwrap().push(v);
            if data {
                if let Some(tx) = signal.lock().unwrap().take() {
                    let _ = tx.send(());
                }
                if cancel {
                    return Err(());
                }
            }
            Ok(())
        });
        let (_, result) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(upstream, client)
        })
        .await
        .unwrap();
        let frames = packets.into_inner().unwrap();
        if status == 302 {
            assert!(result.is_err() && frames.is_empty());
            return;
        }
        assert_eq!(
            frames[0],
            json!({"type":"headers","status":status,"headers":{"content-type":"text/event-stream"}})
        );
        if cancel {
            assert!(result.is_err());
            assert_eq!(frames.len(), 2);
            return;
        }
        result.unwrap();
        let got: Vec<u8> = frames
            .iter()
            .skip(1)
            .flat_map(|p| STANDARD.decode(p["data"].as_str().unwrap()).unwrap())
            .collect();
        assert_eq!(got, body.as_bytes());
    }

    #[tokio::test]
    async fn mcp_preserves_stream_and_401_and_stops_on_cancel_or_redirect() {
        run(200, false).await;
        run(401, false).await;
        run(200, true).await;
        run(302, false).await;
    }
    #[tokio::test]
    async fn wrong_authority_is_rejected_before_any_io() {
        let c = Client::new();
        let req = c
            .post("http://127.0.0.1:1/chat-api/api/chat/v2/stream")
            .build()
            .unwrap();
        assert!(stream(c, req, |_| panic!()).await.is_err());
    }
}

//! A read-only stdio MCP server shipped with the app. No network or MES access.
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

fn answer(req: &Value) -> Option<Value> {
    let id = req.get("id")?;
    let params = &req["params"];
    let result = match req["method"].as_str()? {
        "initialize" => {
            json!({"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"factor-production","version":"1.0.0"}})
        }
        "ping" => json!({}),
        "tools/list" => {
            json!({"tools":[{"name":"production_rate","description":"목표 수량과 실제 생산 수량으로 달성률과 잔여 수량을 계산합니다.",
          "inputSchema":{"type":"object","properties":{"target":{"type":"integer","minimum":1,"maximum":999999999,"title":"목표 수량"},"actual":{"type":"integer","minimum":0,"maximum":999999999,"title":"생산 수량"}},"required":["target","actual"],"additionalProperties":false}}]})
        }
        "tools/call" if params["name"] == "production_rate" => {
            let a = &params["arguments"];
            match (a["target"].as_u64(), a["actual"].as_u64()) {
                (Some(t @ 1..=999999999), Some(v @ 0..=999999999)) => {
                    // Keep the spoken/text answer and the UI on the same
                    // integer half-up rounding rule, including exact ties.
                    let tenths = (v * 1000 + t / 2) / t;
                    let rate = tenths as f64 / 10.0;
                    let remaining = t.saturating_sub(v);
                    let excess = v.saturating_sub(t);
                    let progress = if excess > 0 {
                        format!("목표 초과 {excess}개")
                    } else if remaining == 0 {
                        "목표 수량 달성".into()
                    } else {
                        format!("잔여 수량 {remaining}개")
                    };
                    json!({
                        "content":[{"type":"text","text":format!("달성률 {rate:.1}% · {progress}")}],
                        "structuredContent":{"target":t,"actual":v,"rate":rate,"remaining":remaining,"excess":excess}
                    })
                }
                _ => {
                    json!({"isError":true,"content":[{"type":"text","text":"목표는 1 이상, 생산량은 0 이상인 9자리 이하의 정수를 입력하세요."}]})
                }
            }
        }
        _ => {
            return Some(
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Not supported"}}),
            )
        }
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}
pub fn serve() {
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        if let Some(res) = serde_json::from_str(&line).ok().and_then(|v| answer(&v)) {
            if writeln!(out, "{res}").and_then(|_| out.flush()).is_err() {
                break;
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_and_structured_rate_agree_at_halfway_values() {
        for (a, expected) in [(1, 6.3), (5, 31.3), (17, 106.3), (0, 0.0)] {
            let reply = answer(&json!({"id":1,"method":"tools/call","params":{"name":"production_rate","arguments":{"target":16,"actual":a}}})).unwrap();
            let result = &reply["result"];
            assert_eq!(result["structuredContent"]["rate"], expected);
            assert!(result["content"][0]["text"]
                .as_str()
                .unwrap()
                .starts_with(&format!("달성률 {expected:.1}%")));
        }
        let reply = answer(&json!({"id":1,"method":"tools/list"})).unwrap();
        for key in ["target", "actual"] {
            assert_eq!(
                reply["result"]["tools"][0]["inputSchema"]["properties"][key]["maximum"],
                999999999
            );
        }
    }
    #[test]
    fn progress_distinguishes_rounding_from_actual_target_completion() {
        for (actual, label, remaining, excess) in [
            (9999, "잔여 수량 1개", 1, 0),
            (10000, "목표 수량 달성", 0, 0),
            (10001, "목표 초과 1개", 0, 1),
            (12500, "목표 초과 2500개", 0, 2500),
        ] {
            let res=answer(&json!({"id":1,"method":"tools/call","params":{"name":"production_rate","arguments":{"target":10000,"actual":actual}}})).unwrap();
            let r = &res["result"];
            assert!(r["content"][0]["text"].as_str().unwrap().contains(label));
            assert_eq!(r["structuredContent"]["remaining"], remaining);
            assert_eq!(r["structuredContent"]["excess"], excess);
            assert_eq!(r["structuredContent"]["target"], 10000);
            assert_eq!(r["structuredContent"]["actual"], actual);
        }
    }
    #[test]
    fn rate() {
        for (t, a, r) in [(100, 75, 75.0), (3, 4, 133.3), (5, 0, 0.0)] {
            let res=answer(&json!({"id":1,"method":"tools/call","params":{"name":"production_rate","arguments":{"target":t,"actual":a}}})).unwrap();
            assert_eq!(res["result"]["structuredContent"]["rate"], r)
        }
    }
}

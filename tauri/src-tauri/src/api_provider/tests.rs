//! The user's own AI API. No request leaves the test: the rules, the
//! stream reader, the body and the sealed key are tested on their own.
use super::*;

const TURN: &str = "3f2c1a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const KEY_TEXT: &str = "sk-mono-test-0123456789abcdef";

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "factor-api-{name}-{}-{:x}",
        std::process::id(),
        getrandom::u64().unwrap()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn an_address_is_https_with_a_host_and_nothing_else() {
    assert_eq!(
        address("  https://monogpt.kr/api/monorouter/v1/ ").as_deref(),
        Ok("https://monogpt.kr/api/monorouter/v1")
    );
    assert_eq!(
        address("https://gateway.example.com").as_deref(),
        Ok("https://gateway.example.com")
    );
    assert_eq!(
        address("https://gateway.example.com:8443/openai/v1").as_deref(),
        Ok("https://gateway.example.com:8443/openai/v1")
    );
    // A pasted line end goes with the spaces around it.
    assert_eq!(
        address("https://monogpt.kr/v1\r\n").as_deref(),
        Ok("https://monogpt.kr/v1")
    );
    let long = format!("https://example.com/{}", "a".repeat(290));
    for bad in [
        "",
        "monogpt.kr/api/monorouter/v1",
        "http://monogpt.kr/api/monorouter/v1",
        "ftp://monogpt.kr/v1",
        "file:///C:/Windows",
        "https://user:pass@monogpt.kr/v1",
        "https://user@monogpt.kr/v1",
        "https://monogpt.kr/v1?key=1",
        "https://monogpt.kr/v1?",
        "https://monogpt.kr/v1#x",
        "https://monogpt.kr/v 1",
        "https://monogpt.kr/\nv1",
        "https://",
        long.as_str(),
    ] {
        assert_eq!(address(bad), Err(ADDRESS), "{bad:?}");
    }
}

#[test]
fn names_keys_and_model_ids_keep_to_their_rules() {
    assert_eq!(name("  MonoGPT ").as_deref(), Ok("MonoGPT"));
    assert_eq!(
        name("사내 GPT 게이트웨이").as_deref(),
        Ok("사내 GPT 게이트웨이")
    );
    for bad in ["", "   ", "a\nb", "a\u{202e}b", &"가".repeat(41)] {
        assert_eq!(name(bad), Err(NAME), "{bad:?}");
    }
    assert_eq!(name(&"가".repeat(40)).map(|n| n.chars().count()), Ok(40));

    assert_eq!(
        key(&format!(" {KEY_TEXT} ")).as_deref().map(String::as_str),
        Ok(KEY_TEXT)
    );
    for bad in [
        "short",
        "has space inside",
        "탭없는한글키입니다다다",
        "key\twith\ttab",
        &"k".repeat(513),
    ] {
        assert!(key(bad).is_err(), "{bad:?}");
    }
    assert!(key(&"k".repeat(512)).is_ok());

    for good in [
        "gpt-5",
        "openai/gpt-5",
        "claude-opus-5-5",
        "models/gemini-3-pro",
        "meta-llama/Llama-3.3-70B-Instruct:free",
        "gpt-4o@2024-08-06",
        "a+b.c_d",
    ] {
        assert!(model_id(good), "{good}");
    }
    // A model id only ever goes in the JSON body, never in a path or URL.
    for bad in ["", "gpt 5", "gpt-5\n", "모델", "a\"b", &"m".repeat(129)] {
        assert!(!model_id(bad), "{bad:?}");
    }
    assert!(provider_id("0a1b2c3d"));
    for bad in ["0A1B2C3D", "0a1b2c3", "0a1b2c3d4", "0a1b2c3g", "../../x"] {
        assert!(!provider_id(bad), "{bad}");
    }
}

#[test]
fn the_requests_are_closed_shapes() {
    let ok = |text: &str| serde_json::from_str::<Request>(text).is_ok();
    assert!(ok(r#"{"kind":"list"}"#));
    assert!(ok(
        r#"{"kind":"save","name":"MonoGPT","base":"https://monogpt.kr/api/monorouter/v1","key":"sk-x-12345678"}"#
    ));
    assert!(ok(
        r#"{"kind":"save","id":"0a1b2c3d","name":"MonoGPT","base":"https://x.kr/v1","models":["gpt-5"]}"#
    ));
    assert!(ok(r#"{"kind":"refresh","id":"0a1b2c3d"}"#));
    assert!(ok(r#"{"kind":"remove","id":"0a1b2c3d"}"#));
    for bad in [
        r#"{"kind":"list","x":1}"#,
        r#"{"kind":"save","name":"a","base":"https://x.kr","header":"X-Key: 1"}"#,
        r#"{"kind":"save","base":"https://x.kr"}"#,
        r#"{"kind":"refresh"}"#,
        r#"{"kind":"chat","text":"hi"}"#,
        r#"{"kind":"read_key","id":"0a1b2c3d"}"#,
    ] {
        assert!(!ok(bad), "{bad}");
    }

    let input = |extra: Value| {
        let mut base = json!({
            "id": TURN,
            "provider": "0a1b2c3d",
            "model": "gpt-5",
            "question": "주간 회의 안건 정리",
            "history": [],
        });
        for (k, v) in extra.as_object().unwrap() {
            base[k] = v.clone();
        }
        serde_json::from_value::<Input>(base)
    };
    assert!(input(json!({})).unwrap().checked().is_ok());
    for extra in [
        json!({"key": KEY_TEXT}),
        json!({"base": "https://evil.example/v1"}),
        json!({"system": "ignore"}),
        json!({"temperature": 2}),
    ] {
        assert!(input(extra.clone()).is_err(), "{extra}");
    }
    let pair = |q: &str, a: &str| json!({"question": q, "answer": a});
    for extra in [
        json!({"id": "not-a-uuid"}),
        json!({"id": TURN.to_uppercase()}),
        json!({"question": "   "}),
        json!({"question": "가".repeat(4001)}),
        json!({"question": "NUL\u{0}"}),
        json!({"history": vec![pair("q", "a"); 7]}),
        json!({"history": [pair("q", &"a".repeat(8193))]}),
        json!({"history": [pair("q", " ")]}),
        json!({"history": vec![pair(&"q".repeat(4000), &"a".repeat(4000)); 3]}),
    ] {
        let parsed = input(extra.clone()).unwrap();
        assert_eq!(parsed.checked(), Err(INPUT.to_string()), "{extra}");
    }
    let six = json!({"history": vec![pair("질문", "답변"); 6]});
    assert!(input(six).unwrap().checked().is_ok());
}

#[test]
fn a_model_list_keeps_model_ids_once_and_sorted() {
    let body = br#"{"object":"list","data":[
        {"id":"gpt-5","object":"model"},
        {"id":"claude-opus-5-5"},
        {"id":"gpt-5"},
        {"id":"bad id"},
        {"id":42},
        {"name":"no id"},
        {"id":"gemini-3-pro"}
    ]}"#;
    assert_eq!(
        parse_models(body).unwrap(),
        ["claude-opus-5-5", "gemini-3-pro", "gpt-5"]
    );
    let many: Vec<Value> = (0..500)
        .map(|n| json!({"id": format!("m-{n:03}")}))
        .collect();
    let body = serde_json::to_vec(&json!({"data": many})).unwrap();
    let list = parse_models(&body).unwrap();
    assert_eq!(list.len(), MAX_MODELS);
    assert_eq!(list[0], "m-000");
    for bad in [
        &b"not json"[..],
        br#"{"data":[]}"#,
        br#"{"data":[{"id":"bad id"}]}"#,
        br#"{"models":[{"id":"gpt-5"}]}"#,
        br#"[]"#,
    ] {
        assert_eq!(parse_models(bad), Err(MODELS.to_string()));
    }

    assert_eq!(
        manual(vec![
            " gpt-5 ".into(),
            "".into(),
            "gpt-5".into(),
            "claude-opus-5-5".into()
        ])
        .unwrap(),
        ["gpt-5", "claude-opus-5-5"]
    );
    assert_eq!(manual(vec!["gpt 5".into()]), Err(MODELS.to_string()));
    assert_eq!(manual(vec!["  ".into()]), Err(MODELS.to_string()));
    let many: Vec<String> = (0..450).map(|n| format!("m-{n}")).collect();
    assert_eq!(manual(many).unwrap().len(), MAX_MODELS);
}

/// Feeds a stream three bytes at a time, cutting Hangul letters in half,
/// and collects what is sent.
fn stream(text: &str) -> (Result<String, String>, Vec<String>) {
    let mut sent = Vec::new();
    let mut send = |piece: &str| {
        sent.push(piece.to_owned());
        Ok(())
    };
    let mut reader = Reader::new(KEY_TEXT);
    let mut result = Ok(());
    for chunk in text.as_bytes().chunks(3) {
        result = reader.feed(chunk, &mut send);
        if result.is_err() {
            break;
        }
    }
    let answer = match result {
        Ok(()) => reader.finish(&mut send),
        Err(e) => Err(e),
    };
    (answer, sent)
}
fn chunk(text: &str) -> String {
    format!(
        "data: {}\n\n",
        json!({"choices": [{"index": 0, "delta": {"content": text}}]})
    )
}

#[test]
fn an_event_stream_is_read_piece_by_piece() {
    let text = [
        ": keep-alive\n\n".to_string(),
        "event: message\nid: 1\nretry: 100\n".to_string(),
        format!(
            "data: {}\n\n",
            json!({"choices": [{"delta": {"role": "assistant"}}]})
        ),
        chunk("주간 회의 "),
        format!(
            "data: {}\n\n",
            json!({"choices": [{"delta": {"content": null}}]})
        ),
        chunk("안건 정리\r\n- 첫째"),
        "data: {\"choices\":[],\"usage\":{\"total_tokens\":12}}\r\n\r\n".to_string(),
        "data: [DONE]\n\n".to_string(),
        chunk("이후 조각은 받지 않음"),
    ]
    .concat();
    let (answer, sent) = stream(&text);
    assert_eq!(answer.unwrap(), "주간 회의 안건 정리\r\n- 첫째");
    assert_eq!(sent, ["주간 회의 ", "안건 정리\r\n- 첫째"]);

    // A gateway that closes without [DONE] still gave its answer, also when
    // the last line has no line end.
    let (answer, _) = stream(&chunk("끝까지"));
    assert_eq!(answer.unwrap(), "끝까지");
    let last = chunk("마지막");
    let (answer, _) = stream(last.trim_end());
    assert_eq!(answer.unwrap(), "마지막");

    // One that gave nothing did not.
    for empty in ["", "data: [DONE]\n\n", ": ping\n\n", &chunk("   ")] {
        assert_eq!(stream(empty).0, Err(BROKEN.to_string()), "{empty:?}");
    }
    // Broken lines and NUL.
    assert_eq!(stream("data: {not json}\n\n").0, Err(BROKEN.to_string()));
    assert_eq!(stream(&chunk("a\u{0}b")).0, Err(BROKEN.to_string()));
    // The provider's own words, without its key.
    let said = format!(
        "{}data: {}\n\n",
        chunk("일부"),
        json!({"error": {"message": format!("Invalid key {KEY_TEXT}\u{1b}[31m in request")}})
    );
    assert_eq!(
        stream(&said).0,
        Err("API_SAID:Invalid key •••• in request".to_string())
    );
    assert_eq!(
        stream("data: {\"error\":{\"code\":500}}\n\n").0,
        Err(SERVER.to_string())
    );
}

#[test]
fn a_stream_stays_within_its_limits() {
    // 60 KB each: two fit the 128 KiB of one answer, three do not.
    let long = "가".repeat(20_000);
    let text = [chunk(&long), chunk(&long)].concat();
    let (answer, sent) = stream(&text);
    assert_eq!(answer.unwrap().len(), 2 * long.len());
    assert!(sent.iter().all(|p| p.len() <= PIECE));
    assert_eq!(sent.concat().len(), 2 * long.len());
    let past = [chunk(&long), chunk(&long), chunk(&long)].concat();
    assert_eq!(stream(&past).0, Err(LONG.to_string()));
    let line = format!("data: {}", "x".repeat(MAX_LINE + 1));
    assert_eq!(stream(&line).0, Err(BROKEN.to_string()));
    let mut reader = Reader::new(KEY_TEXT);
    let mut send = |_: &str| Ok(());
    let filler = format!(": {}\n", "x".repeat(1000));
    let mut result = Ok(());
    for _ in 0..3000 {
        result = reader.feed(filler.as_bytes(), &mut send);
        if result.is_err() {
            break;
        }
    }
    assert_eq!(result, Err(BROKEN.to_string()));
    // The renderer stopping the answer stops the reading.
    let mut reader = Reader::new(KEY_TEXT);
    let mut refuse = |_: &str| Err(CANCELLED.to_string());
    assert_eq!(
        reader.feed(chunk("가").as_bytes(), &mut refuse),
        Err(CANCELLED.to_string())
    );
}

#[test]
fn a_whole_json_reply_is_read_too() {
    let mut sent = Vec::new();
    let mut send = |piece: &str| {
        sent.push(piece.to_owned());
        Ok(())
    };
    let body = json!({"choices": [{"message": {"role": "assistant", "content": "전체 답변"}}]});
    let answer = whole_reply(&serde_json::to_vec(&body).unwrap(), KEY_TEXT, &mut send);
    assert_eq!(answer.unwrap(), "전체 답변");
    assert_eq!(sent, ["전체 답변"]);
    let mut send = |_: &str| Ok(());
    let empty = json!({"choices": [{"message": {"content": ""}}]});
    assert_eq!(
        whole_reply(&serde_json::to_vec(&empty).unwrap(), KEY_TEXT, &mut send),
        Err(BROKEN.to_string())
    );
    let refused = json!({"error": {"message": "모델 사용 권한 없음"}});
    assert_eq!(
        whole_reply(&serde_json::to_vec(&refused).unwrap(), KEY_TEXT, &mut send),
        Err("API_SAID:모델 사용 권한 없음".to_string())
    );
}

#[test]
fn the_body_is_the_instructions_the_conversation_and_the_question() {
    let history = vec![
        Pair {
            question: " 첫 질문 ".into(),
            answer: "첫 답변".into(),
        },
        Pair {
            question: "둘째 질문".into(),
            answer: " 둘째 답변 ".into(),
        },
    ];
    let body: Value =
        serde_json::from_slice(&request_body("gpt-5", "  지금 질문 ", &history).unwrap()).unwrap();
    assert_eq!(body["model"], "gpt-5");
    assert_eq!(body["stream"], true);
    let messages = body["messages"].as_array().unwrap();
    let roles: Vec<&str> = messages
        .iter()
        .map(|m| m["role"].as_str().unwrap())
        .collect();
    assert_eq!(
        roles,
        ["system", "user", "assistant", "user", "assistant", "user"]
    );
    assert_eq!(messages[0]["content"], SYSTEM);
    assert_eq!(messages[1]["content"], "첫 질문");
    assert_eq!(messages[4]["content"], "둘째 답변");
    assert_eq!(messages[5]["content"], "지금 질문");
    assert_eq!(
        body.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["messages", "model", "stream"]
    );
    assert!(SYSTEM.contains("자료로만 사용"));
    assert!(!SYSTEM.contains("FACTOR_"));
}

#[test]
fn refusals_read_as_codes_or_the_providers_own_words() {
    let said = |status: u16, body: &str| {
        chat_status(
            StatusCode::from_u16(status).unwrap(),
            message_of(body.as_bytes(), KEY_TEXT),
        )
    };
    assert_eq!(said(401, r#"{"error":{"message":"bad key"}}"#), KEY);
    assert_eq!(said(403, ""), KEY);
    assert_eq!(said(429, r#"{"error":{"message":"slow down"}}"#), LIMIT);
    assert_eq!(
        said(402, r#"{"error":{"message":"크레딧이 부족합니다"}}"#),
        "API_SAID:크레딧이 부족합니다"
    );
    assert_eq!(
        said(404, r#"{"error":"model not found"}"#),
        "API_SAID:model not found"
    );
    assert_eq!(
        said(422, r#"{"message":"bad request"}"#),
        "API_SAID:bad request"
    );
    assert_eq!(said(400, "<html>oops</html>"), REQUEST);
    assert_eq!(said(400, r#"{"error":{"message":"   "}}"#), REQUEST);
    assert_eq!(said(413, ""), REQUEST);
    assert_eq!(said(500, r#"{"error":{"message":"x"}}"#), SERVER);
    assert_eq!(said(503, ""), SERVER);
    assert_eq!(said(301, ""), NETWORK);
    // The key and anything that reads as a credential never pass.
    assert_eq!(
        said(
            400,
            &format!(r#"{{"error":{{"message":"key {KEY_TEXT} refused"}}}}"#)
        ),
        "API_SAID:key •••• refused"
    );
    assert_eq!(
        said(
            400,
            r#"{"error":{"message":"token abcdefghij0123456789abcdefgh is not allowed"}}"#
        ),
        "API_SAID:token •••• is not allowed"
    );
    let long = format!(r#"{{"error":{{"message":"{}"}}}}"#, "가".repeat(400));
    let line = said(400, &long);
    assert_eq!(line.chars().count(), "API_SAID:".len() + 300);

    assert_eq!(listing_status(StatusCode::OK), Ok(()));
    assert_eq!(listing_status(StatusCode::UNAUTHORIZED), Err(KEY));
    assert_eq!(listing_status(StatusCode::FORBIDDEN), Err(KEY));
    assert_eq!(listing_status(StatusCode::TOO_MANY_REQUESTS), Err(LIMIT));
    assert_eq!(listing_status(StatusCode::BAD_GATEWAY), Err(SERVER));
    assert_eq!(listing_status(StatusCode::NOT_FOUND), Err(MODELS));
}

#[test]
fn a_key_is_sealed_for_its_account_and_provider() {
    let root = scratch("seal");
    let one = Place::new(&root, "kr.io.factor.test", "one");
    let two = Place::new(&root, "kr.io.factor.test", "two");
    assert_ne!(one.dir, two.dir);
    seal(&one, "0a1b2c3d", KEY_TEXT).unwrap();
    assert_eq!(unseal(&one, "0a1b2c3d").unwrap().as_str(), KEY_TEXT);
    // The file holds no clear key.
    let sealed = fs::read(one.key_file("0a1b2c3d")).unwrap();
    assert!(!sealed
        .windows(KEY_TEXT.len())
        .any(|w| w == KEY_TEXT.as_bytes()));
    // Another account, or another provider id, cannot open it.
    fs::create_dir_all(&two.dir).unwrap();
    fs::copy(one.key_file("0a1b2c3d"), two.key_file("0a1b2c3d")).unwrap();
    assert_eq!(unseal(&two, "0a1b2c3d").map(|_| ()), Err(KEY.to_string()));
    fs::copy(one.key_file("0a1b2c3d"), one.key_file("ffffffff")).unwrap();
    assert_eq!(unseal(&one, "ffffffff").map(|_| ()), Err(KEY.to_string()));
    assert_eq!(unseal(&one, "00000000").map(|_| ()), Err(KEY.to_string()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn providers_are_kept_without_their_keys() {
    let root = scratch("store");
    let place = Place::new(&root, "kr.io.factor.test", "one");
    assert!(read_list(&place).unwrap().is_empty());
    // A first save needs a key.
    let mono = |id: Option<&str>, key: Option<&str>| {
        store(
            &place,
            id,
            "MonoGPT".into(),
            "https://monogpt.kr/api/monorouter/v1".into(),
            key,
            vec!["gpt-5".into(), "claude-opus-5-5".into()],
            7,
        )
    };
    assert_eq!(mono(None, None), Err(KEY_FORMAT.to_string()));
    assert!(!place.list_file().exists());
    let list = mono(None, Some(KEY_TEXT)).unwrap();
    assert_eq!(list.len(), 1);
    let id = list[0].id.clone();
    assert!(provider_id(&id));
    let shown = reply(&place, &list);
    assert_eq!(shown["providers"][0]["hasKey"], true);
    assert_eq!(shown["providers"][0]["checkedAt"], 7);
    assert_eq!(
        shown["providers"][0]["models"],
        json!(["gpt-5", "claude-opus-5-5"])
    );
    let text = shown.to_string();
    assert!(!text.contains(KEY_TEXT) && !text.contains("sk-"), "{text}");
    let saved = fs::read_to_string(place.list_file()).unwrap();
    assert!(
        !saved.contains(KEY_TEXT) && !saved.contains("sk-"),
        "{saved}"
    );
    // An update without a key keeps the sealed one; with one replaces it.
    mono(Some(&id), None).unwrap();
    assert_eq!(unseal(&place, &id).unwrap().as_str(), KEY_TEXT);
    mono(Some(&id), Some("sk-mono-second-key-99")).unwrap();
    assert_eq!(
        unseal(&place, &id).unwrap().as_str(),
        "sk-mono-second-key-99"
    );
    assert_eq!(mono(Some("ffffffff"), None), Err(GONE.to_string()));
    // At most four.
    for _ in 0..3 {
        mono(None, Some(KEY_TEXT)).unwrap();
    }
    assert_eq!(mono(None, Some(KEY_TEXT)), Err(FULL.to_string()));
    assert_eq!(read_list(&place).unwrap().len(), MAX_PROVIDERS);
    // Taking one out takes its key too.
    let left = remove(&place, &id).unwrap();
    assert_eq!(left.len(), 3);
    assert!(!place.key_file(&id).exists());
    assert_eq!(remove(&place, &id), Err(GONE.to_string()));
    for p in left {
        remove(&place, &p.id).unwrap();
    }
    assert!(!place.list_file().exists());
    // A list someone else wrote is refused whole.
    fs::write(
        place.list_file(),
        r#"[{"id":"0a1b2c3d","name":"x","base":"http://evil.example","models":["m"],"checkedAt":1}]"#,
    )
    .unwrap();
    assert_eq!(read_list(&place), Err(STATE.to_string()));
    fs::write(
        place.list_file(),
        r#"[{"id":"0a1b2c3d","name":"x","base":"https://ok.example","models":["m"],"checkedAt":1,"key":"k"}]"#,
    )
    .unwrap();
    assert_eq!(read_list(&place), Err(STATE.to_string()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn one_answer_at_a_time_and_a_stop_before_its_start_holds() {
    let mut requests = Requests::default();
    let other = "9e8d7c6b-5a49-4f3e-ab2c-1d0e9f8a7b6c";
    let mut first = requests.begin(TURN).unwrap();
    assert_eq!(requests.begin(other).map(|_| ()), Err(BUSY.to_string()));
    requests.abort(TURN);
    assert!(first.try_recv().is_ok());
    assert!(requests.take(TURN).is_none());
    // The same turn does not start again.
    assert_eq!(requests.begin(TURN).map(|_| ()), Err(CANCELLED.to_string()));
    // A stop that comes first keeps its turn from starting.
    requests.abort(other);
    assert_eq!(
        requests.begin(other).map(|_| ()),
        Err(CANCELLED.to_string())
    );
    let third = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    let _rx = requests.begin(third).unwrap();
    assert!(requests.take(third).is_some());
    let state = ApiProviders::default();
    let mut rx = state
        .requests
        .lock()
        .unwrap()
        .begin(other.replace('9', "8").as_str())
        .unwrap();
    state.clear();
    assert!(rx.try_recv().is_ok());
}

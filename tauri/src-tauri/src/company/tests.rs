use super::*;
mod report;

fn advertised() -> Value {
    json!({"tools":[{"name":TOOL,"inputSchema":{"type":"object","properties":{"question":{"type":"string"}},"required":["question"]}}]})
}

#[test]
fn pin_exact_input_before_the_user_approves() {
    let ok = advertised();
    let expected = schema_hash(&ok).unwrap();
    let schema = ok["tools"][0]["inputSchema"].as_object().unwrap();
    assert!(agent_schema::check(schema, &question_args("오늘 생산량"), &expected).is_ok());
    for (path, value) in [
        ("/tools/0/inputSchema/required", json!([])),
        (
            "/tools/0/inputSchema/properties/question/type",
            json!("number"),
        ),
        ("/tools/0/name", json!("query")),
    ] {
        let mut changed = ok.clone();
        *changed.pointer_mut(path).unwrap() = value;
        assert!(schema_hash(&changed).is_err());
    }
    let mut changed = ok.clone();
    changed["tools"][0]["annotations"] = json!({"readOnlyHint":false});
    assert!(schema_hash(&changed).is_err());
    let mut changed = ok.clone();
    changed["tools"][0]["inputSchema"]["properties"]["user_id"] = json!({"type":"string"});
    assert!(schema_hash(&changed).is_err());
    let mut changed = ok.clone();
    changed["tools"]
        .as_array_mut()
        .unwrap()
        .push(ok["tools"][0].clone());
    assert!(schema_hash(&changed).is_err());
    assert!(!valid_bearer("Bearer test"));
    assert!(!valid_bearer("header\r\nmore"));
    assert!(!valid_bearer(""));
    assert!(!valid_bearer(&"x".repeat(8193)));
    assert!(valid_bearer("token.X-test_2"));
}

#[test]
fn an_empty_clarification_cannot_change_an_answer_into_a_question() {
    for prompt in [
        Value::Null,
        json!({}),
        json!({"message":null,"examples":[]}),
        json!({"message":" ","examples":["", "  "]}),
    ] {
        let result = answer(
            json!({"structuredContent":{"answer":"조회 결과", "cards":[], "clarification":prompt}}),
            "sample_test_credential",
        )
        .unwrap();
        assert!(result["clarification"].is_null());
        assert_eq!(result["answer"], "조회 결과");
    }
    let result = answer(
        json!({"structuredContent":{"answer":"","clarification":{"message":"항목을 입력해 주세요."}}}),
        "sample_test_credential",
    )
    .unwrap();
    assert_eq!(result["clarification"]["message"], "항목을 입력해 주세요.");
}

#[test]
fn text_is_never_a_command_or_an_unfiltered_error() {
    let token = "sample_test_credential";
    let visible=answer(json!({"structuredContent":{
       "answer":"결과", "cards":[{"type":"issues","items":[{"title":"항목","photo":"ignored","photo_cap":"ignored"}]},
            {"type":"chat_report","url":"ignored"},{"type":"task_suggestion","task":{"title":"ignored"}}],
       "conversation_id":"ignored", "clarification":{"message":"질문","examples":["이어서 조회"],"link":"ignored"},
       "request":"ignored"},"content":[{"type":"text","text":"ignored"}]}),token).unwrap();
    assert_eq!(visible["answer"], "결과");
    assert_eq!(visible["clarification"]["examples"][0], "이어서 조회");
    assert!(!visible.to_string().contains("ignored"));
    assert!(answer(json!({"structuredContent":{"answer":token}}), token).is_err());
    assert!(answer(
        json!({"content":[{"type":"text","text":"arbitrary text"}]}),
        token
    )
    .is_err());
    assert!(answer(
        json!({"isError":true,"structuredContent":{"answer":"error"}}),
        token
    )
    .is_err());
    assert!(answer(json!({"structuredContent":{"answer":"","cards":[]}}), token).is_err());
    let only = json!({"answer":"안녕하세요"}).to_string();
    assert_eq!(
        answer(json!({"content":[{"type":"text","text":only}]}), token).unwrap()["answer"],
        "안녕하세요"
    );
    assert_eq!(safe_error(format!("MCP_SERVER_ERROR: {token}")), DENIED);
    assert_eq!(safe_error(format!("MCP_OUTCOME_UNKNOWN: {token}")), UNKNOWN);
    assert_eq!(safe_error("실행을 취소했습니다.".into()), CANCEL);
}
#[test]
fn connection_is_bound_to_account_policy_and_origin() {
    let mut p: Profile =
        serde_json::from_str(include_str!("../../../profiles/cloud.json")).unwrap();
    p.approved.push(serde_json::from_value(json!({"name":"회사","server":{"type":"http","url":"https://org.invalid/mcp"},"readOnlyTools":[TOOL]})).unwrap());
    let server = p.approved[0].server.clone();
    assert!(approved(&p, &server).is_err());
    p.policy_key = Some("f".repeat(64));
    p.policy_status = "valid".into();
    p.policy_expires_at = Some(1);
    assert!(approved(&p, &server).is_err());
    p.policy_expires_at = Some(4_000_000_000);
    assert_eq!(approved(&p, &server).unwrap(), "회사");
    assert!(approved(
        &p,
        &Server::Http {
            url: "https://other.invalid/mcp".into()
        }
    )
    .is_err());
    assert!(approved(&p, &Server::Builtin).is_err());
    let state = Connection::default();
    let make = || {
        Arc::new(Session {
            generation: 10,
            server: server.clone(),
            schema: String::new(),
            name: "회사".into(),
            credential: Credential {
                bearer: Zeroizing::new("sample".to_owned()),
                report: None,
            },
            policy_expires_at: Some(4_000_000_000),
            direct_read_only: true,
            named: vec![],
            claude: Mutex::default(),
            data: vec![],
        })
    };
    *state.session.lock().unwrap() = Some(make());
    let first = state.active(&p, 10).unwrap();
    assert!(state.same(&first));
    assert!(state.active(&p, 11).is_none());
    assert!(!state.same(&first));
    *state.session.lock().unwrap() = Some(make());
    assert!(!state.same(&first));
    p.approved[0].name = "변경".into();
    assert!(state.active(&p, 10).is_none());
    p.approved[0].name = "회사".into();
    assert!(state.active(&p, 10).is_none());
    p.approved.push(p.approved[0].clone());
    assert!(approved(&p, &server).is_err());
}

fn offered() -> Value {
    json!({"tools":[
        advertised()["tools"][0],
        {"name":"metric_catalog","title":"지표 목록","description":"조회할 수 있는 지표 · 라인\n기간",
         "inputSchema":{"type":"object","properties":{}},
         "annotations":{"readOnlyHint":true,"destructiveHint":false}},
        {"name":"query_metric","description":"지표 하나를 기간 · 라인으로 조회",
         "inputSchema":{"type":"object","properties":{
            "metric":{"type":"string","enum":["defect_rate","output"]},
            "period":{"type":"string","enum":["yesterday","last_7d"],"default":"yesterday"},
            "limit":{"type":"integer","minimum":1,"maximum":50,"default":10}},
            "required":["metric"],"additionalProperties":false},
         "annotations":{"title":"지표 조회","readOnlyHint":true}},
        {"name":"write_note","inputSchema":{"type":"object","properties":{}},
         "annotations":{"readOnlyHint":false}},
        {"name":"open_query","inputSchema":{"type":"object","properties":{"sql":{"type":"string"}}}},
        {"name":"nested","inputSchema":{"type":"object","properties":{"lines":{"type":"array"}}},
         "annotations":{"readOnlyHint":true}}
    ]})
}

#[test]
fn claude_reads_only_signed_read_only_tools_with_flat_inputs() {
    let named: Vec<String> = [
        "metric_catalog",
        "query_metric",
        "write_note",
        "open_query",
        "nested",
        "missing",
    ]
    .map(String::from)
    .to_vec();
    let tools = data_tools(&offered(), &named, "sample-bearer");
    let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["metric_catalog", "query_metric"]);
    assert_eq!(tools[0].title, "지표 목록");
    assert_eq!(tools[0].description, "조회할 수 있는 지표 · 라인 기간");
    assert_eq!(tools[1].title, "지표 조회");
    // Only what the policy names, and never a tool shown twice.
    assert!(data_tools(&offered(), &["query_metric".into()], "sample-bearer").len() == 1);
    assert!(data_tools(&offered(), &[], "sample-bearer").is_empty());
    let mut twice = offered();
    let copy = twice["tools"][2].clone();
    twice["tools"].as_array_mut().unwrap().push(copy);
    assert_eq!(data_tools(&twice, &named, "sample-bearer").len(), 1);
    // A description that carries the bearer closes the tool.
    let mut leaky = offered();
    leaky["tools"][1]["description"] = json!("token sample-bearer");
    assert_eq!(data_tools(&leaky, &named, "sample-bearer").len(), 1);
    // Arguments are held to the pinned input.
    let schema = &tools[1].schema;
    let ok = json!({"metric":"defect_rate","period":"yesterday","limit":5});
    assert!(agent_schema::check(schema, ok.as_object().unwrap(), &tools[1].hash).is_ok());
    for bad in [
        json!({}),
        json!({"metric":"secret_table"}),
        json!({"metric":"output","limit":500}),
        json!({"metric":"output","sql":"select 1"}),
    ] {
        assert!(agent_schema::check(schema, bad.as_object().unwrap(), &tools[1].hash).is_err());
    }
}

#[test]
fn claude_gets_structured_text_and_never_the_bearer() {
    let token = "sample-bearer";
    let rows =
        json!({"rows":[{"line":"가공 1","defect_rate":1.2}],"unit":"%","basis":"2026-12-17"});
    assert_eq!(
        data_result(
            json!({"structuredContent":rows,"content":[{"type":"text","text":"dup"}]}),
            token
        )
        .unwrap(),
        rows.to_string()
    );
    assert_eq!(
        data_result(json!({"content":[{"type":"text","text":"첫 줄"},{"type":"image","data":"x"},{"type":"text","text":"둘째\u{200b} 줄"}]}), token).unwrap(),
        "첫 줄\n둘째 줄"
    );
    assert!(data_result(json!({"structuredContent":{"note":token}}), token).is_err());
    assert!(data_result(json!({"content":[]}), token).is_err());
    let failed = data_result(
        json!({"isError":true,"content":[{"type":"text","text":"unknown metric\n· use output"}]}),
        token,
    )
    .unwrap_err();
    assert_eq!(
        failed,
        "기업 MCP가 조회 오류를 반환함 · unknown metric · use output"
    );
    let long = "가".repeat(DATA_TEXT + 1);
    assert!(
        data_result(json!({"content":[{"type":"text","text":long}]}), token)
            .unwrap_err()
            .contains("줄여")
    );
}

fn connected_data() -> (Profile, Arc<Session>) {
    let mut p: Profile =
        serde_json::from_str(include_str!("../../../profiles/cloud.json")).unwrap();
    p.approved.push(
        serde_json::from_value(
            json!({"name":"회사","server":{"type":"http","url":"https://org.invalid/mcp"},
        "readOnlyTools":[TOOL],"claudeTools":["metric_catalog","query_metric"]}),
        )
        .unwrap(),
    );
    p.policy_key = Some("f".repeat(64));
    p.policy_status = "valid".into();
    p.policy_expires_at = Some(4_000_000_000);
    let named = p.approved[0].claude_tools.clone();
    let session = Arc::new(Session {
        generation: 3,
        server: p.approved[0].server.clone(),
        schema: String::new(),
        name: "회사".into(),
        credential: Credential {
            bearer: Zeroizing::new("sample-bearer".to_owned()),
            report: None,
        },
        policy_expires_at: p.policy_expires_at,
        direct_read_only: true,
        named: named.clone(),
        claude: Mutex::default(),
        data: data_tools(&offered(), &named, "sample-bearer"),
    });
    (p, session)
}

#[test]
fn claude_data_follows_the_current_policy() {
    let (mut p, session) = connected_data();
    let granted_now = granted(&p, &session).unwrap();
    assert_eq!(granted_now.company(), "회사");
    assert_eq!(granted_now.tools.len(), 2);
    let tool = &granted_now.tools[1];
    let input = serde_json::to_string_pretty(&json!({"metric":"output"})).unwrap();
    let shown = data_prompt(&granted_now, tool, &input);
    assert!(shown.starts_with("회사\nhttps://org.invalid/mcp\n"));
    assert!(shown.contains("읽기 전용 도구 · metric_catalog, query_metric"));
    assert!(shown.contains("다음 질문도 별도 확인 없이"));
    assert!(shown.contains("Anthropic에서 처리"));
    assert!(shown.contains("연결 해제"));
    assert!(shown.ends_with(&format!("첫 조회 · 지표 조회 · query_metric\n{input}")));
    assert!(!shown.contains("sample-bearer"));
    // Any changed scope invalidates the old connection, even at equal expiry.
    let state = Connection::default();
    *state.session.lock().unwrap() = Some(session.clone());
    assert!(state.active(&p, 3).is_some());
    p.approved[0].claude_tools = vec!["query_metric".into()];
    assert!(granted(&p, &session).is_none());
    assert!(state.active(&p, 3).is_none());
    p.approved[0].claude_tools = session.named.clone();
    assert!(state.active(&p, 3).is_none());
    p.approved[0].claude_tools.clear();
    assert!(granted(&p, &session).is_none());
}

#[tokio::test]
async fn claude_permission_lives_only_in_its_connection_and_denial_is_not_retried() {
    let (p, s) = connected_data();
    let state = Connection::default();
    *state.session.lock().unwrap() = Some(s.clone());
    let valid = || {
        state
            .active(&p, 3)
            .filter(|a| Arc::ptr_eq(a, &s))
            .map(|_| ())
            .ok_or_else(|| DENIED.to_owned())
    };
    for decision in [Allow::No, Allow::Unanswered] {
        let answer = granted(&p, &s).unwrap();
        let error = answer
            .permit(valid, async { Ok(decision) })
            .await
            .unwrap_err();
        assert!(error.starts_with("MCP_CANCELLED:"));
        assert_eq!(
            answer
                .permit(valid, async { panic!("repeated refusal") })
                .await
                .unwrap_err(),
            error
        );
        assert!(!answer.allowed().unwrap());
    }
    let old = granted(&p, &s).unwrap();
    old.permit(valid, async { Ok(Allow::Yes) }).await.unwrap();
    let next = granted(&p, &s).unwrap();
    next.permit(valid, async { panic!("repeat on next question") })
        .await
        .unwrap();
    state.forget_claude(4);
    assert!(next.allowed().unwrap());
    state.forget_claude(3);
    assert!(next
        .permit(valid, async { panic!("stale answer") })
        .await
        .is_err());
    assert!(!granted(&p, &s).unwrap().allowed().unwrap());
    let pending = granted(&p, &s).unwrap();
    assert!(pending
        .permit(valid, async {
            state.forget_claude(3);
            Ok(Allow::Yes)
        })
        .await
        .is_err());
    let fresh = granted(&p, &s).unwrap();
    assert!(!fresh.allowed().unwrap());
    assert!(fresh
        .permit(valid, async {
            state.clear();
            Ok(Allow::Yes)
        })
        .await
        .is_err());
    assert!(!fresh.allowed().unwrap());
    let (_, replacement) = connected_data();
    *state.session.lock().unwrap() = Some(replacement.clone());
    assert!(!granted(&p, &replacement).unwrap().allowed().unwrap());
    assert!(old
        .permit(valid, async { panic!("old connection") })
        .await
        .is_err());
}

#[tokio::test]
async fn claude_read_cancellation_during_approval_never_grants_or_sends() {
    let (p, s) = connected_data();
    let answer = granted(&p, &s).unwrap();
    let state = Connection::default();
    *state.session.lock().unwrap() = Some(s.clone());
    let context = || ReadContext {
        state: &state,
        client: reqwest::Client::new(),
        validate: &|| Ok(()),
    };
    for (name, args) in [
        (TOOL, question_args("직접 도구")),
        ("write_note", Map::new()),
        ("query_metric", Map::new()),
        ("metric_catalog", question_args("다른 필드")),
    ] {
        assert!(read_for_claude(
            context(),
            &answer,
            name,
            args,
            "invalid-read".into(),
            |_, _| async { panic!("input or scope invalid") }
        )
        .await
        .is_err());
    }
    let id = "claude-cancel-pending";
    let result = read_for_claude(
        context(),
        &answer,
        "metric_catalog",
        Map::new(),
        id.into(),
        |_, _| async {
            assert!(mcp::cancel(id));
            Ok(Allow::Yes)
        },
    )
    .await;
    assert_eq!(result.unwrap_err(), CANCEL);
    assert!(!granted(&p, &s).unwrap().allowed().unwrap());
}

#[test]
fn company_dispatch_requires_read_only_metadata_and_a_current_grant() {
    let strict = mcp::CompanyRead {
        thread: None,
        require_read_only: true,
        validate: &|| Ok(()),
    };
    let tool = |a: Value| -> rmcp::model::Tool {
        let mut v = offered()["tools"][1].clone();
        v["annotations"] = a;
        serde_json::from_value(v).unwrap()
    };
    for hints in [
        Value::Null,
        json!({}),
        json!({"readOnlyHint":false}),
        json!({"readOnlyHint":true,"destructiveHint":true}),
    ] {
        assert!(strict.check(&tool(hints)).is_err());
    }
    let read = tool(json!({"readOnlyHint":true}));
    assert!(strict.check(&read).is_ok());
    let expired = mcp::CompanyRead {
        validate: &|| Err("expired".into()),
        ..strict
    };
    assert_eq!(expired.check(&read).unwrap_err(), "expired");
}

// Isolated test issuer and server only. Never install a certificate, configure
// an application account, contact a factory or exercise a company credential.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Requires Python with FastMCP, cryptography and uvicorn"]
async fn company_https() {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};
    let mut peer =
        Command::new(std::env::var_os("FACTOR_TEST_PYTHON").unwrap_or_else(|| "python".into()))
            .args(["-I", "-B", "-X", "utf8", "../tests/company-server.py"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
    let mut input = peer.stdin.take().unwrap();
    let mut output = BufReader::new(peer.stdout.take().unwrap()).lines();
    let first = output
        .by_ref()
        .map_while(Result::ok)
        .find_map(|line| line.strip_prefix("READY ").map(str::to_owned))
        .unwrap();
    let fixture: Value = serde_json::from_str(&first).unwrap();
    let key = fixture["key"].as_str().unwrap();
    let policy = fixture["policy"].as_str().unwrap().as_bytes();
    let p = crate::policy::verified_test_policy(policy, key, "cloud").unwrap();
    assert!(crate::policy::verified_test_policy(policy, key, "seohan").is_err());
    let server = p.approved[0].server.clone();
    let Server::Http { url } = &server else {
        panic!()
    };
    assert!(url.starts_with("https://127.0.0.1:"));
    assert_eq!(approved(&p, &server).unwrap(), "예시 제조");
    let token = fixture["token"].as_str().unwrap();
    let ca = hex::decode(fixture["ca"].as_str().unwrap()).unwrap();
    let client = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .tls_certs_only([reqwest::Certificate::from_der(&ca).unwrap()])
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    assert!(challenge(&client, &url.replace("/mcp", "/anonymous"))
        .await
        .is_err());
    challenge(&client, url).await.unwrap();
    let run = |name: &str| mcp::register(format!("company-{name}")).unwrap();
    assert!(run("wrong")
        .company(
            client.clone(),
            server.clone(),
            "no-access".into(),
            None,
            || {}
        )
        .await
        .is_err());
    let tools = run("register")
        .company(
            client.clone(),
            server.clone(),
            token.to_owned(),
            None,
            || {},
        )
        .await
        .unwrap();
    let hash = schema_hash(&tools).unwrap();
    let call = |digest| {
        Some(Call {
            name: TOOL.into(),
            schema_hash: Some(digest),
            arguments: question_args("예시 자료 한 건"),
        })
    };
    assert!(run("schema")
        .company(
            client.clone(),
            server.clone(),
            token.to_owned(),
            call("0".repeat(64)),
            || {}
        )
        .await
        .is_err());
    let pending = run("cancel");
    assert!(mcp::cancel("company-cancel"));
    assert!(pending
        .company(
            client.clone(),
            server.clone(),
            token.to_owned(),
            call(hash.clone()),
            || panic!()
        )
        .await
        .is_err());
    writeln!(input, "count").unwrap();
    assert_eq!(output.next().unwrap().unwrap(), "0");
    let result = run("ask")
        .company(
            client.clone(),
            server.clone(),
            token.to_owned(),
            call(hash.clone()),
            || {},
        )
        .await
        .unwrap();
    let visible = answer(result, token).unwrap();
    assert_eq!(visible["answer"], "승인한 예시 한 건입니다.");
    assert_eq!(visible["cards"][0]["rows"][0]["cells"]["sample"], 1);
    assert!(!visible.to_string().contains("not-for-client"));
    writeln!(input, "count").unwrap();
    assert_eq!(output.next().unwrap().unwrap(), "1");
    // Real FastMCP calls through the production path with just the native
    // dialog replaced. Two concurrent reads and a second answer share one
    // prompt. Revocation blocks even a previously queued answer.
    let named = claude_tools(&p, &server).to_vec();
    let session = Arc::new(Session {
        generation: 7,
        name: approved(&p, &server).unwrap().into(),
        data: data_tools(&tools, &named, token),
        named,
        server,
        policy_expires_at: p.policy_expires_at,
        direct_read_only: true,
        schema: hash,
        claude: Mutex::default(),
        credential: Credential {
            bearer: Zeroizing::new(token.to_owned()),
            report: None,
        },
    });
    let state = Connection::default();
    *state.session.lock().unwrap() = Some(session.clone());
    let validate = || {
        state
            .active(&p, 7)
            .map(|_| ())
            .ok_or_else(|| DENIED.to_owned())
    };
    let context = || ReadContext {
        state: &state,
        client: client.clone(),
        validate: &validate,
    };
    let prompts = std::sync::atomic::AtomicUsize::new(0);
    let yes = |_: mcp::Confirmation, msg: String| {
        assert!(msg.contains("metric_catalog, query_metric"));
        assert!(!msg.contains(token));
        prompts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::future::ready(Ok(Allow::Yes))
    };
    let args = || json!({"metric":"output"}).as_object().unwrap().clone();
    for i in 1..=2 {
        let turn = granted(&p, &session).unwrap();
        let (catalog, value) = tokio::join!(
            read_for_claude(
                context(),
                &turn,
                "metric_catalog",
                Map::new(),
                format!("catalog-{i}"),
                yes
            ),
            read_for_claude(
                context(),
                &turn,
                "query_metric",
                args(),
                format!("metric-{i}"),
                yes
            ),
        );
        assert!(catalog.unwrap().contains("output"));
        assert!(value.unwrap().contains("73"));
        assert_eq!(prompts.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
    let stale = granted(&p, &session).unwrap();
    state.forget_claude(7);
    assert!(read_for_claude(
        context(),
        &stale,
        "query_metric",
        args(),
        "stale".into(),
        yes
    )
    .await
    .is_err());
    assert_eq!(prompts.load(std::sync::atomic::Ordering::SeqCst), 1);
    writeln!(input, "count").unwrap();
    assert_eq!(output.next().unwrap().unwrap(), "5");
    let fresh = granted(&p, &session).unwrap();
    read_for_claude(
        context(),
        &fresh,
        "query_metric",
        args(),
        "new-turn".into(),
        yes,
    )
    .await
    .unwrap();
    assert_eq!(prompts.load(std::sync::atomic::Ordering::SeqCst), 2);
    writeln!(input, "count").unwrap();
    assert_eq!(output.next().unwrap().unwrap(), "6");
    println!("PASS Claude: 2 answers, 4 HTTPS reads, 1 prompt; revoked turn blocked; fresh read prompted once");
    writeln!(input, "quit").unwrap();
    assert!(peer.wait().unwrap().success());
}

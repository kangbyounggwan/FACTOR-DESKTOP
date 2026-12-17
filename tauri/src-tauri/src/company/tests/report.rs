use super::*;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires local report, chat, MCP test environments and Edge"]
async fn employee_browser_and_report_source() {
    run_report_source(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires local report, chat and MCP runtimes"]
async fn factor_supabase_and_report_source() {
    run_report_source(true).await;
}

async fn run_report_source(factor: bool) {
    let mut peer = Command::new(std::env::var_os("FACTOR_TEST_MCP_PYTHON").unwrap())
        .args([
            "-I",
            "-B",
            "-X",
            "utf8",
            "../integrations/seohan-report-mcp/tests/interop.py",
        ])
        .env("FACTOR_TEST_SESSION", if factor { "1" } else { "0" })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = peer.stdin.take().unwrap();
    let mut lines = BufReader::new(peer.stdout.take().unwrap())
        .lines()
        .map_while(Result::ok);
    let raw = lines
        .find_map(|line| line.strip_prefix("READY ").map(str::to_owned))
        .expect("test services ready");
    let fixture: Value = serde_json::from_str(&raw).unwrap();
    let key = fixture["key"].as_str().unwrap();
    let policy = fixture["policy"].as_str().unwrap().as_bytes();
    let p = crate::policy::verified_test_policy(policy, key, "cloud").unwrap();
    let server = p.approved[0].server.clone();
    let Server::Http { url } = &server else {
        panic!()
    };
    assert!(url.starts_with("https://127.0.0.1:"));
    assert_eq!(approved(&p, &server).unwrap(), "서한 리포트");
    let config = report_login(&p, &server).unwrap();
    let ca = hex::decode(fixture["ca"].as_str().unwrap()).unwrap();
    let client = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .tls_certs_only([reqwest::Certificate::from_der(&ca).unwrap()])
        .timeout(Duration::from_secs(12))
        .build()
        .unwrap();
    let header = challenge(&client, url).await.unwrap();
    assert!(
        crate::seohan::authorize_report(&client, url, config, "Bearer", |_| panic!())
            .await
            .is_err()
    );
    // Exercise approval with a pre-existing browser session through the data
    // calls, not just through the cancel path. Disconnect each earlier grant.
    let flows: &[(&str, &str)] = if factor {
        &[("disconnect", "factor"), ("login", "factor")]
    } else if fixture["portal"] == true {
        &[
            ("cancel", "existing"),
            ("disconnect", "menu"),
            ("disconnect", "password"),
            ("login", "existing"),
        ]
    } else {
        &[
            ("cancel", "legacy"),
            ("disconnect", "legacy"),
            ("login", "legacy"),
        ]
    };
    for &(mode, scenario) in flows {
        let result = if factor {
            // Only the test process may use the synthetic identity and loopback API.
            let endpoint = fixture["codeApi"].as_str().unwrap();
            assert!(endpoint.starts_with("http://127.0.0.1:"));
            let account = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();
            let rejected = crate::seohan::factor_exchange(
                &client,
                url,
                config,
                &header,
                "invalid",
                account.post(endpoint),
            )
            .await;
            assert_eq!(rejected.unwrap_err(), "FACTOR_AUTH_EXPIRED");
            crate::seohan::factor_exchange(
                &client,
                url,
                config,
                &header,
                fixture["access"].as_str().unwrap(),
                account.post(endpoint),
            )
            .await
        } else {
            let browser_mode = if mode == "cancel" { "cancel" } else { "login" };
            let login =
                crate::seohan::authorize_report(&client, url, config, &header, |location| {
                    writeln!(input, "{browser_mode} {scenario} {location}").unwrap();
                    Ok(())
                });
            let result = tokio::time::timeout(Duration::from_secs(55), login)
                .await
                .expect("browser callback");
            assert_eq!(lines.next().as_deref(), Some("OK"));
            result
        };
        if mode == "cancel" {
            assert!(result.is_err_and(|e| e.starts_with("MCP_CANCELLED:")));
            writeln!(input, "count").unwrap();
            assert_eq!(lines.next().as_deref(), Some("0"));
            println!("PASS {scenario}: cancelled without a grant");
            continue;
        }
        let (token, ttl) = result.unwrap();
        assert!(ttl <= Duration::from_secs(2700));
        if mode == "disconnect" {
            let mut credential = Credential {
                bearer: Zeroizing::new(token),
                report: Some(ReportLease {
                    config: config.clone(),
                    until: Instant::now() + ttl,
                    client: client.clone(),
                    url: url.clone(),
                }),
            };
            assert!(credential.valid(Some(config)));
            assert!(!credential.valid(None));
            let mut changed = config.clone();
            changed.client_id.push('x');
            assert!(!credential.valid(Some(&changed)));
            credential.report.as_mut().unwrap().until = Instant::now();
            assert!(!credential.valid(Some(config)));
            writeln!(input, "count").unwrap();
            assert_eq!(lines.next().as_deref(), Some("1"));
            drop(credential);
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    writeln!(input, "count").unwrap();
                    if lines.next().as_deref() == Some("0") {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            })
            .await
            .expect("revocation reached the gateway");
            println!("PASS {scenario}: grant revoked on disconnect");
            continue;
        }
        let run = |name: &str| mcp::register(format!("employee-{name}")).unwrap();
        let list = run("list")
            .company(client.clone(), server.clone(), token.clone(), None, || {})
            .await
            .unwrap();
        assert_eq!(list["tools"].as_array().unwrap().len(), 1);
        let hash = schema_hash(&list).unwrap();
        let call = |question| {
            Some(Call {
                name: TOOL.into(),
                arguments: question_args(question),
                schema_hash: Some(hash.clone()),
            })
        };
        let expected = fixture["expected"].as_object().unwrap();
        assert_eq!(expected.len(), 3);
        for (q, baseline) in expected {
            let reply = run("query")
                .company(
                    client.clone(),
                    server.clone(),
                    token.clone(),
                    call(q),
                    || {},
                )
                .await
                .unwrap();
            assert_eq!(&reply["structuredContent"], baseline);
            let visible = answer(reply, &token).unwrap();
            assert_eq!(visible["answer"], baseline["answer"]);
            assert_eq!(visible["cards"], baseline["cards"]);
            assert_eq!(visible["cards"][0]["type"], "table");
            assert_eq!(visible["cards"][1]["type"], "chart");
            println!("PASS web vs MCP: {q}");
        }
        if factor {
            let pair = fixture["selection"].as_array().unwrap();
            assert_eq!(pair.len(), 2);
            let thread = "91d1dd48-572a-43ed-ab6c-10fbcadadd01".to_owned();
            for item in pair {
                let reply = run("followup")
                    .company_in_thread(
                        client.clone(),
                        server.clone(),
                        token.clone(),
                        call(item[0].as_str().unwrap()),
                        mcp::CompanyRead {
                            thread: Some(thread.clone()),
                            require_read_only: true,
                            validate: &|| Ok(()),
                        },
                        || {},
                    )
                    .await
                    .unwrap();
                assert_eq!(reply["structuredContent"], item[1]);
                let visible = answer(reply, &token).unwrap();
                assert_eq!(visible["cards"], item[1]["cards"]);
                assert_eq!(visible["answer"], item[1]["answer"]);
                if !item[1]["clarification"].is_null() {
                    assert_eq!(visible["clarification"], item[1]["clarification"]);
                }
            }
            println!("PASS web vs threaded MCP: clarify, select all, four verified values");
        }
        writeln!(input, "disable").unwrap();
        assert_eq!(lines.next().as_deref(), Some("OK"));
        let denied = run("disabled")
            .company(
                client.clone(),
                server.clone(),
                token.clone(),
                call("LMS 생산 목표량을 라인별로 표와 막대 차트로 보여줘"),
                || {},
            )
            .await
            .unwrap();
        assert_eq!(denied["isError"], true);
        assert_eq!(
            denied["structuredContent"]["report_error"],
            "session_expired"
        );
        assert!(answer(denied, &token).is_err());
        writeln!(input, "count").unwrap();
        assert_eq!(lines.next().as_deref(), Some("0"));
        println!("PASS {scenario}: disabled employee denied, grant removed");
    }
    writeln!(input, "quit").unwrap();
    assert!(peer.wait().unwrap().success());
}

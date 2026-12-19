use super::*;
use tokio_tungstenite::tungstenite::protocol::Role;

#[tokio::test]
async fn sample_uses_only_the_fixed_turn_and_requires_a_finished_transcript() {
    for speak in [true, false] {
        let (a, b) = tokio::io::duplex(16384);
        let mut client = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let mut server = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
        let service = async {
            assert_eq!(
                unpack(server.next().await).unwrap().unwrap(),
                json!({"realtimeInput":{"text":"안녕하세요. 연결 확인용으로 한국어로 짧게 인사해 주세요."}})
            );
            let mut messages = vec![
                json!({"serverContent":{"outputTranscription":{"text":"이전 발화"}}}),
                json!({"serverContent":{"interrupted":true}}),
            ];
            if speak {
                for fragment in ["안녕", "하세요."] {
                    messages
                        .push(json!({"serverContent":{"outputTranscription":{"text":fragment}}}));
                }
            }
            messages.push(json!({"serverContent":{"turnComplete":true}}));
            for event in messages {
                server.send(Message::text(event.to_string())).await.unwrap();
            }
        };
        let (_, outcome) = tokio::join!(service, sample(&mut client));
        if speak {
            assert_eq!(outcome.unwrap(), "안녕하세요.");
        } else {
            assert_eq!(outcome.unwrap_err(), "NO_REPLY");
        }
    }
}

#[test]
fn only_fixed_endpoint_and_sensitive_header() {
    let key = "fixture-google-1234567890";
    let req = request(key).unwrap();
    assert_eq!(req.uri().to_string(), ENDPOINT);
    assert!(req.uri().query().is_none());
    assert_eq!(req.headers()["x-goog-api-key"], key);
    assert!(req.headers()["x-goog-api-key"].is_sensitive());
    assert!(!format!("{req:?}").contains(key));
    for bad in [
        "",
        "abcdefghijklmnopqrst\n",
        "test?x=1234567890123456",
        "가나다라마바아자",
    ] {
        assert!(!key_valid(bad));
    }
}
#[tokio::test]
async fn setup_required_before_media_and_binary_events_are_supported() {
    let (a, b) = tokio::io::duplex(16384);
    let mut client = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
    let mut server = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
    let service = async {
        let entry = unpack(server.next().await).unwrap().unwrap();
        let setup = &entry["setup"];
        assert_eq!(setup["model"], "models/gemini-live-1");
        assert_eq!(
            setup["generationConfig"]["speechConfig"]["languageCode"],
            "ko-KR"
        );
        assert_eq!(
            setup["generationConfig"]["responseModalities"],
            json!(["AUDIO"])
        );
        assert_eq!(setup["proactivity"]["proactiveVideo"], true);
        assert_eq!(setup["proactivity"]["proactiveAudio"], true);
        assert_eq!(
            setup["contextWindowCompression"]["slidingWindow"],
            json!({})
        );
        assert!(setup.get("tools").is_none() && setup.get("sessionResumption").is_none());
        assert!(entry.get("realtimeInput").is_none());
        server
            .send(Message::binary(br#"{"setupComplete":{}}"#.to_vec()))
            .await
            .unwrap();
        let q = unpack(server.next().await).unwrap().unwrap();
        assert_eq!(q["realtimeInput"]["text"], "실시간 연결 확인");
    };
    let local = async {
        negotiate(&mut client).await.unwrap();
        client
            .send(
                Data::Question {
                    text: "실시간 연결 확인".into(),
                }
                .packet(false)
                .unwrap(),
            )
            .await
            .unwrap();
    };
    tokio::join!(service, local);
}
#[test]
fn packet_types_ownership_and_limits() {
    let audio = Data::Audio {
        data: STANDARD.encode([0, 1]),
    };
    assert!(audio.packet(false).is_err());
    assert_eq!(
        unpack(Some(Ok(audio.packet(true).unwrap())))
            .unwrap()
            .unwrap()["realtimeInput"]["audio"]["mimeType"],
        "audio/pcm;rate=16000"
    );
    assert!(Data::Audio {
        data: STANDARD.encode([1, 2, 3])
    }
    .packet(true)
    .is_err());
    assert!(Data::Video {
        data: STANDARD.encode(b"text")
    }
    .packet(false)
    .is_err());
    assert!(Data::Video {
        data: STANDARD.encode([0xff, 0xd8, 0xff, 1, 0xff, 0xd9])
    }
    .packet(false)
    .is_ok());
    assert!(Data::Video {
        data: "*".repeat(700000)
    }
    .packet(false)
    .is_err());
    assert!(Data::Question {
        text: "가".repeat(601)
    }
    .packet(false)
    .is_err());
    assert!(
        serde_json::from_value::<Data>(json!({"kind":"question","text":"ok","tools":[]})).is_err()
    );
    assert!(serde_json::from_value::<Data>(json!({"kind":"setup","model":"other"})).is_err());
}
#[test]
fn no_thoughts_tool_actions_or_provider_errors_in_captions() {
    let input = json!({"toolCall":{"functionCalls":[{}]},"serverContent":{
        "modelTurn":{"parts":[{"thought":true,"text":"private"},{"text":"not a caption"},{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"AAI="}}]},
        "outputTranscription":{"text":"정상입니다."},"turnComplete":true
    }});
    assert!(matches!(
        &parts(&input)[..],
        [
            Part::Audio("AAI="),
            Part::Caption("정상입니다."),
            Part::Turn
        ]
    ));
    assert!(parts(&json!({"toolCall":{"functionCalls":[{}]}})).is_empty());
    let err = unpack(Some(Ok(Message::text(
        r#"{"error":{"code":400,"message":"API key not valid synthetic-only"}}"#,
    ))));
    assert_eq!(err, Err("KEY"));
    assert_eq!(status(1008, "quota"), "QUOTA");
    assert_eq!(status(403, ""), "ACCESS");
    assert_eq!(status(404, ""), "MODEL");
    assert_eq!(unpack(Some(Ok(Message::text("not json")))), Err("PROTOCOL"));
}

// This fixture deliberately cannot compile into a non-test application.
// All keys for this test are disposable literals; only loopback is used.
#[cfg(not(test))]
compile_error!("never package the Metis synthetic fixture");
pub(super) async fn fixture(key: &str) -> Result<Link, Failure> {
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_async;
    let denied = key == "gemini-fixture-invalid-local";
    if (!denied && key != "gemini-fixture-accepted-local")
        || crate::factor_auth::TEST_PORT.get().is_none()
    {
        return Err("KEY");
    }
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut req = request(key)?;
    *req.uri_mut() = format!("ws://127.0.0.1:{port}/check").parse().unwrap();
    tokio::spawn(async move {
        let (stream, remote) = listener.accept().await.unwrap();
        assert!(remote.ip().is_loopback());
        let mut ws = accept_async(stream).await.unwrap();
        let setup = unpack(ws.next().await).unwrap().unwrap();
        assert_eq!(setup["setup"]["model"], "models/gemini-live-1");
        assert_eq!(setup["setup"]["proactivity"]["proactiveVideo"], true);
        assert_eq!(
            setup["setup"]["contextWindowCompression"]["slidingWindow"],
            json!({})
        );
        if denied {
            let _=ws.send(Message::text(r#"{"error":{"code":400,"message":"invalid API key gemini-fixture-invalid-local"}}"#)).await;
            return;
        }
        ws.send(Message::binary(br#"{"setupComplete":{}}"#.to_vec()))
            .await
            .unwrap();
        let mut frames = 0;
        let mut audio = 0;
        while let Some(Ok(msg)) = ws.next().await {
            if msg.is_close() {
                break;
            }
            let Some(data) = unpack(Some(Ok(msg))).unwrap() else {
                continue;
            };
            let input = &data["realtimeInput"];
            let reply = if input.get("video").is_some() {
                frames += 1;
                assert_eq!(input["video"]["mimeType"], "image/jpeg");
                if frames == 1 {
                    Some("테스트 화면의 변경을 확인했습니다.".to_string())
                } else if frames == 3 {
                    Some("영상 세 장을 확인했습니다.".to_string())
                } else {
                    None
                }
            } else if input.get("text").is_some() {
                Some(format!("모의 응답 · 화면 {} · 음성 {}", frames, audio))
            } else if input.get("audio").is_some() {
                assert_eq!(input["audio"]["mimeType"], "audio/pcm;rate=16000");
                audio += 1;
                None
            } else {
                panic!("unexpected packet")
            };
            if let Some(text) = reply {
                let response = json!({"serverContent":{"outputTranscription":{"text":text},"turnComplete":true,"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"AAABAA=="}}]}}});
                if ws
                    .send(Message::binary(response.to_string().into_bytes()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        }
    });
    let (mut socket, _) = connect_async_with_config(req, None, true)
        .await
        .map_err(transport)?;
    negotiate(&mut socket).await?;
    Ok(socket)
}

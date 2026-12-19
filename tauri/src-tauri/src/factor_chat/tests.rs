use super::*;
use serde_json::json;

const ID: &str = "01234567-89ab-4cde-8fab-0123456789ab";
fn input() -> Input {
    Input {
        resuming: false,
        context_key: None,
        history_scope: None,
        references: Vec::new(),
        id: ID.into(),
        history: vec![],
        offset: 540,
        question: "문장 정리".into(),
    }
}
#[test]
fn context_is_bound_to_live_affiliation_and_negotiated_support() {
    let key = "a".repeat(64);
    let mut data = serde_json::to_value(input()).unwrap();
    data["contextKey"] = json!(key);
    data["historyScope"] = json!(key);
    data["history"] = json!([{"question":"내 소속","answer":"현재 부서"}]);
    data["references"] = json!([{"source":"prior","text":"이전에 남긴 질문"}]);
    for (current, supported, history, refs) in [
        (Some(key.as_str()), true, 1, true),
        (Some(key.as_str()), false, 1, false),
        (Some("other"), true, 0, false),
        (None, true, 0, false),
    ] {
        let mut turn: Input = serde_json::from_value(data.clone()).unwrap();
        let profile = current.map(|scope| WorkProfile {
            scope: scope.into(),
            job_title: String::new(),
            department: String::new(),
            personal: true,
        });
        assert_eq!(turn.prepare(profile.as_ref(), supported), refs);
        let wire: serde_json::Value = serde_json::from_slice(&turn.body().unwrap()).unwrap();
        assert_eq!(wire["history"].as_array().unwrap().len(), history);
        assert_eq!(wire.get("references").is_some(), refs);
        assert!(!wire.to_string().contains(&key));
    }
    data["references"] =
        json!([{"source":"profile","text":"부서 A"},{"source":"profile","text":"부서 B"}]);
    assert!(serde_json::from_value::<Input>(data)
        .unwrap()
        .body()
        .is_err());
}
#[test]
fn only_verified_members_can_reference_their_own_affiliation() {
    let mut verified = WorkProfile {
        scope: "a".repeat(64),
        department: "기획팀".into(),
        job_title: "기획".into(),
        personal: false,
    };
    for (source, text, member, personal) in [
        ("prior", "이전 질문", true, true),
        ("rule", "내가 저장한 개인 기준", true, true),
        ("skill", "부서 스킬", true, false),
        ("profile", "부서 기획팀 · 직무 기획", true, false),
        ("profile", "부서 기획팀", true, false),
        ("profile", "부서 타부서", false, false),
        ("profile", "직무 변경", false, false),
    ] {
        for (is_personal, permitted) in [(false, member), (true, personal)] {
            verified.personal = is_personal;
            let mut turn = input();
            turn.context_key = Some(verified.scope.clone());
            turn.references = serde_json::from_value(json!([
                {"source":"prior","text":"이전 질문"},
                {"source":source,"text":text}
            ]))
            .unwrap();
            assert_eq!(turn.prepare(Some(&verified), true), permitted);
            assert_eq!(turn.references.len(), if permitted { 2 } else { 0 });
        }
    }
}
#[test]
fn general_chat_has_no_tenant_identity_or_tool_inputs() {
    let mut q = input();
    let mut data = serde_json::from_slice::<serde_json::Value>(&q.body().unwrap()).unwrap();
    assert_eq!(
        data,
        json!({"question":"문장 정리","offset":540,"history":[],"id":ID})
    );
    for extra in [
        "url",
        "company_id",
        "user_id",
        "bearer",
        "conversationId",
        "mcp",
        "tools",
        "role",
    ] {
        data[extra] = json!("untrusted");
        assert!(serde_json::from_value::<Input>(data.clone()).is_err());
        data.as_object_mut().unwrap().remove(extra);
    }
    q.id = "invalid".into();
    assert!(q.body().is_err());
    q = input();
    q.history = (0..6)
        .map(|_| Pair {
            question: "질문".into(),
            answer: "답".into(),
        })
        .collect();
    assert!(q.body().is_ok());
    q.history.push(Pair {
        question: "7번째".into(),
        answer: "초과".into(),
    });
    assert!(q.body().is_err());
    q = input();
    q.offset = 841;
    assert!(q.body().is_err());
    q = input();
    q.question = "가".repeat(4001);
    assert!(q.body().is_err());
}
#[tokio::test]
async fn cancellation_before_dispatch_and_late_completion_do_not_affect_next_turn() {
    let mut pending = State::default();
    pending.abort(ID);
    assert!(pending.begin(ID).is_err());
    let stop = pending.begin("next").unwrap();
    assert!(pending.begin("third").is_err());
    pending.abort("next");
    stop.await.unwrap();
    let _third = pending.begin("third").unwrap();
    assert!(pending.take("next").is_none());
    assert!(pending.take("third").is_some());
    assert!(pending.begin("next").is_err());
}
#[test]
fn unicode_stream_and_task_survive_every_possible_split() {
    let frames=concat!(
        "{\"type\":\"delta\",\"text\":\"첫 답\"}\n",
        "{\"type\":\"delta\",\"text\":\"변 ✨\"}\n",
        "{\"type\":\"done\",\"task\":{\"title\":\"메일\",\"time\":\"10:00\",\"daily\":false,\"date\":\"2030-01-01\"}}\n");
    for split in 0..=frames.len() {
        let mut r = Reader::default();
        let mut progress = Vec::new();
        let mut capture = |s| {
            progress.push(s);
            Ok(())
        };
        r.feed(&frames.as_bytes()[..split], &mut capture).unwrap();
        r.feed(&frames.as_bytes()[split..], &mut capture).unwrap();
        let reply = r.finish().unwrap();
        assert_eq!(progress, ["첫 답", "변 ✨"]);
        assert_eq!(reply.text, "첫 답변 ✨");
        assert_eq!(reply.task.unwrap().title, "메일");
    }
}
#[test]
fn reject_incomplete_extra_oversized_and_action_frames() {
    for invalid in [
        "{\"type\":\"delta\",\"text\":\"partial\"}\n",
        "{\"type\":\"done\"}\n",
        "{\"type\":\"delta\",\"text\":\"\"}\n",
        "{\"type\":\"tool_call\",\"name\":\"delete\"}\n",
        "{\"type\":\"delta\",\"text\":\"x\",\"action\":\"execute\"}\n",
        "{\"type\":\"delta\",\"text\":\"x\"}\n{\"type\":\"done\"}\n{\"type\":\"done\"}\n",
        "{\"type\":\"delta\",\"text\":\"x\"}\n{\"type\":\"done\"}\n ",
        "{\"type\":\"delta\",\"text\":\"x\"}\n{\"type\":\"done\",\"task\":{\"title\":\"x\",\"date\":\"2030-02-02\",\"time\":\"\",\"daily\":false,\"save\":true}}\n",
        "{\"type\":\"error\",\"code\":\"never-echo\"}\n",
    ]{
        let mut r=Reader::default();
        match r.feed(invalid.as_bytes(),|_|Ok(())){
            Err(e)=>assert!(!e.contains("never-echo")),
            Ok(())=>assert!(r.finish().is_err())
        }
    }
    let mut r = Reader::default();
    assert!(r.feed(&vec![b'x'; 16385], |_| Ok(())).is_err());
    let mut r = Reader {
        text: "1".repeat(MAX_TEXT),
        ..Reader::default()
    };
    assert!(r
        .feed(b"{\"type\":\"delta\",\"text\":\"x\"}\n", |_| Ok(()))
        .is_err());
}

#[test]
fn clarification_is_terminal_single_and_inert() {
    let mut request = input();
    request.resuming = true;
    assert!(!String::from_utf8(request.body().unwrap())
        .unwrap()
        .contains("resuming"));
    let choice = json!({"kind":"choice","prompt":"어떻게 정리할까요?","options":[{"label":"요약","hint":""},{"label":"표","hint":"항목별 비교"}]});
    let process = |spec: serde_json::Value, task: serde_json::Value| {
        let frames = format!(
            "{}\n{}\n",
            json!({"type":"delta","text":"확인할게요."}),
            json!({"type":"done","task":task,"clarification":spec})
        );
        let mut reader = Reader::default();
        for part in frames.as_bytes().chunks(5) {
            reader.feed(part, |_| Ok(()))?;
        }
        reader.finish()
    };
    let none = serde_json::Value::Null;
    for spec in [
        choice.clone(),
        json!({"kind":"confirm","prompt":"이 방향이 맞나요?","options":[{"label":"진행","hint":""},{"label":"수정","hint":""}]}),
        json!({"kind":"detail","prompt":"어떤 작업인가요?","options":[]}),
    ] {
        let result = process(spec.clone(), none.clone()).unwrap();
        assert_eq!(serde_json::to_value(result.clarification).unwrap(), spec);
    }
    let task = json!({"title":"검토","date":"2030-02-25","time":"","daily":false});
    assert!(process(choice.clone(), task).is_err());
    for (pointer, bad) in [
        ("/kind", json!("detail")),
        ("/kind", json!("unknown")),
        ("/options/1/label", json!("요약")),
        ("/prompt", json!("질문\n다음")),
        (
            "/options/0",
            json!({"label":"응답","hint":"","send":"비공개"}),
        ),
    ] {
        let mut s = choice.clone();
        *s.pointer_mut(pointer).unwrap() = bad;
        assert!(process(s, none.clone()).is_err());
    }
}

#[test]
fn only_bounded_reference_data_and_single_work_rule_cross_ipc() {
    let mut data = serde_json::to_value(input()).unwrap();
    data["references"] = json!([{"source":"rule","text":"사용자 확인 기준"}]);
    let validated = serde_json::from_value::<Input>(data.clone())
        .unwrap()
        .body()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&validated).unwrap(),
        data
    );
    for bad in [
        json!({"source":"company","text":"기밀"}),
        json!({"source":"skill","text":"누락","id":32}),
        json!({"source":"prior","text":"user@example.com"}),
    ] {
        data["references"] = json!([bad]);
        assert!(serde_json::from_value::<Input>(data.clone())
            .map_err(|_| "".to_string())
            .and_then(|v| v.body())
            .is_err());
    }
    let make = |extra| {
        let mut reader = Reader::default();
        let frame = format!(
            "{}\n{}\n",
            json!({"type":"delta","text":"답변"}),
            json!({"type":"done","task":null,"clarification":extra,"memory":{"topic":"기획","condition":"정기 행사","rule":"일정부터 검토한다","replaces":0}})
        );
        reader.feed(frame.as_bytes(), |_| Ok(()))?;
        reader.finish()
    };
    assert!(make(serde_json::Value::Null).unwrap().memory.is_some());
    assert!(make(json!({"kind":"detail","prompt":"누구인가요?","options":[]})).is_err());
}

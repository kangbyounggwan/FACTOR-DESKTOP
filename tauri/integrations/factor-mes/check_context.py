"""Pure planner regressions shared by the normal offline checks. No provider I/O."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import common_chat_graph as graph
import desktop_context as ctx
import desktop_questions as questions
from desktop_tasks import NAME as TASK

ASK, LEARN = questions.ASK, questions.LEARN
FULL = (TASK, ASK, LEARN)


def pair(q, a="본문"):
    return {"question": q, "answer": a}


def plan(question, history=(), refs=(), **flags):
    state = {"question": question, "history": list(history), "references": list(refs),
             "use_context": True, "resuming": False, "clarify": True, **flags}
    state.update(graph.select_tools(state))
    state.update(graph.compose_context(state))
    return state


def checks():
    profile = {"source": "profile", "text": "부서 문화기획"}
    prior = {"source": "prior", "text": "전 대화의 질문"}
    rule = {"source": "rule", "text": "조건과 판단"}
    refs = [profile, prior, rule]
    current = json.loads(Path(__file__).with_name("context_cases.json").read_text(encoding="utf8"))
    for c in current:
        state = plan(c["q"], [pair(q) for q in c["history"]], refs, resuming=c.get("reply", False))
        selected = state["selection"]
        assert (selected.direct == "profile") == c["profile"], c
        assert (not state["references"]) == c["isolated"], c
        if c["profile"]:
            assert state["references"] == [profile] and not state["history"] and not selected.tools
    for q, menu in [
        ("안녕", ()), (" Hello! ", ()), ("작업", (ASK,)), ("문서", (ASK,)),
        ("다음 문장을 정중한 표현으로 바꿔 줘. 자료 보내 줘.", ()),
        ("Translate the following text to English: 안녕하세요.", ()),
        ("다음 문장을 요약해줘.", FULL), ("이 문장을 수정해 줘: 방금 그거.", FULL),
        ("다음 문장을 교정해 줘: 초안. 그리고 내일 알림도 등록", FULL),
        ("안녕, 내일 2시 회의 계획을 세우자", FULL),
        ("이제부터 공지마다 세 줄까지만 써 줘", FULL),
        ("해당 건을 언제 처리하면 좋을까?", FULL),
        ("예시로 휴가 계획을 세워 줘", (ASK,)),
    ]:
        assert plan(q)["selection"].tools == menu, q
    old = [pair("가상의 회의 참석자는 두 명")]
    assert plan("그대로 해 줘", old)["selection"].tools == (ASK,)
    assert plan("내일 10시 실제 검토 회의", old)["selection"].tools == (TASK, ASK)
    assert not plan("오전", old, refs, resuming=True)["selection"].tools
    assert plan("공유 회의", resuming=True)["selection"].tools == (TASK, LEARN)
    assert plan("오전", [pair("내일 할 일")], resuming=True)["selection"].tools == (TASK,)
    assert plan("작업", [pair("목표와 일정 작성")])["selection"].tools == (TASK, ASK)
    assert plan("새 질문: 다음 주 계획", old, refs)["selection"].tools == FULL
    assert plan("문장 고쳐줘", clarify=False)["selection"].tools == (TASK,)
    assert plan("문장 고쳐줘", use_context=False)["selection"].tools == (TASK, ASK)
    # A memory correction keeps original, one-based reference numbers.
    state = plan("앞으로 확인 뒤에 정리한다", [], refs)
    assert state["references"] == refs and LEARN in state["selection"].tools
    assert questions.propose(dict(topic="확인", condition="정리", rule="확인 뒤에 정리한다", replaces=3),
                             state["question"], state["references"])["replaces"] == 3
    clock = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)
    prefix, tail = graph.system_blocks(state, clock)
    assert prefix["cache_control"] == {"type": "ephemeral"} and "cache_control" not in tail
    assert "2026-" not in prefix["text"] and "2026-" in tail["text"]
    assert not any(r["text"] in str([prefix, tail]) for r in refs)
    profile_tail = graph.system_blocks(plan("내 부서 알려줘", old, refs), clock)[1]["text"]
    assert "profile" in profile_tail and "prior" not in profile_tail and "skill" not in profile_tail
    # A recent long answer must not evict user wording or significant middle values.
    history = [pair("정정한 값 " + str(i), "첫 줄. " + "별개 설명. " * 165 +
                    f"서류묶음 {i + 17},507개. " + "배경 설명. " * 180 + "마지막 줄.") for i in range(6)]
    before = json.dumps(history)
    state = plan("서류묶음 수량을 알려줘", history)
    selected = state["history"]
    assert state["shortened"] and len(selected) == 6
    assert sum(len(p["question"] + p["answer"]) for p in selected) <= ctx.DETAIL_BUDGET
    for i, (item, original) in enumerate(zip(selected, history)):
        assert item["question"] == original["question"]
        assert f"서류묶음 {i + 17},507개" in item["answer"] and "마지막 줄." in item["answer"], item
    for q in ["전부 다시 보여줘", "앞의 내용을 요약해 줘", "Quote the previous text", "원문 전체",
              "모든 수치의 합계는?", "지난번 수치 평균 내줘", "count each item"]:
        assert plan(q, history)["history"] == history
    assert plan("한 가지", history, resuming=True)["history"] == history
    assert json.dumps(history) == before
    assert plan("안녕", history, [profile])["history"] == []
    assert plan("안녕", history, [rule])["references"] == [rule]
    assert plan("안녕", [pair("안녕이라고 하면 두 언어로 답해 줘")])["history"]
    for q, instruction in [
        ("안녕", "앞으로 영어로 답해 줘"),
        ("Thanks!", "Reply in French."),
        ("다음 문장을 고쳐 줘: 자료를 보내줘", "이번 대화에서는 정중한 문체를 써 줘"),
        ("Translate the following: 확인했습니다.", "Always use short sentences."),
    ]:
        assert plan(q, [pair(instruction)])["history"] == [pair(instruction)]
    assert plan("안녕", [pair("앞으로 영어로"), pair("새 질문: 최초 요청")])["history"] == []
    unsplittable = [pair("항목 확인", "앞의 값"), pair("참조 번호", "ABC-1234" * 850)]
    assert plan("이 참조 번호는 뭐지?", unsplittable)["history"] == unsplittable
    assert plan("다시 확인해 줘", [pair("앞\n[…]\n뒤")])["shortened"]
    assert plan("요약해 줘", [pair("원문", "앞\n[…]\n뒤")])["shortened"]
    assert plan("작업")["selection"].open_only
    assert not plan("작업", [pair("어느 문서를 검토할까?")])["selection"].open_only
    prompt = "어떤 작업을 하시려는지 알려 주세요."
    raw = questions.open_question({"prompt": prompt})
    assert questions.validate(raw, "작업", [], []) == {"kind": "detail", "prompt": prompt, "options": []}
    assert questions.open_question({"prompt": prompt, "options": ["임의 항목"]}) is None
    assert questions.validate(questions.open_question({"prompt": "비밀번호를 알려주세요."}), "작업", [], []) is None
    # No user-scoped data is retained on the compiled graph or selected for the next request.
    assert plan("내 부서 알려줘")["references"] == []
    print("PASS context planning, tool menus, shared scope fixtures, reference indices, budget and exact follow-ups")


if __name__ == "__main__":
    checks()

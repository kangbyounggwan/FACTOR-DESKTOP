"""Ground a conversational question or a proposed work rule in this request.

The model can neither write memory nor initiate an action. Source excerpts are
checked here, then discarded before streaming a question to the UI.
"""

import re
import unicodedata
from factor_harness.turns import distinct_choices

ASK = "ask_user_question"
LEARN = "propose_work_rule"
OPEN_PROMPT = """
대상이 불명확할 때만 필요한 정보 한 가지를 짧은 질문으로 요청한다. 질문은 도구로 한 번만 제시한다.
답이 분명하면 바로 답한다. 업무나 보기를 추측하거나 질문에 출처, 분석, 개인정보, 링크, 승인, 외부 행동을 넣지 않는다.
"""
PROMPT = """
답이 달라질 중요한 모호성 한 가지만 질문한다. 이미 알려 준 내용, 단순 비교나 완결된 답에는 바로 답하고 추가 질문을 붙이지 않는다.
- 대상이 없는 짧은 입력이나 근거가 부족할 때는 detail로 한 문장만 묻고, 보기나 미리 정한 업무 분류를 제시하지 않는다.
- choice는 사용자 발언이나 관련 자료에서 확인한 실제 후보가 둘 이상일 때만 쓴다. 부서나 이전 답변의 추측만으로 후보를 만들지 않는다.
- confirm은 결과를 바꾸는 구체적 가정의 확인에만 쓴다. 두 응답은 그 제안에 맞게 쓴다.
- 판단 기준은 실제 결정에 필요한 조건·우선순위·예외 중 빠진 것만 묻는다. 가정과 시연을 실제 업무나 반복 기준으로 간주하지 않는다.
질문은 도구로만 하고 본문에 반복하지 않는다. 질문에 출처·근거·분석·내부 필드·개인정보·링크·승인·외부 행동을 넣지 않는다.
"""
RESUME = """
사용자가 직전 확인 질문에 답했다. 앞선 원래 요청에 이번 답을 반영해 결과를 먼저 작성한다.
수정 사항을 우선하고, 새 주제라면 과거 질문에 억지로 연결하지 않는다. 같은 질문을 다시 묻지 않는다.
답변은 외부 실행이나 정보 접근 승인이 아니다.
"""
REMEMBER = """
사용자가 자신의 반복적인 업무 판단 기준 또는 지속적인 변경을 직접 말했을 때만 답변 본문을 먼저 작성하고 propose_work_rule을 호출할 수 있다.
업무에 대한 이번 수량, 일회성 선택, 회사 실적, 고유명사나 날짜, 단순한 동의, 거절, 가정, 전달받은 문서, 다른 사람의 말은 지속 기준으로 만들지 않는다.
기준은 현재 사용자가 직접 쓴 연속된 원문으로 한정한다. 주제와 적용 조건은 대화에서 확인한 맥락을 짧게 정리한다.
앞선 기준을 바꾸는 경우 명시적인 정정이 있는 동일 업무와 조건의 기억만 교체 대상으로 지정한다.
저장 완료를 주장하지 않는다. 사용자가 확인해야 저장된다. 도구는 한 번에 하나만 사용한다.
"""

def _text(limit, note, minimum=1):
    return {"type": "string", "minLength": minimum, "maxLength": limit, "description": note}


def _schema(**fields):
    return {"type": "object", "additionalProperties": False,
            "required": list(fields), "properties": fields}


# Without candidates the only valid clarification is a single open question.
# Keep the client contract unchanged, without sending the option schema.
OPEN_SPEC = {
    "name": ASK,
    "description": "사용자가 직접 답을 입력하도록 한 가지를 물어본다.",
    "input_schema": _schema(prompt=_text(200, "어떤 정보를 더 알아야 하는지 한 문장으로 질문한다.")),
}


def open_question(data):
    if not isinstance(data, dict) or set(data) != {"prompt"}:
        return None
    return {"kind": "detail", "prompt": data["prompt"], "open_prompt": data["prompt"], "options": []}


SPEC = {
    "name": ASK,
    "description": "맥락에 따라 답을 바꿀 중요한 모호성 한 가지만 사용자에게 질문한다.",
    "input_schema": _schema(
        kind={"type": "string", "enum": ["detail", "choice", "confirm"]},
        prompt=_text(200, "사용자에게 보일 짧고 구체적인 질문. 출처, 목록, 분석을 덧붙이지 않는다."),
        open_prompt=_text(200, "후보를 확정할 수 없을 때 사용할 열린 질문 한 문장. 보기, 가정, 출처를 포함하지 않는다."),
        options={
            "type": "array", "maxItems": 4,
            "description": "detail은 비워 둔다. choice는 서로 다른 후보 2~4개, confirm은 해당 제안에 맞춘 응답 2개.",
            "items": _schema(
                label=_text(56, "사용자가 답할 수 있는 표현. 선택형에는 원문에 나온 실제 후보 이름을 포함한다."),
                hint=_text(110, "의미를 구별하는 짧은 설명 또는 빈 문자열. 출처를 인용하지 않는다.", 0),
                anchor=_text(100, "내부 확인용. 해당 후보를 지칭하는 사용자 발언이나 제공된 참고 자료의 정확한 원문 일부. 확인형은 양쪽에 같은 원문을 써도 된다.", 2),
            ),
        },
    ),
}
MEMORY_SPEC = {
    "name": LEARN,
    "description": "사용자가 직접 알려 준 재사용 가능한 업무 판단 기준 한 건을 검토용으로 제안한다.",
    "input_schema": _schema(
        topic=_text(56, "대화에서 다룬 구체적인 업무 주제"),
        condition=_text(100, "실제로 이 기준이 적용될 때의 조건"),
        rule=_text(200, "현재 사용자 메시지 안의 판단 기준을 글자 그대로 발췌한다. 재작성하거나 가정하지 않는다.", 4),
        replaces={"type": "integer", "minimum": 0, "maximum": 8,
                  "description": "새 기준은 0. 정정하는 경우 참고 목록에서 교체할 rule 항목의 실제 번호."},
    ),
}

_UNSAFE = re.compile(
    r"^[/\\]|[<>]|https?:|www\.|(?:javascript|data|file):|Bearer\s|eyJ[\w-]{5,}\.|sk-ant-|sb_secret_|"
    r"api[ _-]?key|access[ _-]?token|password|passcode|비밀번호|비밀키|개인키|인증\s*(?:코드|토큰|번호)|"
    r"주민\s*등록\s*번호|카드\s*(?:번호|비밀번호)|신용카드\s*정보|"
    r"\b(?:select|delete|update|insert)\s+.+\b(?:from|where|into|set)\b|[a-z][a-z0-9]*_[a-z0-9_]{2,}",
    re.IGNORECASE,
)


def _label(value, limit):
    if not isinstance(value, str) or not 0 < len(value) <= limit or value != value.strip():
        return False
    if any(unicodedata.category(c) in {"Cc", "Cf", "Cs", "Zl", "Zp"} for c in value):
        return False
    return len(value.encode("utf-16-le")) <= limit * 2 and not _UNSAFE.search(value)


def _key(text):
    return " ".join(unicodedata.normalize("NFKC", text).lower().split())


def safe_context(s):
    return _label(s, 380) and not re.search(
        r"@|(?:\d[ -]?){9}|-----BEGIN|github_pat_|\b[0-9a-f]{8}-[0-9a-f-]{27,}\b|(?:^|\s)[a-z]:[\\/]", s, re.I
    )


def _anchored(anchor, sources):
    if not _label(anchor, 100):
        return False
    key = _key(anchor)
    return len(key) >= 2 and any(key in src for src in sources)


def _visible(s, limit):
    return _label(s, limit) and safe_context(s) and not re.search(
        r"(?:출처|근거|참고 자료|참고 항목)\s*[:：]|\[(?:prior|skill|profile|rule)\b", s, re.I
    )


def align_detail_prompt(spec, text):
    """A single streamed question can be the label of the same free-text prompt.

    Clients display a label separately when it isn't in the answer. Do not
    replace an explanation, a grounded choice or a confirmation with a label.
    Only a previously validated, explicit detail request reaches this helper.
    """
    if not text or spec["kind"] != "detail":
        return spec
    question = text.strip()
    # A Korean request for more detail is often polite and ends with a
    # period. A plain declarative explanation still needs its follow-up.
    if (not _visible(question, 200)
            or not re.fullmatch(r"[^.?!。！？…\n\r]{2,}(?:[?？]|(?:주세요|주실래요|주시겠어요|주시겠습니까|주십시오|부탁드립니다|실까요|시나요)[.。]?)", question)
            or not _overlap(question, spec["prompt"])):
        return spec
    return {**spec, "prompt": question}


def _overlap(left, right):
    # An exact source excerpt is not enough if the displayed option names a
    # different item. Allow spacing and Korean inflection in the visible label.
    a, b = (_key(s).replace(" ", "") for s in (left, right))
    if a in b or b in a:
        return min(len(a), len(b)) >= 2
    return any(w in b for w in re.findall(r"\w{2,}", _key(left)))


def validate(data, question, history, context):
    if not isinstance(data, dict) or set(data) != {"kind", "prompt", "open_prompt", "options"}:
        return None
    kind, options = data["kind"], data["options"]
    if (not _visible(data["prompt"], 200) or not _visible(data["open_prompt"], 200)
            or not isinstance(options, list) or kind not in ("choice", "confirm", "detail")):
        return None
    fallback = {"kind": "detail", "prompt": data["open_prompt"], "options": []}
    if kind == "detail":
        return fallback if options else {"kind": kind, "prompt": data["prompt"], "options": []}
    if not 2 <= len(options) <= (2 if kind == "confirm" else 4):
        return fallback
    # A single fragment, without a subject in recent dialogue, cannot
    # provide a grounded list even when profile facts happen to exist.
    if not history and len(re.findall(r"\w+", question)) <= 1:
        return fallback
    # After a correction, previously discussed examples cannot substantiate
    # user-specific options. Do not mine prior examples as new instructions.
    sources = [_key(question)]
    for pair in history:
        if illustrative(pair["question"]):
            sources = [_key(question)]
        else:
            sources.append(_key(pair["question"]))
    # A user's role alone must not produce business alternatives.
    if not illustrative(question):
        sources.extend(_key(item["text"]) for item in context
                       if item["source"] != "profile" and not illustrative(item["text"]))
    anchors, clean = set(), []
    for item in options:
        if not isinstance(item, dict) or set(item) != {"label", "hint", "anchor"}:
            return None
        if not _visible(item["label"], 56) or (item["hint"] != "" and not _visible(item["hint"], 110)):
            return None
        if not _anchored(item["anchor"], sources):
            return fallback
        if not _overlap(item["anchor"], item["label"] if kind == "choice" else data["prompt"]):
            return fallback
        anchors.add(_key(item["anchor"]))
        clean.append({"label": item["label"], "hint": item["hint"]})
    if not distinct_choices(item["label"] for item in clean) or (kind == "choice" and len(anchors) != len(clean)):
        return fallback
    return {"kind": kind, "prompt": data["prompt"], "options": clean}


def illustrative(text):
    # A conservative exclusion, never a signal for a particular workflow.
    return bool(re.search(
        r"예를\s*들(?:어|면|자면)|예시(?:로|야|일|입|인|였|라|만|를|에|\s|$)|"
        r"가정(?:해\s*보|한다면|하자|하고|일\s*뿐)|(?<![가-힣])가상의\s+|가상의?\s*(?:상황|사례|예시)|"
        r"테스트(?:\s*중|용으로)|시연용|연습용|\b(?:for example|hypothetically|as an example)\b",
        _key(text),
    ))


def propose(data, question, context):
    if illustrative(question):
        return None
    if not isinstance(data, dict) or set(data) != {"topic", "condition", "rule", "replaces"}:
        return None
    for name, limit in (("topic", 56), ("condition", 100), ("rule", 200)):
        if not _label(data[name], limit) or not safe_context(data[name]):
            return None
    if len(data["rule"]) < 4 or data["rule"] not in question:
        return None
    index = data["replaces"]
    if type(index) is not int or not 0 <= index <= len(context):
        return None
    if index and context[index-1]["source"] != "rule":
        return None
    return data

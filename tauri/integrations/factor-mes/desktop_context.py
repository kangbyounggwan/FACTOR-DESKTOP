"""Pure, request-local planning for general chat. No provider, I/O or saved state.

The client has already enforced the account, source and credential boundaries.
Plan against the complete permitted history, before shortening anything. Keep
the tool list and the evidence used to validate its response in lockstep.
"""
from __future__ import annotations

from dataclasses import dataclass
import re
import unicodedata

import desktop_questions
import desktop_tasks


# Closed speech acts only. An unknown, mixed or dependent request keeps the
# general menu. These tests never infer a business domain, choice or permission.
_SOCIAL = re.compile(
    r"(?:안녕(?:하세요|하십니까)?|반갑습니다|감사(?:합니다|해요)|고마워(?:요)?|"
    r"hello|hi|thanks|thank you|good (?:morning|evening|afternoon))[.!?~… ]*"
)
# Only veto the independent shortcut. A standing instruction in a prior
# user turn may apply even when the new request doesn't repeat any word.
_STANDING = re.compile(
    r"앞으로|이제부터|지금부터|항상|매번|어떤\s*질문에도|(?:이|이번)\s*대화에서|"
    r"(?:답변|대답|응답|번역)(?:은|는|할\s*때|마다)|"
    r"\b(?:always|from now on|for (?:this|the rest of this) (?:chat|conversation)|"
    r"(?:answer|respond|reply|translate) in)\b"
)
# An explicit operation AND supplied source are required. Without a source
# this might be a follow-up, a drafting task or a request for clarification.
_TRANSFORM = re.compile(
    r"(?:다음|아래|이)\s*(?:문장|문구|텍스트|글|표현|내용)(?:을|를|의)?\s*"
    r"(?:(?:[가-힣a-z]+어|정중한\s*(?:표현|말투)|존댓말|한\s*문장|한\s*줄)(?:로|으로)\s*|"
    r"(?:짧게|정중하게|간결하게|자연스럽게)\s*)?"
    r"(?:번역|요약|수정|다듬어|고쳐|바꿔|교정|줄여)(?:해)?\s*(?:줘요?|주세요)?"
    r"|(?:translate|summarize|rewrite|proofread)(?: (?:the )?(?:following|this))?(?: text| sentence)?"
    r"(?: (?:into?|to) [a-z]+)?"
)
# An instruction after the supplied text, or a reference to earlier work,
# makes this a normal multi-purpose request. Prefer a false negative here.
_DEPENDENT = re.compile(
    r"그리고|그다음|추가로|아울러|동시에|(?:하고|해서|한 뒤|하고 나서)\s+|"
    r"(?:저장|등록|기억|알림|예약|일정|앞으로|항상|기준으로|추가해|해 줘)|"
    r"(?:이전|방금|아까|앞서|위에서|그때|내가 말한)|"
    r"\b(?:and|also|then|previous|earlier|remember|always|save|schedule|remind)\b"
)
_SCENARIO_REPLY = re.compile(
    r"^(?:그|이|위|앞의|방금|아까)(?:\s*(?:거|것|사례|상황|경우|조건|가정|내용|대로|걸|건|렇게|걸로))|"
    r"^(?:that|those|the above|as before)\b"
)
# Kept in sync with the independent, first-person query in example-context.ts.
_PROFILE = re.compile(
    r"(?:(?:내|제|나의|저의|우리|로그인한(?:내|사용자의)?)"
    r"(?:소속|부서|직무|직책|팀|역할)(?:(?:와|과|및|·)(?:소속|부서|직무|직책|팀|역할))?"
    r"(?:이름|정보)?(?:은|는|이|가|을|를)?(?:뭐야|뭐지|뭔가요|어디야|어디지|어디인가요|"
    r"(?:알려|말해|보여)(?:줘요?|주세요))?|(?:what(?:is|'s)|show|tellme)my(?:department|team|role|jobtitle))"
)
_NEW_TOPIC = re.compile(r"^(?:새(?:로운)?\s*(?:주제|질문)|다른\s*(?:질문|주제)|new (?:topic|question))\s*[:：]\s*\S")
_EXACT = re.compile(
    r"원문|전문|그대로|통째|빠짐없이|전체|전부|모두|모든|누락|빠뜨리|"
    r"요약|번역|인용|다듬|재작성|다시\s*쓰|바꿔|건수|합[계산]|평균|누계|총[계량액]|"
    r"최[대소고저]|순위|정렬|몇\s*(?:개|건|줄|행)|"
    r"\b(?:verbatim|entire|exact|all|each|translate|summari[sz]e|rewrite|quote|sum|total|count|average|rank|sort)\b"
)
# Never cut a number, identifier or table cell at an arbitrary character.
DETAIL_BUDGET = 5600
OMITTED = "\n[…]\n"


@dataclass(frozen=True)
class Selection:
    tools: tuple[str, ...]
    example: bool = False
    direct: str = ""
    start: int = 0
    open_only: bool = False


def _key(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def personal_query(text: str) -> bool:
    return bool(_PROFILE.fullmatch(_key(text).replace(" ", "").rstrip(".?!…")))


def _transform(text: str) -> bool:
    parts = re.split(r"[.:：\n]", text, maxsplit=1)
    if len(parts) != 2 or not _TRANSFORM.fullmatch(_key(parts[0])):
        return False
    source = _key(parts[1])
    return bool(re.search(r"\w", source)) and not _DEPENDENT.search(source)


def select(question: str, history: list, references: list, *,
           clarify: bool, resuming: bool, use_context: bool) -> Selection:
    """Decide capabilities once. Default to the original set when unsure."""
    q = _key(question)
    current_example = desktop_questions.illustrative(question)
    start = 0
    prior_example = False
    for i, pair in enumerate(history):
        old = pair["question"]
        if desktop_questions.illustrative(old):
            prior_example = True
        elif _NEW_TOPIC.match(_key(old)) or (prior_example and personal_query(old)):
            start, prior_example = i, False
    if not resuming and not current_example:
        if _NEW_TOPIC.match(q):
            start, prior_example = len(history), False
        if personal_query(q):
            # A fresh profile question uses verified profile facts. With no
            # verified profile the preceding non-example dialogue can still help.
            known = any(r["source"] == "profile" for r in references)
            return Selection((), direct="profile", start=len(history) if known or prior_example else start)
        social = _SOCIAL.fullmatch(q) and not any(r["source"] == "rule" for r in references)
        transform = not references and not social and _transform(question)
        if social or transform:
            trigger = q.rstrip(".!?~… ")
            for t in history[start:]:
                prior = _key(t["question"])
                if _STANDING.search(prior) or (social and trigger in prior):
                    break
            else:
                return Selection((), direct="social" if social else "transform", start=len(history))
    example = current_example or (prior_example and (resuming or bool(_SCENARIO_REPLY.match(q))))
    ask = clarify and not resuming
    # With no referent a tiny fragment cannot ground a concrete action or
    # even satisfy the minimum length for a rule. The question remains open.
    if ask and not example and not history[start:] and not references and re.fullmatch(r"[^\W\d_]{1,3}[?!…]*", q):
        return Selection((desktop_questions.ASK,), start=start, open_only=True)

    names = [] if example else [desktop_tasks.NAME]
    if ask:
        names.append(desktop_questions.ASK)
    if use_context and (ask or resuming) and not (current_example or prior_example) and len(question.strip()) >= 4:
        names.append(desktop_questions.LEARN)
    return Selection(tuple(names), example, start=start, direct="isolated" if prior_example else "")


def references_for(selection: Selection, references: list) -> list:
    if selection.direct == "profile":
        return [r for r in references if r["source"] == "profile"]
    if selection.direct or selection.example:
        return []
    # In particular, do not renumber 'replaces' for memory edits.
    return references


_WORDS = re.compile(r"[^\W_]{2,}")
_VALUE = re.compile(r"[\d“”‘’「」]|(?:라고|으로)\s*(?:부르|정했|정하|바꿔)|정정")


def _features(normalized: str) -> set[str]:
    words = _WORDS.findall(normalized)
    keys = set()
    for word in words[:64]:
        keys.add(word[:48])
        if len(word) > 2 and "가" <= word[0] <= "힣":
            keys.add(word[:2])
    return keys


def _score(text: str, terms: set[str]) -> int:
    value = 2 if _VALUE.search(text) else 0
    if not terms:
        return value
    normalized = unicodedata.normalize("NFKC", text).casefold()
    # Every feature is a substring. A cheap negative check avoids building
    # a word set for each passage when looking for just a few details.
    if len(terms) <= 12 and not any(key in normalized for key in terms):
        return value
    return value + 8 * len(_features(normalized) & terms)


def _excerpt(text: str, limit: int, terms: set[str], scores: dict[str, int]) -> str:
    """Extract original passages in order, retaining edges and matching details."""
    if len(text) <= limit:
        return text
    # Use line/sentence boundaries where possible, then whitespace. Score
    # non-overlapping passages to keep a relevant middle ahead of boilerplate.
    width = min(240, max(48, limit // 6))
    pieces = []
    pos = 0
    while pos < len(text):
        end = min(len(text), pos + width)
        if end < len(text):
            floor = pos + width // 2
            stop = max(text.rfind("\n", floor, end), text.rfind(". ", floor, end))
            if stop < floor:
                stop = text.rfind(" ", floor, end)
            if stop >= floor:
                end = stop + 1
            else:
                # A long identifier with no safe break is a single passage.
                while end < len(text) and not text[end].isspace():
                    end += 1
        pieces.append(text[pos:end])
        pos = end
    ranked = []
    for i, s in enumerate(pieces):
        score = scores.get(s)
        if score is None:
            scores[s] = score = _score(s, terms)
        ranked.append((score, i))
    order = [0, len(pieces) - 1, *(i for _, i in sorted(ranked, reverse=True))]
    kept = set()
    room = limit - len(OMITTED)
    for i in order:
        size = len(pieces[i]) + len(OMITTED)
        if i not in kept and size <= room:
            kept.add(i)
            room -= size
    if not kept:
        # The only evidence may be an indivisible code or a whitespace-free
        # passage. Fall back to the permitted original, not an empty marker.
        return text
    result = []
    for i, s in enumerate(pieces):
        if i in kept:
            result.append(s)
        elif i == 0 or i - 1 in kept:
            result.append(OMITTED)
    return "".join(result).strip()


def window(history: list, question: str, resuming: bool) -> list:
    """Keep every permitted pair and prefer user wording over old answers.

    The input has its own hard wire limit. Do not substitute excerpts when
    the user explicitly needs the original or is answering a clarification.
    """
    if not history or resuming or _EXACT.search(_key(question)):
        return history
    total = sum(len(p["question"]) + len(p["answer"]) for p in history)
    if total <= DETAIL_BUDGET:
        return history
    terms = _features(_key(question))
    # Repeated passages in adjacent answers share scores only inside this
    # invocation. Never store user material on the graph or in a global LRU.
    scores = {}
    # Never trim user turns: corrections, example boundaries and choice
    # anchors can be anywhere. The soft limit yields to that evidence and to
    # a minimum per answer. The validated transport limit remains in force.
    minima = [min(400, len(p["answer"])) for p in history]
    remaining = max(0, DETAIL_BUDGET - sum(len(p["question"]) for p in history) - sum(minima))
    result = []
    for index in range(len(history) - 1, -1, -1):
        p = history[index]
        room = remaining + minima[index]
        answer = _excerpt(p["answer"], room, terms, scores)
        remaining = max(0, room - len(answer))
        result.append({"question": p["question"], "answer": answer})
    return list(reversed(result))

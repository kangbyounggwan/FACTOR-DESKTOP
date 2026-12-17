"""Shared turn policy. Only a server-owned, current offer can resolve a choice.

This module is independent of the model, network and persistence adapters.
The same code runs in the Desktop and enterprise chat backends.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence


def compact(value: str) -> str:
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def distinct_choices(items: Iterable[str], *, limit: int = 4) -> bool:
    """Reject ambiguous menus; do not truncate or silently renumber alternatives."""
    labels = list(items)
    if not 2 <= len(labels) <= limit:
        return False
    for label in labels:
        if not isinstance(label, str) or not compact(label) or len(label) > 350:
            return False
        if any(unicodedata.category(c) in {"Cc", "Cf", "Cs"} for c in label):
            return False
    return len({compact(v) for v in labels}) == len(labels)


_ENDING = re.compile(
    r"(?:으로|로|을|를|만|도|이)?(?:각각|다|모두|전부)?(?:좀)?"
    r"(?:조회|확인|비교|정리|선택|부탁|보여|알려|해|봐)?"
    r"(?:해|해봐|해줘|해주세요|해주실래요|해줄래|줘|주세요|줄래|볼래|봐|봐줘|할게|부탁해|부탁드립니다|입니다)?요?$"
)
_ORDINAL = re.compile(
    r"(?:(\d{1,2})번?|([첫두세네])번째|([첫둘셋넷])째)(?:항목|것|거)?"
)
_ALL = re.compile(
    r"(?:모든|전체)(?:항목|비용|구분)|(?:항목|비용)?(?:전부|전체|모두|다)"
)
_BOTH = re.compile(r"두(?:가지|개|항목|비용)(?:다|모두|전부)?|둘(?:다|모두|전부)")


def resolve_choice(
    question: str,
    options: Mapping[str, Sequence[str]],
    *,
    multiple: bool = False,
) -> tuple[str, ...]:
    """Return offered keys in display order. A different scope is never a selection.

    Each key maps to the displayed name followed by any trusted aliases. Selecting
    all is opt-in, e.g. valid for parallel reads but never for a yes/no decision.
    """
    if (
        not isinstance(question, str)
        or len(question) > 400
        or not 2 <= len(options) <= 12
    ):
        return ()
    names = {}
    for key, alternatives in options.items():
        if not alternatives or isinstance(alternatives, str):
            return ()
        for name in alternatives:
            if (
                not isinstance(name, str)
                or not (label := compact(name))
                or len(label) > 350
            ):
                return ()
            if names.setdefault(label, key) != key:
                return ()
    text = compact(question).strip("?!.,~")
    if not text:
        return ()
    if text in names:
        return (names[text],)
    text = re.sub(r"^(?:그럼|그러면|네(?!번째)|응)[,·]?", "", text)
    # Use literal names. Never evaluate a model-provided string as a pattern.
    matched = set()
    for label, key in names.items():
        if not text.startswith(label):
            continue
        rest = text[len(label) :]
        if _ENDING.fullmatch(rest):
            matched.add((key,))
        if multiple and (join := re.match(r"와|과|및|하고|랑|·|,", rest)):
            tail = rest[join.end() :]
            for other, key2 in names.items():
                if tail.startswith(other) and _ENDING.fullmatch(tail[len(other) :]):
                    matched.add(tuple(k for k in options if k in (key, key2)))
    if matched:
        return next(iter(matched)) if len(matched) == 1 else ()
    ordinal = _ORDINAL.match(text)
    if ordinal and _ENDING.fullmatch(text[ordinal.end() :]):
        number, order, sequence = ordinal.groups()
        index = (
            int(number) - 1
            if number
            else ("첫두세네".index(order) if order else "첫둘셋넷".index(sequence))
        )
        if (
            multiple
            and index == len(options)
            and choices_for_display(options, multiple=True)
        ):
            # The last visible button selects all. Preserve its displayed ordinal.
            return tuple(options)
        return (tuple(options)[index],) if 0 <= index < len(options) else ()
    if multiple:
        for pattern in (_ALL, _BOTH) if len(options) == 2 else (_ALL,):
            item = pattern.match(text)
            if item and _ENDING.fullmatch(text[item.end() :]):
                return tuple(options)
    return ()


def choices_for_display(
    options: Mapping[str, Sequence[str]], *, multiple: bool = False
) -> list[str]:
    if len(options) < 2 or any(
        not names or isinstance(names, str) for names in options.values()
    ):
        return []
    labels = [aliases[0] for aliases in options.values()]
    if multiple:
        labels.append("둘 다" if len(labels) == 2 else "전체")
    if not distinct_choices(labels):
        return []
    return labels

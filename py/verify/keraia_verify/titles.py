# SPDX-License-Identifier: Apache-2.0
"""Titles: notices in them, and whether two are the same (B.4)."""

import re
from functools import lru_cache
from typing import NamedTuple

from .biblio import distance, plain, words
from .data import constant
from .pattern import named, pattern

_BREAK = pattern(r"<br\s*\/?>", "gi")
_DIVIDER = pattern(r"(?<=[:?!.])\s+|(?<=[:：])(?=\p{L})|\s+[-–—]+\s+|—|\s+(?=[(\[])", "gu")
_COUNTED = pattern(r"^(?:and|und|et)(?:[ivx]+|\d+)$")
_DIGIT = pattern(r"\p{N}", "gu")
_ENDING = pattern(r"(?:tion|ment|ness|ity|ing|ed)$")
_SPELLING = [(pattern(source, "g"), by) for source, by in (("[ao]e", "e"), ("ou(?=r)", "o"), ("ph", "f"), ("z", "s"), ("re$", "er"))]
_TURNED = pattern(r"^(\d{1,3})([a-z]{1,2})$")
_DOUBLE = pattern(r"(.)\1", "g")
MOST_CELLS = 25_000_000


class Compared(NamedTuple):
    status: str
    changed: tuple = ()
    unclear: bool = False

    @property
    def rank(self) -> int:
        return constant("registry.title.RANK")[self.status]


def _notices() -> list:
    return [(effect, pattern(value["pattern"], value["flags"])) for effect, value in constant("registry.title.NOTICES")]


def bare(text: str) -> str:
    return plain(_BREAK.replace(text, ": "))


def notice(text: str) -> str | None:
    """The effect of a notice in a title."""
    text = bare(text)
    return next((effect for effect, notice in _notices() if notice.test(text)), None)


@lru_cache(20000)
def title(text: str) -> str:
    text = bare(text)
    while True:
        before = text
        for _, notice in _notices():
            text = notice.replace(text)
        if text == before:
            return text


def core(text: str) -> str:
    """A title without the language that it was translated from and without the edition."""
    return named("registry.title.EDITION").replace(named("registry.title.TRANSLATED").replace(title(text)))


def telling(found) -> bool:
    return len(found) >= 4 or len("".join(found)) >= 20


def _is_part(found: tuple, whole: str) -> bool:
    if not telling(found):
        return False
    pieces, joined = _DIVIDER.split(whole), "".join(found)
    for cut in range(1, len(pieces)):
        front, back = words(" ".join(pieces[:cut])), words(" ".join(pieces[cut:]))
        if joined == "".join(front) and not named("registry.title.REPLY").test(" ".join(back)):
            return True
        if joined == "".join(back) and not named("registry.title.ABOUT").test(" ".join(front)):
            return True
    return False


def _is_garbled(claimed: tuple, registered: str) -> bool:
    """Whether the registry lost some characters of the same title."""
    parts = re.split("\uFFFD+", registered)
    return 2 <= len(parts) <= 9 and re.fullmatch(".{1,2}".join(re.escape("".join(words(part))) for part in parts), "".join(claimed), re.S) is not None


def _has_holes(claimed: tuple, registered: str) -> bool:
    """Whether only formulas are missing that the registry left out."""
    parts = registered.split("\u2026")
    return 2 <= len(parts) <= 4 and re.fullmatch(".{1,40}".join(re.escape("".join(words(part))) for part in parts), "".join(claimed), re.S) is not None


def _is_equal(left: list, right: list) -> bool:
    one, two = "".join(left), "".join(right)
    return one == two or _turned(one) == _turned(two)


def _turned(text: str) -> str:
    return _TURNED.replace(text, lambda found: found.group(2) + found.group(1))


def _differences(one: tuple, two: tuple) -> tuple:
    """The words that are kept, and what stands between them on both sides."""
    if len(one) * len(two) > MOST_CELLS:
        raise MemoryError("titles that are too long to compare")
    table = [[0] * (len(two) + 1) for _ in range(len(one) + 1)]
    for at in range(len(one) - 1, -1, -1):
        for to in range(len(two) - 1, -1, -1):
            table[at][to] = table[at + 1][to + 1] + 1 if one[at] == two[to] else max(table[at + 1][to], table[at][to + 1])
    found, left, right, kept, at, to = [], [], [], 0, 0, 0

    def close() -> None:
        if not _is_equal(left, right):
            found.append((tuple(left), tuple(right)))
        left.clear()
        right.clear()
    while at < len(one) or to < len(two):
        if at < len(one) and to < len(two) and one[at] == two[to]:
            close()
            kept, at, to = kept + 1, at + 1, to + 1
        elif to == len(two) or (at < len(one) and table[at + 1][to] >= table[at][to + 1]):
            left.append(one[at])
            at += 1
        else:
            right.append(two[to])
            to += 1
    close()
    return kept, found


def _spelled(text: str) -> str:
    for source, by in _SPELLING:
        text = source.replace(text, by)
    return _DOUBLE.replace(text, lambda found: found.group(1))


def _judge(left: tuple, right: tuple) -> str:
    articles = constant("registry.title.ARTICLES")
    one, two = ("".join(word for word in side if word not in articles) for side in (left, right))
    if one == two:
        return "slip"
    if not two and _COUNTED.test(one):
        return "unclear"
    if min(len(one), len(two)) < 5 or _DIGIT.words(one) != _DIGIT.words(two):
        return "word"
    one, two = _spelled(one), _spelled(two)
    if one == two:
        return "slip"
    if distance(one, two) > (1 if min(len(one), len(two)) < 9 else 2):
        return "word"
    return "slip" if one[:5] == two[:5] else "unclear"


def _bare_words(text: str) -> tuple:
    found = " ".join(words(named("registry.title.PART").replace(core(text))))
    found = named("registry.title.DAY_FIRST").replace(found, lambda date: f"{date.group(2)} {date.group(1)}")
    return tuple(named("registry.title.MONTH_FIRST").replace(found, lambda date: f"{date.group(1)} {date.group(2)}").split())


def share_words(one, two) -> bool:
    """Two lists have at least two long words in common, and half of those of the smaller one."""
    one, two = ({word for word in side if len(word) > 3} for side in (one, two))
    common = len(one & two)
    return common >= 2 and 2 * common >= min(len(one), len(two))


@lru_cache(20000)
def compare(claimed: str, registered: str) -> Compared:
    first, second = title(claimed), title(named("registry.title.HOLE").replace(registered, " \u2026 "))
    one, two = _bare_words(first), _bare_words(second)
    if not one or not two:
        return Compared("unknown")
    if "".join(one) == "".join(two) or _is_garbled(one, second):
        return Compared("same")
    if (telling(two) and _has_holes(one, second)) or _is_part(one, second) or _is_part(two, first):
        return Compared("variant")
    kept, changed = _differences(one, two)
    if not changed:
        return Compared("same")
    judged = [_judge(*pair) for pair in changed]
    longer = max(len(one), len(two))
    if len(changed) <= 3 and all(found == "slip" for found in judged):
        status = "variant"
    elif longer >= 4 and 10 * kept >= 6 * longer and share_words(one, two):
        status = "close"
    else:
        status = "different"
    return Compared(status, tuple(changed), status == "close" and "word" not in judged)


def best_of(claimed: str | None, registered) -> Compared:
    """The best result against several titles."""
    found = [compare(claimed or "", other) for other in registered]
    return min(found, key=lambda result: (result.rank, len(result.changed)), default=Compared("unknown"))


def is_english(text: str) -> bool:
    found = words(text)
    known, foreign = (sum(word in constant(f"registry.title.{name}") for word in found) for name in ("ENGLISH", "FOREIGN"))
    return known > foreign or (foreign == 0 and text.isascii() and any(_ENDING.test(word) for word in found))

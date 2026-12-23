# SPDX-License-Identifier: Apache-2.0
"""Places of publication (B.6)."""

from .biblio import WORD, foldr, plain
from .data import constant
from .pattern import pattern

_SMALL_WORDS = ("of", "the", "and", "for", "in", "on")
_NUMBER = pattern(r"^\d+(?:st|nd|rd|th)?$")
_ACRONYM = pattern(r"\b\p{Lu}[\p{L}&]*\p{Lu}\b", "gu")
_ELSEWHERE = pattern(r"workshop|\bw$|tutorial|demo|findings|under review|submi", "i")


def _words(venue: str) -> list:
    return WORD.words(foldr(plain(venue)))


def series(venue: str) -> str | None:
    text = " ".join(_words(venue))
    return next((name for name, value in constant("registry.venues.SERIES") if pattern(value["pattern"], value["flags"]).test(text)), None)


def _short_for(short: str, word: str) -> bool:
    letters = iter(word)
    return short[:1] == word[:1] and all(letter in letters for letter in short)


def _stand_in(short: list, long: list) -> bool:
    """Every word stands in the longer list in this order, perhaps abbreviated."""
    rest = iter(long)
    return all(any(_short_for(word, other) or _short_for(other, word) for other in rest) for word in short)


def _same_words(one: list, two: list) -> bool:
    short, long = (one, two) if len(one) <= len(two) else (two, one)
    return 2 * len(short) > len(long) and _stand_in(short, long)


def is_journal(name: str, venue: str) -> bool:
    """Whether a journal with this name is the one that a venue names."""
    one, two = _words(name), _words(venue)
    if one == two or (len(two) == 1 and two[0] == "".join(word[0] for word in one if word not in _SMALL_WORDS)):
        return True
    filler = constant("registry.venues.FILLER")
    one, two = ([word for word in side if word not in filler] for side in (one, two))
    return 2 <= len(one) <= len(two) and _stand_in(one, two)


def same_venue(one: str, two: str) -> bool:
    known = series(one), series(two)
    if all(known):
        return known[0] == known[1]
    filler = constant("registry.venues.FILLER")
    left, right = ([word for word in _words(venue) if word not in filler and not _NUMBER.test(word)] for venue in (one, two))
    if not left or not right:
        return True
    for venue, others in ((one, right), (two, left)):
        initials = "".join(word[0] for word in others)
        for name in map(foldr, _ACRONYM.words(plain(venue))):
            if len(name) >= 3 and name not in filler and (name in others or name in initials):
                return True
    return _same_words(left, right)


def in_dblp(venue: str | None) -> bool:
    return bool(venue) and series(venue) not in (None, "arxiv", "jmlr") and not _ELSEWHERE.test(venue)

# SPDX-License-Identifier: Apache-2.0
"""Cuts inside words (A.1) and the places of anchors and values in a text (A.5)."""

from functools import lru_cache

from . import numbers
from .data import constant
from .pattern import named
from .uni import collapse, is_class, is_word, tidy

_HYPHENS = "-\u2010\u2011'\u2019"


class Cuts:
    """Which cuts of a text would divide a word or a number."""

    def __init__(self, text: str, compounds: bool = True):
        self.text, self.compounds = text, compounds
        self._numbers = [(token.begin, token.to) for token in numbers.read(text)[0]]
        self._begins = {begin for begin, _ in self._numbers}

    def inside(self, at: int) -> bool:
        text = self.text
        if at <= 0 or at >= len(text):
            return False
        before, behind = text[at - 1], text[at]
        if is_class(behind, "M"):
            return True
        if at not in self._begins and any(begin < at < to for begin, to in self._numbers):
            return True
        unspaced = named("document.text.UNSPACED")
        if not (before.isascii() and behind.isascii()) and (unspaced.test(before) or unspaced.test(behind)):
            return False
        if is_word(before) and is_word(behind):
            return True
        return self.compounds and (self._joiner(at) or self._joiner(at - 1))

    def _joiner(self, at: int) -> bool:
        """A sign that holds two parts of a word or a number together."""
        text = self.text
        if at < 1 or at + 1 >= len(text):
            return False
        before, sign, behind = text[at - 1], text[at], text[at + 1]
        if sign in ".,":
            return is_class(before, "Nd") and is_class(behind, "Nd")
        return sign in _HYPHENS and is_word(before) and is_word(behind)


@lru_cache(1024)
def cuts(text: str, compounds: bool = True) -> Cuts:
    return Cuts(text, compounds)


def inside(text: str, at: int) -> bool:
    return cuts(text).inside(at)


def occurrences(text: str, part: str, begin: int = 0):
    """Every place of a part, overlapping ones too."""
    at = text.find(part, begin)
    while at >= 0:
        yield at
        at = text.find(part, at + 1)


def parts_of(anchor: dict) -> list:
    return [tidy(anchor["exact"])] if "exact" in anchor else [tidy(anchor["start"]), tidy(anchor["end"])]


def locate(text: str, anchor: dict):
    """The span (start, end) of an anchor, or the reason why it has none."""
    parts = parts_of(anchor)
    if any(len(part) < constant("document.anchor.MIN_CHARS") and part.count(" ") < constant("document.anchor.MIN_WORDS") - 1 for part in parts):
        return "anchor_too_short"
    flat, offsets = collapse(text)
    found = []
    for at in occurrences(flat, parts[0]):
        found.append(at)
        if len(found) > 1:
            return "anchor_ambiguous"
    if not found:
        return "anchor_not_found"
    first, last = found[0], found[0] + len(parts[0])
    borders = [offsets[first], offsets[last - 1] + 1]
    if len(parts) == 2:
        second = flat.find(parts[1], last)
        if second < 0:
            return "anchor_not_found"
        borders += [offsets[second], offsets[second + len(parts[1]) - 1] + 1]
    if any(inside(text, border) for border in borders):
        return "anchor_splits_word"
    return borders[0], borders[-1]


def locate_value(text: str, tokens, value: str, within=None):
    """The span of a number that stands in the text as a whole, or a reason."""
    wanted = tidy(value)
    counted = [token for token in tokens if token.text[0] in "-0123456789.^_" or numbers.value(token.text) is not None]
    if not any(is_class(char, "N") for char in wanted) and not any(tidy(text[token.begin:token.to]) == wanted for token in counted):
        return "not_a_number"
    begin, end = 0, len(text)
    if within is not None:
        place = locate(text, within)
        if isinstance(place, str):
            return place
        begin, end = place
    flat, offsets = collapse(text[begin:end])
    whole, seen = [], False
    for at in occurrences(flat, wanted) if wanted else ():
        seen = True
        start, stop = begin + offsets[at], begin + offsets[at + len(wanted) - 1] + 1
        if _is_whole(text, counted, start, stop):
            whole.append((start, stop))
            if len(whole) > 1:
                return "anchor_ambiguous"
    if whole:
        return whole[0]
    return "incomplete_number" if seen else "anchor_not_found"


def _is_whole(text: str, counted: list, start: int, stop: int) -> bool:
    held = [token for token in counted if token.begin >= start and token.to <= stop]
    if not held or held[0].begin != start or held[-1].to != stop or inside(text, start) or inside(text, stop):
        return False
    connector = named("document.value.CONNECTOR")
    return all(connector.test(tidy(text[one.to:two.begin])) for one, two in zip(held, held[1:]))

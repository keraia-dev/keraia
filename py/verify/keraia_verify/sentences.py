# SPDX-License-Identifier: Apache-2.0
"""Whole sentences: whether a range of a text was cut, and how many sentences a text has (A.5)."""

import re

from .data import constant
from .pattern import listed, named, pattern
from .uni import SPACES, is_class, tidy

# The small letters of the script Georgian, which `unicode.json` does not list. That language uses no others, so they say nothing about a beginning.
GEORGIAN = "\u10d0-\u10fa\u10fd-\u10ff\u2d00-\u2d25\u2d27\u2d2d"
_GEORGIAN = re.compile(f"[{GEORGIAN}]")
_TAIL = pattern(r"[\s.:\u2013\u2014-]+$", "u")
_NOTHING = {"pages": [], "sections": []}


def _small(char: str) -> bool:
    return is_class(char, "Ll") and not _GEORGIAN.match(char)


def _count(name: str, text: str) -> int:
    return len(named(f"document.whole.{name}").all(text))


class Sentences:
    """The sentences of one text with its structure."""

    def __init__(self, text: str, structure: dict | None = None):
        self.text, self.structure, self.reach = text, structure or _NOTHING, constant("document.whole.REACH")

    def _behind(self, at: int) -> int:
        """The position behind the last code point before `at` that is no space."""
        while at > 0 and self.text[at - 1] in SPACES:
            at -= 1
        return at

    def _next(self, at: int) -> int:
        while at < len(self.text) and self.text[at] in SPACES:
            at += 1
        return at

    def _empty_line(self, start: int, end: int) -> bool:
        return self.text.count("\n", start, end) >= 2

    def ends(self, at: int) -> bool:
        """Whether a sentence certainly ends before `at`."""
        text, before = self.text, self.text[max(0, at - self.reach):at]
        for name in ("NOTES_BEFORE", "CLOSERS"):
            before = named(f"document.whole.{name}").replace(before)
        if not named("document.whole.STOP").test(before) or any(unsure.test(before) for unsure in listed("document.whole.UNSURE")):
            return False
        if at < len(text) and text[at] not in SPACES and not named("document.whole.WIDE_STOP").test(before):
            return False
        following = self._next(at)
        if following == len(text):
            return True
        return not _small(text[following]) and (not is_class(text[following], "Nd") or self._empty_line(at, following))

    def title(self, at: int) -> bool:
        """Whether the text from the beginning of a section to `at` is its label."""
        def bare(text: str) -> str:
            return _TAIL.replace(tidy(text))
        for section in self.structure["sections"]:
            start, label = section["start"], section["label"]
            size = len(label) + sum(char > "\uFFFF" for char in label)
            if start < at <= start + 2 * size + self.reach and bare(self.text[start:at]) == bare(label):
                return True
        return False

    def _settled(self, at: int, start: int) -> bool:
        """Whether the paragraphs before a beginning are whole ones."""
        pages = self.structure["pages"]
        page = next((number for number, (first, last) in enumerate(pages) if first <= start < last), 0)
        limit, end = max(pages[page - 1][0] if page else 0, start - constant("document.whole.FAR")), at
        while end > limit:
            if self.title(end):
                return True
            if not self.ends(end):
                return False
            begin = self._paragraph(end)
            if _small(self.text[begin]):
                return True
            end = self._behind(begin)
        return True

    def _paragraph(self, end: int) -> int:
        """The first code point of the paragraph that ends at `end`."""
        at = end
        while True:
            at = self.text.rfind("\n", 0, at)
            if at < 0:
                return self._next(0)
            begin = self._behind(at + 1)
            if self._empty_line(begin, at + 1):
                return self._next(at + 1)
            at = begin

    def whole(self, start: int, end: int) -> bool:
        """Whether a range certainly consists of whole sentences."""
        text = self.text
        start, end = self._next(start), self._behind(end)
        if start >= end:
            return False
        inner = text[start:end]
        if _count("QUOTING", inner) % 2 or _count("OPENING", inner) != _count("CLOSING", inner):
            return False
        notes = named("document.whole.NOTES_AFTER").search(text[end:end + self.reach])
        if not self.ends(end + (notes.end() if notes else 0)) or _small(text[start]):
            return False
        before = self._behind(start)
        if before == 0 or any(section["start"] == start for section in self.structure["sections"]) or self.title(before):
            return True
        return self.ends(before) and (not self._empty_line(before, start) or self._settled(before, start))


def count(text: str) -> int:
    """How many sentences end in a text."""
    stop, closers, label = (named(f"document.whole.{name}") for name in ("STOP", "CLOSERS", "LABEL"))
    of, reach, found = Sentences(text), constant("document.whole.REACH"), 0
    for at, char in enumerate(text):
        if (stop.test(char) or closers.test(char)) and not (at + 1 < len(text) and closers.test(text[at + 1])):
            found += of.ends(at + 1) or label.test(text[max(0, at - reach):at + 1])
    return found


def points_back(quote: str) -> bool:
    """Whether a quotation begins with a word that means something in a sentence before it."""
    return named("document.whole.POINTS_BACK").test(tidy(quote))

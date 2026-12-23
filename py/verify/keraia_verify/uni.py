# SPDX-License-Identifier: Apache-2.0
"""Characters: classes and forms of Unicode 17.0, whitespace, `fold`, and cuts inside words (Annex A.1)."""

import unicodedata
from bisect import bisect_right
from functools import cache

from .data import ranges, table

VERSION = "17.0"
OLD = tuple(int(part) for part in unicodedata.unidata_version.split(".")[:2]) < (17, 0)


class UnknownCharacter(Exception):
    """The Unicode data of this Python is older than the format and does not know a character. The step cannot be done here."""


@cache
def of_class(name: str) -> tuple:
    """Ranges of a class: `L`, `Nd`, `Script=Latin`."""
    classes = table("unicode.json")["classes"]
    if name in classes:
        return ranges(classes[name])
    if name == "Zl":
        return ((0x2028, 0x2028),)
    if name == "Zp":
        return ((0x2029, 0x2029),)
    if name.startswith("Script="):
        return _script(name[7:])
    raise KeyError(name)


def _script(name: str) -> tuple:
    """A script that the published table lacks. The names of the characters say it; common and inherited ones do not count."""
    word, shared = name.upper(), of_class("Script=Common") + of_class("Script=Inherited")
    found, points = [], (point for first, last in of_class("L") + of_class("M") + of_class("N") for point in range(first, last + 1))
    for point in sorted(points):
        if word in unicodedata.name(chr(point), "").split() and not any(first <= point <= last for first, last in shared):
            if found and found[-1][1] == point - 1:
                found[-1][1] = point
            else:
                found.append([point, point])
    return tuple((first, last) for first, last in found)


@cache
def _starts(name: str):
    pairs = sorted(of_class(name))
    return [first for first, _ in pairs], [last for _, last in pairs]


@cache
def is_class(char: str, name: str) -> bool:
    starts, ends = _starts(name)
    at = bisect_right(starts, ord(char)) - 1
    return at >= 0 and ord(char) <= ends[at]


def in_ranges(char: str, pairs: tuple) -> bool:
    return any(first <= ord(char) <= last for first, last in pairs)


SPACES = frozenset(chr(first + step) for first, last in ranges(table("unicode.json")["whitespace"]) for step in range(last - first + 1))
_STRIP = "".join(sorted(SPACES))


def _known(text: str) -> None:
    if OLD and not text.isascii():
        for char in text:
            if ord(char) > 0x36F and unicodedata.category(char) == "Cn" and not is_class(char, "Cn"):
                raise UnknownCharacter(f"U+{ord(char):04X}")


def nfc(text: str) -> str:
    if text.isascii():
        return text
    _known(text)
    return unicodedata.normalize("NFC", text)


def nfkd(text: str) -> str:
    if text.isascii():
        return text
    _known(text)
    return unicodedata.normalize("NFKD", text)


def is_nfc(text: str) -> bool:
    return nfc(text) == text


def collapse(text: str) -> tuple:
    """Every run of whitespace as one U+0020, and the offset in `text` of each code point that stayed."""
    kept, offsets, space = [], [], False
    for at, char in enumerate(text):
        if char in SPACES:
            if space:
                continue
            space, char = True, " "
        else:
            space = False
        kept.append(char)
        offsets.append(at)
    return "".join(kept), offsets


def tidy(text: str) -> str:
    return collapse(nfc(text))[0].strip(" ")


def strip(text: str) -> str:
    return text.strip(_STRIP)


@cache
def _folding():
    data = table("fold.json")
    mapping = {}
    for char, points in data["map"].items():
        for first, last in ranges(points):
            for point in range(first, last + 1):
                mapping[point] = char
    for first, last in ranges(data["objects"]):
        for point in range(first, last + 1):
            mapping[point] = "\uFFFC"
    return mapping


@cache
def _fold_char(char: str) -> str:
    found = _folding().get(ord(char))
    if found is not None:
        return found
    if ord(char) > 0xFFFF:
        return "\u01BB" if is_class(char, "L") else "\uFFFC"
    return char


def fold(text: str) -> str:
    """One UTF-16 unit for every code point, so offsets stay."""
    if text.isascii() and text.isprintable():
        return text
    return "".join(_fold_char(char) for char in text)


def is_letter(char: str) -> bool:
    return is_class(char, "L")


def is_word(char: str) -> bool:
    return is_class(char, "L") or is_class(char, "M") or is_class(char, "N")

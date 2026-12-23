# SPDX-License-Identifier: Apache-2.0
"""What a typed sentence must not look like: citations, quotation marks, signs of a check (A.6)."""

import re
from functools import cache

from .data import constant, ranges, table
from .pattern import listed, named, pattern
from .places import cuts, occurrences
from .uni import SPACES, collapse, fold, in_ranges, is_class, is_letter, nfc, tidy

OBJECT = "\uFFFC"
_DOUBLES = re.compile("<<|>>|,,")
_AND = pattern(r"\s+(?:and|&)\s+", "gu")
_INITIALS = pattern(r"^(?:\p{Lu}\.\s?)+", "u")
_NO_KEY = pattern(r"[^\p{L}\p{N}-]+", "gu")
_OPEN = {")": "(", "]": "[", "}": "{"}


def _ordered(found: list) -> list:
    return sorted(found, key=lambda entry: (entry[1], -entry[2]))


def mask(sentence: str, glossary) -> str:
    """The sentence with every term of the glossary replaced, code point for code point."""
    flat, offsets = collapse(sentence)
    out, border = list(sentence), cuts(sentence, False)

    def free(at: int) -> bool:
        return at in (0, len(sentence)) or sentence[at - 1] in SPACES or sentence[at] in SPACES or not border.inside(at)
    for term in glossary:
        term = tidy(term)
        for at in occurrences(flat, term) if term else ():
            start, end = offsets[at], offsets[at + len(term) - 1] + 1
            if free(start) and free(end):
                out[start:end] = OBJECT * (end - start)
    return "".join(out)


@cache
def key(name: str) -> str:
    plain = fold(nfc(name)).lower()
    for sign in "'\u2019.":
        plain = plain.replace(sign, "")
    return _NO_KEY.replace(plain, " ").strip(" ")


def citations(sentence: str, authors, authorial: bool = False) -> list:
    text, keys = fold(sentence), {found for found in map(key, authors) if found}
    shapes = listed("document.lint.CITATION_SHAPES") + (listed("document.lint.NAMED_WORKS") if authorial else ())
    found = [("citation_like", match.start(), match.end()) for shape in shapes for match in shape.all(text)]
    for match in named("document.lint.AUTHOR_GROUP").all(text):
        before = key(text[max(0, match.start() - constant("document.lint.LONGEST_NAME")):match.start()])
        if not any(before == name or before.endswith(" " + name) for name in keys):
            found.append(("foreign_author", match.start(), match.end()))
    for shape in listed("document.lint.ATTRIBUTIONS"):
        for match in shape.all(text):
            persons = [key(_INITIALS.replace(person)) for person in _AND.split(match["who"])]
            if not all(any(name == person or name.endswith(" " + person) for name in keys) for person in persons):
                found.append(("foreign_author", match.start(), match.end()))
    stack = []
    for at, char in enumerate(text):
        if char in "([{":
            stack.append((char, at))
        elif char in ")]}" and (not stack or stack.pop()[0] != _OPEN[char]):
            found.append(("unbalanced_bracket", at, at + 1))
    found.extend(("unbalanced_bracket", at, at + 1) for _, at in stack)
    return _ordered(found)


def _letters(text: str, at: int, step: int) -> str:
    run = ""
    while 0 <= at < len(text) and is_letter(text[at]):
        run = run + text[at] if step > 0 else text[at] + run
        at += step
    return run


def quotations(sentence: str, english: bool) -> list:
    quotes, primes = constant("document.lint.QUOTES"), constant("document.lint.PRIMES")
    marks = constant("document.lint.APOSTROPHES")
    found, possessive = [], False

    def char(at: int) -> str:
        return sentence[at] if 0 <= at < len(sentence) else ""

    def letter(at: int) -> bool:
        return bool(char(at)) and is_letter(char(at))

    def wordlike(at: int) -> bool:
        return letter(at) or (bool(char(at)) and is_class(char(at), "N"))
    for at, sign in enumerate(sentence):
        if sign in quotes:
            found.append(("quotation_mark", at, at + 1))
        elif sign in primes:
            single = letter(at - 1) and not wordlike(at - 2)
            fits = bool(char(at - 1)) and (is_class(char(at - 1), "N") or char(at - 1) == ")" or char(at - 1) in primes or single)
            if letter(at + 1) or not fits:
                found.append(("quotation_mark", at, at + 1))
        elif (sign == "\u226a" and letter(at + 1)) or (sign == "\u226b" and letter(at - 1)):
            found.append(("quotation_mark", at, at + 1))
        elif sign in marks:
            if letter(at - 1) and letter(at + 1):
                before, behind = _letters(sentence, at - 1, -1), _letters(sentence, at + 1, 1)
                if not english or named("document.lint.CONTRACTED").test(behind) or named("document.lint.PREFIX").test(before):
                    continue
            if wordlike(at - 1) and char(at + 1) == "s" and not wordlike(at + 2):
                continue
            if char(at - 1) and char(at - 1) in "sS" and not wordlike(at + 1) and not possessive:
                possessive = True
                continue
            found.append(("stray_apostrophe", at, at + 1))
    found.extend(("quotation_mark", match.start(), match.end()) for match in _DOUBLES.finditer(sentence))
    text = fold(sentence)
    found.extend(("quotation_mark", match.start(), match.end()) for shape in listed("document.lint.SET_OFF") for match in shape.all(text))
    return _ordered(found)


@cache
def _typable() -> tuple:
    return ranges(table("unicode.json")["typable"]), ranges(table("fold.json")["kept"])


def glyphs(piece: str, english: bool) -> list:
    status, invisible = constant("document.lint.STATUS"), named("document.lint.INVISIBLE")
    typable, kept = _typable()
    narrow, sign = named("document.lint.NARROW"), named("document.lint.LETTER_SIGN")
    text = fold(piece)
    found = [("status_glyph", match.start(), match.end()) for shape in listed("document.lint.MARKS") for match in shape.all(text)]
    for at, char in enumerate(piece):
        if char in status or (not english and is_class(char, "Emoji_Presentation")):
            found.append(("status_glyph", at, at + 1))
        elif invisible.test(char) or (narrow.test(char) and 0 < at < len(piece) - 1 and is_letter(piece[at - 1]) and is_letter(piece[at + 1])):
            found.append(("control_character", at, at + 1))
        elif not in_ranges(char, typable) if english else sign.test(char) and not in_ranges(char, kept):
            found.append(("unsupported_character", at, at + 1))
    if not english:
        other = named("document.lint.OTHER_SCRIPT")
        for match in pattern(r"[\p{L}\p{M}]+", "gu").all(piece):
            if any(is_class(char, "Script=Latin") and is_letter(char) for char in match[0]) and any(other.test(char) for char in match[0]):
                found.append(("mixed_scripts", match.start(), match.end()))
    return _ordered(found)

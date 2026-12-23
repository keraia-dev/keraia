# SPDX-License-Identifier: Apache-2.0
"""Characters in LaTeX and BibTeX: `unicode-latex@1` (C.2)."""

from functools import cache

from .data import constant, ranges, table
from .pattern import pattern
from .uni import in_ranges, nfc

_SPACES = frozenset("\t\n\x0b\x0c\r \x85\u2028\u2029")
_GLYPH = pattern(r"""^\\(?:[a-zA-Z]|[`'^"~=.]\{)""")
_BRACES = {"{": "\\textbraceleft{}", "}": "\\textbraceright{}"}


@cache
def _table() -> dict:
    return table("latex.json")["table"]


@cache
def _marks() -> tuple:
    return ranges(table("latex.json")["accents"])


def _is_letter(char: str) -> bool:
    return char.isascii() and char.isalpha()


def _pieces(text: str, missing: set | None):
    """The commands of a text, each with whether it is one of the pieces 2 to 4."""
    text, pairs, accents = nfc(text), constant("document.latex.LIGATURES"), constant("document.latex.ACCENTS")
    at, before = 0, ""
    while at < len(text):
        char = text[at]
        if char in _SPACES:
            while at < len(text) and text[at] in _SPACES:
                at += 1
            before = " "
            yield " ", False
            continue
        if before + char in pairs:
            yield "{\\kern0pt}", False
        at += 1
        if _is_letter(char) and at < len(text) and text[at] in accents:
            piece = {"i": "\\i", "j": "\\j"}.get(char, char)
            while at < len(text) and text[at] in accents:
                piece = f"\\{accents[text[at]]}{{{piece}}}"
                at += 1
            before = text[at - 1]
            yield piece, True
            continue
        before = char
        if char in _table():
            yield _table()[char], True
        elif not " " <= char <= "~":
            if missing is not None:
                missing.add(char)
            yield f"\\keraiaU{{{ord(char):04X}}}", True
        else:
            yield char, False


def tex(text: str, missing: set | None = None) -> str:
    return "".join(piece for piece, _ in _pieces(text, missing))


def texb(text: str, missing: set | None = None) -> str:
    """For BibTeX, which counts braces and looks into commands."""
    out = []
    for piece, is_glyph in _pieces(text, missing):
        if piece in ("\\{", "\\}"):
            out.append("{" + _BRACES[piece[1]] + "}")
        else:
            out.append(f"{{{piece}}}" if is_glyph and _GLYPH.test(piece) else piece)
    return "".join(out)


def quoted(text: str, missing: set | None = None) -> str:
    return f"\\textquotedblleft{{}}{tex(text, missing)}\\textquotedblright{{}}"


def has_fallback(text: str) -> bool:
    """Whether a text has a character without a command: the flag `glyph_fallback` (A.10)."""
    if text.isascii():
        return False
    carries = False  # an ASCII letter, with marks behind it or without
    for char in nfc(text):
        if carries and in_ranges(char, _marks()):
            continue
        carries = _is_letter(char)
        if not char.isascii() and char not in "\x85\u2028\u2029" and char not in _table():
            return True
    return False

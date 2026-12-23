# SPDX-License-Identifier: Apache-2.0
"""The grammar `cm@1` of a claim as it was typed (A.3)."""

import re
from typing import NamedTuple

from .data import constant
from .pattern import named
from .uni import SPACES, is_class, nfc, strip

HANDLE = re.compile(r"[seqc]:[0-9a-hjkmnp-tv-z]{5}")


class Refused(Exception):
    """A line that the grammar does not accept, with the reason of the check."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class Line(NamedTuple):
    kind: str
    content: list
    traces: list
    premises: list


def _handles(text, prefix: str, missing: str) -> list:
    if text is None:
        raise Refused(missing)
    parts = text.split(",")
    if not all(HANDLE.fullmatch(part) for part in parts):
        raise Refused("malformed_line")
    if not all(part.startswith(prefix) for part in parts):
        raise Refused("wrong_handle_kind")
    return list(dict.fromkeys(parts))


def _pair(first, second):
    """One or two texts of a marker as an anchor."""
    if first is None:
        return None
    texts = [text.replace('\\"', '"') for text in (first, second) if text is not None]
    if any(not strip(text) for text in texts):
        raise Refused("malformed_line")
    return {"exact": texts[0]} if len(texts) == 1 else {"start": texts[0], "end": texts[1]}


def _marker(found) -> dict:
    handle, value, first, second, inner, inner_end = (found.group(number) for number in range(1, 7))
    if not HANDLE.fullmatch(handle):
        raise Refused("malformed_line")
    if not handle.startswith("e:"):
        raise Refused("wrong_handle_kind")
    anchor, within = _pair(first, second), _pair(inner, inner_end)
    if (value and second is not None) or (not value and within):
        raise Refused("malformed_line")
    marker = {"t": "value" if value else "cite", "handle": handle}
    if anchor:
        marker["anchor"] = anchor
    if within:
        marker["within"] = within
    return marker


def _plain(text: str) -> str:
    """NFC, and of every run of whitespace the first code point."""
    text = nfc(text)
    return "".join(char for at, char in enumerate(text) if not (char in SPACES and at and text[at - 1] in SPACES))


def parse(line: str) -> Line:
    if "\n" in line or "\r" in line or len(line) > constant("document.cm.LONGEST_LINE"):
        raise Refused("malformed_line")
    text = strip(line)
    tag, kind, traces, premises = named("document.cm.TAG").search(text), None, [], []
    if tag:
        text, kind = text[tag.end() + 1:], constant("document.cm.KINDS")[tag.group(1)]
        if kind == "absence":
            traces = _handles(tag.group(2), "q:", "missing_trace")
        elif kind == "inference":
            premises = _handles(tag.group(2), "c:", "missing_premise")
        elif tag.group(2) is not None:
            raise Refused("malformed_line")
    elif text.startswith("{"):
        raise Refused("malformed_line")
    pieces, at = [], 0
    while True:
        begin = text.find("[[", at)
        pieces.append({"t": "text", "s": text[at:begin] if begin >= 0 else text[at:]})
        if begin < 0:
            break
        found = named("document.cm.MARKER").at(text, begin)
        if not found:
            raise Refused("malformed_line")
        pieces.append(_marker(found))
        at = found.end()
    content = []
    for piece in pieces:
        if piece["t"] == "text":
            if "]]" in piece["s"]:
                raise Refused("malformed_line")
            piece["s"] = _plain(piece["s"])
            if not piece["s"]:
                continue
        content.append(piece)
    markers = [piece for piece in content if piece["t"] != "text"]
    kind = kind or ("paraphrase" if markers else "authorial")
    if kind != "quote" and not any(is_class(char, "L") or is_class(char, "N") for piece in content if piece["t"] == "text" for char in piece["s"]):
        raise Refused("malformed_line")
    if kind == "paraphrase":
        wrong = not markers
    elif kind == "quote":
        wrong = len(markers) != 1 or markers[0]["t"] == "value"
    else:
        wrong = bool(markers)
    if wrong:
        raise Refused("wrong_markers")
    if kind == "quote":
        if "anchor" not in markers[0]:
            raise Refused("missing_anchor")
        markers[0]["t"] = "quote"
    return Line(kind, content, traces, premises)

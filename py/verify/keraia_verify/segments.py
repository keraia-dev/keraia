# SPDX-License-Identifier: Apache-2.0
"""Fragments of a text: `segment@1` (A.7)."""

import re

from . import jcs, numbers
from .data import constant
from .pattern import named
from .places import cuts
from .uni import SPACES, is_class, is_nfc

_INNER = "".join(sorted(SPACES - {"\n"}))
_PARAGRAPH = re.compile(f"\\n(?=[{re.escape(_INNER)}]*\\n)")
_CLOSING = ")]\"'\u201d\u2019\u00bb"
_ENDS = ".!?\u2026\u3002\uff01\uff1f"
RELATED = ("introduction", "related", "background")


def usable(text: str, structure: dict) -> bool:
    """Whether a result of an extraction may be used at all."""
    if any(not is_nfc(entry) or any(char != "\n" and is_class(char, "Cc") for char in entry) for entry in [text] + [section["label"] for section in structure["sections"]]):
        return False
    lists = [structure["pages"], [(section["start"], section["end"]) for section in structure["sections"]],
             [structure["references"]] if structure["references"] else [], structure["citations"]]
    for pairs in lists:
        at = 0
        for start, end in pairs:
            if start < at or end < start or end > len(text):
                return False
            at = end
    return True


def masked(text: str, structure: dict) -> str:
    """The text in which markers of citations and numbers of headings are no numbers."""
    out = list(text)
    spans = [tuple(pair) for pair in structure["citations"]]
    for section in structure["sections"]:
        heading = named("document.segment.HEADING_NUMBER").search(text[section["start"]:section["start"] + 16])
        if heading:
            spans.append((section["start"], section["start"] + heading.end()))
    for start, end in spans:
        out[start:end] = "\uFFFC" * (end - start)
    return "".join(out)


def _trimmed(text: str, start: int, end: int) -> tuple:
    while start < end and text[start] in SPACES:
        start += 1
    while end > start and text[end - 1] in SPACES:
        end -= 1
    return start, end


def _sentence_ends(text: str, start: int, at: int, end: int) -> bool:
    last = at - 1
    while last > start and text[last] in _CLOSING:
        last -= 1
    if text[last] not in _ENDS:
        return False
    if text[last] == "." and named("document.segment.ABBREVIATION").test(text[max(start, last - 8):last + 1]):
        return False
    while at < end and text[at] in SPACES:
        at += 1
    return at >= end or not is_class(text[at], "Ll")


def _pieces(text: str, start: int, end: int) -> list:
    """The paragraphs of a region, long ones divided and short ones joined."""
    longest, shortest = constant("document.segment.LONGEST"), constant("document.segment.SHORTEST")
    borders = [start, *(found.start() for found in _PARAGRAPH.finditer(text, start, end)), end]
    pieces = []
    for first, last in zip(borders, borders[1:]):
        first, last = _trimmed(text, first, last)
        while last - first > longest:
            at = _cut(text, first, last, longest)
            pieces.append(_trimmed(text, first, at))
            first, last = _trimmed(text, at, last)
        if last > first:
            pieces.append((first, last))
    joined = []
    for index, (first, last) in enumerate(pieces):
        if joined:
            before, stop = joined[-1]
            short = stop - before < shortest or (index == len(pieces) - 1 and last - first < shortest)
            if short and last - before <= longest:
                joined[-1] = (before, last)
                continue
        joined.append((first, last))
    return joined


def _cut(text: str, first: int, last: int, longest: int) -> int:
    places = [at for at in range(first + 1, first + longest + 1) if text[at] in SPACES and text[at - 1] not in SPACES]
    ends = next((at for at in reversed(places) if _sentence_ends(text, first, at, last)), None)
    at = ends if ends is not None else places[-1] if places else first + longest
    border = cuts(text[first:last])
    while at > first and border.inside(at - first):
        at -= 1
    return at if at > first else first + longest


def fragments(text: str, structure: dict, access: str) -> list:
    """What `fragments.segmented` has to hold, without the IDs."""
    if access == "metadata":
        start, end = _trimmed(text, 0, len(text))
        regions = [(None, [(start, end)] if end > start else [])]
    else:
        references = structure["references"]
        borders = {0, len(text)} | {section[side] for section in structure["sections"] for side in ("start", "end")} | set(references or ())
        regions, ordered = [], sorted(borders)
        for start, end in zip(ordered, ordered[1:]):
            regions.append((_section(structure, start, end), _pieces(text, start, end)))
    hidden = masked(text, structure)
    return [_fragment(text, hidden, structure, access, section, start, end) for section, pieces in regions for start, end in pieces]


def _section(structure: dict, start: int, end: int):
    references = structure["references"]
    if references and references[0] <= start and end <= references[1]:
        return {"label": "References", "kind": "references"}
    longest = constant("document.segment.LONGEST_LABEL")
    for section in structure["sections"]:
        if section["start"] <= start and end <= section["end"]:
            label = section["label"]
            return {"label": label[:longest] + "\u2026" if len(label) > longest else label, "kind": section["kind"]}
    return None


def _fragment(text: str, hidden: str, structure: dict, access: str, section, start: int, end: int) -> dict:
    found = {"start": start, "end": end, "exactHash": jcs.sha256(text[start:end].encode("utf-8")), "numbers": numbers.recorded(hidden[start:end]), "flags": []}
    page = next((number for number, (first, last) in enumerate(structure["pages"], 1) if first <= start < last), None)
    if page:
        found["page"] = page
    if section:
        found["section"] = section
    if any(first < end and start < last for first, last in structure["citations"]):
        found["flags"].append("secondary_citation")
    if section and section["kind"] in RELATED:
        found["flags"].append("intro_or_related")
    if access != "full_text":
        found["flags"].append(f"{access}_only")
    if named("document.segment.HIDING").test(text[start:end]):
        found["flags"].append("hidden_text")
    return found


def selectors(text: str, found: list) -> list:
    size = constant("document.segment.CONTEXT")
    return [{"exact": text[part["start"]:part["end"]], "prefix": text[max(0, part["start"] - size):part["start"]], "suffix": text[part["end"]:part["end"] + size]}
            for part in found]

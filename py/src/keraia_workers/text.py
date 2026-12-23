# SPDX-License-Identifier: AGPL-3.0-only
"""What the extractors share: normalization, section kinds, the reference list, citation markers.

Offsets count code points, which is what Python strings are indexed by.
"""

import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from typing import Any

SUPERSCRIPT = dict(zip("0123456789+-−–=()", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁻⁼⁽⁾", strict=True))
SUBSCRIPT = dict(zip("0123456789+-−–=()", "₀₁₂₃₄₅₆₇₈₉₊₋₋₋₌₍₎", strict=True))
"""A raised digit that loses its position is another number: 10⁻³ becomes 10-3, a footnote joins a value."""

LIGATURES = {0xFB00: "ff", 0xFB01: "fi", 0xFB02: "fl", 0xFB03: "ffi", 0xFB04: "ffl", 0xFB05: "st", 0xFB06: "st"}


def clean(text: str) -> str:
    """NFC (not NFKC, which turns 10² into 102), one kind of line break, nothing invisible, no ligatures."""
    text = re.sub("\r\n?|[\x0b\x0c\x85\u2028\u2029]", "\n", text).replace("\t", " ").translate(LIGATURES)
    # Cc and Cf are controls and invisible marks (soft hyphens, bidi, zero width, tag characters); Cs and Cn are not text.
    kept = [c for c in text if c == "\n" or unicodedata.category(c) not in ("Cc", "Cf", "Cs", "Cn")]
    return unicodedata.normalize("NFC", "".join(kept))


KINDS: list[tuple[str, str]] = [
    ("references", r"references|bibliography|literature cited|works cited|references and notes"),
    ("abstract", r"abstract"),
    ("introduction", r"introduction"),
    ("related", r"(related|prior|previous|existing) (works?|research|literature)|literature review|state of the art"),
    ("background", r"background|preliminar(y|ies)"),
    ("conclusion", r"(conclusions?|concluding remarks|future (work|directions))\b.*|(discussions?|limitations) and conclusions?"),
    ("discussion", r"(general )?discussions?|limitations"),
    ("results", r"(main |our )?(results?|findings)\b.*"),
    ("experiments", r"(experiments?|experimental|evaluation)\b.*"),
    ("method", r"(materials? and )?methods?\b.*|methodology|(our |proposed )?(approach|method|model)|materials? and methods?"),
    ("appendix", r"(appendix|appendices|supplementary|supplemental|supporting)\b.*"),
]
NUMBERING = re.compile(r"(?:(?:section|appendix)\s+)?(?:\d{1,2}(?:\.\d{1,2}){0,3}|[A-Z](?:\.\d{1,2}){0,3}|[IVX]{1,5})[.:)]?\s+(?=\S)", re.IGNORECASE)


def without_number(title: str) -> str:
    match = NUMBERING.match(title)
    return title[match.end() :] if match else title


def section_kind(title: str) -> str:
    for candidate in (title, without_number(title)):
        name = re.sub(r"\s+", " ", candidate).strip(" .:").casefold()
        for kind, pattern in KINDS:
            if re.fullmatch(pattern, name):
                return kind
    return "other"


@dataclass
class Heading:
    at: int
    label: str
    level: int
    """0 is a main section. A subsection without a kind of its own has the kind of its parent."""


def sections(headings: list[Heading], length: int) -> list[dict[str, Any]]:
    """Sections do not overlap: a parent ends where its first subsection starts."""
    result: list[dict[str, Any]] = []
    parents: dict[int, str] = {}
    after_references = False
    for index, heading in enumerate(headings):
        kind = section_kind(heading.label)
        if kind == "other":
            above = [parents[level] for level in sorted(parents) if level < heading.level and parents[level] != "other"]
            kind = above[-1] if above else "appendix" if after_references else "other"
            if kind == "references":
                kind = "appendix"
        after_references = after_references or kind == "references"
        parents = {level: value for level, value in parents.items() if level < heading.level} | {heading.level: kind}
        end = headings[index + 1].at if index + 1 < len(headings) else length
        result.append({"start": heading.at, "end": end, "label": heading.label, "kind": kind})
    return result


def reference_list(parts: list[dict[str, Any]], text: str) -> list[int] | None:
    """The last section with that title. Without one, a run of numbered entries that lasts to the end."""
    found = [part for part in parts if part["kind"] == "references"]
    if found:
        return [found[-1]["start"], found[-1]["end"]]
    for match in re.finditer(r"^(?:\[1\]|1\.)\s", text, re.MULTILINE):
        entries = list(re.finditer(r"^(?:\[(\d{1,3})\]|(\d{1,3})\.)\s", text[match.start() :], re.MULTILINE))
        numbers = [int(entry[1] or entry[2]) for entry in entries]
        if match.start() > len(text) / 2 and len(numbers) >= 5 and numbers == list(range(1, len(numbers) + 1)):
            return [match.start(), len(text)]
    return None


_YEAR = r"(?:19|20)\d\d[a-z]?"
_NAME = r"(?:(?:van|von|de|der|den|di|la|le|el|al)[ -]){0,2}[A-Z][\w'’-]{1,40}"
_AUTHORS = rf"{_NAME}(?:(?:,? (?:and|&) |, ){_NAME}){{0,3}}(?:,? et al\.?,?)?"
CITATION = re.compile(
    r"\[\d{1,3}(?:\s{0,2}[,;–-]\s{0,2}\d{1,3}){0,40}\]"
    rf"|\((?:[^()\n]|\n(?!\n)){{0,60}}?{_AUTHORS},?\s{_YEAR}(?:[^()\n]|\n(?!\n)){{0,400}}\)"
    rf"|{_AUTHORS}\s\({_YEAR}(?:[,;]\s{_YEAR}){{0,5}}\)"
    r"|(?:(?<=[a-z]{4})|(?<=[a-z][.,;:)”\"]))[⁰¹²³⁴-⁹]{1,3}(?:[,–⁻][⁰¹²³⁴-⁹]{1,3}){0,20}",
)


def citations(text: str) -> list[list[int]]:
    return [[match.start(), match.end()] for match in CITATION.finditer(text)]


def extractor(name: str, version: str, params: dict[str, Any]) -> dict[str, str]:
    canonical = json.dumps(params, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    return {"name": name, "version": version, "params": f"sha256:{hashlib.sha256(canonical).hexdigest()}"}

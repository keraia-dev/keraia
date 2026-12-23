# SPDX-License-Identifier: Apache-2.0
"""Texts, identifiers and claims of bibliographies (B.1 to B.3)."""

import re
from functools import lru_cache
from typing import NamedTuple
from urllib.parse import unquote_to_bytes

from .data import constant
from .pattern import named as named_pattern, pattern
from .uni import nfkd

_ENTITY = pattern(r"&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));", "gi")
_TAG = pattern(r"<\/?[A-Za-z][\w:.-]*(?:\s[^<>]*)?\/?>", "g")
_PRESCRIPTS = pattern(r"(<(?:mml:)?mmultiscripts\b[^<>]*>)((?:(?!<\/?(?:mml:)?mmultiscripts\b)[^])*?)<(?:mml:)?mprescripts\s*\/>"
                      r"((?:(?!<\/?(?:mml:)?mmultiscripts\b)[^])*)", "g")
_TEX = pattern(r"\\(?:var)?([A-Za-z]+)\s*", "g")
_TEX_REST = pattern(r"\\[^A-Za-z\s]|[{}$]|(?<=\w)[_^](?=\w)", "g")
_SPACES = pattern(r"\s+", "g")
_MARKS = pattern(r"\p{M}", "gu")
APOSTROPHES = pattern("['\u2019\u2018\u02BC`\u00B4]", "gu")
WORD = pattern(r"[\p{L}\p{N}]+", "gu")
_SYMBOL = pattern(r"\d|\p{Script=Greek}", "u")
# \p{Sk} of Unicode 17.0, which `unicode.json` does not have.
_GAP = pattern(r"^[\s\0()[\]{}" "^`\xA8\xAF\xB4\xB8\u02C2-\u02C5\u02D2-\u02DF\u02E5-\u02EB\u02ED\u02EF-\u02FF\u0375\u0384\u0385\u0888\u1FBD\u1FBF-\u1FC1\u1FCD-\u1FCF"
               "\u1FDD-\u1FDF\u1FED-\u1FEF\u1FFD\u1FFE\u309B\u309C\uA700-\uA716\uA720\uA721\uA789\uA78A\uAB5B\uAB6A\uAB6B\uFBB2-\uFBC2\uFF3E\uFF40\uFFE3"
               "\U0001F3FB-\U0001F3FF]*$", "u")
MOST_COPIED = 12

_SHORT = pattern(r"^\s*(?:https?:\/\/(?:dx\.|www\.)?doi\.org\/|doi:\s*)?(10\/[a-z0-9]+)\s*$", "i")
_PERCENT = pattern(r"%[0-9a-f]{2}", "i")
_DOI = pattern(r"10\.\d{4,9}(?:\.\d+)*\/\S{1,400}")
_WEB = pattern(r"^\s*https?:", "i")
_PAGE_PART = pattern(r"[?#].*$|\/(?:full|pdf|abstract|epdf|html)\/?$")
_POINTS = pattern("[.,;:'\"\u201D*]+$")
_VERSION = pattern(r"v\d+$")
_ARXIV = pattern(r"(?:\barxiv\b[\s:./]*(?:org\/)?(?:(?:abs|pdf|html)\/)?|\b(?:abs|pdf|html)\/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v(\d{1,3}))?(?!\d)", "i")
_GROUP = pattern(r"\.[a-z]{2}\/")

_BARE = pattern(r"\[[^\]]*\]|https?:\S+|10\.\d{4,9}\/\S+|\b[a-z-]+(?:\.[a-z]{2})?\/\d{7}|(?<=\d)v\d+\b|\b(?:arxiv|e?-?prints?|preprint|doi|available|at)\b", "gi")
_LETTER = pattern(r"\p{L}", "u")
_LINES = pattern(r"[\n;]", "g")
_SOME_WEB = pattern(r"https?:", "i")
_RESOLVER = pattern(r"https?:\/\/[^/]*\b(?:doi|arxiv)\b", "i")
_PARAMETERS = pattern(r"&(?!lt;|gt;|amp;).*$")
_LAST_PART = pattern(r"(?:(?<=\d)v\d+|[/.][^/.]*)$")
_OTHERS = pattern(r"^(?:others|et\.? al\.?)$", "i")
_FORTHCOMING = pattern(r"\b(?:to appear|in press|forthcoming|accepted|submitted|under review|in preparation)\b", "i")
_PREPRINT = pattern(r"\bpreprint\b|\bbiorxiv\b|\bmedrxiv\b", "i")

_SMALL = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")
ARXIV_DOI = "10.48550/arxiv."


def small(text: str) -> str:
    """A-Z in small letters, and nothing else."""
    return text.translate(_SMALL)


# ---- B.1

def _entity(found) -> str:
    decimal, hexadecimal, name = found.group(1), found.group(2), found.group(3)
    if name:
        return constant("registry.text.ENTITIES").get(name.lower(), found.group(0))
    point = int(decimal) if decimal else int(hexadecimal, 16)
    return chr(point) if 0 < point <= 0x10FFFF and not 0xD800 <= point <= 0xDFFF else found.group(0)


def entities(text: str) -> str:
    return _ENTITY.replace(text, _entity) if "&" in text else text


def _command(found) -> str:
    name = found.group(1)
    letters = constant("registry.text.TEX_LETTERS")
    return letters[name] if name in letters else name if name.lower() in constant("registry.text.TEX_WORDS") else ""


def spaced(text: str) -> str:
    return _SPACES.replace(text, " ").strip(" ")


@lru_cache(20000)
def plain(text: str) -> str:
    text = entities(entities(text))
    if "<" in text:
        if "mprescripts" in text:
            text = _PRESCRIPTS.replace(text, lambda found: found.group(1) + found.group(3) + found.group(2))
        text = _TAG.replace(text)
    if "\\" in text:
        text = _TEX.replace(text, _command)
    return spaced(_TEX_REST.replace(text))


@lru_cache(20000)
def foldr(text: str) -> str:
    text = _MARKS.replace(nfkd(text)).lower() if not text.isascii() else text.lower()
    letters = constant("registry.text.LETTERS")
    return "".join(letters.get(char, char) for char in text)


@lru_cache(20000)
def words(text: str) -> tuple:
    return tuple(WORD.words(APOSTROPHES.replace(foldr(plain(text)))))


@lru_cache(20000)
def forms(text: str) -> tuple:
    """A registered title, and the same without the formulas that are filed twice, as text and in TeX."""
    spaced_out = plain(text.replace("$", "\0"))
    found = [(match.start(), match.end(), foldr(match.group(0))) for match in WORD.all(spaced_out)]
    symbols = [len(word) == 1 or word in constant("registry.text.GREEK_NAMES") or _SYMBOL.test(spaced_out[start:end]) for start, end, word in found]
    dropped, at = [], 1
    while at < len(found):
        gap = spaced_out[found[at - 1][1]:found[at][0]]
        to = _copied(found, symbols, at, "\0" in gap) if _GAP.test(gap) else None
        if to is None:
            at += 1
            continue
        dropped.append((found[at - 1][1], found[to - 1][1], "\0" in gap))
        at = to
    if not dropped:
        return (text,)
    rest, end = [], 0
    for start, stop, _ in dropped:
        rest.append(spaced_out[end:start])
        end = stop
    short = "".join([*rest, spaced_out[end:]]).replace("\0", "")
    return (short, text) if all(in_tex for *_, in_tex in dropped) else (text, short)


def _copied(found: list, symbols: list, at: int, in_tex: bool) -> int | None:
    """The end of the longest run of words from `at` that repeats the words before it."""
    for to in range(min(at + MOST_COPIED, len(found)), at, -1):
        copy, before, start = "".join(word for *_, word in found[at:to]), "", at
        while start > 0 and len(before) < len(copy):
            start -= 1
            before = found[start][2] + before
        if before == copy and (in_tex or any(symbols[at:to])):
            return to
    return None


def distance(one: str, two: str) -> int:
    """Levenshtein, over code points."""
    row = list(range(len(two) + 1))
    for at, char in enumerate(one, 1):
        before, row[0] = row[0], at
        for to, other in enumerate(two, 1):
            before, row[to] = row[to], min(row[to] + 1, row[to - 1] + 1, before + (char != other))
    return row[-1]


# ---- B.2

def _decoded(text: str) -> str:
    if not _PERCENT.test(text) or re.search(r"%(?![0-9A-Fa-f]{2})", text):
        return text
    try:
        return unquote_to_bytes(text).decode("utf-8")
    except UnicodeDecodeError:
        return text


def doi(text: str) -> str | None:
    """The first DOI in a text."""
    found = _DOI.search(_decoded(entities(text)).replace("\\_", "_"))
    if not found:
        return None
    name = found.group(0)
    if _WEB.test(text):
        name = _PAGE_PART.replace(name)
    before = None
    while name != before:
        before, name = name, _POINTS.replace(name)
        for opening, closing in ("()", "[]", "{}", "<>"):
            if name.endswith(closing) and name.count(closing) > name.count(opening):
                name = name[:-1]
    name = small(name)
    if name.startswith(constant("registry.work.PLACEHOLDER")):
        return None
    if name.startswith(ARXIV_DOI):
        return _VERSION.replace(name)
    return None if name.endswith("/") else name


def short(text: str) -> str | None:
    """A DOI as shortdoi.org abbreviates it."""
    found = _SHORT.search(text)
    return small(found.group(1)) if found else None


def is_short(name: str) -> bool:
    return name.startswith("10/")


def arxiv(text: str) -> tuple | None:
    """The ID of a preprint and its version, if one is named."""
    found = _ARXIV.search(text)
    if not found:
        return None
    return _GROUP.replace(small(found.group(1)), "/"), int(found.group(2)) if found.group(2) else None


def source_of(name: str) -> str:
    return "arxiv:" + name[len(ARXIV_DOI):] if name.startswith(ARXIV_DOI) else "doi:" + name


def doi_of(source: str) -> str | None:
    if source.startswith("arxiv:"):
        return ARXIV_DOI + source[6:]
    return source[4:] if source.startswith("doi:") else None


# ---- B.3

class Person(NamedTuple):
    family: str = ""
    given: str = ""
    literal: str | None = None


class Claimed(NamedTuple):
    dois: tuple
    links: tuple
    mentions: tuple
    version: int | None
    title: str | None
    authors: tuple
    truncated: bool
    editors: tuple
    year: int | None
    venue: str | None
    kind: str
    text: str | None
    forthcoming: bool = False
    translated: bool = False

    @property
    def nothing(self) -> bool:
        return not (self.title or self.authors or self.editors)


def string(value) -> str:
    """A field of a record as text. Numbers stand in some records without quotation marks."""
    if type(value) is int:
        return str(value)
    return value if type(value) is str else ""


def persons(names) -> list:
    found = []
    for name in names if type(names) is list else ():
        if type(name) is not dict:
            continue
        family, given = string(name.get("family")).strip(), string(name.get("given")).strip()
        if family:
            particle = string(name.get("non-dropping-particle")).strip() or string(name.get("dropping-particle")).strip()
            found.append(Person(f"{particle} {family}" if particle else family, given))
        else:
            literal = string(name.get("literal")).strip() or string(name.get("name")).strip() or given
            if literal:
                found.append(Person(literal=literal))
    return found


def year_of(field) -> int | None:
    """The first number of the first of `date-parts`."""
    parts = field.get("date-parts") if type(field) is dict else None
    first = parts[0][0] if type(parts) is list and parts and type(parts[0]) is list and parts[0] else None
    if type(first) is str and re.fullmatch(r"[0-9]{1,9}", first):
        return int(first)
    return first if type(first) is int else None


def readings(address: str) -> tuple:
    """What an address may mean, from the longest to the shortest DOI."""
    found, name = [], doi(_PARAMETERS.replace(address))
    while name and len(found) < 6 and (not found or name != found[-1]):
        found.append(name)
        name = doi(_LAST_PART.replace(name))
    return tuple(found)


def is_bare(line: str) -> bool:
    return not _LETTER.test(_BARE.replace(line))


def claim_of(item: dict) -> Claimed:
    from .venues import series
    notes = _LINES.split(string(item.get("note")))
    statements = [string(item.get(name)) for name in ("DOI", "URL", "archive_location", "number", "container-title")]
    statements += [line for line in notes if is_bare(line)] + [string(item.get("publisher"))]
    statements = [text for text in statements if text]
    places = ([f"arXiv:{string(item.get('archive_location'))}"] if string(item.get("archive")).lower() == "arxiv" else []) + statements
    preprints = [found for text in places if (found := arxiv(text))]
    addresses = [text for text in statements if _SOME_WEB.test(text) and not _RESOLVER.test(text)]
    dois = [found for text in statements if text not in addresses and (found := doi(text))]
    shorts = [found for name in ("DOI", "URL") if (found := short(string(item.get(name))))]
    dois = tuple(dict.fromkeys(shorts + dois + [ARXIV_DOI + name for name, _ in preprints]))
    links = [readings(text) for text in addresses if not arxiv(text)]
    mentions = []
    for line in notes:
        if not is_bare(line):
            named = arxiv(line)
            mentions += [doi(line), ARXIV_DOI + named[0] if named else None]
    everybody = persons(item.get("author"))
    authors = tuple(name for name in everybody if not _OTHERS.test(name.literal if name.literal else name.family if not name.given else ""))
    title, venue = plain(string(item.get("title"))), string(item.get("container-title")).strip() or string(item.get("event-title")).strip()
    kind, kinds = string(item.get("type")), constant("registry.work.CSL_KINDS")
    if venue:
        preprint = series(venue) == "arxiv" or _PREPRINT.test(venue)
    else:
        preprint = kind == "article" or bool(preprints and kinds.get(kind, "article") == "article")
    return Claimed(
        dois=dois,
        links=tuple(link for link in links if link and not any(name in dois for name in link)),
        mentions=tuple(dict.fromkeys(name for name in mentions if name)),
        version=next((version for _, version in preprints if version is not None), None),
        title=title or None, authors=authors, truncated=len(authors) < len(everybody), editors=tuple(persons(item.get("editor"))),
        year=year_of(item.get("issued")), venue=venue or None, kind="preprint" if preprint else kinds.get(kind, "other"),
        text=string(item.get("note")).strip() or None if not title else None, forthcoming=any(_FORTHCOMING.test(text) for text in (venue, *notes)),
        translated=any(named_pattern("registry.title.TRANSLATED").test(text) for text in (string(item.get("title")), *notes)))

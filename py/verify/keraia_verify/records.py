# SPDX-License-Identifier: Apache-2.0
"""What the registries answered: reading a body (B.7) and its records (B.8)."""

import re
from typing import NamedTuple
from urllib.parse import urlsplit

from . import jcs, xml
from .biblio import arxiv, doi, forms, persons, plain, small, source_of, spaced, string, words, Person
from .data import constant
from .people import person
from .questions import Question
from .titles import notice

_NOT_THERE = re.compile("not exist|invalid", re.I)
_YEAR = re.compile(r"(?<![0-9])(?:19|20)[0-9][0-9](?![0-9])")
_SOME_YEAR = re.compile(r"(?<![0-9])([0-9]{4})(?![0-9])")
_NAMES = re.compile(r",\s*and\s+|,|\s+and\s+")


class Notice(NamedTuple):
    effect: str
    date: str = ""
    doi: str | None = None


class Record(NamedTuple):
    registry: str
    ids: tuple
    kind: str
    titles: tuple = ()
    authors: tuple = ()
    complete: bool | None = None
    editors: tuple = ()
    years: tuple = ()
    venues: tuple = ()
    notices: tuple = ()
    published: tuple = ()
    preprints: tuple = ()
    latest: int | None = None
    covers: tuple = ()

    def out(self, effects=("retracted", "withdrawn")) -> bool:
        return any(found.effect in effects for found in self.notices)

    @property
    def on_arxiv(self) -> bool:
        return any(name.startswith("arxiv:") for name in self.ids)

    def linked(self, other: "Record") -> bool:
        mine, theirs = (set(record.ids + record.published + record.preprints) for record in (self, other))
        return bool(mine & theirs)


class Silent(Exception):
    """A registry said nothing that counts."""

    def __init__(self, reason: str = "registry_unavailable", is_absent: bool = False):
        super().__init__(reason)
        self.reason, self.is_absent = reason, is_absent


class Answer(NamedTuple):
    records: tuple = ()
    complete: bool = True
    agencies: dict = {}
    names: tuple = ()  # of an alias or of journals


def _dict(value) -> dict:
    return value if type(value) is dict else {}


def _list(value) -> list:
    return value if type(value) is list else []


def _strings(value) -> list:
    """The texts of a field that is a text or a list of texts."""
    return [text for entry in (value if type(value) is list else [value]) if (text := string(entry))]


def _unique(values) -> tuple:
    return tuple(dict.fromkeys(value for value in values if value))


def _years(values) -> tuple:
    return tuple(sorted({int(text) for value in values if re.fullmatch("[0-9]{4}", text := string(value)[:4]) and 1001 <= int(text) <= 2999}))


def _year_of(field) -> str:
    """The year of a date in the form of CSL."""
    for parts in _list(_dict(field).get("date-parts")):
        numbers = [string(part) for part in _list(parts)]
        if numbers and all(re.fullmatch("[0-9]{1,9}", number) and int(number) for number in numbers):
            return numbers[0]
    text = string(_dict(field).get("raw")) or string(_dict(field).get("literal"))
    found = _SOME_YEAR.search(text)
    return found[1] if found else ""


def _complete(authors) -> bool | None:
    return None if len(authors) == 1 else True


def _source(text) -> str | None:
    found = doi(string(text))
    return source_of(found) if found else None


def _title_notice(titles) -> list:
    return [Notice(found) for text in titles if (found := notice(text))][:1]


def crossref(item: dict, registry: str = "crossref", ids=None) -> Record:
    titles = [form for text in _strings(item.get("title")) for form in forms(text)]
    subtitles = [f"{titles[0]}: {text}" for text in _strings(item.get("subtitle"))] if titles else []
    titles = _unique(titles + subtitles + _strings(item.get("original-title")))
    venues = _unique(_strings(item.get("container-title")) + _strings(item.get("short-container-title")) + _strings(_dict(item.get("event")).get("name")))
    years = [_year_of(item.get(name)) for name in ("issued", "published-print", "published-online")]
    own, relation = _source(item.get("DOI")), _dict(item.get("relation"))
    notices = []
    for entry in map(_dict, _list(item.get("updated-by"))):
        kind = re.sub(r"[\s-]+", "_", string(entry.get("type")).lower())
        notices.append(Notice(constant("registry.records.CROSSREF_NOTICES").get(kind, "unknown"), string(_dict(entry.get("updated")).get("date-time"))[:10],
                              doi(string(entry.get("DOI")))))
    if not any(_source(_dict(entry).get("DOI")) not in (None, own) for entry in _list(item.get("update-to"))):
        notices += _title_notice(titles)

    def related(name: str) -> tuple:
        return _unique(_source(entry.get("id")) for entry in map(_dict, _list(relation.get(name))) if entry.get("id-type", "doi") == "doi")
    authors = tuple(persons(item.get("author")))
    return Record(registry, ids or _unique([own]), constant("registry.records.CROSSREF_KINDS").get(string(item.get("type")).lower(), "other"), titles, authors,
                  _complete(authors), tuple(persons(item.get("editor"))), _years(years + [found for venue in venues for found in _YEAR.findall(venue)]), venues,
                  tuple(notices), related("is-preprint-of"), related("has-preprint"))


def datacite(entry: dict) -> Record:
    item = _dict(entry.get("attributes"))
    own = _source(item.get("doi"))
    preprint = bool(own) and own.startswith("arxiv:")
    titles = _unique(string(_dict(title).get("title")) for title in _list(item.get("titles")))
    authors = []
    for creator in map(_dict, _list(item.get("creators"))):
        name, family = string(creator.get("name")).strip(), string(creator.get("familyName")).strip()
        if family:
            authors.append(Person(family, string(creator.get("givenName")).strip()))
        elif name:
            authors.append(Person(literal=name) if creator.get("nameType") == "Organizational" else person(name))
    dates = [(string(date.get("dateType")), string(date.get("date"))) for date in map(_dict, _list(item.get("dates")))]
    withdrawn = next((date for kind, date in dates if kind == "Withdrawn" and not any(other > date for name, other in dates if name == "Submitted")), None)
    notices = ([Notice("withdrawn", withdrawn[:10])] if withdrawn is not None else []) + _title_notice(titles)
    published = [_source(other.get("relatedIdentifier")) for other in map(_dict, _list(item.get("relatedIdentifiers")))
                 if other.get("relationType") == "IsVersionOf" and other.get("relatedIdentifierType") == "DOI"]
    version = re.fullmatch("[0-9]{1,9}", string(item.get("version")))
    publisher = item.get("publisher")
    kind = string(_dict(item.get("types")).get("resourceTypeGeneral")).lower()
    return Record("datacite", _unique([own]), constant("registry.records.DATACITE_KINDS").get(kind, "other"), titles, tuple(authors),
                  True if preprint else _complete(authors), (),
                  _years([item.get("publicationYear")] + [date for name, date in dates if name in ("Submitted", "Issued", "Available")]),
                  _unique([string(_dict(item.get("container")).get("title")), string(_dict(publisher).get("name")) or string(publisher)]),
                  tuple(notices), _unique(published) if preprint else (), (), int(version[0]) or None if preprint and version else None)


def openalex(item: dict) -> Record:
    address = _dict(item.get("ids")).get("arxiv")
    preprint = arxiv(string(address)) or (re.fullmatch(r"\s*arxiv:(\S+?)(?:v\d+)?\s*", string(address), re.I) or [None, None])[1:]
    preprint = "arxiv:" + preprint[0] if preprint and preprint[0] else None
    work = re.search("W[0-9]+$", string(item.get("id")))
    ids = _unique([_source(item.get("doi")) or _source(item.get("external_id")), preprint, work and "openalex:" + work[0]])
    place = _dict(item.get("primary_location"))
    titles = _unique(form for text in _strings(item.get("display_name")) for form in forms(text))
    authors = [string(_dict(entry.get("author")).get("display_name")) or string(entry.get("raw_author_name")) for entry in map(_dict, _list(item.get("authorships")))]
    authors = tuple(person(name) for name in authors if name)
    notices = [Notice("retracted" if item.get("is_retracted") is True else "withdrawn")] if True in (item.get("is_retracted"), item.get("is_pulled")) else []
    on_arxiv = next((name for name in ids if name.startswith("arxiv:")), None)
    published = ()
    if on_arxiv and place.get("version") == "publishedVersion":
        published = tuple(name for name in ids if name.startswith("doi:")) or tuple(name for name in ids if name.startswith("openalex:"))
    covers = _unique(_source(_dict(entry).get("landing_page_url")) for entry in _list(item.get("locations")))
    return Record("openalex", ids, constant("registry.records.OPENALEX_KINDS").get(string(item.get("type")).lower(), "other"), titles, authors, _complete(authors), (),
                  _years([item.get("publication_year")]), _unique([string(_dict(place.get("source")).get("display_name")), string(place.get("raw_source_name"))]),
                  tuple(notices + _title_notice(titles)), published, (on_arxiv,) if on_arxiv else (), None, tuple(name for name in covers if name not in ids))


def dblp(hit: dict) -> Record:
    info = _dict(hit.get("info"))
    volume, key = string(info.get("volume")), string(info.get("key"))
    names = _dict(info.get("authors")).get("author")
    names = [string(_dict(name).get("text")) or string(name) for name in (names if type(names) is list else [names])]
    authors = tuple(person(name) for name in names if name and name != "et al.")
    kind = "thesis" if key.startswith(("phd/", "ms/")) else constant("registry.records.DBLP_KINDS").get(string(info.get("type")).lower(), "other")
    preprint = "arxiv:" + volume[4:].lower() if volume.startswith("abs/") else None
    titles = _unique(re.sub(r"\.$", "", plain(text)) for text in _strings(info.get("title")))
    return Record("dblp", _unique([preprint or _source(info.get("doi")), key and "dblp:" + key]), kind, titles, authors, "et al." not in names, (),
                  _years([info.get("year")]), _unique(_strings(info.get("venue"))), tuple(_title_notice(titles)))


def _preprint_ids(text: str) -> tuple | None:
    return arxiv(text) or arxiv(f"arXiv:{text}")


def arxiv_version(entry: xml.Element) -> Record | None:
    name = _preprint_ids(entry.words("id"))
    if not name:
        return None
    titles, published = _unique([entry.words("title")]), _source(entry.words("arxiv:doi"))
    return Record("arxiv", ("arxiv:" + name[0],), "preprint", titles, tuple(person(" ".join(author.words("name").split())) for author in entry.all("author")), True, (),
                  _years([entry.words("published"), entry.words("updated")]), _unique(["arXiv", entry.words("arxiv:journal_ref")]), tuple(_title_notice(titles)),
                  _unique([published]), (), name[1])


def arxiv_history(item: xml.Element) -> Record | None:
    name = _preprint_ids(item.words("id"))
    if not name:
        return None
    versions, titles = item.all("version"), _unique([item.words("title")])
    text = item.words("authors")
    while (shorter := re.sub(r"\([^()]*\)", "", text)) != text:
        text = shorter
    dates = [_date(version.words("date")) for version in versions]
    notices = []
    if versions and (versions[-1].words("source_type") == "I" or re.fullmatch(r"0\s*kb", versions[-1].words("size"), re.I)):
        notices.append(Notice("withdrawn", dates[-1]))
    return Record("arxiv", ("arxiv:" + name[0],), "preprint", titles, tuple(person(part) for part in _NAMES.split(spaced(text)) if part.strip()), True, (), _years(dates),
                  _unique(["arXiv", item.words("journal-ref")]), tuple(notices + _title_notice(titles)), _unique([_source(item.words("doi"))]), (), len(versions) or None)


_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _date(text: str) -> str:
    """`Wed, 16 Dec 2026 10:00:00 GMT` or a date that begins with the year, as `2026-12-16`."""
    found = re.search(r"([0-9]{1,2}) ([A-Z][a-z]{2}) ([0-9]{4})", text)
    if found and found[2] in _MONTHS:
        return f"{found[3]}-{_MONTHS.index(found[2]) + 1:02}-{int(found[1]):02}"
    return text[:10] if re.match("[0-9]{4}-[0-9]{2}-[0-9]{2}", text) else ""


# ---- reading an answer

def body(response: dict, content, of_csl: bool = False) -> bytes:
    """The body of an answer that may be read. `content` gives the bytes of a blob, or None."""
    fetch = response["fetch"]
    if fetch["outcome"] == "undetermined":
        if of_csl and fetch["reason"] in constant("registry.answers.HAS_NO_CSL"):
            raise Silent("no_independent_record")
        raise Silent(constant("registry.answers.SILENCE").get(fetch["reason"], "registry_unavailable"))
    data = content(fetch["body"]) if "body" in fetch else None
    if data is None or jcs.sha256(data) != fetch["sha256"]:
        raise Silent("text_unavailable", is_absent=data is None)
    return data


def read(question: Question, response: dict, content) -> Answer:
    """What an answer says to its question. Raises Silent."""
    fetch, data = response["fetch"], body(response, content, question.ask == "csl")
    host = urlsplit(fetch["url"]).hostname
    may_move = question.ask == "csl" and fetch["outcome"] == "ok"
    if not may_move and any(_host(step["url"]) != host for step in fetch["redirects"]):
        raise Silent
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise Silent from None
    if fetch["outcome"] == "not_found":
        if _says_no(question, text):
            return Answer()
        raise Silent
    if question.registry == "arxiv":
        return _read_arxiv(question, text)
    try:
        return _read_json(question, jcs.parse(data))
    except (jcs.NotJson, jcs.TooDeep):
        raise Silent from None


def _host(url: str) -> str | None:
    try:
        return urlsplit(url).hostname
    except ValueError:
        return None


def _says_no(question: Question, text: str) -> bool:
    if question.ask == "csl":
        return "<html" in text.lower()
    if question.registry == "crossref":
        return question.ask == "dois" and text.strip() == "Resource not found."
    try:
        value = _dict(jcs.parse(text.encode("utf-8")))
    except (jcs.NotJson, jcs.TooDeep):
        return False
    if question.ask == "alias":
        return string(value.get("responseCode")) == "100"
    if question.registry == "datacite":
        return any(string(_dict(error).get("status")) == "404" for error in _list(value.get("errors")))
    return question.registry == "openalex" and value.get("error") == "Not Found"


def _total(value) -> int:
    """A number of records. A missing one makes the answer silent."""
    text = string(value)
    if not re.fullmatch("[0-9]{1,15}", text):
        raise Silent
    return int(text)


def _members(value) -> list:
    if type(value) is not list:
        raise Silent
    return [entry for entry in value if type(entry) is dict]


def _read_json(question: Question, value) -> Answer:
    if question.ask == "agency":
        return _agencies(question, value)
    if type(value) is not dict:
        raise Silent
    if question.ask == "alias":
        if small(string(value.get("handle"))) != question.dois[0] or type(value.get("values")) is not list:
            raise Silent
        found = [doi(string(_dict(entry.get("data")).get("value"))) for entry in map(_dict, value["values"]) if entry.get("type") == "HS_ALIAS"]
        return Answer(names=_unique(found))
    if question.ask == "journals":
        return Answer(names=_unique(string(entry.get("display_name")) for entry in _members(value.get("results"))))
    if question.ask == "csl":
        if not _strings(value.get("title")) or doi(string(value.get("DOI"))) != question.dois[0]:
            raise Silent
        item = {name: entry for name, entry in value.items() if name not in ("relation", "updated-by")}
        return Answer((crossref(item, "doi.org", (source_of(question.dois[0]),)),))
    if question.registry == "crossref":
        message = value.get("message")
        if value.get("status") != "ok" or type(message) is not dict:
            raise Silent
        if value.get("message-type") == "work":
            records, total = [message], 1
        else:
            records, total = _members(message.get("items")), _total(message.get("total-results"))
        found = [crossref(record) for record in records]
    elif question.registry == "datacite":
        entries = value.get("data")
        single = type(entries) is dict
        records = [entries] if single else _members(entries)
        total = 1 if single else _total(_dict(value.get("meta")).get("total"))
        found = [datacite(record) for record in records]
    elif question.registry == "openalex":
        single = bool(value.get("id"))
        records = [value] if single else _members(value.get("results"))
        total = 1 if single else _total(_dict(value.get("meta")).get("count"))
        found = [openalex(record) for record in records]
    else:
        hits = _dict(_dict(value.get("result")).get("hits"))
        total = _total(hits.get("@total"))
        records = [] if total == 0 and "hit" not in hits else _members(hits.get("hit"))
        found = [dblp(record) for record in records]
    complete = total <= len(records)
    if question.ask == "dois":
        wanted = {source_of(name) for name in question.dois}
        kept = [record for record in found if wanted & set(record.ids + record.covers)]
        complete, found = complete and len(kept) == len(found), kept
    elif question.registry == "crossref":
        asked = words(question.words)
        known = [{word for text in record.titles for word in words(text)} for record in found]
        complete = complete or any(word not in own for own in known for word in asked)
    return Answer(tuple(found), complete)


def _agencies(question: Question, value) -> Answer:
    said = {}
    for entry in map(_dict, value if type(value) is list else []):
        name = doi(string(entry.get("DOI")))
        if name in question.dois and name not in said:
            if string(entry.get("RA")):
                said[name] = string(entry["RA"])
            elif _NOT_THERE.search(string(entry.get("status"))):
                said[name] = None
    if not said:
        raise Silent
    return Answer(agencies=said)


def _read_arxiv(question: Question, text: str) -> Answer:
    try:
        root = xml.read(text)
    except xml.Unreadable:
        raise Silent from None
    if question.ask == "arxiv-history":
        if any(error.attributes.get("code") == "idDoesNotExist" for error in root.all("error")):
            return Answer()
        item = root.first("GetRecord", "record", "metadata", "arXivRaw") if root.name == "OAI-PMH" else None
        found = item and arxiv_history(item)
        if not found:
            raise Silent
        return Answer((found,))
    if root.name != "feed":
        raise Silent
    total = _total(root.words("opensearch:totalResults"))
    entries = root.all("entry")
    return Answer(tuple(found for entry in entries if (found := arxiv_version(entry))), total <= len(entries))

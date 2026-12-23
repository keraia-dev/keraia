# SPDX-License-Identifier: Apache-2.0
"""A claim against records, and the lookups in recorded answers (B.9, B.10)."""

from typing import NamedTuple

from . import questions, records, titles
from .biblio import APOSTROPHES, Claimed, is_short, pattern, source_of, words
from .people import Authors, authors, last_name
from .pattern import named
from .questions import Question
from .records import Record, Silent
from .titles import Compared
from .venues import same_venue

ABSENT = "absent"
COPIES = "doi:10.65215/"
LONG = ("book", "thesis", "report")
_SPACE = pattern(r"\s+", "g")


class Open(Exception):
    """A rule asks for something that no recorded answer is about."""

    def __init__(self, question: Question):
        super().__init__(questions.address(question))
        self.question = question


class Judged(NamedTuple):
    """A record and how it fits the claim."""

    record: Record
    title: Compared
    authors: Authors
    year: str
    venue: str
    fit: str

    @property
    def matches(self) -> bool:
        return self.fit == "match"


def _online_since(record: Record) -> int | None:
    """The year that some publishers write into a DOI. The issue can be years later."""
    since = named("registry.identity.ONLINE_SINCE")
    return next((int(found.group(1)) for name in record.ids if (found := since.search(name))), None)


def _year(claim: Claimed, record: Record) -> str:
    years = record.years
    if claim.year is None or not years:
        return "unknown"
    if claim.year in years:
        return "same"
    since = 0 if claim.forthcoming else _online_since(record)
    near = any(abs(claim.year - year) == 1 for year in years) or years[0] < claim.year < years[-1] or (since is not None and since <= claim.year < years[0])
    return "near" if near or "book" in (claim.kind, record.kind) or (claim.kind == record.kind == "preprint" and claim.year > years[0]) else "far"


def names(text: str, title: str) -> bool:
    """Whether a text names a title or a name."""
    part = words(titles.title(title))
    return bool(part) and f" {' '.join(part)} " in f" {' '.join(words(text))} "


def _is_named(claim: Claimed, record: Record) -> bool:
    first = record.authors[0] if record.authors else None
    return any(names(claim.text, title) for title in record.titles) or bool(first and names(claim.text, first.literal or first.family))


def one_title(text: str | None, record: Record) -> bool:
    return titles.best_of(text, record.titles).status in ("same", "variant")


def is_form(one: Record, form: Record) -> bool:
    """Whether a record is a form of another one: journals change titles, but the people stay."""
    title = titles.best_of(one.titles[0] if one.titles else None, form.titles).status
    return title not in ("different", "unknown") or authors(one.authors, False, form.authors, form.complete).status not in ("different", "unknown")


def judge(claim: Claimed, record: Record, trusting: bool = False) -> Judged:
    title = titles.best_of(claim.title, record.titles)
    mine = claim.authors or claim.editors
    found = [authors(mine, claim.truncated and bool(claim.authors), theirs, complete)
             for theirs, complete in ((record.authors, record.complete), (record.editors, True)) if theirs or theirs is record.authors]
    people = min(found, key=lambda result: result.rank)
    year = _year(claim, record)
    venue = "unknown" if not claim.venue or not record.venues else "same" if any(same_venue(claim.venue, other) for other in record.venues) else "different"
    emptied = title.status == "unknown" and any(titles.notice(text) in ("retracted", "withdrawn") for text in record.titles)
    fit = _fit(claim, record, title, people, year, emptied)
    if trusting and fit == "unconfirmed" and people.status == "unknown":
        fit = "match"
    return Judged(record, title, people, year, venue, fit)


def _fit(claim: Claimed, record: Record, title: Compared, people: Authors, year: str, emptied: bool) -> str:
    if title.status == "different" or (claim.kind == "book" and record.kind in ("article", "conference")) or (claim.text and claim.nothing and not _is_named(claim, record)):
        return "other"
    if title.status == "close":
        return "other" if not people.agree else "unconfirmed" if title.unclear else "title"
    if title.status == "unknown" and not people.agree and not claim.nothing and not emptied:
        return "other"
    if people.status in ("mismatch", "different"):
        return "authors"
    if year == "far":
        return "year"
    return "match" if people.agree and (title.status != "unknown" or not claim.title or emptied) else "unconfirmed"


def best(claim: Claimed, found: list) -> Judged | None:
    return max(found, key=lambda one: (one.venue == "same", one.year == "same", one.record.kind == claim.kind, one.title.status == "same", one.authors.status == "same",
                                       one.record.ids[:1] != () and one.record.ids[0].startswith("doi:")), default=None)


def flags(claim: Claimed, first: Judged, everything: list) -> list:
    found, all_authors = [], [one.authors.status for one in everything]
    if not claim.title:
        found.append("title_missing")
    elif first.title.status != "same":
        found.append("title_variant")
    if (first.year == "near" and not any(one.year == "same" for one in everything)) or any(one.year == "far" for one in everything):
        found.append("year_differs")
    if first.authors.status in ("incomplete", "unconfirmed", "unknown") and "same" not in all_authors:
        found.append("authors_incomplete")
    if first.authors.renamed or "mismatch" in all_authors or "different" in all_authors:
        found.append("author_names_differ")
    if first.venue == "different" and not any(one.venue == "same" for one in everything):
        found.append("venue_differs")
    return found


class Search(NamedTuple):
    found: tuple
    silence: str | None


class Lookups:
    """The recorded answers of a check, by the question that they are about."""

    def __init__(self, responses: list, content):
        self._answers: dict[Question, list] = {}
        self._by_doi: dict[tuple, list] = {}
        self.unasked, self.used, self.bodies_missing = [], [], False
        for response in responses:
            question = questions.answered(response)
            if question is None:
                self.unasked.append(response)
                continue
            try:
                said = records.read(question, response, content)
            except Silent as silence:
                said = silence
                self.bodies_missing = self.bodies_missing or silence.is_absent
            fetch = response["fetch"]
            entry = (fetch["at"], fetch["url"], fetch.get("sha256", "")), said
            if question.dois:
                for name in question.dois:
                    self._by_doi.setdefault((question.ask, question.registry, name), []).append(entry)
            else:
                self._answers.setdefault(question, []).append(entry)

    def _choose(self, entries: list, take) -> object:
        """The answer that counts: one that says something, the latest, the larger text. `take` reads it for the question."""
        found = []
        for order, said in entries:
            try:
                if isinstance(said, Silent):
                    raise said
                found.append((True, order, take(said)))
            except Silent as silence:
                found.append((False, order, silence))
        says, (at, *_), value = max(found, key=lambda entry: entry[:2])
        self.used.append(at)
        if not says:
            raise value
        return value

    def _ask(self, question: Question, take):
        entries = self._by_doi.get((question.ask, question.registry, question.dois[0])) if question.dois else self._answers.get(question)
        if not entries:
            raise Open(question)
        return self._choose(entries, take)

    # ---- one record. Each gives a record or ABSENT, or raises Silent.

    def agency(self, name: str) -> str | None:
        def take(answer):
            if name not in answer.agencies:
                raise Silent
            return answer.agencies[name]
        return self._ask(Question("agency", "doi.org", (name,)), take)

    def by_doi(self, registry: str, name: str, ask: str = "dois"):
        own = source_of(name)

        def take(answer):
            for names in ("ids", "covers"):
                for record in answer.records:
                    if own in getattr(record, names):
                        return record
            if not answer.complete:
                raise Silent
            return ABSENT
        return self._ask(Question(ask, registry, (name,)), take)

    def _single(self, question: Question):
        def take(answer):
            if answer.records:
                return answer.records[0]
            if not answer.complete:
                raise Silent
            return ABSENT
        return self._ask(question, take)

    def work(self, name: str):
        """The own record of a work at OpenAlex."""
        return self._single(Question("openalex", "openalex", id=name.removeprefix("openalex:")))

    def version(self, name: str, number: int):
        return self._single(Question("arxiv", "arxiv", id=name.removeprefix("arxiv:"), version=number))

    def alias(self, name: str) -> str | None:
        """The present DOI of one that is short or was moved."""
        found = self._ask(Question("alias", "doi.org", (name,)), lambda said: said.names)
        return found[0] if found else None

    def journals(self, name: str) -> tuple:
        return self._ask(Question("journals", "openalex", words=name), lambda said: said.names)

    def record(self, name: str, moved: bool = True):
        """R(d): the record of a DOI. `moved`: whether the agency may know it under another DOI."""
        if is_short(name):
            other = self.alias(name)
            if other is None:
                return ABSENT
            if is_short(other):
                raise Silent
            return self.record(other)
        source = source_of(name)
        if source.startswith("arxiv:"):
            try:
                found = self.by_doi("datacite", name)
                if found is not ABSENT:
                    return found
            except Silent:
                pass
            return self._single(Question("arxiv-history", "arxiv", id=source[6:]))
        silence = None
        try:
            agency = self.agency(name)
            if agency is None:
                return ABSENT
            asked = {"Crossref": ("crossref",), "DataCite": ("datacite",)}.get(agency, ())
        except Silent as reason:
            silence, asked = reason, ("crossref", "datacite")
        for registry in asked:
            found = self.by_doi(registry, name)
            if found is not ABSENT:
                return found
        if silence:
            raise silence
        if asked and moved:
            try:
                other = self.alias(name)
            except Silent:
                other = None
            if other and not is_short(other):
                return self.record(other, moved=False)
        found = self.by_doi("doi.org", name, "csl")
        if found is ABSENT:
            raise Silent("no_independent_record")
        return found

    # ---- searches

    def _own_records(self, claim: Claimed, found) -> tuple:
        """OpenAlex answers a title with names only: the own record of every one that may be meant, and the first silence."""
        own, silence = [], None
        for record in found:
            name = next((name for name in record.ids if name.startswith("openalex:")), None)
            if name is None or _is_copy(record) or titles.best_of(claim.title, record.titles).status == "different":
                continue
            try:
                record = self.work(name)
            except Silent as reason:
                silence = silence or reason.reason
                continue
            if record is not ABSENT:
                own.append(record)
        return own, silence

    def _asked(self, claim: Claimed, registry: str, text: str, author: str | None, found: list) -> tuple:
        """Adds what an answer brings to `found`. Gives the silence, and whether the answer is cut, whatever is silent behind it."""
        try:
            answer = self._ask(Question("title", registry, words=text, author=author), lambda said: said)
        except Silent as silence:
            return silence.reason, False
        entries, silence = self._own_records(claim, answer.records) if registry == "openalex" else (answer.records, None)
        known = {one.record.ids for one in found}
        for record in entries:
            if _is_copy(record) or record.ids in known:
                continue
            known.add(record.ids)
            one = judge(claim, record)
            if one.matches and len(words(titles.title(claim.title or ""))) < 3 and claim.kind not in LONG and one.venue != "same":
                one = one._replace(fit="unconfirmed")
            if one.fit != "other" and not (one.fit == "year" and one.authors.status == "unknown"):
                found.append(one)
        return silence, not answer.complete and not any(one.matches for one in found)

    def search(self, claim: Claimed, registry: str) -> Search:
        """The search for a title in one registry."""
        text = " ".join(self.words(claim, registry))
        if not text:
            return Search((), "no_identifier")
        found = []
        silence, cut = self._asked(claim, registry, text, None, found)
        author = _surname(claim)
        if cut and not silence and author and registry != "arxiv" and (registry == "dblp" or not APOSTROPHES.test(claim.authors[0].family)):
            silence, cut = self._asked(claim, registry, text, author, found)
        return Search(tuple(found), silence or ("ambiguous_match" if cut else None))

    @staticmethod
    def words(claim: Claimed, registry: str) -> tuple:
        """The words of a title as a registry is asked for them."""
        text = titles.core(claim.title or "")
        if registry in ("dblp", "crossref"):
            return words(text)
        return tuple(piece for piece in _SPACE.split(text.replace('"', " ").replace("\\", " ")) if words(piece))

    def halves(self, claim: Claimed, registry: str) -> list:
        """The two halves of a title in one registry."""
        author = _surname(claim) if registry == "dblp" else None
        if registry == "crossref" or (registry == "dblp" and not author):
            return []
        every, searches = self.words(claim, registry), []
        middle = (len(every) + 1) // 2
        for half in (every[:middle], every[middle:]):
            if half:
                found = []
                silence, cut = self._asked(claim, registry, " ".join(half), author, found)
                searches.append(Search(tuple(found), "ambiguous_match" if cut else silence))
        return searches


def _is_copy(record: Record) -> bool:
    return any(name.startswith(COPIES) for name in record.ids)


def _surname(claim: Claimed) -> str | None:
    return last_name(claim.authors[0]) if claim.authors and claim.authors[0].literal is None else None


def silent_reason(found: list) -> str | None:
    """The reason of the first search that was silent."""
    return next((search.silence for search in found if search.silence), None)

# SPDX-License-Identifier: Apache-2.0
"""D-ID@1: whether a work exists and is the one that is meant (B.11)."""

from datetime import datetime, timedelta
from typing import NamedTuple

from . import titles
from .biblio import Claimed, foldr, is_short, source_of, words
from .data import constant
from .lookups import ABSENT, Judged, Lookups, Open, best, flags, judge, names, one_title, silent_reason
from .pattern import pattern
from .people import authors
from .records import Record, Silent
from .venues import in_dblp, is_journal, same_venue

_ARXIV = pattern("arxiv|corr")
_ELSEWHERE = pattern(r"workshop|technical report|thesis|\bblog|newsletter|website|online|documentation|manual|white ?paper|press release|github|medium\.com|substack")
_POINT = pattern(r"\.(?=\p{L})", "gu")
_WITNESS = {"openalex": "openalex", "dblp": "dblp"}


class Identity(NamedTuple):
    verdict: str
    reason: str | None = None
    flags: tuple = ()
    resolved: str | None = None
    matching: tuple = ()  # the records that match
    meant: Judged | None = None  # the record that was probably meant, if none matches
    title: str | None = None  # the claimed title, if the entry has none and names that of a record

    @property
    def shown(self) -> tuple:
        return self.verdict, self.reason, frozenset(self.flags), self.resolved, False


def _undecided(reason: str, matching=()) -> Identity:
    return Identity("inconclusive", reason, matching=tuple(matching))


def _passed(claim: Claimed, first: Judged, everything: list, resolved: str | None, matching) -> Identity:
    return Identity("pass", None, tuple(flags(claim, first, everything)), resolved, tuple(matching))


def _convict(found: Judged, everything: list) -> Identity:
    if found.fit == "authors" and found.authors.merely_reordered:
        reordered = [one.record for one in everything if one.authors.merely_reordered]
        if not any(one.registry == "dblp" and other.registry != "dblp" and not other.on_arxiv and authors(one.authors, False, other.authors, True).status == "same"
                   for one in reordered for other in reordered):
            return _undecided("ambiguous_match")
    return Identity("fail", constant("registry.identity.REASONS")[found.fit], meant=found)


def _identifiers(claim: Claimed, lookups: Lookups) -> list:
    found = []
    for name in claim.dois:
        if is_short(name):
            try:
                name = lookups.alias(name) or name
            except Silent:
                pass
        found.append(name)
    for link in claim.links:
        for name in link:
            try:
                if lookups.agency(name) is None:
                    continue
            except Silent:
                pass
            found.append(name)
            break
    if found:
        return list(dict.fromkeys(found))
    for name in claim.mentions:
        try:
            record = lookups.record(name)
        except Silent:
            continue
        if record is not ABSENT and judge(claim, record, trusting=True).matches:
            found.append(name)
    return found


def identify(claim: Claimed, lookups: Lookups) -> Identity:
    known = _identifiers(claim, lookups)
    return _by_identifiers(claim, lookups, known) if known else _by_title(claim, lookups)


# ---- with identifiers

def _by_identifiers(claim: Claimed, lookups: Lookups, known: list) -> Identity:
    absent, silences, records, resolved = [], [], [], source_of(known[0])
    for name in known:
        try:
            record = lookups.record(name)
        except Silent as silence:
            silences.append(silence.reason)
            continue
        if record is ABSENT:
            absent.append(source_of(name))
            continue
        if name == known[0] and record.ids and resolved not in record.ids:
            resolved = record.ids[0]
        if not any((record.registry, record.ids) == (other.registry, other.ids) for other in records):
            records.append(record)
    title = None
    if not claim.title and claim.text:
        title = next((text for record in records for text in record.titles if len(words(text)) >= 3 and names(claim.text, text)), None)
        claim = claim._replace(title=title)
    result = _of_records(claim, lookups, [judge(claim, record, trusting=True) for record in records], absent, silences, resolved)
    return result._replace(title=title)


def _of_records(claim: Claimed, lookups: Lookups, compared: list, absent: list, silences: list, resolved: str) -> Identity:
    left = [one for one in compared if not _is_volume(claim, one)]
    if not left and not absent and not silences:
        return _by_title(claim, lookups)
    matches = [one for one in left if one.matches]
    everything, doubts = list(matches), list(silences)
    for one in left:
        if one.matches or any(one.record.linked(other.record) for other in matches):
            continue
        try:
            everything.append(_of_version(claim, lookups, one, trusting=True))
        except Silent as silence:
            doubts.append(silence.reason)
    if not claim.title and any(not one.record.linked(matches[0].record) and not one_title(_first_title(one.record), matches[0].record) for one in matches[1:]):
        doubts.append("ambiguous_match")
    good = [one for one in everything if one.matches]
    different = [one for one in everything if not one.matches and not any(_is_one_work(one.record, other.record) for other in good)]
    if not absent and not different:
        return _undecided(doubts[0], good) if doubts else _passed(claim, everything[0], everything, resolved, good)
    searches = [lookups.search(claim, registry) for registry in constant("registry.identity.EVERYWHERE")]
    found, silence = [one for search in searches for one in search.found], silent_reason(searches)
    if absent:
        if any(name in one.record.ids for one in everything + found for name in absent):
            return _undecided("registries_disagree", good)
        return Identity("fail", "identifier_not_found")
    trial = _Trial(claim, lookups, everything + found, [one for one in found if one.matches], silence)
    results = [trial.judge(one) for one in different]
    for verdict in ("fail", "inconclusive"):
        for result in results:
            if result.verdict == verdict:
                return result
    if doubts:
        return _undecided(doubts[0], good)
    noted = dict.fromkeys(flag for result in results for flag in result.flags)
    return Identity("pass", None, tuple(noted), resolved, tuple(good + [one for result in results for one in result.matching]))


def _first_title(record: Record) -> str | None:
    return record.titles[0] if record.titles else None


def _is_volume(claim: Claimed, one: Judged) -> bool:
    """Whether a record is that of a volume, or of a chapter of the claimed book."""
    return one.fit == "other" and (bool(claim.venue) and one_title(claim.venue, one.record) or (
        claim.kind == "book" and titles.best_of(claim.title, one.record.venues).status in ("same", "variant")))


def _is_one_work(record: Record, match: Record) -> bool:
    return one_title(_first_title(match), record) and authors(match.authors, False, record.authors, record.complete).status == "same"


def _of_version(claim: Claimed, lookups: Lookups, one: Judged, trusting: bool = False) -> Judged:
    """A preprint under the title and the authors of the version that is claimed. Its own ones are still others, and the flags say so."""
    name = next((name for name in one.record.ids if name.startswith("arxiv:")), None)
    if name is None or not (one.fit == "authors" or (one.fit in ("title", "other") and one.authors.agree)):
        return one
    version = lookups.version(name, claim.version or 1)
    if version is not ABSENT and judge(claim, version._replace(years=one.record.years), trusting).matches:
        return one._replace(fit="match")
    return one


class _Trial:
    """Records that an identifier leads to and that are not those of the claimed work."""

    def __init__(self, claim: Claimed, lookups: Lookups, everything: list, found: list, silence: str | None):
        self.claim, self.lookups, self.everything, self.found, self.silence = claim, lookups, everything, found, silence

    def judge(self, one: Judged) -> Identity:
        is_sibling = self._is_sibling(one)
        if one.fit != "other" and not is_sibling:
            if any(other.record.linked(one.record) for other in self.found) or (self.found and one.title.status != "close"):
                return _passed(self.claim, best(self.claim, self.found), self.found + [one], None, self.found)
            if one.fit == "title" and (result := _by_first_title(self.claim, self.lookups, one, self.everything)):
                return result
            if self.silence:
                return _undecided(self.silence)
            return _undecided("ambiguous_match") if self.found or one.fit == "unconfirmed" else _convict(one, self.everything)
        if not is_sibling and one.authors.agree and one.year != "far" and self.claim.authors and not self._has_separate(one):
            return _undecided(self.silence or "ambiguous_match")
        return Identity("fail", "identifier_conflict")

    def _is_sibling(self, one: Judged) -> bool:
        on_arxiv = one.record.on_arxiv and any(other.record.on_arxiv for other in self.found)
        is_namesake = one.fit == "authors" and one.authors.status == "different"

        def is_apart(other: Judged) -> bool:
            if other.record.linked(one.record):
                return False
            if any(name.startswith("doi:") for name in other.record.ids) or (on_arxiv and other.record.on_arxiv):
                return True
            return is_namesake and not (set(one.record.years) & set(other.record.years) and any(same_venue(a, b) for a in one.record.venues for b in other.record.venues))
        return bool(self.found) and all(map(is_apart, self.found)) and (is_namesake or (one.fit == "title" and (one.record.kind != "preprint" or on_arxiv)))

    def _has_separate(self, one: Judged) -> bool:
        if one.record.kind == "preprint" and any(titles.share_words(words(title), words(self.claim.title or "")) for title in one.record.titles):
            return False
        return any(not other.record.linked(one.record) for other in self.found)


def _by_first_title(claim: Claimed, lookups: Lookups, one: Judged, everything: list) -> Identity | None:
    """People cite an article under the title that its preprint had."""
    search = lookups.search(claim, "arxiv")
    everything += search.found
    preprint = next((other for other in search.found if other.fit in ("match", "year")), None)
    if preprint and preprint.record.linked(one.record):
        return _passed(claim, one, [one], None, [one])
    return _undecided(search.silence or "ambiguous_match") if preprint or search.silence else None


# ---- by title

def _in_arxiv(claim: Claimed) -> bool:
    return claim.kind == "preprint" and _ARXIV.test(foldr(claim.venue or ""))


def _is_indexed(claim: Claimed, lookups: Lookups) -> bool:
    """Whether the registries together would know such a work."""
    title = titles.title(claim.title or "")
    if len(words(title)) < 4 or not titles.is_english(title) or claim.translated or claim.forthcoming:
        return False
    if claim.year is None or claim.year < constant("registry.identity.INDEXED_SINCE"):
        return False
    newest = datetime.fromisoformat(max(lookups.used).replace("Z", "+00:00")) - timedelta(days=183)
    if claim.year > newest.year - 1 or _ELSEWHERE.test(foldr(claim.venue or "")):
        return False
    return claim.kind in ("article", "conference") or _in_arxiv(claim)


def _by_title(claim: Claimed, lookups: Lookups) -> Identity:
    order = ["dblp", "openalex", *(["arxiv"] if _in_arxiv(claim) else []), "crossref"]
    asked, found = [], []  # registry and search
    judges = ("dblp", "crossref") if in_dblp(claim.venue) else order

    def silence() -> str | None:
        return silent_reason([search for registry, search in asked if registry in judges])

    def step(registry: str, searches: list, last: bool) -> Identity | None:
        for search in searches:
            asked.append((registry, search))
            if search.silence == "no_identifier":
                return _undecided("no_identifier")
            known = {(one.record.registry, one.record.ids) for one in found}
            found.extend(one for one in search.found if (one.record.registry, one.record.ids) not in known)
        good = [one for one in found if one.matches]
        if not good:
            return None
        first = best(claim, good)
        name = first.record.ids[0]
        if not last and (name.startswith("openalex:") or flags(claim, first, good)):
            return None
        if name.startswith("openalex:") and silence():
            return _undecided(silence(), good)
        return _passed(claim, first, good, name, good)
    for registry in order:
        result = step(registry, [lookups.search(claim, registry)], registry == order[-1])
        if result:
            return result
    for registry in order:
        if found:
            break
        result = step(registry, lookups.halves(claim, registry), True)
        if result:
            return result
    return _nothing_matches(claim, lookups, found, silence())


def _nothing_matches(claim: Claimed, lookups: Lookups, found: list, silence: str | None) -> Identity:
    near = [one for one in found if one.fit in ("authors", "year", "title")]
    meant, unconfirmed = best(claim, near), any(one.fit == "unconfirmed" for one in found)
    preprint = next((one for one in near if one.record.on_arxiv), None)
    if preprint:
        try:
            one = _of_version(claim, lookups, preprint)
        except Silent as reason:
            return _undecided(reason.reason)
        if one.matches:
            return _passed(claim, one, [one], one.record.ids[0], [one])
    everything = list(found)
    if meant and meant.fit == "title" and (result := _by_first_title(claim, lookups, meant, everything)):
        return result._replace(resolved=meant.record.ids[0]) if result.verdict == "pass" else result
    if meant and meant.title.status == "same" and meant.venue == "same" and len(words(titles.title(claim.title or ""))) >= 3 and (
            (meant.fit == "authors" and meant.year == "same") or (meant.fit == "year" and meant.authors.status == "same" and len(claim.authors) > 1)):
        return _undecided(silence) if silence else _convict(meant, everything)
    not_indexed = _undecided("ambiguous_match" if meant or unconfirmed else "no_independent_record")
    if not _is_indexed(claim, lookups):
        return not_indexed
    if silence or unconfirmed:
        return _undecided(silence or "ambiguous_match")
    if claim.venue and not in_dblp(claim.venue) and not _in_arxiv(claim):
        try:
            journals = lookups.journals(_POINT.replace(claim.venue, ". "))
        except Silent as reason:
            return _undecided(reason.reason)
        if not any(is_journal(name, claim.venue) for name in journals):
            return not_indexed
    return _convict(meant, everything) if meant else Identity("fail", "not_found")


# ---- sources

def _witnesses(found) -> set:
    return {_WITNESS.get(one.record.registry, "others") for one in found}


def identify_source(claim: Claimed, lookups: Lookups, strict: bool = True) -> Identity:
    """For a source two independent registries have to know the work. If not `strict`, a question that nobody answered ends the search for the second one:
    that is for the checks which only need the records."""
    result = identify(claim, lookups)
    if result.verdict != "pass":
        return result
    found, silences = list(result.matching), []

    def by_doi(name: str):
        def ask():
            record = lookups.by_doi("openalex", name)
            return [] if record is ABSENT else [judge(claim, record, trusting=True)]
        return ask

    def by_title(registry: str):
        def ask():
            search = lookups.search(claim, registry)
            if search.silence:
                silences.append(search.silence)
            return search.found
        return ask
    try:
        for ask in [*map(by_doi, claim.dois), by_title("dblp"), *([] if claim.dois else [by_title("openalex")])]:
            if len(_witnesses(found)) >= 2:
                break
            try:
                found += [one for one in ask() if one.matches]
            except Silent as silence:
                silences.append(silence.reason)
    except Open:
        if strict:
            raise
    if len(_witnesses(found)) < 2:
        reason = next((reason for reason in silences if reason != "ambiguous_match"), "no_independent_record")
        return _undecided(reason, found)
    return result._replace(matching=tuple(found))

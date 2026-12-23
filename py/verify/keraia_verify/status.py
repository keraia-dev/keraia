# SPDX-License-Identifier: Apache-2.0
"""D-RETRACT@1, D-VERSION@1 and D-SNAPSHOT-ID@1 (B.12 to B.14)."""

from typing import NamedTuple

from . import titles
from .biblio import Claimed, doi_of, source_of, words
from .data import constant
from .identity import Identity
from .lookups import ABSENT, Lookups, is_form
from .pattern import named, pattern
from .records import Record, Silent
from .venues import same_venue

_REPLACED = pattern("replac|republi", "i")
_STAMP = pattern(r"\barXiv:\s?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})v\d+\s*\[")
OUT = ("retracted", "withdrawn")
ASKED = ("author_mismatch", "year_mismatch", "title_mismatch")


class Status(NamedTuple):
    verdict: str
    reason: str | None = None
    flags: tuple = ()
    resolved: str | None = None
    reinstated: bool = False

    @property
    def shown(self) -> tuple:
        return self.verdict, self.reason, frozenset(self.flags), self.resolved, self.reinstated


NO_IDENTIFIER = Status("inconclusive", "no_identifier")


def is_known(identity: Identity) -> bool:
    """Whether a work was found whose state can be asked for."""
    return identity.verdict == "pass" or identity.reason in ASKED


def titled(claim: Claimed, identity: Identity) -> Claimed:
    """An entry that is only a text claims the title that it names (B.11)."""
    return claim._replace(title=identity.title) if identity.title else claim


def of_entry(claim: Claimed, identity: Identity) -> tuple:
    """What D-RETRACT gets for an entry of a bibliography: the cited ID, the others, and the claim."""
    found = identity.matching or ((identity.meant,) if identity.meant else ())
    claim = titled(claim, identity)
    names = [identity.resolved] if identity.resolved else []
    names += [name for one in found for name in one.record.ids + one.record.published]
    names = list(dict.fromkeys(names))
    named_so = next((one.record for one in identity.matching if identity.resolved in one.record.ids and one.record.titles), None)
    return names[0], names[1:], claim._replace(title=named_so.titles[0]) if named_so else claim


class _Notices:
    """Notices of a form of the work, without those that a reinstatement ended."""

    def __init__(self, record):
        self.all = () if record is ABSENT else record.notices
        self.reinstated = [notice.date for notice in self.all if notice.effect == "reinstated"]
        ended = max(self.reinstated, default=None)
        self.standing = [notice for notice in self.all if notice.effect in OUT and (ended is None or notice.date > ended)]


def retraction(cited: str, others: list, claim: Claimed, lookups: Lookups) -> Status:
    silences, flags, said, doubted = [], [], False, False

    def quietly(ask, *arguments):
        """The record, or None for silence."""
        try:
            return ask(*arguments)
        except Silent as silence:
            silences.append(silence.reason)
            return None

    def at_openalex(name: str):
        nonlocal said
        record = quietly(lookups.by_doi, "openalex", name)
        said = said or record is not None  # "I do not have it" is an answer, too
        return record if isinstance(record, Record) else None
    form, late = _cited_form(cited, others, claim, lookups)
    others = [name for name in dict.fromkeys((cited, *others)) if name != form]
    own, notices = {form, *others}, _Notices(ABSENT)
    if doi_of(form):
        record = quietly(lookups.record, doi_of(form))
        notices = _Notices(record or ABSENT)
        there = at_openalex(doi_of(form))
        if there and there.out():
            if there.ids[0] == form:
                doubted = True
            else:
                flags.append("other_version_retracted")
    for name in others:
        if not doi_of(name):
            continue
        record = quietly(lookups.record, doi_of(name))
        if record and _Notices(record).standing:
            flags.append("other_version_retracted")
        if not doi_of(form):
            there = at_openalex(doi_of(name))
            doubted = doubted or bool(there and there.out())
    if not doi_of(form) and not said:
        found, silence = _in_openalex(form, others, claim, lookups)
        said, doubted = bool(found), doubted or any(record.out() for record in found)
        if silence:
            silences.append(silence)
    silences += late
    for notice in notices.standing:
        if notice.doi and source_of(notice.doi) not in own:
            record = quietly(lookups.by_doi, "crossref", notice.doi)
            if isinstance(record, Record) and record.titles and _REPLACED.test(record.titles[0]):
                flags.append("replaced")
    effects = {notice.effect for notice in notices.all}
    if effects & {"concern", "reinstated"}:
        flags.append("concern")
    if "correction" in effects:
        flags.append("correction")
    if doubted and not notices.standing and not notices.reinstated:
        flags.append("concern")
    flags = tuple(dict.fromkeys(flags))
    if notices.standing:
        return Status("fail", notices.standing[0].effect, flags)
    reason = silences[0] if silences else "registries_disagree" if doubted else "unrecognized_notice" if "unknown" in effects else None if said else "no_identifier"
    return Status("inconclusive", reason, flags) if reason else Status("pass", None, flags, None, bool(notices.reinstated))


def _cited_form(cited: str, others: list, claim: Claimed, lookups: Lookups) -> tuple:
    """The article, if one is cited by the ID of its preprint; and the silence that may hide it."""
    silences = []

    def found(name: str, ask=lookups.record) -> Record | None:
        try:
            record = ask(doi_of(name))
        except Silent as silence:
            silences.append(silence.reason)
            return None
        return record if isinstance(record, Record) else None

    def is_venue(record: Record) -> bool:
        return any(same_venue(claim.venue, venue) for venue in record.venues)
    if not doi_of(cited) or not claim.venue or claim.kind == "preprint":
        return cited, []
    preprint = found(cited)
    if not preprint or is_venue(preprint):
        return cited, []

    def candidates():
        yield from others
        yield from preprint.published + preprint.ids
        there = found(cited, lambda name: lookups.by_doi("openalex", name))
        yield from there.published + there.ids if there else ()
    seen = {cited}
    for name in candidates():
        if name in seen or not name.startswith("doi:"):
            continue
        seen.add(name)
        record = found(name)
        if record and is_venue(record) and is_form(preprint, record):
            return name, []
    return cited, silences[:1]


def _in_openalex(form: str, others: list, claim: Claimed, lookups: Lookups) -> tuple:
    """The records of the work, and the silence that counts."""
    name = next((name for name in (form, *others) if name.startswith("openalex:")), None)
    if name:
        try:
            record = lookups.work(name)
        except Silent as silence:
            return [], silence.reason
        return ([] if record is ABSENT else [record]), None
    search = lookups.search(claim, "openalex")
    found = [one.record for one in search.found if one.matches or (one.fit == "authors" and one.authors.status == "mismatch")]
    if any(record.out() for record in found) or (not found and search.silence == "ambiguous_match"):
        return found, None
    return found, search.silence


def version(claim: Claimed, identity: Identity, lookups: Lookups) -> Status:
    claim = titled(claim, identity)
    if claim.kind != "preprint" or any(source_of(name) in one.record.ids for one in identity.matching if _is_article(one.record) for name in claim.dois):
        return Status("pass")
    known, silences = [one.record for one in identity.matching], []

    def add(ask, *arguments) -> Record | None:
        try:
            record = ask(*arguments)
        except Silent as silence:
            silences.append(silence.reason)
            return None
        return record if isinstance(record, Record) else None
    names = [source_of(name) for name in claim.dois] + [name for record in known for name in record.ids]
    for name in dict.fromkeys(name for name in names if name.startswith("arxiv:")):
        known += [record for record in (add(lookups.record, doi_of(name)), add(lookups.by_doi, "openalex", doi_of(name))) if record]
    search = lookups.search(claim, "dblp")
    if search.silence and search.silence != "no_identifier":
        silences.append(search.silence)
    known += [one.record for one in search.found if one.title.status == "same" and (one.matches or (
        one.fit == "year" and one.authors.agree and one.record.years and claim.year is not None and one.record.years[0] > claim.year))]
    forms = _published(known, lookups, silences)
    if forms:
        return Status("fail", "published_version", ("published_version",), next((name for name in forms if name.startswith("doi:")), forms[0]))
    latest = max((record.latest for record in known if record.latest is not None), default=0)
    if claim.version is not None and latest > claim.version:
        return Status("fail", "newer_version", ("newer_version",))
    return Status("inconclusive", silences[0]) if silences else Status("pass")


def _is_article(record: Record) -> bool:
    return record.kind in ("article", "conference") and not record.on_arxiv


def _published(known: list, lookups: Lookups, silences: list) -> list:
    """The IDs of the published forms."""
    found = [record.ids[0] for record in known if _is_article(record) and record.registry != "openalex" and record.ids]
    trusted = [record for record in known if not _is_article(record) and record.registry != "openalex"]
    for record in sorted(known, key=lambda record: record.registry == "openalex"):
        for name in record.ids[:1] if _is_article(record) else record.published:
            if name in found:
                continue
            if doi_of(name):
                try:
                    form = lookups.record(doi_of(name))
                except Silent as silence:
                    silences.append(silence.reason)
                    continue
                forms = [] if form is ABSENT else [form]
            else:
                forms = [other for other in known if other.registry == "openalex" and name in other.ids]
            if any(is_form(one, form) for one in trusted for form in forms):
                found.append(name)
    return list(dict.fromkeys(found))


# ---- the text of a snapshot

def snapshot(text: str, pages: list, ids, names: list, first) -> Status:
    """Whether a text is that of a source: its IDs, its titles, and its first author."""
    start = text[:pages[min(len(pages), constant("registry.snapshot.PAGES")) - 1][1]] if pages else text
    stamp, preprints = _STAMP.search(start), [name for name in ids if name.startswith("arxiv:")]
    if stamp and preprints:
        return Status("pass") if source_of("10.48550/arxiv." + _plain_id(stamp.group(1))) in preprints else Status("fail", "other_work")
    known = [found for name in names if (found := words(titles.title(name)))]
    whole = words(start)
    joined = "".join(whole)
    places = [joined.find("".join(found)) for found in known if titles.telling(found)]
    if any(place >= 0 for place in places):
        about = named("registry.snapshot.ABOUT")
        return Status("pass") if any(place >= 0 and not about.test(joined[max(0, place - 200):place]) for place in places) else Status("fail", "other_work")
    lines = ["".join(words(line)) for line in start[:constant("registry.snapshot.TOP")].split("\n")]
    author = "".join(words(first.literal or first.family)) if first else ""
    if author and author in "".join(lines) and any("".join(found) in lines for found in known if not titles.telling(found)):
        return Status("pass")
    if known and len(joined) >= constant("registry.snapshot.ENOUGH") and not any(2 * sum(word in whole for word in found) >= len(found) for found in known):
        return Status("fail", "other_work")
    return Status("inconclusive", "title_not_in_text")


def _plain_id(name: str) -> str:
    from .biblio import arxiv
    return arxiv("arXiv:" + name)[0]

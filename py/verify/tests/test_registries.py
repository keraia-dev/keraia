# SPDX-License-Identifier: Apache-2.0
"""Annex B against the published vectors."""

import json
import unittest

from support import vectors

from keraia_verify import biblio, identity, jcs, lookups, people, questions, records, status, titles, venues
from keraia_verify.questions import Question

DATA = vectors("registries")
REGISTRY = {"agency": "doi.org", "csl": "doi.org", "openalex": "openalex", "arxiv": "arxiv", "arxiv-history": "arxiv"}


def body(ref: dict) -> bytes | None:
    text = DATA["bodies"].get(ref["sha256"])
    return None if text is None else text.encode("utf-8")


def named(person) -> dict:
    if person.literal is not None:
        return {"literal": person.literal}
    return {name: value for name, value in (("family", person.family), ("given", person.given)) if value}


def question(said: dict) -> Question:
    return Question(said["ask"], REGISTRY.get(said["ask"]) or said["registry"], tuple(said.get("dois", [said["doi"]] if "doi" in said else [])), said.get("id"),
                    said.get("version"), said.get("words"), said.get("author"))


class TextTest(unittest.TestCase):
    def test_words(self):
        """PY-11"""
        for case in DATA["words"]:
            text = case["input"]
            self.assertEqual((biblio.plain(text), list(biblio.words(text)), titles.is_english(text)), (case["plain"], case["words"], case["english"]), text)

    def test_identifiers(self):
        for case in DATA["dois"]:
            self.assertEqual(biblio.doi(case["input"]), case["doi"], case["input"])
        for case in DATA["arxiv"]:
            found = biblio.arxiv(case["input"])
            self.assertEqual(found and {name: value for name, value in (("id", found[0]), ("version", found[1])) if value is not None}, case["found"], case["input"])

    def test_what_a_reference_claims(self):
        for case in DATA["claims"]:
            found = biblio.claim_of(case["csl"])
            shown = {"dois": list(found.dois), "links": [list(link) for link in found.links], "mentions": list(found.mentions), "authors": [named(one) for one in found.authors],
                     "truncated": found.truncated, "editors": [named(one) for one in found.editors], "kind": found.kind}
            more = {"arxivVersion": found.version, "title": found.title, "year": found.year, "venue": found.venue, "text": found.text}
            self.assertEqual(shown | {name: value for name, value in more.items() if value is not None}, case["claim"], case["csl"])

    def test_titles(self):
        for case in DATA["titles"]:
            found = titles.compare(case["claimed"], case["registered"])
            changed = [[" ".join(one), " ".join(two)] for one, two in found.changed]
            self.assertEqual((found.status, changed, found.unclear), (case["status"], case["changed"], case.get("isUnclear", False)), case["claimed"])

    def test_names(self):
        for case in DATA["names"]:
            self.assertEqual(named(people.person(case["input"])), case["person"], case["input"])
        for case in DATA["persons"]:
            one, two = (biblio.Person(case[name].get("family", ""), case[name].get("given", ""), case[name].get("literal")) for name in "ab")
            self.assertEqual((people.relation(one, two), people.relation(two, one)), (case["relation"],) * 2, case)

    def test_authors(self):
        def shown(person):
            return f"{person.given} {person.family}".strip()
        for case in DATA["authors"]:
            claimed, registered = ([people.person(name) for name in case[side]] for side in ("claimed", "registered"))
            found = people.authors(claimed, case["truncated"], registered, case["complete"])
            self.assertEqual((found.status, [shown(one) for one in found.extra], [shown(one) for one in found.omitted], [[shown(one), shown(two)] for one, two in found.renamed],
                              found.reordered), (case["status"], case["extra"], case["omitted"], case["renamed"], case["reordered"]), case)

    def test_venues(self):
        for case in DATA["venues"]:
            found = [venues.series(case["a"]), venues.series(case["b"])], venues.same_venue(case["a"], case["b"])
            self.assertEqual(found, (case["series"], case["same"]), case)


class AnswerTest(unittest.TestCase):
    def test_addresses(self):
        """PY-12"""
        for case in DATA["requests"]:
            asked = question(case["question"])
            self.assertEqual((questions.address(asked), asked.accept, asked.registry), (case["url"], case["accept"], case["registry"]))
            self.assertEqual(questions.answered({"registry": case["registry"], "fetch": {"url": case["url"], "accept": case["accept"]}}), asked)
            self.assertIsNone(questions.answered({"registry": case["registry"], "fetch": {"url": case["url"] + "&mailto=x", "accept": case["accept"]}}))

    def test_what_an_answer_says(self):
        for case in DATA["answers"]:
            asked, says = questions.answered(case["response"]), case["says"]
            with self.subTest(case["response"]["fetch"]["url"]):
                try:
                    found = records.read(asked, case["response"], body)
                except records.Silent as silence:
                    self.assertEqual({"silence": silence.reason}, says)
                    continue
                self.assertEqual((found.complete, len(found.records)), (says.get("complete"), len(says.get("works", []))))
                if asked.ask == "agency":
                    self.assertEqual(found.agencies, says["agencies"])
                for record, work in zip(found.records, says.get("works", [])):
                    self.assertEqual(self.shown(record), {name: work[name] for name in self.shown(record) if name != "notices"} | {
                        "notices": [(notice["effect"], notice["date"]) for notice in work["notices"]]})

    @staticmethod
    def shown(record) -> dict:
        return {"registry": record.registry, "ids": list(record.ids), "kind": record.kind, "titles": list(record.titles),
                "authors": [{"family": one.family, "given": one.given} for one in record.authors], "authorsComplete": record.complete, "years": list(record.years),
                "venues": list(record.venues), "notices": [(notice.effect, notice.date) for notice in record.notices], "published": list(record.published),
                "preprints": list(record.preprints), "latest": record.latest}


class CheckTest(unittest.TestCase):
    @staticmethod
    def result(check: dict) -> tuple:
        return check["verdict"], check.get("reason"), frozenset(check["flags"]), check.get("resolved"), check.get("reinstated", False)

    def compare(self, case, found: dict):
        for code, outcome in found.items():
            self.assertEqual(outcome.shown, self.result(case["checks"][code]), (case["name"], code))

    def test_entries(self):
        """PY-13"""
        for case in DATA["entries"]:
            claim, answers = biblio.claim_of(case["csl"]), lookups.Lookups(case["responses"], body)
            found = identity.identify(claim, answers)
            known = status.is_known(found)
            self.compare(case, {"D-ID": found, "D-RETRACT": status.retraction(*status.of_entry(claim, found), answers) if known else status.NO_IDENTIFIER,
                                "D-VERSION": status.version(claim, found, answers) if known else status.NO_IDENTIFIER})

    def test_sources(self):
        for case in DATA["sources"]:
            claim, answers = biblio.claim_of(case["csl"]), lookups.Lookups(case["responses"], body)
            found = identity.identify_source(claim, answers)
            self.compare(case, {"D-ID": found, "D-RETRACT": status.retraction(case["source"], case["aliases"], claim, answers), "D-VERSION": status.version(claim, found, answers)})

    def test_snapshots(self):
        for case in DATA["snapshots"]:
            authors = biblio.persons(case["authors"])
            found = status.snapshot(case["text"], case["pages"], case["ids"], case["titles"], authors[0] if authors else None)
            self.assertEqual((found.verdict, found.reason), (case["verdict"], case.get("reason")), case["name"])

    def test_a_question_without_an_answer(self):
        """PY-14: a result never rests on an answer that is not there."""
        case = next(case for case in DATA["entries"] if case["name"] == "everything agrees")
        for left_out in range(len(case["responses"])):
            answers = lookups.Lookups([response for at, response in enumerate(case["responses"]) if at != left_out], body)
            claim = biblio.claim_of(case["csl"])
            with self.assertRaises(lookups.Open, msg=case["responses"][left_out]["fetch"]["url"]):
                found = identity.identify(claim, answers)
                status.retraction(*status.of_entry(claim, found), answers)
                status.version(claim, found, answers)


def record(registry="crossref", ids=("doi:10.1000/a",), title="The habits of small numbers", people=("Ada Berg", "Bo Lind"), year=2020, kind="article", venue="Annals of Counting", **more):
    return records.Record(registry, tuple(ids), kind, (title,), tuple(people_of(people)), True, (), (year,), (venue,), **more)


def people_of(names):
    return [biblio.Person(name.split()[1], name.split()[0]) for name in names]


def claimed(**more) -> biblio.Claimed:
    return biblio.claim_of({"type": "article-journal", "title": "The habits of small numbers", "author": [{"given": "Ada", "family": "Berg"}, {"given": "Bo", "family": "Lind"}],
                            "issued": {"date-parts": [[2020]]}, "container-title": "Annals of Counting"} | more)


class Known:
    """Registries that know some records. `silent` are DOIs and registries that say nothing."""

    def __init__(self, dois=None, found=None, versions=None, journals=(), aliases=None, silent=()):
        self.dois, self.found, self.versions, self.names = dois or {}, found or {}, versions or {}, journals
        self.aliases, self.silent, self.used, self.asked = aliases or {}, silent, ["2026-12-01T00:00:00.000Z"], []

    def agency(self, name):
        return "Crossref"

    def alias(self, name):
        return self.aliases.get(name)

    def record(self, name):
        if name in self.silent:
            raise records.Silent
        return self.dois.get(name, lookups.ABSENT)

    def by_doi(self, registry, name):
        return next((one for one in self.found.get(registry, ()) if biblio.source_of(name) in one.ids), lookups.ABSENT)

    def version(self, name, number):
        return self.versions.get(name, lookups.ABSENT)

    def journals(self, name):
        self.asked.append(name)
        return self.names

    def search(self, claim, registry):
        found = [lookups.judge(claim, one) for one in self.found.get(registry, ())]
        return lookups.Search(tuple(one for one in found if one.fit != "other"), "timeout" if registry in self.silent else None)

    def halves(self, claim, registry):
        return []


class RuleTest(unittest.TestCase):
    """Rules of the annex that the vectors have no case for."""

    def test_formulas_that_are_filed_twice(self):
        """PY-42"""
        for text, forms in (("the mod k $k$ index", ("the mod k index", "the mod k $k$ index")), ("On x(x) maps", ("On x(x) maps", "On x) maps")),
                            ("New York New York", ("New York New York",))):
            self.assertEqual(biblio.forms(text), forms)

    def test_titles(self):
        for one, two, status_ in (("Fission of 235U nuclei today", "Fission of U-235 nuclei today", "same"), ("Report of 5 May 2019 here", "Report of May 5th 2019 here", "same"),
                                  ("Search for B0 to K decays at LHCb now", "Search for\n\n decays at LHCb now", "variant"), ("Deep things", "Deep things (in Russian)", "same")):
            self.assertEqual(titles.compare(one, two).status, status_, one)

    def test_prescripts_come_first(self):
        self.assertEqual(biblio.plain("<mml:mmultiscripts><mi>U</mi><mprescripts/><mn>235</mn></mml:mmultiscripts>"), "235U")

    def test_journals(self):
        self.assertTrue(venues.is_journal("Journal of the American Chemical Society", "JACS"))
        self.assertTrue(venues.is_journal("Physical Review Letters", "Phys. Rev. Lett."))
        self.assertFalse(venues.is_journal("Physics", "Physical Review Letters"))

    def test_an_alias_and_journals(self):
        def says(url, value):
            data = json.dumps(value).encode()
            response = {"registry": "doi.org" if "doi.org" in url else "openalex", "fetch": {"url": url, "accept": "application/json", "outcome": "ok", "redirects": [], "body": 0, "sha256": jcs.sha256(data)}}
            return records.read(questions.answered(response), response, lambda ref: data)
        alias = "https://doi.org/api/handles/10%2Fabc?type=HS_ALIAS"
        self.assertEqual(says(alias, {"responseCode": 1, "handle": "10/ABC", "values": [{"type": "URL", "data": {"value": "x"}}, {"type": "HS_ALIAS", "data": {"value": "10.1000/X"}}]}).names, ("10.1000/x",))
        with self.assertRaises(records.Silent):
            says(alias, {"responseCode": 1, "handle": "10/abd", "values": []})
        self.assertEqual(says("https://api.openalex.org/autocomplete/sources?q=Acta%20Math.", {"results": [{"display_name": "Acta Mathematica"}]}).names, ("Acta Mathematica",))

    def test_the_year_in_a_doi(self):
        early, late = record(ids=("doi:10.1016/j.x.2018.03.004",), year=2021), record(year=2021)
        self.assertEqual([lookups.judge(claimed(issued={"date-parts": [[2018]]}), one).year for one in (early, late)], ["near", "far"])
        self.assertEqual(lookups.judge(claimed(issued={"date-parts": [[2018]]}, note="in press"), late).year, "near")

    def test_every_identifier_is_judged(self):
        """PY-43: a match under one identifier does not hide what stands under another one."""
        other = record(ids=("doi:10.1000/b",), title="A wholly different treatise on tides", people=("Cy Moen",))
        claim = claimed(DOI="10.1000/a", URL="https://doi.org/10.1000/b")
        self.assertEqual(identity.identify(claim, Known({"10.1000/a": record(), "10.1000/b": other}, {"dblp": [record("dblp")]})).reason, "identifier_conflict")
        same = Known({"10.1000/a": record(), "10.1000/b": record(ids=("doi:10.1000/b",))})
        self.assertEqual(identity.identify(claim, same).shown, ("pass", None, frozenset(), "doi:10.1000/a", False))
        self.assertEqual(identity.identify(claim, Known({"10.1000/a": record()}, silent=("10.1000/b",))).verdict, "inconclusive")

    def test_a_moved_and_a_short_identifier(self):
        moved = Known({"10.1000/a": record(ids=("doi:10.1000/new",))})
        self.assertEqual(identity.identify(claimed(DOI="10.1000/a"), moved).resolved, "doi:10.1000/new")
        self.assertEqual(identity.identify(claimed(DOI="10/abc"), Known({"10.1000/a": record()}, aliases={"10/abc": "10.1000/a"})).resolved, "doi:10.1000/a")

    def test_the_title_of_the_preprint(self):
        article = record(title="The habits of small numbers in large samples", ids=("doi:10.1000/a",), published=(), preprints=("arxiv:2001.00001",))
        preprint = record("arxiv", ("arxiv:2001.00001",), kind="preprint", venue="arXiv")
        claim = claimed(DOI="10.1000/a", title="The habits of small numbers in tiny samples")
        self.assertEqual(lookups.judge(claim, article).fit, "title")
        first = preprint._replace(titles=(claim.title,))
        self.assertEqual(identity.identify(claim, Known({"10.1000/a": article}, {"arxiv": [first]})).shown[:2], ("pass", None))
        self.assertEqual(identity.identify(claim, Known({"10.1000/a": article}, {"arxiv": [first._replace(ids=("arxiv:2001.00002",))]})).reason, "ambiguous_match")
        self.assertEqual(identity.identify(claim, Known({"10.1000/a": article})).reason, "title_mismatch")

    def test_a_journal_that_nobody_indexes(self):
        """PY-44"""
        claim = claimed(title="The learning of numbers in schools")
        self.assertEqual(identity.identify(claim, Known(journals=("Annals of Counting",))).reason, "not_found")
        self.assertEqual(identity.identify(claim, Known(journals=("Acta Tidalia",))).reason, "no_independent_record")
        self.assertEqual(identity.identify(claimed(title=claim.title, note="to appear"), Known()).reason, "no_independent_record")

    def test_the_article_behind_a_preprint(self):
        """PY-45"""
        withdrawn = (records.Notice("retracted", "2021-01-01"),)
        preprint = record(ids=("doi:10.1000/p",), kind="preprint", venue="Preprints", published=("doi:10.1000/a",))
        known = Known({"10.1000/p": preprint, "10.1000/a": record(notices=withdrawn)}, {"openalex": [record("openalex", ("doi:10.1000/a", "openalex:W1"))]})
        self.assertEqual(status.retraction("doi:10.1000/p", [], claimed(), known).reason, "retracted")
        stranger = Known({"10.1000/p": preprint, "10.1000/a": record(notices=withdrawn, title="A treatise on tides", people=("Cy Moen",))}, {"openalex": [record("openalex", ("doi:10.1000/p", "openalex:W1"))]})
        self.assertEqual(status.retraction("doi:10.1000/p", [], claimed(), stranger).verdict, "pass")


if __name__ == "__main__":
    unittest.main()

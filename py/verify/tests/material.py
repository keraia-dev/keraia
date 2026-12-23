# SPDX-License-Identifier: Apache-2.0
"""Correct bundles of the three profiles, made from the published ledger of `document.json`."""

import copy
import json
from functools import cache

from forge import KERNEL, PERSON, Case, Redo, bibliography, close, fresh, later, ulid
from support import vectors

from keraia_verify import jcs, questions
from keraia_verify.lookups import Lookups, Open
from keraia_verify.questions import Question
from keraia_verify.registries import Registries

TITLES = {"doi:10.1000/dense": "The Dense Retriever Outperforms a Strong Lucene-BM25 System",
          "doi:10.1000/closed": "Nothing of Its Text May Be Passed on to Other People"}
AUDITOR = {"kind": "model", "role": "auditor", "provider": "faux", "model": "judge-1", "family": "faux/b"}
KINDS = ("fragment_swap", "other_passage", "number_swap", "antonym", "comparison_swap", "overstatement")


def answer(case: Case, question: Question, body, at: str, outcome: str = "ok") -> dict:
    """A recorded answer of a registry."""
    fetch = {"method": "GET", "url": questions.address(question), "accept": question.accept, "at": at, "redirects": [], "cached": False}
    if outcome == "undetermined":
        return {"registry": question.registry, "fetch": fetch | {"outcome": outcome, "reason": body}}
    ref = case.blob(body)
    size = len(case.blobs[ref["sha256"]])
    return {"registry": question.registry, "fetch": fetch | {"outcome": outcome, "status": 404 if outcome == "not_found" else 200, "sha256": ref["sha256"], "bytes": size, "body": ref}}


def oracle(case: Case, csl: dict, kind: str = "fine"):
    """A world in which there is one work, and what its registries say: `fine`, `absent`, `concern`, `retracted` or `silent`."""
    item = {"DOI": csl["DOI"], "type": "proceedings-article", "title": [csl["title"]], "author": csl["author"], "issued": csl["issued"], "container-title": [csl["container-title"]]}
    if kind in ("concern", "retracted"):
        notice = {"type": "expression_of_concern" if kind == "concern" else "retraction", "DOI": "10.1000/notice", "updated": {"date-time": "2020-01-01T00:00:00Z"}}
        item["updated-by"] = [notice]
    work = {"id": "https://openalex.org/W1", "doi": f"https://doi.org/{csl['DOI']}", "display_name": csl["title"], "publication_year": csl["issued"]["date-parts"][0][0],
            "type": "article", "is_retracted": kind == "retracted", "is_pulled": False}

    def says(question: Question, at: str) -> dict:
        if kind == "silent":
            return answer(case, question, "timeout", at, "undetermined")
        if question.ask == "agency":
            return answer(case, question, [{"DOI": name} | ({"status": "DOI does not exist"} if kind == "absent" else {"RA": "Crossref"}) for name in question.dois], at)
        items = [item] if question.ask == "dois" and kind != "absent" else []
        if question.registry == "crossref":
            return answer(case, question, {"status": "ok", "message-type": "work-list", "message": {"total-results": len(items), "items": items}}, at)
        if question.registry == "dblp":
            return answer(case, question, {"result": {"hits": {"@total": "0"}}}, at)
        if question.ask == "title":
            return answer(case, question, {"meta": {"count": 0}, "results": []}, at)
        return answer(case, question, work if items else {"error": "Not Found", "message": "no such work"}, at, "ok" if items else "not_found")
    return says


def research(case: Case, event: dict, says) -> None:
    """Asks for a check what it wants to know, one question after the other, as the program that recorded it did."""
    registries, responses = Registries(Redo(case).bundle(), lambda *_, **__: None), []
    registries.run()
    event["data"]["responses"] = responses
    while True:
        try:
            registries._work(event["data"]["code"], event["data"]["target"], Lookups(responses, lambda ref: case.blobs.get(ref["sha256"])))
            return
        except Open as wanted:
            responses.append(says(wanted.question, event["ts"]))


def looks(case: Case, source: str, kind: str) -> list:
    """Gives the checks of a source the answers of such a world, and names these checks."""
    csl = json.loads(case.blobs[case.find("source.registered", source=source)["data"]["csl"]["sha256"]])
    found = [event for event in case.events if event["type"] == "check.recorded" and "data" in event and event["data"]["target"].get("source") == source
             and event["data"]["code"] in ("D-ID", "D-RETRACT")]
    for event in found:
        research(case, event, oracle(case, csl, kind))
    return found


def _answered(case: Case) -> None:
    """Gives the made-up checks of the two sources real answers, with titles that stand in the texts."""
    for source, title in TITLES.items():
        event = case.find("source.registered", source=source)
        csl = json.loads(case.blobs[event["data"]["csl"]["sha256"]]) | {"title": title, "DOI": source[4:]}
        csl.setdefault("container-title", "Journal of Closed Matters")
        event["data"]["csl"] = case.blob(csl)
    case.seal()
    for source in TITLES:
        looks(case, source, "fine")


def _probed(case: Case, caught: int = 10) -> None:
    """Gives every audit of the ledger its claims and its probes."""
    for start in [event for event in case.events if event["type"] == "audit.started"]:
        at = case.events.index(start) + 1
        end = next(at for at in range(at, len(case.events)) if case.events[at]["type"] == "audit.completed")
        checked = [event["data"]["target"] for event in case.events[at:end] if event["type"] == "check.recorded"]
        start["data"]["claims"] = [dict(target) for target in checked]
        for number in range(10):
            probe = {"probe": ulid(), "audit": start["data"]["audit"], "kind": KINDS[number % 6], "of": dict(checked[0]), "statement": "It is made up.",
                     "fragments": [case.find("fragments.segmented")["data"]["fragments"][0]["id"]], "verdict": "fail" if number < caught else "pass"}
            case.add("probe.recorded", probe, at=end, actor=AUDITOR, session=start["session"])


def _open(case: Case) -> None:
    """Lets the text of the closed source be passed on, so that nothing of the bundle is left out."""
    stored = case.find("snapshot.stored", source="doi:10.1000/closed")
    stored["data"] |= {"redistributable": True, "license": {"spdx": "CC-BY-4.0", "via": "test"}}


def group(case: Case, claim: str) -> list:
    """The events of a claim: its handle, the claim and the checks that follow it."""
    at = next(at for at, event in enumerate(case.events) if event["type"] == "claim.asserted" and event.get("data", {}).get("claim") == claim)
    end = at + 1
    while case.events[end]["type"] == "check.recorded" and case.events[end].get("data", {}).get("target", {}).get("claim") == claim:
        end += 1
    return case.events[at - 1:end]


def again(case: Case, events: list, renamed: dict, at: int | None = None) -> list:
    """Copies events with new names, and puts them somewhere, or behind the last of them."""
    copies = json.loads(json.dumps(events))
    for event in copies:
        about = event["data"]
        event |= {"id": ulid(), "hash": fresh()}
        event.pop("command", None)
        for name in ("check", "audit", "probe"):
            if name in about:
                renamed.setdefault(about[name], ulid())
        for entry in about.get("evidence", ()):
            renamed[entry["id"]] = ulid()
    text = json.dumps(copies)
    for before, after in renamed.items():
        text = text.replace(before, after)
    copies = json.loads(text)
    at = case.events.index(events[-1]) + 1 if at is None else at
    case.events[at:at] = copies
    return copies


def state(case: Case, cm: str, handle: str, paragraph: int, at: int | None = None) -> dict:
    """One more statement that only the auditor confirms, with an audit of its own, before the first audit. With a place there is no audit."""
    model = group(case, case.find("claim.asserted", kind="paraphrase")["data"]["claim"])
    claim, start = ulid(), case.events.index(case.find("audit.started"))
    audit = case.events[start:start + 1 + next(at for at, event in enumerate(case.events[start:]) if event["type"] == "audit.completed")]
    asserted = again(case, model, {model[0]["data"]["target"]["claim"]: claim, model[0]["data"]["handle"]: handle}, start if at is None else at)[1]
    asserted["data"] |= {"cm": cm, "paragraph": paragraph, "ord": 0}
    if at is None:
        again(case, audit, {model[0]["data"]["target"]["claim"]: claim})
    return asserted


def revise(case: Case, claim: str, cm: str, at: int) -> dict:
    """The next version of a claim, with its checks."""
    versions = [event for event in case.events if event["type"] in ("claim.asserted", "claim.revised") and "data" in event and event["data"]["claim"] == claim]
    first, *checks = again(case, group(case, claim)[1:], {}, at)
    about = first["data"] | {"version": len(versions) + 1, "cm": cm, "postAudit": False}
    first |= {"type": "claim.revised", "data": {name: value for name, value in about.items() if name not in ("document", "ord", "paragraph", "section", "slot")}}
    for check in checks:
        check["data"]["target"]["version"] = about["version"]
    key = ulid()
    for index, event in enumerate((first, *checks)):
        event["command"] = {"key": key, "fingerprint": "hmac-" + jcs.sha256(key.encode("ascii")), "index": index, "count": len(checks) + 1}
    return first


def last_of(case: Case, first: dict) -> dict:
    """The last event of the command that an event begins."""
    return case.events[case.events.index(first) + first["command"]["count"] - 1]


def end_and_go_on(case: Case) -> None:
    """Lets the session of a release end, and another one begin and build the document again."""
    session, started, built = ulid(), case.find("session.started"), case.find("document.built")
    close(case, started["session"])
    ts = case.events[-1]["ts"]
    case.add("session.started", copy.deepcopy(started["data"]) | {"continues": {"session": started["session"], "seq": len(case.events) - 1}}, session=session)
    case.add("document.built", copy.deepcopy(built["data"]) | {"build": ulid(), "branch": session, "profile": "draft"}, session=session, ts=later(ts, minutes=1))
    Redo(case).run()


def web(case: Case) -> Case:
    """Adds a page of the web, and a statement about it."""
    source, page = "url:https://example.org/page", "The page of the web says that every retriever needs an index, and that an index is never quite finished, whatever its owner may think of it."
    ref = {"sources": [source]}
    content = case.blob(f"<p>{page}</p>", "source_text", **ref)
    fetch = {"method": "GET", "url": source[4:], "at": "2026-12-03T10:00:20.000Z", "redirects": [], "cached": False, "outcome": "ok", "status": 200, "sha256": content["sha256"], "bytes": len(page) + 7}
    session, at = case.find("session.started")["session"], case.events.index(case.find("audit.started"))
    model = {name: case.find(name)["data"] for name in ("snapshot.extracted", "fragments.segmented")}
    text, structure = case.blob(page, "source_text", **ref), case.blob({"citations": [], "pages": [], "references": None, "sections": []}, "source_text", **ref)
    fragment = ulid()
    for kind, about in (
        ("source.registered", {"source": source, "aliases": [], "csl": case.blob({"type": "webpage", "title": "The page"}), "cslOrigin": "web-page", "via": "web", "responses": []}),
        ("snapshot.stored", {"content": content, "source": source, "readAs": source, "readVersion": "unknown", "origin": "web", "url": source[4:], "finalUrl": source[4:],
                             "fetchedAt": fetch["at"], "contentType": "text/html", "bytes": fetch["bytes"], "access": "full_text", "license": {"spdx": "CC-BY-4.0", "via": "test"},
                             "redistributable": True, "attempts": [{"origin": "web", "fetch": fetch}]}),
        ("snapshot.extracted", model["snapshot.extracted"] | {"snapshot": content["sha256"], "text": text, "structure": structure}),
        ("fragments.segmented", model["fragments.segmented"] | {"snapshot": content["sha256"], "text": text["sha256"], "selectors": case.blob([], "source_text", **ref),
                                                                 "fragments": [{"id": fragment}]}),
        ("check.recorded", {"check": ulid(), "target": {"source": source, "snapshot": content["sha256"]}, "code": "D-WEB-ID", "algorithm": "D-WEB-ID@1", "inputs": [],
                            "responses": [{"registry": "web", "fetch": fetch}], "verdict": "pass", "flags": []}),
        ("handle.issued", {"document": "review", "handle": "e:22222", "target": {"kind": "fragment", "fragment": fragment, "snapshot": content["sha256"]}}),
    ):
        case.add(kind, about, at=at, session=session)
        at += 1
    state(case, "An index is never finished [[e:22222]].", "c:33333", 8)
    case.add("bibkey.assigned", {"source": source, "key": "example2026page"}, at=case.events.index(case.find("bibkey.assigned")), session=session)
    commands(case)
    return case


def commands(case: Case) -> None:
    """Every claim and its checks are one command; names and counts are made anew."""
    for claim in _claims(case):
        events = group(case, claim)[1:]
        key = events[0].get("command", {}).get("key") or ulid()
        for index, event in enumerate(events):
            event["command"] = {"key": key, "fingerprint": "hmac-" + jcs.sha256(key.encode("ascii")), "index": index, "count": len(events)}


def _other_document(case: Case) -> None:
    """A session of another document in the middle, of which the bundle shows only that there was something."""
    session, doc, at = ulid(), "f" * 32, case.events.index(case.find("document.created")) + 1
    for kind, about in (("session.started", {"document": "other"}), ("input.received", {}), ("claim.asserted", {}), ("check.recorded", {}), ("audit.completed", {}),
                        ("session.ended", {})):
        case.hide(case.add(kind, about, at=at, session=session, doc=doc))
        at += 1


@cache
def _draft(is_open: bool, others: bool) -> Case:
    data = vectors("document")
    case = Case(copy.deepcopy(data["events"]), {name: text.encode("utf-8") for name, text in data["blobs"].items()}, "draft")
    case.find("snapshot.stored", source="doi:10.1000/dense")["data"]["license"]["spdx"] = "CC-BY-4.0"
    if is_open:
        _open(case)
    session = case.find("session.started")["session"]
    case.find("policy.recorded")["data"]["policy"]["numbers"]["glossary"] = ["GPT-4"]
    judged = case.find("claim.asserted", kind="paraphrase")
    judged["data"]["cm"] = judged["data"]["cm"].replace("retrieval gains", "retrieval with GPT-4 gains")
    state(case, "The retriever is better [[e:73w4h]].", "c:22222", 7)
    commands(case)
    case.add("input.received", {"text": case.blob("Write about retrieval.", "chat"), "mode": "queue", "origin": "user"},
             at=case.events.index(case.find("plan.recorded")), actor=PERSON, session=session)
    if others:
        _other_document(case)
    _answered(case)
    _probed(case)
    close(case, session)
    return Redo(case).run()


def draft(is_open: bool = True, others: bool = True) -> Case:
    """A draft with a claim of every kind. If not `is_open`, the text of one source may not be passed on; without `others`, nothing is hidden."""
    return _draft(is_open, others).copy()


def decide(case: Case, decision: str, claim: str, at: int | None = None, session=None, **more) -> dict:
    """A decision of a person about the last version of a claim."""
    versions = [event for event in case.events if event["type"] in ("claim.asserted", "claim.revised") and "data" in event and event["data"]["claim"] == claim]
    about = {"decision": decision, "claim": claim, "version": versions[-1]["data"]["version"], "on": versions[-1]["hash"]}
    return case.add("human.decided", about | more, at=at, actor=PERSON, session=session)


def _claims(case: Case, **data) -> list:
    return [event["data"]["claim"] for event in case.events if event["type"] == "claim.asserted" and "data" in event and all(event["data"].get(name) == value for name, value in data.items())]


def judged(case: Case, verdict: str) -> list:
    """The checks of the auditor with a verdict."""
    return [event for event in case.events if event["type"] == "check.recorded" and "data" in event and event["data"]["code"] == "M-SUPPORT-AUDIT" and event["data"]["verdict"] == verdict]


def raw_release(others: bool = True) -> Case:
    """The events of a release before anything is computed, so that a test can change what happens."""
    case = draft(others=others)
    session = case.find("session.started")["session"]
    built = case.find("document.built")
    case.events = case.events[:case.events.index(built)]
    case.find("policy.recorded")["data"]["policy"]["human"] |= {"sample_size": 1, "sign_plan": True}
    ts, release = case.events[-1]["ts"], ulid()

    def add(kind: str, data: dict, minutes: int, actor=KERNEL) -> dict:
        return case.add(kind, data, actor=actor, session=session, ts=later(ts, minutes=minutes))
    for claim in _claims(case, kind="authorial") + _claims(case, kind="absence"):
        decide(case, "sign", claim, session=session)
    decide(case, "sign", _claims(case, kind="inference")[0], session=session)
    decide(case, "accept_unverified", judged(case, "inconclusive")[0]["data"]["target"]["claim"], session=session)
    failed = judged(case, "fail")[0]["data"]
    decide(case, "sign", failed["target"]["claim"], session=session, against=failed["check"], reason="The passage says so in other words.")
    add("human.decided", {"decision": "sign_plan", "plan": case.find("plan.recorded")["data"]["plan"]}, 1, PERSON)
    add("release.started", {"release": release, "document": "review"}, 2)
    add("release.sampled", {"release": release, "seed": jcs.sha256(b""), "population": [], "claims": []}, 3)
    case.events.append(copy.deepcopy(built) | {"ts": later(ts, minutes=5)})
    case.events[-1]["data"]["profile"] = "release"
    add("release.gated", {"release": release, "document": "review", "ir": "", "build": "", "outcome": "ready", "obligations": []}, 6)
    add("release.signed", {"release": release, "document": "review", "ir": "", "build": "", "statement": {}}, 7, PERSON)
    case.profile = "release"
    return case


def finish(case: Case, *keep) -> Case:
    """Computes a release, and lets a person look at just the claims of the sample."""
    Redo(case, keep).run()
    sampled = case.find("release.sampled")
    about, at = sampled["data"], case.events.index(sampled) + 1
    population = [ref["claim"] for ref in about["population"]]
    case.events[at:] = [event for event in case.events[at:] if not (event["type"] == "human.decided" and event["data"].get("claim") in population)]
    for ref in about["claims"]:
        decide(case, "sign", ref["claim"], at=at, session=sampled["session"])
    return Redo(case, keep).run()


@cache
def _release(others: bool) -> Case:
    return finish(raw_release(others))


def release(others: bool = True) -> Case:
    """A signed release."""
    return _release(others).copy()


CASES = {"draft": draft, "release": release, "check-bib": bibliography}

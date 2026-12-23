# SPDX-License-Identifier: Apache-2.0
"""The step `registries`: checks of works, derived again from the recorded answers (B.15)."""

from collections import Counter
from urllib.parse import urlsplit

from . import jcs, status
from .biblio import claim_of, persons, string
from .bundle import Bundle
from .history import record
from .identity import identify, identify_source
from .lookups import Lookups, Open
from .redaction import entries

WORKS = ("D-ID", "D-RETRACT", "D-VERSION")
CODES = (*WORKS, "D-SNAPSHOT-ID", "D-WEB-ID", "D-ORIGIN")


class Missing(Exception):
    """Something that a check needs is not in the bundle."""


class Differs(Exception):
    """No result at all follows from what is recorded, so it cannot be the recorded one."""


def said(event: dict) -> tuple:
    """The recorded result, in the form of the derived ones."""
    about = event["data"]
    return about["verdict"], about.get("reason"), frozenset(about["flags"]), about.get("resolved"), about.get("reinstated", False)


def _about(target: dict) -> tuple:
    return target.get("bibliography"), target.get("entry"), target.get("source")


class Registries:
    def __init__(self, bundle: Bundle, add):
        self.bundle, self.add = bundle, add
        self.registered, self.snapshots, self.structures, self.bibliographies = {}, {}, {}, {}
        self.identified = {}  # entry or source -> the last D-ID about it
        self.work = {}  # hash of a file of the agent -> True

    def run(self) -> None:
        counts = Counter()
        # An entry has one D-ID (`check_missing`), and no rule says that it stands before the others.
        for event in reversed(self.bundle.full):
            if event["type"] == "check.recorded" and event["data"]["algorithm"] == "D-ID@1" and "bibliography" in event["data"]["target"]:
                self.identified[_about(event["data"]["target"])] = event
        for event in self.bundle.full:
            kind, about = event["type"], event["data"]
            if kind == "source.registered":
                self.registered[about["source"]] = about
            elif kind == "snapshot.stored":
                self.snapshots[about["content"]["sha256"]] = about
            elif kind == "snapshot.extracted" and about["outcome"] == "ok":
                self.structures[about["snapshot"]] = about
            elif kind == "bibliography.recorded":
                self.bibliographies[about["bibliography"]] = event
            elif kind in ("workspace.written", "workspace.observed"):
                self._note_work(about)
            elif kind == "check.recorded" and about["code"] in CODES:
                target = about["target"]
                if "bibliography" in target:
                    counts[target["bibliography"], target["entry"], about["code"]] += 1
                if about["code"] == "D-ID" and about["algorithm"] == "D-ID@1":
                    self.identified[_about(target)] = event
                self._check(event)
                self.bundle.tick(event["seq"])
        for name, event in self.bibliographies.items():
            for entry in range(event["data"]["count"]):
                for code in WORKS:
                    if counts[name, entry, code] != 1:
                        self.add("check_missing", seq=event["seq"], detail=f"entry {entry}: {code} is there {counts[name, entry, code]} times")

    def _check(self, event: dict) -> None:
        about, target = event["data"], event["data"]["target"]
        where = {"seq": event["seq"]} | ({"source": target["source"]} if "source" in target else {})
        if about["algorithm"] != f"{about['code']}@1":
            self.add("other_algorithm", **where, detail=about["algorithm"])
            return
        try:
            found = self._derive(event)
        except Missing as error:
            self.add("response_missing", **where, detail=f"{about['code']}: {error}")
            return
        except Differs as error:
            self.add("check_differs", **where, detail=f"{about['code']}: {error}")
            return
        if found is not None and found != said(event):
            shown = " ".join(str(part) for part in (found[0], found[1], *sorted(found[2]), found[3]) if part)
            self.add("check_differs", **where, detail=f"{about['code']}: the rule gives {shown or 'nothing'}")

    def _derive(self, event: dict) -> tuple | None:
        about = event["data"]
        code, target = about["code"], about["target"]
        if code == "D-ORIGIN":
            return self._origin(event)
        if code == "D-WEB-ID":
            return self._web(about)
        if code == "D-SNAPSHOT-ID":
            return self._snapshot(target)
        if "source" not in target and "bibliography" not in target:
            raise Differs("this check has no such target")
        if target.get("source", "").startswith("file:"):
            if about["verdict"] != "inconclusive":
                raise Differs("a file that is known as no work has nothing to pass or fail")
            return None
        lookups = Lookups(about.get("responses", []), self.bundle.blobs.content)
        if lookups.unasked:
            raise Differs("an answer to no question of this format")
        try:
            found = self._work(code, target, lookups)
        except Open as question:
            if lookups.bodies_missing:
                raise Missing("the body of an answer") from None
            raise Differs(f"an open question, {question}") from None
        if found != said(event) and lookups.bodies_missing:
            raise Missing("the body of an answer")
        return found

    def _item(self, target: dict) -> dict:
        """The CSL-JSON of the entry or source."""
        if "bibliography" in target:
            event = self.bibliographies.get(target["bibliography"])
            found = event and entries(self.bundle, event["data"])
            if not found or target["entry"] >= len(found):
                raise Missing("the entry")
            item = found[target["entry"]]
            item = item.get("csl") if type(item) is dict else None
        else:
            about = self.registered.get(target["source"])
            text = about and self.bundle.blobs.text(about["csl"]["sha256"])
            if text is None:
                raise Missing("the record of the source")
            item = record(text)
        return item if type(item) is dict else {}

    def _identity(self, target: dict, lookups: Lookups) -> tuple:
        """What D-ID found out about the work, from the answers of that check, which the others do not repeat; without one from their own."""
        event = self.identified.get(_about(target))
        if event:
            lookups = Lookups(event["data"].get("responses", []), self.bundle.blobs.content)
        claim = claim_of(self._item(target))
        try:
            return claim, identify_source(claim, lookups, strict=False) if "source" in target else identify(claim, lookups)
        except Open:
            if lookups.bodies_missing:
                raise Missing("the body of an answer") from None
            raise

    def _work(self, code: str, target: dict, lookups: Lookups) -> tuple:
        is_source = "source" in target
        if code == "D-ID":
            claim = claim_of(self._item(target))
            return (identify_source(claim, lookups) if is_source else identify(claim, lookups)).shown
        if code == "D-RETRACT" and is_source:
            return status.retraction(target["source"], self.registered[target["source"]]["aliases"], claim_of(self._item(target)), lookups).shown
        if code == "D-VERSION" and is_source and claim_of(self._item(target)).kind != "preprint":
            return status.Status("pass").shown
        claim, identity = self._identity(target, lookups)
        if not is_source and not status.is_known(identity):
            return status.NO_IDENTIFIER.shown
        if code == "D-VERSION":
            return status.version(claim, identity, lookups).shown
        return status.retraction(*status.of_entry(claim, identity), lookups).shown

    # ---- checks without questions

    def _snapshot(self, target: dict) -> tuple | None:
        about = self.structures.get(target.get("snapshot"))
        stored = self.snapshots.get(target.get("snapshot"))
        if not about or not stored:
            raise Differs("there is no text of this snapshot")
        text, structure = self.bundle.blobs.text(about["text"]["sha256"]), self.bundle.blobs.json(about["structure"]["sha256"])
        if text is None or structure is None:
            raise Missing("the text of the source")
        source = target.get("source", stored["source"])
        item = self._item({"source": source})
        # The name of a file stands where nobody knows the title. It says nothing about the text.
        titles = [title] if (title := string(item.get("title"))) and not title.lower().endswith(".pdf") else []
        authors = persons(item.get("author"))
        return status.snapshot(text, structure["pages"], [source, *self.registered[source]["aliases"]], titles, authors[0] if authors else None).shown

    def _web(self, about: dict) -> tuple:
        """The one check that is about the connection, and not about a work."""
        stored = self.snapshots.get(about["target"].get("snapshot"))
        if not stored or stored["origin"] != "web" or not stored["attempts"]:
            raise Differs("it is no page of the web")
        fetch = stored["attempts"][-1]["fetch"]
        steps = [step["url"] for step in fetch["redirects"]]
        if any(urlsplit(url).scheme != "https" for url in [fetch["url"], *steps, *(stored[name] for name in ("url", "finalUrl") if name in stored)]):
            return "inconclusive", "no_tls", frozenset(), about.get("resolved"), False
        if stored.get("finalUrl", stored.get("url")) != stored.get("url") and not steps:
            return "inconclusive", "redirects_missing", frozenset(), about.get("resolved"), False
        responses = about.get("responses", [])
        if len(responses) != 1 or responses[0]["fetch"] != fetch or fetch["outcome"] != "ok" or fetch["sha256"] != stored["content"]["sha256"]:
            raise Differs("the answer is not the one that brought the page")
        return "pass", None, frozenset(), about.get("resolved"), False

    def _note_work(self, about: dict) -> None:
        """Hashes of files that stood in the workspace of the agent. Only with the blobs of the class `work`."""
        blobs = self.bundle.blobs
        if "manifest" in about:
            content = blobs.content(about["manifest"])
            try:
                listed = jcs.parse(content) if content is not None else []
            except jcs.NotJson:
                listed = []
            for entry in listed if type(listed) is list else ():
                if type(entry) is dict:
                    self.work[entry.get("sha256")] = True
        for ref in [about.get("blob"), *(change["after"] for change in about.get("changes", ()))]:
            content = blobs.content(ref) if ref else None
            if content is not None:
                self.work[jcs.sha256(content)] = True

    def _origin(self, event: dict) -> tuple | None:
        about = event["data"]
        if about["verdict"] == "pass" and self.bundle.head.get("included", {}).get("work") and self._file(about["target"]) in self.work:
            return "fail", "agent_file", frozenset(about["flags"]), about.get("resolved"), False
        return None

    @staticmethod
    def _file(target: dict) -> str | None:
        return target.get("file") or target.get("snapshot") or (target["source"][5:] if target.get("source", "").startswith("file:") else None)

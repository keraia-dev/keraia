# SPDX-License-Identifier: Apache-2.0
"""The steps `claims` and `labels`: everything recorded about statements, computed again (A.3, A.7 to A.10)."""

from . import jcs, segments
from .bundle import Bundle
from .checks import Claims, Result, Unknown
from .history import History
from .labels import Labels, _outcome, premises
from .segments import RELATED

SEGMENTER = "segment@1"
LABEL = "label@1"


class ClaimSteps:
    def __init__(self, bundle: Bundle, add):
        self.bundle, self.add = bundle, add

    def run(self) -> None:
        for event in self.bundle.full:
            kind, about = event["type"], event["data"]
            if kind == "handle.issued":
                self._handle(event)
            elif kind == "fragments.segmented":
                self._fragments(event)
            elif kind in ("claim.asserted", "claim.revised") and "session" in event:
                self._content(event)
            elif kind == "check.recorded" and "claim" in about["target"] and about["code"].startswith("D-") and event["actor"]["kind"] == "kernel" and "session" in event:
                self._check(event)
            else:
                continue
            self.bundle.tick(event["seq"])

    # ---- fragments

    def _fragments(self, event: dict) -> None:
        about, blobs, seq = event["data"], self.bundle.blobs, event["seq"]
        if about["segmenter"] != SEGMENTER:
            self.add("other_algorithm", seq=seq, detail=about["segmenter"])
            return
        stored = extracted = None
        for other in self.bundle.index.of("snapshot.stored", "snapshot.extracted"):
            if other["seq"] >= seq:
                break
            if other["type"] == "snapshot.stored" and other["data"]["content"]["sha256"] == about["snapshot"]:
                stored = other["data"]
            elif other["type"] == "snapshot.extracted" and other["data"]["snapshot"] == about["snapshot"] and other["data"]["outcome"] == "ok":
                extracted = other["data"] if other["data"]["text"]["sha256"] == about["text"] else extracted
        if stored is None or extracted is None:
            self.add("fragments_differ", seq=seq, detail="there is no such text of this snapshot")
            return
        where = {"seq": seq, "source": stored["source"]}
        text, structure = blobs.text(about["text"]), blobs.json(extracted["structure"]["sha256"])
        if text is None or structure is None:
            self.add("text_missing", **where)
            if not self._fits(about["fragments"], stored["access"]):
                self.add("fragments_differ", **where, detail="they contradict each other or the access")
            return
        found = segments.fragments(text, structure, stored["access"]) if segments.usable(text, structure) else []
        recorded = [{name: value for name, value in part.items() if name != "id"} for part in about["fragments"]]
        if jcs.dumps(found) != jcs.dumps(recorded):
            self.add("fragments_differ", **where)
        if jcs.digest(segments.selectors(text, found)) != about["selectors"]["sha256"]:
            self.add("selector_differs", **where)

    @staticmethod
    def _fits(parts: list, access: str) -> bool:
        """What can be compared without the text: the order of the fragments, and the flags that follow from section and access."""
        end = 0
        for part in parts:
            section = part.get("section", {}).get("kind")
            flags = [flag for flag in ("secondary_citation",) if flag in part["flags"]] + (["intro_or_related"] if section in RELATED else [])
            flags += [f"{access}_only"] if access != "full_text" else []
            if part["start"] < end or part["end"] <= part["start"] or [flag for flag in part["flags"] if flag != "hidden_text"] != flags:
                return False
            end = part["end"]
        return True

    # ---- handles

    def _handle(self, event: dict) -> None:
        about = event["data"]
        first = self.bundle.history_for_claims(event.get("session"), event["seq"] + 1).handles.get(about["handle"])
        if first and first[0] != about["target"]:
            self.add("content_differs", seq=event["seq"], detail="the handle stands for something else")

    # ---- the content of a version

    def _claims(self, session: str, claim: str, number: int, until: int) -> Claims | None:
        history = self.bundle.history_for_claims(session, until)
        found = history.claims.get(claim)
        version = found and found.version(number)
        return version and Claims(history, version, self.bundle.history_for_claims(session, version.seq))

    def _content(self, event: dict) -> None:
        about = event["data"]
        where = {"seq": event["seq"], "claim": {"claim": about["claim"], "version": about["version"]}}
        found = self._claims(event["session"], about["claim"], about["version"], event["seq"] + 1)
        if found is None or found.version.event is not event:
            self.add("content_differs", **where, detail="no version that follows the ones before it")
            return
        if found.content() != found.version.content:
            self.add("content_differs", **where, detail=found.refused)
        missing = [part for part in found.fragments() if self.bundle.blobs.text(part.text) is None]
        if missing:
            self.add("text_missing", **where)

    # ---- checks of class D

    def _check(self, event: dict) -> None:
        about, seq = event["data"], event["seq"]
        target, code = about["target"], about["code"]
        where = {"seq": seq, "claim": target}
        if about["algorithm"] != f"{code}@1":
            self.add("other_algorithm", **where, detail=about["algorithm"])
            return
        try:
            found = self._result(event, code)
        except Unknown as unknown:
            if unknown.verdict not in (None, about["verdict"]) or unknown.flags not in (None, tuple(about["flags"])):
                self.add("check_differs", **where, detail=f"{code} {unknown.verdict or ''}".strip())
            else:
                self.add("text_missing", **where, detail=code)
            return
        recorded = Result(about["verdict"], about.get("reason"), tuple(about["flags"]), about.get("runs"), about.get("numbers"))
        if found is None or found != recorded:
            shown = "no such check for this claim" if found is None else " ".join(str(part) for part in (code, found.verdict, found.reason, *found.flags) if part)
            self.add("check_differs", **where, detail=shown)

    def _result(self, event: dict, code: str) -> Result | None:
        target, session, seq = event["data"]["target"], event["session"], event["seq"]
        if code == "D-PREMISES":
            history = self.bundle.history(session, seq)
            claim = history.claims.get(target["claim"])
            version = claim and claim.version(target["version"])
            if not version or version.data["kind"] != "inference":
                return None
            labels = Labels(history)
            verdict, reason = premises([labels.premise(version, name) for name in version.data.get("premises", ())])
            return Result(verdict, reason)
        found = self._claims(session, target["claim"], target["version"], seq)
        if found is None:
            return None
        try:
            return found.result(code)
        except Unknown:
            if code == "D-NUM-RUN" and not found.runs_fit(event["data"]):
                raise Unknown("fail", ()) from None  # What is recorded cannot be true, whatever the files say.
            raise


# ---- labels

class LabelStep:
    def __init__(self, bundle: Bundle, add):
        self.bundle, self.add = bundle, add

    def run(self) -> None:
        for event in self.bundle.index.of("human.decided"):
            if "claim" in event["data"]:
                self._decision(event)
        for event in self.bundle.index.of("document.built"):
            self._labels(event)
            self.bundle.tick(event["seq"])

    def _labels(self, event: dict) -> None:
        from .builder import in_order, make_ir
        about = event["data"]
        if about["algorithms"].get("label") != LABEL:
            self.add("other_algorithm", seq=event["seq"], detail=about["algorithms"].get("label", "no label algorithm is named"))
            return
        history = self.bundle.history(about["branch"], event["seq"])
        labels = Labels(history)
        expected = [labels.entry(history.claims[ref["claim"]].current) for ref in in_order(make_ir(history))]
        recorded = {(entry["claim"], entry["version"]): entry for entry in about["labels"]}
        for entry in expected:
            found = recorded.pop((entry["claim"], entry["version"]), None)
            if found != entry:
                shown = " ".join([entry["label"], entry.get("by", ""), entry.get("reason", ""), *entry["flags"]]).replace("  ", " ")
                self.add("label_differs", seq=event["seq"], claim={"claim": entry["claim"], "version": entry["version"]}, detail=f"the rule gives {shown}")
        for claim, version in recorded:
            self.add("label_differs", seq=event["seq"], claim={"claim": claim, "version": version}, detail="it is not in the document")
        if not self.bundle.findings.failed("labels") and expected != about["labels"]:
            self.add("label_differs", seq=event["seq"], detail="in another order")

    def _decision(self, event: dict) -> None:
        about, seq = event["data"], event["seq"]
        where = {"seq": seq, "claim": {"claim": about["claim"], "version": about["version"]}}

        def refuse(why: str) -> None:
            self.add("decision_not_valid", **where, detail=why)
        if event["actor"]["kind"] != "human":
            refuse("not made by a person")
        decided = self.bundle.by_hash.get(about["on"])
        if not decided or decided["type"] not in ("claim.asserted", "claim.revised") or (decided["data"]["claim"], decided["data"]["version"]) != (about["claim"], about["version"]):
            refuse("made about another event")
            return
        session = event.get("session", decided.get("session"))
        history = self.bundle.history(session, seq)
        claim = history.claims.get(about["claim"])
        version = claim and claim.version(about["version"])
        if not version:
            refuse("the claim is not in this history")
            return
        if about["decision"] == "sign":
            verdict = history.audited(version)
            failed = verdict["data"]["check"] if verdict and verdict["data"]["verdict"] == "fail" else None
            if about.get("against") != failed:
                refuse("it does not name the verdict it is against" if failed else "it is against a verdict that does not count")
        elif about["decision"] == "override" and not self._was_there(history, about):
            refuse("there was no such result")

    @staticmethod
    def _was_there(history: History, about: dict) -> bool:
        names = {name for event in history.anywhere("source.registered", "source.merged") for name in (event["data"].get("source"), event["data"].get("from")) if name}
        return any(history.canonical(name) == about["source"] and _outcome(event) == about["observed"]
                   for name in names | {about["source"]} for event in history.recorded_about(name, about["check"]))

# SPDX-License-Identifier: Apache-2.0
"""The label of a claim: `label@1` (A.10)."""

from typing import NamedTuple

from . import latex
from .history import History, Version

# Required for every claim of a kind, in this order. The published vectors have the same lists.
_ALL = ("D-KIND", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH")
_BOUND = (*_ALL, "D-HANDLE", "D-READ-ORDER", "D-NUM")
_QUOTED = (*_BOUND, "D-ANCHOR", "D-QUOTE-LEN", "D-EVIDENCE-SECTION", "D-MOVE")
REQUIRED = {"quote": _QUOTED, "paraphrase": _QUOTED, "absence": _BOUND, "inference": _BOUND, "authorial": (*_ALL, "D-NUM-AUTHORIAL")}
BINDING = ("D-HANDLE", "D-READ-ORDER", "D-ANCHOR", "D-QUOTE-LEN", "D-EVIDENCE-SECTION", "D-NUM", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH", "D-KIND", "D-MOVE")


class Label(NamedTuple):
    label: str
    by: str | None = None
    reason: str | None = None
    missing: tuple = ()

    def shown(self) -> dict:
        return {name: value for name, value in (("label", self.label), ("by", self.by), ("reason", self.reason)) if value}


def premises(labels: list) -> tuple:
    """D-PREMISES: verdict and reason from the labels of the premises."""
    for label, reason in (("rejected", "premise_rejected"), ("retracted", "inactive_premise"), ("revised", "premise_revised")):
        if label in labels:
            return "fail", reason
    return ("pass", None) if all(label == "verified" for label in labels) else ("inconclusive", "premise_unverified")


def required_of(source: dict) -> tuple:
    if source["web"]:
        return ("D-WEB-ID",)
    return ("D-ID", "D-RETRACT") if source["registry"] else ("D-ID", "D-RETRACT", "D-SNAPSHOT-ID")


def label(given: dict) -> Label:
    """The function itself, over the input that the published vectors have."""
    kind, checks, decision = given["kind"], given["checks"], given["decision"]
    if given["retracted"]:
        return Label("none")
    for code in BINDING:
        if checks.get(code, {}).get("verdict") == "fail":
            return Label("rejected", "D", checks[code].get("reason"))
    if decision == "reject":
        return Label("rejected", "H")
    opened = [checks[code].get("reason") for code in BINDING if checks.get(code, {}).get("verdict") == "inconclusive"]
    missing = [code for code in REQUIRED[kind] if code not in checks]
    for source in given["sources"]:
        required = required_of(source)
        extra = ("D-SNAPSHOT-ID",) if not source["web"] and "D-SNAPSHOT-ID" not in required else ()
        for code in (*required, *extra):
            result = source["checks"].get(code)
            if result is None:
                missing += [code] if code in required else []
            elif code not in source["overrides"]:
                if result["verdict"] == "fail":
                    return Label("rejected", "D", result.get("reason"))
                if result["verdict"] == "inconclusive":
                    opened.append(result.get("reason"))
    rests, why = premises(given["premises"])
    if kind == "inference":
        if rests == "fail":
            return Label("rejected", "D", why)
        if not given["premises"] or "pending" in given["premises"]:
            missing.append("premise")
    if kind in ("quote", "paraphrase") and not given["sources"]:
        missing.append("D-ID")
    base = _base(given, opened, missing, rests, why)
    if base.label == "rejected":
        return base
    if missing:
        return Label("pending", None, None, tuple(dict.fromkeys(missing)))
    if base.label == "unverified" and decision == "accept_unverified":
        return Label("accepted_unverified")
    return base


def _base(given: dict, opened: list, missing: list, rests: str, why) -> Label:
    kind, signed = given["kind"], given["decision"] == "sign"
    if kind == "authorial":
        return Label("authorial")
    if opened:
        return Label("unverified", None, opened[0])
    if kind == "inference":
        if rests != "pass":
            return Label("unverified", None, why)
        return Label("verified", "H") if signed else Label("unverified")
    if kind != "paraphrase":
        return Label("verified", "D")
    levels = [source["access"] for source in given["sources"]]
    if "metadata" in levels:
        return Label("unverified", None, "metadata_only")
    if "abstract" in levels and not given["allowAbstract"]:
        return Label("unverified", None, "abstract_only")
    if signed:
        return Label("verified", "H")
    verdict = given["auditorVerdict"]
    if verdict is None:
        if given["auditor"] == "required":
            missing.append("M-SUPPORT-AUDIT")
        return Label("unverified")
    if verdict["verdict"] == "pass":
        return Label("verified", "M")
    return Label("rejected", "M", verdict.get("reason")) if verdict["verdict"] == "fail" else Label("unverified", None, verdict.get("reason"))


def _outcome(event: dict) -> dict:
    return {name: event["data"][name] for name in ("verdict", "reason") if name in event["data"]}


class Labels:
    """The labels of all claims of a history."""

    def __init__(self, history: History):
        self.history = history
        self.of: dict[str, Label] = {}
        self.inputs: dict[str, dict] = {}
        # A premise that counts was recorded before the inference, so its label is there already.
        for claim in sorted(history.claims.values(), key=lambda claim: claim.current.seq):
            self.inputs[claim.id] = given = self._given(claim.current)
            self.of[claim.id] = label(given)

    def about(self, source: str, code: str, fragment):
        """The result about the source of a fragment that counts."""
        history, canonical = self.history, self.history.canonical(source)
        if code not in ("D-WEB-ID", "D-SNAPSHOT-ID"):
            return history.about_source(canonical, code)
        found = [event for name in dict.fromkeys((source, canonical)) if (event := history.about_source(name, code, fragment.snapshot))]
        return max(found, key=lambda event: event["seq"], default=None)

    def source(self, version: Version, fragment) -> dict:
        """The input of one piece of evidence."""
        facts = fragment.facts
        origin, name = facts["origin"], facts["source"]
        found = {"access": facts["access"], "web": origin == "web", "registry": origin.startswith("registry:"), "checks": {}, "overrides": []}
        overrides = [event["data"] for event in self.history.decisions(version) if event["data"]["decision"] == "override"]
        for code in ("D-WEB-ID",) if found["web"] else ("D-ID", "D-RETRACT", "D-SNAPSHOT-ID"):
            event = self.about(name, code, fragment)
            if event:
                found["checks"][code] = _outcome(event)
                if any(entry["check"] == code and entry["source"] == self.history.canonical(name) and entry["observed"] == _outcome(event) for entry in overrides):
                    found["overrides"].append(code)
        return found

    def premise(self, version: Version, name: str) -> str:
        """The state of a premise as the inference sees it."""
        claim = self.history.claims.get(name)
        if claim is None or claim.state == "retracted":
            return "retracted"
        if claim.current.seq > version.seq:
            return "revised"
        found = self.of[name].label
        return "retracted" if found == "none" else found

    def _given(self, version: Version) -> dict:
        history, claim = self.history, version.claim
        decided = history.in_force(version)
        decision = decided and decided["data"]["decision"]
        verdict = history.audited(version)
        retracted = claim.state == "retracted" or (decision == "retract" and not claim.heading)
        if decision == "retract":
            decision = "reject"
        if decision not in ("sign", "reject", "accept_unverified"):
            decision = None
        if decision == "sign" and verdict and verdict["data"]["verdict"] == "fail" and decided["data"].get("against") != verdict["data"]["check"]:
            decision = None
        parts = [found for entry in version.data["evidence"] if (found := history.fragments.get(entry["fragment"])) and found.facts]
        return {
            "kind": version.data["kind"], "retracted": retracted, "decision": decision,
            "checks": {code: _outcome(event) for code, event in history.computed(version.key).items()},
            "sources": [self.source(version, part) for part in parts],
            "premises": [self.premise(version, name) for name in version.data.get("premises", ())],
            "auditor": "none" if history.auditor["method"] == "none" else "required",
            "auditorVerdict": _outcome(verdict) if verdict else None,
            "allowAbstract": bool(history.policy and history.policy["support"]["allow_abstract_support"]),
        }

    def flags(self, version: Version) -> list:
        history, found = self.history, set()
        last = {}
        for event in history.results(version.key):
            if event["actor"]["kind"] == "kernel" and event["data"]["code"].startswith("D-"):
                last[event["data"]["code"]] = event["data"]
        for result in last.values():
            found.update(result["flags"])
        for code, flag in (("D-SECONDARY", "secondary_citation"), ("D-SECTION", "intro_or_related")):
            if last.get(code, {}).get("verdict") == "fail":
                found.add(flag)
        for entry in version.data["evidence"]:
            part = history.fragments.get(entry["fragment"])
            if not part or not part.facts:
                continue
            if part.facts["access"] != "full_text":
                found.add(f"{part.facts['access']}_only")
            if part.facts["origin"] == "web":
                found.add("web_source")
            if part.hidden or "hidden_text" in part.part["flags"]:
                found.add("hidden_text")
            for code in ("D-RETRACT", "D-VERSION"):
                event = self.about(part.facts["source"], code, part)
                if event:
                    found.update(event["data"]["flags"])
                    if code == "D-VERSION" and event["data"].get("reason") in ("newer_version", "published_version"):
                        found.add(event["data"]["reason"])
        if version.data.get("postAudit") or history.follows_rejection(version):
            found.add("post_audit_revision")
        verdict = history.audited(version) if version.data["kind"] == "quote" else None
        if verdict and verdict["data"]["verdict"] == "fail":
            found.add("out_of_context")
        texts = [node.get("s", node.get("topic", "")) for node in version.data["ir"]] + [entry.get("quote", "") for entry in version.data["evidence"]]
        if any(latex.has_fallback(text) for text in texts):
            found.add("glyph_fallback")
        return sorted(found)

    def entry(self, version: Version) -> dict:
        """The line that `document.built.labels` has for a claim."""
        return version.ref | self.of[version.claim.id].shown() | {"flags": self.flags(version)}

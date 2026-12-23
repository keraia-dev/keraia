# SPDX-License-Identifier: Apache-2.0
"""`ledger/head.json` (5.5)."""

import re

from . import jcs, schema
from .archive import HEAD, Files
from .bundle import Bundle

KNOWN = {"bundle@1.0": ("check-bib",), "bundle@1.1": ("draft", "release")}
REPORT = "report@1"
GUARANTEES = "guarantees@1"
# The IDs of the list `guarantees@1`. Section 9.5 names the promises; the texts are printed nowhere, so nothing can be said about them.
PROMISED = ("G1", "G2", "G3", "G4", "G5", "G6")
LIMITS = ("NC-TRUTH", "NC-PARAPHRASE", "NC-COMPLETE", "NC-OPERATOR", "NC-WEB", "NC-WORKSPACE")
_VERSION = re.compile(r"bundle@([0-9]+)\.([0-9]+)")


def newer_version(files: Files) -> str | None:
    """The version of the format, if it is one that this verifier does not know."""
    try:
        head = jcs.parse(files.read(HEAD)) if HEAD in files else None
    except Exception:  # Whatever is wrong with the file is told by the step that reads it.
        return None
    found = head.get("format") if type(head) is dict else None
    return found if type(found) is str and _VERSION.fullmatch(found) and found not in KNOWN else None


def read(files: Files, add) -> dict | None:
    """The head, if it is one at all."""
    try:
        head = jcs.parse_canonical(files.read(HEAD))
    except (jcs.NotJson, jcs.NotCanonical) as error:
        add("wrong_head", path=HEAD, detail=str(error))
        return None
    if not schema.valid("entities", "BundleHead", head):
        add("wrong_head", path=HEAD, detail="not of the published form")
        return None
    return head


def algorithms(events: list) -> list:
    """Every algorithm that a full event names."""
    found = set()
    for event in events:
        kind, about = event["type"], event["data"]
        if kind in ("check.recorded", "fragments.segmented", "bibliography.recorded"):
            found.add(about[{"check.recorded": "algorithm", "fragments.segmented": "segmenter", "bibliography.recorded": "parser"}[kind]])
        elif kind in ("session.started", "document.built"):
            found.update(about["algorithms"].values())
    return sorted(found)


def signature(bundle: Bundle, release: str) -> dict | None:
    """The last `release.signed` of a release."""
    return next((event for event in reversed(bundle.index.of("release.signed")) if event["data"]["release"] == release), None)


def build_of(bundle: Bundle) -> dict | None:
    """The `document.built` that a bundle is about."""
    head = bundle.head
    if bundle.profile == "release":
        signed = signature(bundle, head["release"]["id"])
        return signed and bundle.built(signed["data"]["build"])
    branch = head["document"]["branch"]
    return next((event for event in reversed(bundle.index.of("document.built")) if event["data"]["branch"] == branch), None)


def sandbox(bundle: Bundle, session: str) -> str:
    sessions = bundle.history(session).sessions
    active = [event["data"]["sandbox"]["active"] for event in bundle.index.of("session.started") if event.get("session") in sessions]
    return "none" if not any(active) else "active" if all(active) else "partly"


def expected(bundle: Bundle) -> tuple:
    """What the chain gives, in place of what the head says; and what is missing in the chain."""
    head, last = bundle.head, bundle.events[-1]
    profile = head["profile"]
    found = head | {"format": next(name for name, profiles in KNOWN.items() if profile in profiles), "head": {"seq": last["seq"], "hash": last["hash"]},
                    "algorithms": algorithms(bundle.full), "report": REPORT}
    if profile == "check-bib":
        recorded = bundle.index.of("bibliography.recorded")
        if len(recorded) != 1:
            return found, "not exactly one bibliography"
        about = recorded[0]["data"]
        return found | {"bibliography": {"id": about["bibliography"], "file": about["file"], "format": about["format"]}}, None
    built = build_of(bundle)
    if profile == "release":
        signed = signature(bundle, head["release"]["id"])
        if signed is None:
            return found, "no such signature"
        found["release"] = {"id": head["release"]["id"], "signed": signed["hash"]}
    if built is None:
        return found, "no such build"
    about = built["data"]
    found["document"] = {"slug": about["document"], "id": built["doc"], "hash": about["ir"]["sha256"], "build": about["build"], "branch": about["branch"]}
    if about["branch"] != head["document"]["branch"]:
        return found, "a build of another branch"
    return found | {"sandbox": sandbox(bundle, head["document"]["branch"])}, None


def check(bundle: Bundle, add) -> None:
    found, missing = expected(bundle)
    if missing:
        add("wrong_head", path=HEAD, detail=missing)
    for name in found:
        if found[name] != bundle.head[name]:
            add("wrong_head", path=HEAD, detail=name)


def guarantees_differ(head: dict) -> bool:
    """Whether the list in the head cannot be `guarantees@1`."""
    said = head["guarantees"]
    names = [entry["id"] for entry in said["entries"]]
    kinds = all((entry["kind"] == "claim") == (entry["id"] in PROMISED) for entry in said["entries"])
    return said["id"] != GUARANTEES or said["sha256"] != jcs.digest(said["entries"]) or not kinds or sorted(names) != sorted(PROMISED + LIMITS)

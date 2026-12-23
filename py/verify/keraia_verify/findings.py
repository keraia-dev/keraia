# SPDX-License-Identifier: Apache-2.0
"""Findings, outcomes of the steps, exit codes and the assurance (section 9)."""

from collections import Counter
from typing import NamedTuple

STEPS = ("container", "manifest", "chain", "redaction", "completeness", "blobs", "derived", "registries", "claims", "labels", "document",
         "release", "statistics", "report", "input", "online")
LISTED = 100

BREAKS, OPENS, TELLS = "breaks", "opens", "tells"
# Every code breaks if it is not named here. `no_closing_event` does the one or the other.
_EFFECTS = {
    "hidden_events": TELLS, "events_lost": TELLS, "new_information": TELLS,
    "unproven_end": OPENS, "text_not_included": OPENS, "other_algorithm": OPENS, "response_missing": OPENS, "text_missing": OPENS,
    "other_renderer": OPENS, "parser_missing": OPENS, "no_answer": OPENS,
}

# The steps a promise rests on (9.5).
PROMISES = {
    "G1": ("container", "manifest", "chain", "redaction", "blobs", "registries", "claims", "document"),
    "G2": ("chain", "blobs", "claims"),
    "G3": ("chain", "redaction", "labels", "statistics"),
    "G4": ("chain", "claims", "labels", "document", "release"),
    "G5": tuple(step for step in STEPS if step not in ("input", "online")),
    "G6": ("registries", "claims", "labels", "document", "report"),
}


class Finding(NamedTuple):
    step: str
    code: str
    effect: str
    seq: int | None = None
    path: str | None = None
    claim: dict | None = None
    source: str | None = None
    detail: str | None = None

    def shown(self) -> dict:
        return {name: value for name, value in self._asdict().items() if value is not None}

    def order(self) -> tuple:
        """By step, then position in the ledger, then path, then code. What has no position stands behind."""
        return STEPS.index(self.step), self.seq is None, self.seq or 0, self.path or "", self.code


class Findings:
    """What was found, and how each step ended."""

    def __init__(self):
        self.all: list[Finding] = []
        self._ended: dict[str, tuple] = {}

    def add(self, step: str, code: str, effect: str | None = None, **where) -> None:
        self.all.append(Finding(step, code, effect or _EFFECTS.get(code, BREAKS), **where))

    def skip(self, step: str, outcome: str, reason: str | None = None) -> None:
        """A step that did not run: `not_applicable`, or `not_checked` with the reason."""
        self._ended[step] = (outcome, reason)

    def of(self, step: str) -> list:
        return sorted((finding for finding in self.all if finding.step == step), key=Finding.order)

    def failed(self, step: str) -> bool:
        return any(finding.step == step and finding.effect == BREAKS for finding in self.all)

    def outcome(self, step: str) -> tuple:
        found = self.of(step)
        for effect, outcome in ((BREAKS, "failed"), (OPENS, "consistency_only")):
            reason = next((finding.code for finding in found if finding.effect == effect), None)
            if effect == OPENS and step in self._ended:
                return self._ended[step]
            if reason:
                return outcome, reason
        return self._ended.get(step, ("passed", None))

    def steps(self) -> list:
        found = []
        for step in STEPS:
            outcome, reason = self.outcome(step)
            found.append({"step": step, "outcome": outcome} | ({"reason": reason} if reason else {}))
        return found

    def exit(self) -> int:
        outcomes = {entry["outcome"] for entry in self.steps()}
        return 1 if "failed" in outcomes else 2 if outcomes & {"consistency_only", "not_checked"} else 0

    def listed(self) -> tuple:
        """At most 100 findings of a code, and how many were left out."""
        shown, counts = [], Counter()
        for finding in sorted(self.all, key=Finding.order):
            counts[finding.step, finding.code] += 1
            if counts[finding.step, finding.code] <= LISTED:
                shown.append(finding.shown())
        omitted = [{"step": step, "code": code, "count": count - LISTED} for (step, code), count in counts.items() if count > LISTED]
        return shown, omitted

    def assurance(self, promises: list, profile: str | None) -> list:
        """How far each promise of the list was checked."""
        outcomes = {entry["step"]: entry["outcome"] for entry in self.steps()}
        found = []
        for name in promises:
            if profile == "check-bib" and name in ("G1", "G2", "G3", "G4"):
                continue
            steps = PROMISES.get(name)
            if steps is None:
                found.append({"id": name, "status": "unknown", "because": []})
                continue
            here = {step: outcomes[step] for step in steps}
            if "failed" in here.values():
                status = "broken"
            elif set(here.values()) == {"not_checked"}:
                status = "not_checked"
            elif set(here.values()) & {"consistency_only", "not_checked"}:
                status = "consistency"
            else:
                status = "full"
            weak = [step for step, outcome in here.items() if outcome in ("failed", "consistency_only", "not_checked")]
            found.append({"id": name, "status": status, "because": weak})
        return found

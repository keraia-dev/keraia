# SPDX-License-Identifier: Apache-2.0
"""The step `release`: the gate, the obligations, the sample and the statement (8.2 to 8.6)."""

from datetime import datetime, timedelta
from functools import cached_property

from . import jcs, lint, statistics
from .builder import has_title, in_order, make_ir, obligations
from .bundle import Bundle
from .checks import Claims
from .head import signature
from .history import History, technical
from .labels import Labels

DAY = timedelta(hours=24)
SILENT = ("offline", "timeout", "registry_unavailable", "text_unavailable")
FINDINGS = {"pending_check": "unresolved_claim", "unverified_claim": "unresolved_claim", "unsigned_plan": "plan_not_signed"}
NOTED = ("concern", "other_version_retracted", "hidden_text")


def _time(event: dict) -> datetime:
    return datetime.fromisoformat(event["ts"].replace("Z", "+00:00"))


class State:
    """The document with its labels at one position of the chain."""

    def __init__(self, bundle: Bundle, branch: str, until: int):
        self.bundle, self.history = bundle, bundle.history(branch, until)
        self.labels = Labels(self.history)
        self.ir = make_ir(self.history)
        self.versions = [self.history.claims[ref["claim"]].current for ref in in_order(self.ir)]

    def label(self, version) -> str:
        return self.labels.of[version.claim.id].label

    def with_label(self, name: str, by: str | None = None) -> list:
        return [version for version in self.versions if self.label(version) == name and (by is None or self.labels.of[version.claim.id].by == by)]

    @cached_property
    def kept(self) -> list:
        """The claims that are in the text. A rejected one is in no text (C.5) and only told in the statement."""
        return [version for version in self.versions if self.label(version) != "rejected"]

    def sources(self, version) -> list:
        return list(dict.fromkeys(self.history.canonical(part.facts["source"]) for part in self.parts(version)))

    def parts(self, version) -> list:
        return [part for entry in version.data["evidence"] if (part := self.history.fragments.get(entry["fragment"])) and part.facts]


class Release:
    def __init__(self, bundle: Bundle, add):
        self.bundle, self.add = bundle, add
        self.id = bundle.head["release"]["id"]
        self.signed = signature(bundle, self.id)
        self.state = State(bundle, bundle.head["document"]["branch"], self.signed["seq"])
        self.history: History = self.state.history
        self.gate = next((event for event in reversed(bundle.index.of("release.gated"))
                          if event["data"]["release"] == self.id and event["seq"] < self.signed["seq"]), None)
        self.accepted, self.drawn = [], []  # (obligation, hashes of the decisions); (claim, position of its draw)

    def run(self) -> None:
        self._gate()
        if self.gate is None:
            return
        self._obligations()
        self._sample()
        self._statement()

    # ---- 8.2

    def _gate(self) -> None:
        seq, about = self.signed["seq"], self.signed["data"]
        if sum(event["data"]["release"] == self.id for event in self.bundle.index.of("release.signed")) > 1:
            self.add("signed_twice", seq=seq)
        if self.signed["actor"]["kind"] != "human":
            self.add("not_signed_by_person", seq=seq)
        if self.gate is None:
            return self.add("gate_not_ready", seq=seq, detail="there is no gate before the signature")
        gate, at = self.gate["data"], self.gate["seq"]
        if gate["outcome"] != "ready" or gate["obligations"]:
            self.add("gate_not_ready", seq=at)
        if not timedelta(0) <= _time(self.signed) - _time(self.gate) <= DAY:
            self.add("gate_expired", seq=seq)
        built = [event for event in self.bundle.index.of("document.built") if event["seq"] < at and event["data"]["profile"] == "release"
                 and event["data"]["build"] == gate["build"] and event["data"]["ir"]["sha256"] == gate["ir"]]
        if (gate["ir"], gate["build"], gate["document"]) != (about["ir"], about["build"], about["document"]) or not built:
            self.add("gate_of_other_build", seq=seq)
        before = State(self.bundle, self.state.ir["branch"], at + 1)
        same_labels = [before.labels.entry(version) for version in before.versions] == [self.state.labels.entry(version) for version in self.state.versions]
        if before.ir != self.state.ir or not same_labels or self._signed_for(before) != self._signed_for(self.state) or jcs.digest(self.state.ir) != gate["ir"]:
            self.add("changed_after_gate", seq=seq)

    def _signed_for(self, state: State) -> tuple:
        """The whole statement at a position, with what was accepted."""
        return self._made(state), [obligation for obligation, _ in Obligations(self, state, [_time(self.gate)]).accepted]

    # ---- 8.3

    def _obligations(self) -> None:
        found = Obligations(self, self.state, [_time(self.gate or self.signed)])
        self.accepted = found.accepted
        for code, obligation, detail in found.left:
            where = {name: obligation[name] for name in ("claim", "source") if name in obligation}
            self.add(code, seq=self.signed["seq"], **where, detail=detail)

    @staticmethod
    def _signed_plan(history: History) -> dict | None:
        """The last signature under the plan in force."""
        plan = history.plan and history.plan["plan"]
        return next((event for event in reversed(_plans_signed(history)) if event["data"]["plan"] == plan), None)

    # ---- 8.6

    def _sample(self) -> None:
        wanted, first, before = self.history.policy["human"]["sample_size"], None, set()
        for event in self.bundle.index.of("release.sampled"):
            if event["data"]["release"] != self.id or event["seq"] >= self.signed["seq"]:
                continue
            about, state = event["data"], State(self.bundle, self.state.ir["branch"], event["seq"])
            population = [version.ref for version in state.with_label("verified", "M") if version.key not in before]
            begun = {other["data"]["audit"] for other in state.history.of("audit.started") if other["data"]["document"] == state.history.document}
            audit = next((other["hash"] for other in reversed(state.history.of("audit.completed")) if other["data"]["audit"] in begun), None)
            seed = audit and statistics.seed_of(audit, jcs.digest(state.ir))
            size = statistics.size_of(len(population), wanted, first)
            too_early = Obligations(self, state, [_time(event), _time(self.gate)]).waits
            if too_early or not population or about["population"] != population or about["seed"] != seed or about["claims"] != statistics.draw(seed or "", population, size):
                self.add("sample_differs", seq=event["seq"])
            first = first or (len(about["claims"]), len(about["population"]) or 1)
            before |= {(ref["claim"], ref["version"]) for ref in about["population"]}
            self.drawn += [(ref, event["seq"]) for ref in about["claims"]]
        left = [version for version in self.state.with_label("verified", "M") if version.key not in before]
        if left and not Obligations(self, self.state, [_time(self.gate)]).waits:
            self.add("sample_differs", seq=self.signed["seq"], detail=f"a draw is due for {statistics.size_of(len(left), wanted, first)} of {len(left)} claims")
        for ref, _ in self.drawn:
            claim = self.history.claims.get(ref["claim"])
            version = claim and claim.version(ref["version"])
            if not version or not (claim.state == "retracted" or claim.current is not version or self.history.in_force(version)):
                self.add("sample_unreviewed", seq=self.signed["seq"], claim=ref)

    # ---- 8.4

    def _made(self, state: State) -> dict:
        """The statement of a state, without what was accepted."""
        history, labels = state.history, state.labels
        made = {
            "authorial": [version.ref for version in state.with_label("authorial")],
            "acceptedUnverified": [version.ref for version in state.with_label("accepted_unverified")],
            "signed": [], "signedAgainstAuditor": [], "overrides": [],
            "rejected": [labels.entry(version) for version in state.with_label("rejected")], "retracted": [], "webSources": [], "glossaryTerms": self._terms(state),
        }
        for version in state.versions:
            decided = history.in_force(version)
            if decided and decided["data"]["decision"] == "sign":
                about = decided["data"]
                entry = version.ref | {"decision": decided["hash"]}
                if "against" in about:
                    made["signedAgainstAuditor"].append(entry | {"against": about["against"], "reason": about["reason"]})
                else:
                    made["signed"].append(entry | ({"origins": about["origins"]} if "origins" in about else {}))
            made["overrides"] += self._overrides(state, version)
            for part in state.parts(version):
                source = history.canonical(part.facts["source"])
                if source.startswith("url:"):
                    made["webSources"].append({"source": source, "url": part.facts.get("finalUrl") or part.facts.get("url", source[4:]), "fetchedAt": part.facts["fetchedAt"]})
        for claim in history.claims.values():
            decided = history.in_force(claim.current)
            if decided and decided["data"]["decision"] == "retract" and not claim.heading:
                made["retracted"].append(claim.current.ref | {"decision": decided["hash"]})
        plan = self._signed_plan(history) if history.policy["human"]["sign_plan"] else _title_signed(history)
        return made | ({"signedPlan": plan["hash"]} if plan else {})

    @staticmethod
    def _overrides(state: State, version) -> list:
        """The overrides that lift a result of a source of a claim."""
        found = []
        for event in state.history.decisions(version):
            about = event["data"]
            if about["decision"] != "override":
                continue
            for part in state.parts(version):
                given = state.labels.source(version, part)
                if state.history.canonical(part.facts["source"]) == about["source"] and given["checks"].get(about["check"]) == about["observed"]:
                    found.append(event["hash"])
                    break
        return found

    def _terms(self, state: State) -> list:
        """The terms of the glossary that let a number through."""
        found = {}
        for version in state.versions:
            for term in covering(self.bundle, state.history, version):
                found.setdefault(term, []).append(version.ref)
        return [{"term": term, "claims": claims} for term, claims in found.items()]

    def _statement(self) -> None:
        said, made = self.signed["data"]["statement"], self._made(self.state)
        for name, expected in made.items():
            if _as_set(said.get(name)) != _as_set(expected):
                self.add("statement_differs", seq=self.signed["seq"], detail=name)
        if "signedPlan" in said and "signedPlan" not in made:
            self.add("statement_differs", seq=self.signed["seq"], detail="signedPlan")
        told = {jcs.dumps(entry["obligation"]): entry["decision"] for entry in said["acknowledged"]}
        accepted = {jcs.dumps(obligation): hashes for obligation, hashes in self.accepted}
        if told.keys() != accepted.keys() or any(told[name] not in accepted[name] for name in accepted if name in told):
            self.add("statement_differs", seq=self.signed["seq"], detail="acknowledged")

    # ---- for people

    def notes(self) -> list:
        """The numbers that stand next to a release (8.5, 8.7)."""
        caught, total, actor = statistics.catch_rate(self.bundle, self.history)
        low, high = statistics.interval(caught, total) if total <= statistics.MOST_PROBES else ("0.0000", "1.0000")
        found = [f"The auditor noticed {caught} of {total} made-up distortions (95% interval {low} to {high})" + (
            f"; model {actor.get('model', actor.get('name'))}, family {actor.get('family', 'unknown')}." if actor else ".")]
        errors = reviewed = 0
        for ref, seq in self.drawn:
            claim = self.history.claims.get(ref["claim"])
            version = claim and claim.version(ref["version"])
            decided = version and self.history.in_force(version)
            changed = bool(version) and claim.current is not version
            if decided or changed:
                reviewed += 1
                errors += changed or decided["data"]["decision"] in ("reject", "retract", "request_revision")
        bound = statistics.residual(errors, reviewed) if reviewed <= statistics.MOST_PROBES else None
        if bound:
            found.append(f"With 95% confidence at most {bound} of the statements that only the auditor confirmed are errors that this person would find.")
        return found


def _plans_signed(history: History) -> list:
    return [event for event in history.of("human.decided") if event["data"]["decision"] == "sign_plan" and event["actor"]["kind"] == "human"]


def _title_signed(history: History) -> dict | None:
    """The first signature under a plan with the title of the document, if no person has confirmed such a plan."""
    titled = {event["data"]["plan"] for event in history.anywhere("plan.recorded") if has_title(history, event["data"])}
    if any(event["data"]["plan"] in titled for event in history.of("plan.confirmed") if event["actor"]["kind"] == "human"):
        return None
    return next((event for event in _plans_signed(history) if event["data"]["plan"] in titled), None)


class Obligations:
    """The conditions of a release at one position (8.3): those that a person accepted, and those that are left."""

    def __init__(self, release: Release, state: State, times: list):
        """`times` are those from which the age of a look at retractions may be measured."""
        self.release, self.state, self.history, self.times = release, state, state.history, times
        self.accepted, self.left = [], []
        self.kept = [version for version in state.kept if state.label(version) != "accepted_unverified"]
        self._of_claims()
        self._audits()
        self._auditor()
        self._flags()
        self._sandboxes()

    @property
    def waits(self) -> bool:
        """Whether nothing may be drawn yet (8.6)."""
        return any(obligation["code"] in ("audit_missing", "retraction_unchecked") for _, obligation, _ in self.left)

    def _said(self) -> list:
        """What a person acknowledged for this release."""
        return [event for event in self.history.of("human.decided")
                if event["data"]["decision"] == "acknowledge" and event["data"]["release"] == self.release.id and event["actor"]["kind"] == "human"]

    def _open(self, code: str, obligation: dict, detail=None) -> None:
        def akin(said: dict) -> list:
            return [said.get(name) for name in ("code", "claim", "source", "flag", "check")]
        gate = self.release.gate["seq"]
        wrong = any(event["seq"] < gate and akin(event["data"]["obligation"]) == akin(obligation) for event in self._said())
        self.left.append(("acknowledgement_not_valid" if wrong else code, obligation, detail))

    def _acceptable(self, obligation: dict, detail=None, allowed: bool = True) -> None:
        """An obligation that a person may accept."""
        equal = [event["hash"] for event in self._said() if event["data"]["obligation"] == obligation]
        if equal and allowed:
            self.accepted.append((obligation, equal))
        else:
            self._open(obligation["code"], obligation, detail)

    def _of_claims(self) -> None:
        history, state = self.history, self.state
        found = obligations(history, state.labels, state.versions)
        if history.policy["human"]["sign_plan"] and history.plan and not Release._signed_plan(history):
            found.append({"code": "unsigned_plan", "plan": history.plan["plan"]})
        for at, obligation in enumerate(found):
            if obligation not in found[:at]:
                self._open(FINDINGS.get(obligation["code"], "unsigned_claim"), obligation, obligation["code"])
        if not any(not version.claim.heading for version in state.kept):
            self._open("unresolved_claim", {"code": "document_empty"}, "document_empty")

    def _audits(self) -> None:
        if self.history.auditor["method"] == "none":
            return
        too_little = ("metadata",) if self.history.policy["support"]["allow_abstract_support"] else ("metadata", "abstract")
        count = 0
        for version in self.state.kept:
            if version.data["kind"] == "paraphrase" and not any(part.facts["access"] in too_little for part in self.state.parts(version)):
                found = self.history.audited(version)
                count += found is None or technical(found)
        if count:
            self._open("audit_missing", {"code": "audit_missing", "count": count}, f"{count} claims")

    def _auditor(self) -> None:
        by_model, policy = self.state.with_label("verified", "M"), self.history.policy
        if not by_model:
            return
        caught, total, _ = statistics.catch_rate(self.release.bundle, self.history)
        if not statistics.reaches(caught, total, policy["probes"]["min_catch_rate"]):
            self._acceptable({"code": "weak_auditor", "probes": {"caught": caught, "total": total}}, f"{caught} of {total}")
        colleagues = {_family(event) for event in self.history.anywhere("model.responded") if event.get("session") in self.history.asked and event["actor"]["kind"] == "model"}
        count = 0
        for version in by_model:
            verdict = self.history.audited(version)
            if verdict["actor"]["kind"] == "model":
                writers = {_family(other.event) for other in version.claim.versions if other.event["actor"]["kind"] == "model"} | colleagues
                count += None in writers | {_family(verdict)} or _family(verdict) in writers
        if count:
            self._acceptable({"code": "same_family_auditor", "count": count}, f"{count} claims", policy["support"]["same_family_auditor"] == "allow_marked")

    def _flags(self) -> None:
        state, history = self.state, self.history
        for version in self.kept:
            for flag in state.labels.flags(version):
                if flag in NOTED:
                    self._acceptable({"code": "flag_unresolved", "claim": version.ref, "flag": flag}, flag)
        unchecked = self._retractions()
        seen = []
        for version in self.kept:
            for part in state.parts(version):
                source, given = history.canonical(part.facts["source"]), state.labels.source(version, part)
                for code, result in given["checks"].items():
                    obligation = {"code": "check_inconclusive", "source": source, "check": code, "reason": result.get("reason")}
                    if result["verdict"] == "inconclusive" and code not in given["overrides"] and not (code == "D-RETRACT" and source in unchecked) and obligation not in seen:
                        seen.append(obligation)
                        self._open("flag_unresolved", obligation, f"{code}: {result.get('reason')}")

    def _retractions(self) -> set:
        """The sources whose last look at retractions is too old, had no answer or did not know all their names. Accepted ones are among them."""
        found = set()
        for source in dict.fromkeys(source for version in self.state.kept for source in self.state.sources(version)):
            if not any(name.startswith(("doi:", "arxiv:")) for name in self.history.names_of(source)):
                continue
            named = self.history.named_at(source)
            looks = [event for event in self.history.anywhere("D-RETRACT")
                     if event["actor"]["kind"] == "kernel" and event["seq"] > named and event["data"]["target"].get("source") and self.history.canonical(event["data"]["target"]["source"]) == source]
            if any(event["data"].get("reason") not in SILENT and self._near(_time(event), *_fetched(event)) for event in looks):
                continue
            found.add(source)
            reason = next((event["data"].get("reason") for event in reversed(looks) if self._near(_time(event))), None)
            obligation = {"code": "retraction_unchecked", "source": source, "check": "D-RETRACT"} | ({"reason": reason} if reason else {})
            self._acceptable(obligation, reason, reason is not None)
        return found

    def _near(self, *moments) -> bool:
        return any(all(abs(moment - time) <= DAY for moment in moments) for time in self.times)

    def _sandboxes(self) -> None:
        count = sum(not event["data"]["sandbox"]["active"] for event in self.history.of("session.started"))
        if count:
            self._open("sandbox_missing", {"code": "sandbox_missing", "count": count}, f"{count} sessions")
        parts = [part for version in self.kept for part in self.state.parts(version)]
        for source in dict.fromkeys(self.history.canonical(part.facts["source"]) for part in parts if self._unprotected(part)):
            self._open("sandbox_missing", {"code": "sandbox_missing", "source": source}, "its text was read without a sandbox")

    def _unprotected(self, part) -> bool:
        """Whether the text of a fragment was read without a sandbox, and never again with one and the same result."""
        found = {}
        for event in self.history.anywhere("snapshot.extracted"):
            about = event["data"]
            if about["snapshot"] == part.snapshot and about["outcome"] == "ok" and about["text"]["sha256"] == part.text:
                found[about["structure"]["sha256"]] = about.get("unsandboxed", False)
        return any(found.values())


def _family(event: dict) -> str | None:
    """The family of the model that caused an event, or None if nobody knows it."""
    family = event["actor"].get("family")
    return None if not family or family == "unknown" else family


def _fetched(event: dict) -> list:
    return [datetime.fromisoformat(response["fetch"]["at"].replace("Z", "+00:00")) for response in event["data"].get("responses", ())]


def _as_set(value):
    """A list as a set, also the lists in its entries."""
    if type(value) is not list:
        return value
    return {jcs.dumps({name: sorted(map(jcs.dumps, part)) if type(part) is list else part for name, part in entry.items()} if type(entry) is dict else entry) for entry in value}


def covering(bundle: Bundle, history: History, version) -> list:
    """The terms that cover a number which the check of a sentence would not have accepted without them (8.4)."""
    if not history.glossary:
        return []
    claims = Claims(history, version, bundle.history(history.session, version.seq))
    text, _, typed = claims.sentence()
    if version.data["kind"] == "authorial":
        ranges = [(found.start, found.end) for part in claims.numbers(()) for found in part]
    else:
        ranges = [(start, end) for _, start, end in claims.number_problems(())]
    typable = [(start, start + len(piece)) for start, piece in typed]
    found = []
    for term in history.glossary:
        masked = lint.mask(text, [term])
        covered = {at for at, (one, two) in enumerate(zip(text, masked)) if one != two and any(first <= at < last for first, last in typable)}
        if any(at in covered for start, end in ranges for at in range(start, end)):
            found.append(term)
    return found

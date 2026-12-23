# SPDX-License-Identifier: Apache-2.0
"""The history of a session: its settings, claims, sources and results (A.2, A.9)."""

from functools import cached_property

from . import jcs
from .chain import is_full
from .data import constant
from .pattern import pattern
from .uni import fold, is_letter, strip, tidy

_BEFORE_SIGN = pattern(r" (?=[.,;:](?: |$))", "gu")
_SECOND_STOP = pattern(r"(?<=(?<!\.)[.!?])\.$", "u")
_NO_WORD = pattern(r"[^\p{L}\p{N}]+", "gu")


class Version:
    """One version of a claim, as the event that recorded it has it."""

    def __init__(self, claim: "Claim", number: int, event: dict):
        self.claim, self.number, self.event, self.data = claim, number, event, event["data"]

    @property
    def ref(self) -> dict:
        return {"claim": self.claim.id, "version": self.number}

    @property
    def key(self) -> tuple:
        return self.claim.id, self.number

    @property
    def seq(self) -> int:
        return self.event["seq"]

    @property
    def by_person(self) -> bool:
        return self.event["actor"]["kind"] == "human"

    @property
    def content(self) -> dict:
        return {name: self.data[name] for name in ("kind", "ir", "evidence", "premises", "traces", "line") if name in self.data}

    @cached_property
    def statement(self) -> str:
        """What a judge is asked about (A.6)."""
        quotes = {entry["id"]: entry.get("quote", "") for entry in self.data["evidence"]}
        pieces = [node.get("s", node.get("topic", "")) if node["t"] in ("text", "absence") else "" if node["t"] == "cite" else quotes.get(node["evidence"], "")
                  for node in self.data["ir"]]
        return _SECOND_STOP.replace(_BEFORE_SIGN.replace(tidy("".join(pieces))))

    @cached_property
    def bare(self) -> str:
        """The bare words of the statement."""
        return _NO_WORD.replace(fold(self.statement).lower(), " ").strip(" ")


class Claim:
    def __init__(self, event: dict):
        self.id, self.place, self.state, self.escalation = event["data"]["claim"], event["data"], "active", None
        self.seq, self.versions = event["seq"], [Version(self, 1, event)]

    @property
    def heading(self) -> bool:
        return self.place["slot"] == "heading"

    @property
    def current(self) -> Version:
        return self.versions[-1]

    def version(self, number: int):
        return self.versions[number - 1] if 0 < number <= len(self.versions) else None


class Index:
    """All full events of a chain by type and session, made once for all histories."""

    def __init__(self, events: list, store):
        """`store` has the blobs: `text(hash)` and `content(reference)`, each None for one that is not there."""
        self.events, self.store = events, store
        self.full = [event for event in events if is_full(event)]
        self.starts, self.branches = {}, {}
        self.by_type = {}
        for event in self.full:  # checks also by their code
            self.by_type.setdefault(event["type"], []).append(event)
            if event["type"] == "check.recorded":
                self.by_type.setdefault(event["data"]["code"], []).append(event)
            if event["type"] == "session.started":
                self.starts.setdefault(event.get("session"), event)
            elif event["type"] == "session.branched":
                self.branches.setdefault(event.get("session"), event)

    def of(self, *kinds: str) -> list:
        found = [event for kind in kinds for event in self.by_type.get(kind, ())]
        return found if len(kinds) == 1 else sorted(found, key=lambda event: event["seq"])

    def lineage(self, session) -> dict:
        """The sessions a history runs through, each with the last position that counts."""
        found, limit = {}, None
        while session is not None and session not in found:
            found[session] = limit
            branched, started = self.branches.get(session), self.starts.get(session)
            if branched:
                parent, at = branched["data"]["parent"], branched["data"]["from"]
            elif started and "continues" in started["data"]:
                parent, at = started["data"]["continues"]["session"], started["data"]["continues"]["seq"]
            else:
                break
            limit = at if limit is None else min(limit, at)
            session = parent
        return found


class History:
    """What a session knew before the event at `until`."""

    def __init__(self, index: Index, session, until: int | None = None):
        self.index, self.session = index, session
        self.until = len(index.events) if until is None else until
        self.sessions = index.lineage(session)
        self._cache = {}

    def holds(self, event: dict) -> bool:
        if event["seq"] >= self.until:
            return False
        session = event.get("session")
        if session is None:
            return True
        return session in self.sessions and (self.sessions[session] is None or event["seq"] <= self.sessions[session])

    @cached_property
    def asked(self) -> frozenset:
        """The conversations that this history asked for (6.1, rule 2)."""
        calls = {event["data"]["invocation"] for event in self.of("tool.called")}
        return frozenset(session for session, event in self.index.branches.items() if event["data"].get("asked") in calls)

    def with_asked(self, *kinds: str) -> list:
        """The events of this history and of the conversations that it asked for."""
        return [event for event in self.anywhere(*kinds) if self.holds(event) or event.get("session") in self.asked]

    def of(self, *kinds: str) -> list:
        if kinds not in self._cache:
            self._cache[kinds] = [event for event in self.index.of(*kinds) if self.holds(event)]
        return self._cache[kinds]

    def anywhere(self, *kinds: str) -> list:
        """Facts of any branch and any document, before the same position."""
        key = ("*", *kinds)
        if key not in self._cache:
            self._cache[key] = [event for event in self.index.of(*kinds) if event["seq"] < self.until]
        return self._cache[key]

    # ---- the document and its settings

    @cached_property
    def start(self) -> dict | None:
        return self.index.starts.get(self.session)

    @cached_property
    def document(self) -> str | None:
        found = self.start or self.index.branches.get(self.session)
        return found and found["data"]["document"]

    @cached_property
    def doc(self) -> str | None:
        found = self.start or self.index.branches.get(self.session)
        return found and found["doc"]

    @cached_property
    def _created(self) -> dict | None:
        """A document is created once, so a branch from before that has its title and language, too."""
        return next((event["data"] for event in reversed(self.anywhere("document.created")) if event["data"]["document"] == self.document), None)

    @property
    def created_with(self) -> str | None:
        """The plan that the document was created with."""
        return self._created and self._created["plan"]

    @property
    def language(self) -> str:
        return self._created["language"] if self._created else "en"

    @property
    def title(self) -> str:
        return self._created["title"] if self._created else self.document

    @property
    def english(self) -> bool:
        return self.language == "en" or self.language.startswith("en-")

    @cached_property
    def policy(self) -> dict | None:
        """The policy of the session, by its hash."""
        wanted = self.start and self.start["data"]["policy"]
        return next((event["data"]["policy"] for event in self.index.of("policy.recorded") if event["data"]["hash"] == wanted), None)

    def policy_of(self, session) -> str | None:
        start = self.index.starts.get(session)
        return start and start["data"]["policy"]

    @cached_property
    def auditor(self) -> dict:
        return self.start["data"]["roles"]["auditor"] if self.start else {"method": "none"}

    @cached_property
    def auditor_prompt(self) -> str | None:
        found = self.start and self.start["data"]["prompts"].get("auditor")
        return found and found["sha256"]

    @cached_property
    def glossary_changes(self) -> list:
        return [event for event in self.of("glossary.updated") if event["actor"]["kind"] == "human"]

    @cached_property
    def glossary(self) -> list:
        terms = dict.fromkeys(self.policy["numbers"]["glossary"] if self.policy else ())
        for event in self.glossary_changes:
            terms.update(dict.fromkeys(event["data"]["added"]))
            for term in event["data"]["removed"]:
                terms.pop(term, None)
        return [term for term in terms if any(is_letter(char) for char in term)]

    @cached_property
    def plan(self) -> dict | None:
        plans = {event["data"]["plan"]: event["data"] for event in self.anywhere("plan.recorded") if event["data"]["document"] == self.document}
        for event in reversed(self.of("plan.confirmed")):
            kind = event["actor"]["kind"]
            if (kind == "human" or (kind == "kernel" and event["data"]["auto"])) and event["data"]["plan"] in plans:
                return plans[event["data"]["plan"]]
        return None

    # ---- handles, sources, fragments

    @cached_property
    def handles(self) -> dict:
        """The target of each handle, and the position at which it was issued first. A later target counts for nothing."""
        found = {}
        for event in self.of("handle.issued"):
            found.setdefault(event["data"]["handle"], (event["data"]["target"], event["seq"]))
        return found

    @cached_property
    def _merges(self) -> dict:
        return {event["data"]["from"]: event["data"]["into"] for event in self.anywhere("source.merged")}

    def canonical(self, source: str) -> str:
        seen = {source}
        while source in self._merges and self._merges[source] not in seen:
            source = self._merges[source]
            seen.add(source)
        return source

    @cached_property
    def _registered(self) -> dict:
        return {event["data"]["source"]: event["data"] for event in self.anywhere("source.registered")}

    def names_of(self, source: str) -> set:
        """All names of a source: its aliases, and those of what was merged into it."""
        names = {name for name in self._registered if self.canonical(name) == source} | {source}
        return names | {alias for name in names if name in self._registered for alias in self._registered[name]["aliases"]}

    def named_at(self, source: str) -> int:
        """Where the source got the last of its names. Who asked before that did not ask about all of them."""
        at, known = -1, None
        for event in self.anywhere("source.registered", "source.merged"):
            about = event["data"]
            if event["type"] == "source.merged":
                at = event["seq"] if about["into"] == source else at
            elif about["source"] == source:
                if known is None or not known.issuperset(about["aliases"]):
                    at = event["seq"]
                known = set(about["aliases"])
        return at

    def csl(self, source: str):
        """The record of a source in CSL-JSON, or None if it is not there."""
        found = self._registered.get(source)
        text = found and self.index.store.text(found["csl"]["sha256"])
        return None if text is None else record(text)

    def authors(self, source: str) -> list:
        record = self.csl(source) or {}
        found = []
        for name in record.get("author") if type(record.get("author")) is list else ():
            if type(name) is not dict:
                continue
            family, literal = (strip(name[key]) if type(name.get(key)) is str else "" for key in ("family", "literal"))
            particle = next((strip(name[key]) for key in ("non-dropping-particle", "dropping-particle") if type(name.get(key)) is str and strip(name[key])), "")
            found += [family, f"{particle} {family}" if particle and family else "", literal]
        return [name for name in found if name]

    @cached_property
    def fragments(self) -> dict:
        """Every fragment with the facts of its snapshot."""
        found, stored, hidden = {}, {}, set()
        for event in self.anywhere("snapshot.stored", "snapshot.extracted", "fragments.segmented"):
            about = event["data"]
            if event["type"] == "snapshot.stored":
                stored[about["content"]["sha256"]] = about
            elif event["type"] == "snapshot.extracted":
                if about["outcome"] == "ok" and about.get("hidden", {}).get("elements", 0) > 0:
                    hidden.add(about["snapshot"])
            else:
                for part in about["fragments"]:
                    found[part["id"]] = Fragment(part, about, stored.get(about["snapshot"], {}), event["seq"])
        for part in found.values():
            part.hidden = part.snapshot in hidden
        return found

    @cached_property
    def searches(self) -> dict:
        return {event["data"]["trace"]: event for event in reversed(self.anywhere("search.performed"))}

    # ---- claims

    @cached_property
    def claims(self) -> dict:
        found = {}
        for event in self.of("claim.asserted", "claim.revised", "claim.retracted", "claim.parked", "claim.escalated", "escalation.answered"):
            about, kind = event["data"], event["type"]
            if kind == "escalation.answered":
                for claim in found.values():
                    if claim.state == "escalated" and claim.escalation == about["escalation"]:
                        claim.state = "active"
                continue
            if kind == "claim.asserted":
                if "session" in event and about["claim"] not in found:
                    found[about["claim"]] = Claim(event)
                continue
            claim = found.get(about["claim"])
            if claim is None or claim.state == "retracted":
                continue
            if kind == "claim.revised":
                if "session" in event and about["version"] == len(claim.versions) + 1:
                    claim.versions.append(Version(claim, about["version"], event))
                    claim.state = "active"
            else:
                claim.state = kind.removeprefix("claim.")
                claim.escalation = about.get("escalation")
        return found

    # ---- results (A.9)

    @cached_property
    def _checks(self) -> tuple:
        """Results of checks about claims and about sources."""
        claims, sources = {}, {}
        for event in self.anywhere("check.recorded"):
            target = event["data"]["target"]
            if "claim" in target:
                if "session" in event and self.holds(event):
                    claims.setdefault((target["claim"], target["version"]), []).append(event)
            elif "source" in target and event["actor"]["kind"] == "kernel":
                sources.setdefault((target["source"], event["data"]["code"]), []).append(event)
        return claims, sources

    def results(self, key: tuple) -> list:
        """The results about one version of a claim, without those that count as missing."""
        return [event for event in self._checks[0].get(key, ()) if self._stands(event)]

    def _stands(self, event: dict) -> bool:
        """Whether a result of class D is one of the kernel, under the glossary and the policy of now."""
        code, numbers = event["data"]["code"], ("D-NUM", "D-NUM-AUTHORIAL", "D-NUM-RUN")
        if not code.startswith("D-"):
            return True
        if event["actor"]["kind"] != "kernel" or (code in numbers and self.glossary_changes and event["seq"] < self.glossary_changes[-1]["seq"]):
            return False
        return code not in (*numbers, "D-QUOTE-LEN", "D-ACCESS") or self.policy_of(event["session"]) == (self.start and self.start["data"]["policy"])

    def computed(self, key: tuple) -> dict:
        """The result of class D that counts for each code."""
        return {event["data"]["code"]: event for event in self.results(key) if event["data"]["code"].startswith("D-")}

    def recorded_about(self, source: str, code: str) -> list:
        """All results of a check of the kernel about a source."""
        return self._checks[1].get((source, code), [])

    def about_source(self, source: str, code: str, snapshot=None):
        """The result of a check about a source that counts, on any branch."""
        found = None
        for event in self._checks[1].get((source, code), ()):
            named = event["data"]["target"].get("snapshot")
            if snapshot is not None and named is not None and named != snapshot:
                continue
            if code == "D-RETRACT" and found and found["data"].get("reason") in ("retracted", "withdrawn"):
                if event["data"].get("reason") not in ("retracted", "withdrawn") and not event["data"].get("reinstated"):
                    continue
            found = event
        return found

    def decisions(self, version: Version) -> list:
        return [event for event in self._decided.get(version.key, ()) if event["data"]["on"] == version.event["hash"]]

    @cached_property
    def _decided(self) -> dict:
        found = {}
        for event in self.of("human.decided"):
            if event["actor"]["kind"] == "human" and "claim" in event["data"]:
                found.setdefault((event["data"]["claim"], event["data"]["version"]), []).append(event)
        return found

    def in_force(self, version: Version):
        """The last decision about a version that is no override."""
        return next((event for event in reversed(self.decisions(version)) if event["data"]["decision"] != "override"), None)

    def signature(self, version: Version, flags):
        """The `sign` in force under a claim, where a release asks for one (A.10), or None."""
        found = self.in_force(version)
        if not found or found["data"]["decision"] != "sign" or not {"number_typed", "own_data"} & set(flags) <= set(found["data"].get("origins", ())):
            return None
        return None if version.claim.heading and self._changed_below(version.claim, found["seq"]) else found

    def _changed_below(self, heading: Claim, since: int) -> bool:
        """Whether somebody other than a person has changed what stands under a title."""
        for event in self.of("claim.asserted", "claim.revised", "claim.retracted"):
            claim = self.claims.get(event["data"]["claim"])
            if event["seq"] > since and event["actor"]["kind"] != "human" and claim and claim.place["slot"] == "body" and claim.place["section"] == heading.place["section"]:
                return True
        return False

    @cached_property
    def audits(self) -> list:
        """The audits of this branch, which had all their claims, by the auditor in office: (start, end or None)."""
        if self.auditor["method"] == "none":
            return []
        wanted = _without_endpoint(self.auditor)
        ended = {}
        for event in self.of("audit.completed"):
            ended.setdefault(event["data"]["audit"], event)
        return [(event, ended.get(event["data"]["audit"])) for event in self.of("audit.started")
                if event["data"]["document"] == self.document and _without_endpoint(event["data"]["auditor"]) == wanted and event["data"].get("prompt") == self.auditor_prompt
                and all(self._had(ref, event["seq"]) for ref in event["data"]["claims"])]

    def _had(self, ref: dict, seq: int) -> bool:
        claim = self.claims.get(ref["claim"])
        return claim is not None and any(version.number == ref["version"] and version.event["seq"] < seq for version in claim.versions)

    @cached_property
    def _verdicts(self) -> list:
        """The verdicts that were given in these audits."""
        spans = [(start["seq"], end["seq"] if end else self.until) for start, end in self.audits]
        return [event for event in self.of("check.recorded")
                if event["data"]["code"] == "M-SUPPORT-AUDIT" and "session" in event and "claim" in event["data"]["target"]
                and (event["actor"]["kind"] == "tool" or (event["actor"]["kind"] == "model" and event["actor"].get("role") == "auditor"))
                and any(start < event["seq"] < end for start, end in spans)]

    @cached_property
    def _in_office(self) -> str | None:
        found = [event for event in self._verdicts if not technical(event)] or self._verdicts
        return verifier(found[-1]) if found else None

    def passages(self, version: Version) -> frozenset:
        """The hashes of the fragments that a version rests on."""
        return frozenset(part.hash for entry in version.data["evidence"] if (part := self.fragments.get(entry["fragment"])))

    def question(self, version: Version) -> tuple:
        """What the auditor is asked about a version. Equal questions share one verdict."""
        return version.data["kind"], version.statement, self.passages(version)

    @cached_property
    def _questions(self) -> dict:
        """The verdict of the verifier in office on each question, the versions that ask it, and the position of the first of them."""
        asked, given = {}, {}
        for claim in self.claims.values():
            for version in claim.versions:
                asked.setdefault(self.question(version), []).append(version)
        for event in self._verdicts:
            if verifier(event) == self._in_office:
                given.setdefault((event["data"]["target"]["claim"], event["data"]["target"]["version"]), []).append(event)
        found = {}
        for question, versions in asked.items():
            events = sorted((event for version in versions for event in given.get(version.key, ())), key=lambda event: event["seq"])
            found[question] = first_verdict(events), versions, min(version.seq for version in versions)
        return found

    def audited(self, version: Version):
        """The verdict of the auditor on a version, or None as long as there is none that counts."""
        found = self._questions[self.question(version)][0]
        if found and found["data"]["verdict"] == "pass" and not any(end and end["data"]["outcome"] == "completed" and found["seq"] < end["seq"] for _, end in self.audits):
            return None
        return found

    def follows_rejection(self, version: Version) -> bool:
        """Whether a pass stands behind a rejection of the same words or of a statement about one of the same passages."""
        verdict, own = self.audited(version), self.question(version)
        if not verdict or verdict["data"]["verdict"] != "pass":
            return False
        first = self._questions[own][2]
        return any(other and question != own and other["data"]["verdict"] == "fail" and other["seq"] < first
                   and (own[2] & question[2] or any(asking.bare == version.bare for asking in versions))
                   for question, (other, versions, _) in self._questions.items())


class Fragment:
    """A fragment with the facts of its snapshot at that time."""

    def __init__(self, part: dict, record: dict, facts: dict, seq: int):
        self.part, self.facts, self.seq = part, facts, seq
        self.id, self.start, self.end, self.hash = part["id"], part["start"], part["end"], part["exactHash"]
        self.snapshot, self.text = record["snapshot"], record["text"]
        self.hidden = False


def record(text: str) -> dict:
    """A record in CSL-JSON. What is none has no fields."""
    try:
        value = jcs.parse(text.encode("utf-8"))
    except jcs.NotJson:
        return {}
    return value if type(value) is dict else {}


def _without_endpoint(role: dict) -> dict:
    return {name: value for name, value in role.items() if name != "endpoint"}


def technical(event: dict) -> bool:
    return event["data"].get("reason") in constant("document.verdicts.TECHNICAL")


def verifier(event: dict) -> str:
    how = {name: value for name, value in event["data"].get("method", {}).items() if name != "call"}
    return jcs.dumps({"actor": event["actor"], "how": how})


def first_verdict(events: list):
    """The first result of one verifier; a later one counts only instead of a technical failure."""
    found = None
    for event in events:
        if found is None or technical(found):
            found = event
    return found


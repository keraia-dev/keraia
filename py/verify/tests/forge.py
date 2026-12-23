# SPDX-License-Identifier: Apache-2.0
"""Makes ledgers and bundles for the tests, and puts right what follows from a change, as a forger would.

The ledger of `conformance/vectors/document.json` and the answers of `registries.json` are the material. Files that follow from a chain are
made with the functions of the verifier, so these bundles prove that damage is noticed. That the functions are right is shown by the vectors.
"""

import copy
import html
import itertools
import json
from datetime import datetime, timedelta

from support import vectors

from keraia_verify import archive, bag, chain, contents, head, jcs, segments, statistics
from keraia_verify.builder import Build
from keraia_verify.bundle import Bundle
from keraia_verify.claims import ClaimSteps
from keraia_verify.findings import Findings
from keraia_verify.labels import Labels
from keraia_verify.registries import Registries
from keraia_verify.release import Release, State

CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
KERNEL = {"kind": "kernel", "version": "0.1.0"}
PERSON = {"kind": "human", "username": "ann"}
GUARANTEES = [{"id": name, "kind": "claim" if name in head.PROMISED else "non_claim", "text": f"The text of {name} & its <limits>."} for name in head.PROMISED + head.LIMITS]
_ids = itertools.count(1)


def ulid() -> str:
    number, out = next(_ids), ""
    for _ in range(12):
        out, number = CROCKFORD[number % 32] + out, number // 32
    return "01KF0RGED00000" + out


def fresh() -> str:
    """A hash that no event has yet; the real one comes when the chain is sealed."""
    return "sha256:" + f"{next(_ids):064x}"


class Memory(archive.Files):
    """A bundle in memory."""

    def __init__(self, content: dict):
        super().__init__()
        self.content = content
        self.entries = {name: archive.Entry(len(data), jcs.sha256(data), None) for name, data in content.items()}

    def chunks(self, name):
        yield self.content[name]


class Case:
    """A ledger, its blobs, and the choices of an export."""

    def __init__(self, events: list, blobs: dict, profile: str, **head_facts):
        self.events, self.blobs, self.profile, self.facts = events, blobs, profile, head_facts
        self.salted = {}

    def copy(self) -> "Case":
        return copy.deepcopy(self)

    def blob(self, content, kind: str = "public", **more) -> dict:
        """Adds a blob and gives its reference. Private ones get a salt."""
        data = content.encode("utf-8") if isinstance(content, str) else content if isinstance(content, bytes) else jcs.encode(content)
        if kind in ("chat", "work", "model_traffic"):
            data = b"0123456789abcdef" + data
        name = jcs.sha256(data)
        self.blobs[name] = data
        return {"sha256": name, "class": kind} | more

    def find(self, kind: str, number: int = 0, /, **data) -> dict:
        """The event of a type whose data have these values."""
        found = [event for event in self.events if event["type"] == kind and "data" in event and all(event["data"].get(name) == value for name, value in data.items())]
        return found[number]

    def add(self, kind: str, data: dict, at: int | None = None, actor=KERNEL, session=None, doc="default", ts=None) -> dict:
        """Puts an event at a place of the chain; without one at the end."""
        at = len(self.events) if at is None else at
        before = self.events[at - 1]
        event = {"v": 1, "type": kind, "doc": self.doc if doc == "default" else doc, "id": ulid(), "ts": ts or before.get("ts", "2026-12-03T10:00:00.000Z"),
                 "actor": actor, "data": data, "hash": fresh()}
        if session:
            event["session"] = session
        self.events.insert(at, event)
        return event

    @property
    def doc(self) -> str:
        return next((event["doc"] for event in self.events if event.get("doc")), None)

    # ---- putting things right

    def seal(self, first: int = 0) -> "Case":
        """Counts and hashes the events again, and follows references by hash."""
        renamed, prev = {}, chain.GENESIS if first == 0 else self.events[first - 1]["hash"]
        for seq, event in enumerate(self.events[first:], first):
            if "data" in event:
                event["data"] = _renamed(event["data"], renamed)
                if event["type"] in ("config.recorded", "policy.recorded"):
                    name, before = event["type"].split(".")[0], event["data"]["hash"]
                    event["data"]["hash"] = renamed[before] = jcs.digest(event["data"][name])
            before = event["hash"]
            event["seq"], event["prev"] = seq, prev
            event["hash"] = prev = chain.hash_of(event)
            renamed[before] = prev
        return self

    def hide(self, event: dict) -> "Case":
        self.events[self.events.index(event)] = chain.stub({"seq": 0, "prev": chain.GENESIS} | event)
        return self

    # ---- the bundle

    def head(self) -> dict:
        full = [event for event in self.events if chain.is_full(event)]
        last = self.events[-1]
        found = {"format": "bundle@1.0" if self.profile == "check-bib" else "bundle@1.1", "profile": self.profile, "head": {"seq": last["seq"], "hash": last["hash"]},
                 "algorithms": head.algorithms(full), "report": "report@1",
                 "guarantees": {"id": "guarantees@1", "entries": GUARANTEES, "sha256": jcs.digest(GUARANTEES)}}
        if self.profile == "check-bib":
            about = self.find("bibliography.recorded")["data"]
            return found | {"bibliography": {"id": about["bibliography"], "file": about["file"], "format": about["format"]}}
        found["included"] = {"chat": False, "modelTraffic": False, "work": False} | self.facts.get("included", {})
        signed = next((event for event in reversed(full) if event["type"] == "release.signed"), None)
        built = next((event for event in reversed(full) if event["type"] == "document.built" and (self.profile == "draft" or event["data"]["build"] == signed["data"]["build"])), None)
        about = built["data"]
        found["document"] = {"slug": about["document"], "id": built["doc"], "hash": about["ir"]["sha256"], "build": about["build"], "branch": about["branch"]}
        if self.profile == "release":
            found["release"] = {"id": signed["data"]["release"], "signed": signed["hash"]}
        bundle = Bundle(Memory({}), Findings())
        bundle.events, bundle.head = self.events, found
        return found | {"sandbox": head.sandbox(bundle, about["branch"])}

    def files(self, said: dict | None = None) -> dict:
        """All files of the bundle by their names below the top folder."""
        said = said or self.head()
        found = {archive.LEDGER: "".join(jcs.dumps(event) + "\n" for event in self.events).encode("utf-8"), archive.HEAD: jcs.encode(said)}
        bundle = Bundle(Memory(found), Findings())
        bundle.events, bundle.head = self.events, said
        excluded = []
        for name, (ref, _, reason, _) in sorted(contents.named(bundle).items()):
            if reason:
                excluded.append(jcs.dumps({"blob": ref, "reason": reason}) + "\n")
            elif name in self.blobs:
                found[archive.blob_path(name)] = self.blobs[name]
        if excluded:
            found[archive.EXCLUDED] = "".join(excluded).encode("utf-8")
        for event in self.events:
            if chain.is_full(event):
                for name, kinds in contents.DERIVED.items():
                    if event["type"] in kinds:
                        found[f"data/{name}.jsonl"] = found.get(f"data/{name}.jsonl", b"") + contents.shown(event).encode("utf-8")
        title = None
        if self.profile != "check-bib":
            built = bundle.built(said["document"]["build"])
            bundle.files = Memory(found)
            for path, name in contents.document(bundle, built).items():
                found[path] = self.blobs[name]
            title = json.loads(self.blobs[built["data"]["ir"]["sha256"]])["title"]
        found[archive.REPORT] = report(said, title)
        return label(found, title)

    def pack(self) -> bytes:
        return archive.write_archive("test", self.files())


def label(files: dict, title: str | None = None, seal_all: bool = True) -> dict:
    """The description and the tag files, made for whatever the other files are."""
    files = {name: data for name, data in files.items() if name.startswith("data/")}
    memory = Memory(files)
    version, date, name = bag._facts(memory)
    if seal_all:
        files[archive.CRATE] = b""
        info = bag.info(version, date, name, [0])
        bundle = Bundle(Memory(files | {"bag-info.txt": info}), Findings())
        bundle.head = json.loads(files[archive.HEAD])
        files[archive.CRATE] = contents.crate(bundle, title)
    return tag(files, version, date, name)


def tag(files: dict, version=None, date=None, name=None) -> dict:
    """The tag files alone."""
    files = {name: data for name, data in files.items() if name.startswith("data/")}
    if version is None:
        version, date, name = bag._facts(Memory(files))
    files["bagit.txt"] = bag.BAGIT
    payload = {name: data for name, data in files.items() if name.startswith("data/")}
    files["bag-info.txt"] = bag.info(version, date, name, [len(data) for data in payload.values()])
    files["manifest-sha256.txt"] = bag.manifest({name: jcs.sha256(data) for name, data in payload.items()})
    files["tagmanifest-sha256.txt"] = bag.manifest({name: jcs.sha256(files[name]) for name in ("bag-info.txt", "bagit.txt", "manifest-sha256.txt")})
    return files


def report(said: dict, title: str | None) -> bytes:
    """A page that says what every report must say. The exact text of `report@1` is not published."""
    about = said["bibliography"]["file"] if said["profile"] == "check-bib" else said["document"]["hash"]
    lines = [f"<h1>{html.escape(title or 'Bibliography')}</h1>", f"<p>{'Draft' if said['profile'] == 'draft' else said['profile']} {about} {said['head']['hash']}</p>"]
    lines += [f"<p>{entry['id']}: {html.escape(entry['text'])}</p>" for entry in said["guarantees"]["entries"]]
    policy = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">"
    return f"<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">{policy}<title>Report</title></head><body>{''.join(lines)}</body></html>\n".encode("utf-8")


def _renamed(value, names: dict):
    if type(value) is str:
        return names.get(value, value)
    if type(value) is dict:
        return {name: _renamed(entry, names) for name, entry in value.items()}
    return [_renamed(entry, names) for entry in value] if type(value) is list else value


def later(ts: str, **delta) -> str:
    return (datetime.fromisoformat(ts.replace("Z", "+00:00")) + timedelta(**delta)).strftime("%Y-%m-%dT%H:%M:%S.") + ts[20:]


# ---- a check of a bibliography

def bibliography(names=("everything agrees", "retracted", "a DOI that does not exist", "and others"), recovered: dict | None = None) -> Case:
    """The ledger of a check of some entries of `registries.json`."""
    data = vectors("registries")
    known = {entry["name"]: entry for entry in data["entries"]}
    chosen = [known[name] for name in names]
    case = Case([], {name: text.encode("utf-8") for name, text in data["bodies"].items()}, "check-bib")
    case.events.append({"v": 1, "type": "project.initialized", "doc": None, "id": ulid(), "ts": "2026-12-23T06:30:00.000Z", "actor": KERNEL,
                        "data": {"kind": "check-bib", "name": "refs.bib", "format": "keraia/ledger@1"}, "hash": "sha256:" + "0" * 64})
    if recovered is not None:
        case.add("ledger.recovered", {"removedBytes": 3, "removedSha256": jcs.sha256(b"abc")} | recovered, doc=None)
    entries = case.blob([{"key": f"entry{at}", "csl": entry["csl"]} for at, entry in enumerate(chosen)])
    about = {"bibliography": ulid(), "file": jcs.sha256(b"the file"), "format": "bib", "parser": "bib@1", "entries": entries, "count": len(chosen)}
    case.add("bibliography.recorded", about, doc=None)
    for at, entry in enumerate(chosen):
        for code, result in entry["checks"].items():
            case.add("check.recorded", {"check": ulid(), "target": {"bibliography": about["bibliography"], "entry": at}, "code": code, "algorithm": f"{code}@1", "inputs": [],
                                        "responses": entry["responses"]} | result, doc=None)
    close(case)
    return case.seal()


def close(case: Case, session: str | None = None, reason: str = "completed", at: int | None = None) -> dict:
    """The end of a session, with its counts."""
    counts = chain.counts()
    for event in case.events[:at]:
        if chain.is_full(event) and event.get("session") == session:
            counts["events"] += 1
            counts["claims"] += event["type"] == "claim.asserted"
            if event["type"] == "check.recorded":
                counts["checks"][event["data"]["verdict"]] += 1
    return case.add("session.ended", {"reason": reason, "counts": counts}, at=at, session=session, doc=None if session is None else "default")


# ---- computing everything again

class Redo:
    """Goes through a ledger from an event on and writes into every event what the rules give, except into those that are to keep what they say."""

    def __init__(self, case: Case, keep=()):
        self.case, self.keep = case, {id(event) for event in keep}

    def run(self, first: int = 0) -> Case:
        case, renamed = self.case, {}
        self.renamed = renamed
        events, case.events = case.events, case.events[:first]
        for event in events[first:]:
            if "data" in event:
                event["data"] = _renamed(event["data"], renamed)
            seq = len(case.events)
            event["seq"], event["prev"] = seq, case.events[-1]["hash"] if seq else chain.GENESIS
            before = event["hash"]
            case.events.append(event)
            maker = getattr(self, "_" + event["type"].replace(".", "_"), None) if "data" in event and id(event) not in self.keep else None
            if maker:
                maker(event, self.bundle())
            event["hash"] = chain.hash_of(event)
            renamed[before] = event["hash"]
        return case

    def bundle(self) -> Bundle:
        bundle = Bundle(Memory({archive.blob_path(name): data for name, data in self.case.blobs.items()}), Findings())
        bundle.events, bundle.head = self.case.events, {"profile": self.case.profile, **self.case.facts}
        return bundle

    @staticmethod
    def _set(about: dict, **values) -> None:
        for name, value in values.items():
            if value is None:
                about.pop(name, None)
            else:
                about[name] = value

    def _policy_recorded(self, event, bundle):
        name = event["type"].split(".")[0]
        before, event["data"]["hash"] = event["data"]["hash"], jcs.digest(event["data"][name])
        self.renamed[before] = event["data"]["hash"]

    _config_recorded = _policy_recorded

    def _fragments_segmented(self, event, bundle):
        about = event["data"]
        stored = [other["data"] for other in bundle.index.of("snapshot.stored") if other["data"]["content"]["sha256"] == about["snapshot"]][-1]
        extracted = [other["data"] for other in bundle.index.of("snapshot.extracted") if other["data"]["snapshot"] == about["snapshot"]][-1]
        text = bundle.blobs.text(extracted["text"]["sha256"])
        found = segments.fragments(text, bundle.blobs.json(extracted["structure"]["sha256"]), stored["access"])
        ids = [part["id"] for part in about["fragments"]] + [ulid() for _ in found]
        about["fragments"] = [{"id": name, **part} for name, part in zip(ids, found)]
        about["text"] = extracted["text"]["sha256"]
        about["selectors"] = self.case.blob(segments.selectors(text, found), "source_text", sources=about["selectors"]["sources"])

    def _claim_asserted(self, event, bundle):
        about = event["data"]
        until = event["seq"] + 1
        found = ClaimSteps(bundle, None)._claims(event["session"], about["claim"], about["version"], until)
        content = found.content()
        for name in ("kind", "ir", "evidence", "premises", "traces", "line"):
            self._set(about, **{name: content.get(name)})

    _claim_revised = _claim_asserted

    def _check_recorded(self, event, bundle):
        about = event["data"]
        if not about["code"].startswith("D-") or event["actor"]["kind"] != "kernel":
            return
        if "claim" in about["target"]:
            found = ClaimSteps(bundle, None)._result(event, about["code"])
            self._set(about, verdict=found.verdict, reason=found.reason, flags=list(found.flags), runs=found.runs, numbers=found.numbers)
            return
        registries = Registries(bundle, lambda *_, **__: None)
        registries.run()
        found = registries._derive(event)
        if found:
            self._set(about, verdict=found[0], reason=found[1], flags=sorted(found[2]), resolved=found[3], reinstated=found[4] or None)

    def _audit_completed(self, event, bundle):
        about = event["data"]
        start = [other for other in bundle.index.of("audit.started") if other["data"]["audit"] == about["audit"]][-1]
        found = statistics.counted(bundle, start, event)
        low, high = statistics.interval(found["probes"]["caught"], found["probes"]["total"])
        self._set(about, **found | {"probes": found["probes"] | {"low": low, "high": high}})

    def _session_ended(self, event, bundle):
        counts = chain.counts()
        for other in self.case.events[:-1]:
            if chain.is_full(other) and other.get("session") == event.get("session"):
                counts["events"] += 1
                counts["claims"] += other["type"] == "claim.asserted"
                if other["type"] == "check.recorded":
                    counts["checks"][other["data"]["verdict"]] += 1
        event["data"]["counts"] = counts

    def _document_built(self, event, bundle):
        about = event["data"]
        history = bundle.history(about["branch"], event["seq"])
        labels = Labels(history)
        build = Build(history, labels, about)
        about["ir"] = self.case.blob(build.ir)
        cited = sorted(build.cited)
        files, sizes = [], []
        for path, text in sorted(build.files().items()):
            ref = self.case.blob(text, "source_text", sources=cited) if path == "review.tex" and cited else self.case.blob(text)
            files.append({"path": path, "content": ref})
            sizes.append({"path": path, "sha256": ref["sha256"], "bytes": len(text) + sum(char > "\uFFFF" for char in text)})
        about["files"], about["labels"] = files, [labels.entry(version) for version in build.versions]
        about["report"] = self.case.blob(build.report(sizes))

    # ---- releases

    def _release_sampled(self, event, bundle):
        about = event["data"]
        state = State(bundle, self._branch(bundle), event["seq"])
        earlier = [other["data"] for other in bundle.index.of("release.sampled") if other["data"]["release"] == about["release"] and other is not event]
        taken = {(ref["claim"], ref["version"]) for other in earlier for ref in other["population"]}
        about["population"] = [version.ref for version in state.with_label("verified", "M") if version.key not in taken]
        audit = [other for other in bundle.index.of("audit.completed")][-1]
        about["seed"] = statistics.seed_of(audit["hash"], jcs.digest(state.ir))
        first = (len(earlier[0]["claims"]), len(earlier[0]["population"])) if earlier else None
        about["claims"] = statistics.draw(about["seed"], about["population"], statistics.size_of(len(about["population"]), state.history.policy["human"]["sample_size"], first))

    @staticmethod
    def _branch(bundle) -> str:
        return bundle.index.of("document.built", "session.started")[-1]["data"].get("branch") or bundle.index.of("session.started")[-1]["session"]

    def _release_gated(self, event, bundle):
        built = bundle.index.of("document.built")[-1]["data"]
        event["data"] |= {"ir": built["ir"]["sha256"], "build": built["build"]}

    def _release_signed(self, event, bundle):
        about = event["data"]
        gate = bundle.index.of("release.gated")[-1]["data"]
        about |= {"ir": gate["ir"], "build": gate["build"]}
        event["hash"] = "sha256:" + "1" * 64
        bundle.head = {"profile": "release", "release": {"id": about["release"], "signed": event["hash"]}, "document": {"branch": self._branch(bundle)}}
        release = Release(bundle, lambda *_, **__: None)
        release._obligations()
        about["statement"] = release._made(release.state) | {"acknowledged": [{"obligation": obligation, "decision": hashes[-1]} for obligation, hashes in release.accepted]}

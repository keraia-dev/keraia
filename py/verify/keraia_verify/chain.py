# SPDX-License-Identifier: Apache-2.0
"""The lines of the ledger, their hashes, and what full events say about each other (section 5)."""

from collections import Counter, defaultdict

from . import data, jcs, schema
from .archive import LEDGER, Files

GENESIS = jcs.sha256(b"keraia:ledger:v1")
PROJECT = frozenset(("project.initialized", "config.recorded", "policy.recorded", "glossary.updated", "bibliography.recorded", "ledger.recovered", "ledger.lock_recovered"))
NEVER_HIDDEN = frozenset(("ledger.recovered", "ledger.lock_recovered"))
STARTS = ("session.started", "session.branched")
# Facts about sources, which may come from a session of another document (6.1 rule 6, 6.3).
SHARED = frozenset(("source.registered", "source.merged", "snapshot.stored", "snapshot.extracted", "fragments.segmented", "bibkey.assigned", "check.recorded"))
_STUB = {"v", "seq", "prev", "type", "doc", "body", "hash", "redacted"}


def body_of(event: dict) -> str:
    return jcs.digest({name: event[name] for name in ("actor", "command", "data", "id", "session", "ts") if name in event})


def hash_of(event: dict) -> str:
    body = event["body"] if "redacted" in event else body_of(event)
    return jcs.digest({"v": event["v"], "seq": event["seq"], "prev": event["prev"], "type": event["type"], "doc": event["doc"], "body": body})


def stub(event: dict) -> dict:
    return {"body": body_of(event), "redacted": True} | {name: event[name] for name in ("doc", "hash", "prev", "seq", "type", "v")}


def is_full(event: dict) -> bool:
    return "redacted" not in event


def _valid(event: dict) -> bool:
    kind = event.get("type")
    if type(kind) is not str or kind not in data.event_types():
        return False
    if "redacted" not in event:
        return schema.valid("events", kind, event)
    if kind in NEVER_HIDDEN:
        # Such a stub is refused as a stub (6.1), so here only its form counts.
        return set(event) == _STUB and schema.valid("entities", "RedactedEvent", event | {"type": "project.initialized"})
    return schema.valid("entities", "RedactedEvent", event)


def read(files: Files, add, tick=lambda done: None) -> list:
    """The events of the ledger. `add(code, seq, detail)` takes what is wrong; then the list is not complete."""
    events, prev, count, place = [], GENESIS, 0, 0  # `place` is the number that the next event should have
    for count, line in enumerate(files.lines(LEDGER), 1):
        seq = count - 1
        if not count % 1000:
            tick(count)
        if not line.endswith(b"\n") or line == b"\n":
            add("bad_line", seq, "no line feed at the end" if line != b"\n" else "an empty line")
            prev = None
            continue
        place += 1
        try:
            event = jcs.parse_canonical(line[:-1])
        except jcs.NotJson as error:
            add("bad_line", seq, str(error))
            prev = None
            continue
        except jcs.NotCanonical as error:
            add("not_jcs", seq, str(error))
            prev = None
            continue
        if type(event) is not dict:
            add("bad_line", seq, "no object")
            prev = None
            continue
        if not _valid(event):
            add("schema", seq, str(event.get("type"))[:100])
            prev = event["hash"] if type(event.get("hash")) is str else None
            continue
        if event["seq"] != place - 1:
            add("wrong_position", seq, f"it says {event['seq']}")
            place = event["seq"] + 1  # One event that is gone or was added is told once.
        if prev is not None and event["prev"] != prev:
            add("broken_link", seq, None)
        if event["hash"] != hash_of(event):
            add("wrong_hash", seq, None)
        prev = event["hash"]
        events.append(event)
    if not count:
        add("bad_line", None, "no line at all")
    return events


def check_records(events: list, profile, add) -> None:
    """5.4: what full events of a sound chain say about each other."""
    _check_documents(events, profile, add)
    _check_commands(events, add)
    if profile != "check-bib" or all(map(is_full, events)):
        # A check of a bibliography hides nothing. The step `redaction` says so of a stub; the counts could only say it with other words.
        _check_counts(events, add)
    for event in events:
        for kind, name in (("config.recorded", "config"), ("policy.recorded", "policy")):
            if event["type"] == kind and is_full(event) and event["data"]["hash"] != jcs.digest(event["data"][name]):
                add("wrong_hash", event["seq"], f"the hash of the {name}")


def _check_documents(events: list, profile, add) -> None:
    slugs, docs, sessions, hidden = {}, {}, {}, set()
    for event in events:
        seq, kind, doc = event["seq"], event["type"], event["doc"]
        if (seq == 0) != (kind == "project.initialized"):
            add("wrong_document", seq, "event 0 and no other begins the project")
        elif seq == 0 and is_full(event) and profile and (event["data"]["kind"] == "check-bib") != (profile == "check-bib"):
            add("wrong_document", seq, "a ledger of another kind")
        if not is_full(event):
            if kind in STARTS:
                hidden.add(doc)
            continue
        slug, session = event["data"].get("document"), event.get("session")
        if type(slug) is str and not slug.startswith("sha256:") and (doc is None or slugs.setdefault(slug, doc) != doc or docs.setdefault(doc, slug) != slug):
            add("wrong_document", seq, "the slug belongs to another document")
        elif session is not None:
            if session in sessions:
                if sessions[session] != doc:
                    add("wrong_document", seq, "the session belongs to another document")
            else:
                sessions[session] = doc
                if type(slug) is not str and not (kind in SHARED and doc in hidden):
                    add("wrong_document", seq, "the first event of a session names no document")


def _check_commands(events: list, add) -> None:
    begins, last, taken, full = {}, len(events) - 1, -1, -1
    for event in events:
        if not is_full(event):
            continue
        command, seq, before = event.get("command"), event["seq"], full
        full = seq
        if command is None:
            if seq <= taken:
                add("broken_command", seq, "it stands inside of a command")
            continue
        begin = seq - command["index"]
        known = begins.get(command["key"])
        if known is None:
            end = begin + command["count"] - 1
            begins[command["key"]] = begin, command["count"], command["fingerprint"]
            if command["index"] >= command["count"] or begin <= max(taken, before):
                add("broken_command", seq, "there is no room for the events before it")
            elif end > last:
                add("broken_command", seq, "the end of the command is missing")
            taken = max(taken, end)
        elif known != (begin, command["count"], command["fingerprint"]) or command["index"] >= command["count"]:
            add("broken_command", seq, "it does not fit the other events with this key")


def counts() -> dict:
    return {"events": 0, "claims": 0, "checks": {"pass": 0, "fail": 0, "inconclusive": 0}}


def _check_counts(events: list, add) -> None:
    found = defaultdict(counts)
    for event in events:
        if not is_full(event):
            continue
        here = found[event.get("session")]
        if event["type"] == "session.ended" and event["data"]["counts"] != here:
            add("wrong_counts", event["seq"], None)
        here["events"] += 1
        if event["type"] == "claim.asserted":
            here["claims"] += 1
        elif event["type"] == "check.recorded":
            here["checks"][event["data"]["verdict"]] += 1


def recorded(events: list) -> dict:
    """Totals over all full events, for the answer."""
    total = counts()
    kinds = Counter()
    for event in events:
        if is_full(event):
            total["events"] += 1
            kinds[event["type"]] += 1
            if event["type"] == "check.recorded":
                total["checks"][event["data"]["verdict"]] += 1
    return total | {"claims": kinds["claim.asserted"]}

# SPDX-License-Identifier: Apache-2.0
"""What is hidden, what full events refer to (6.1 to 6.3), and whether the chain is complete (6.4)."""

from collections import Counter

from .bundle import Bundle
from .chain import NEVER_HIDDEN, SHARED, STARTS, is_full
from .head import signature

_CLAIMS = ("claim.asserted", "claim.revised")
# What defines a thing of each kind.
_DEFINED_BY = {
    "config": ("config.recorded",), "policy": ("policy.recorded",), "session": STARTS, "plan": ("plan.recorded",), "claim": _CLAIMS,
    "fragment": ("fragments.segmented",), "trace": ("search.performed",), "snapshot": ("snapshot.stored",), "source": ("source.registered",),
    "check": ("check.recorded",), "call": ("model.requested",), "audit": ("audit.started",), "release": ("release.started",),
    "escalation": ("escalation.raised",), "invocation": ("tool.called",), "entry": ("bibliography.recorded",),
}


def _versions(value):
    """Every `{claim, version}` in a value."""
    if type(value) is dict:
        if "claim" in value and "version" in value and type(value["claim"]) is str:
            yield value["claim"], value["version"]
        for entry in value.values():
            yield from _versions(entry)
    elif type(value) is list:
        for entry in value:
            yield from _versions(entry)


def _of_claim(about: dict):
    for entry in about["evidence"]:
        yield "fragment", entry["fragment"]
    for name in about.get("traces", ()):
        yield "trace", name
    for name in about.get("premises", ()):
        yield "claim", (name, 1)
    if "supersedes" in about:
        yield "claim", (about["supersedes"], 1)


def references(event: dict):
    """What a full event refers to: pairs of a kind and a value. `event` stands for the hash of an event."""
    kind, about = event["type"], event["data"]
    if kind in _CLAIMS:
        yield from _of_claim(about)
    else:
        for version in _versions(about):
            yield "claim", version
    if kind not in STARTS and "session" in event:
        yield "session", event["session"]
    for name in {"session.started": ("config", "policy"), "document.built": ("policy",), "document.created": ("plan",), "plan.confirmed": ("plan",),
                 "claim.escalated": ("escalation",), "escalation.answered": ("escalation",), "session.paused": ("escalation",), "source.merged": (),
                 "snapshot.stored": ("source",), "bibkey.assigned": ("source",), "snapshot.extracted": ("snapshot",), "fragments.segmented": ("snapshot",),
                 "model.responded": ("call",), "assistant.visible": ("call",), "tool.called": ("call",), "probe.recorded": ("audit", "call"),
                 "audit.completed": ("audit",), "release.gated": ("release",), "release.sampled": ("release",), "release.signed": ("release",)}.get(kind, ()):
        if name in about:
            yield name, about[name]
    if kind in ("document.built", "document.submitted", "document.branch_selected"):
        yield "session", about["branch"]
    elif kind == "session.started" and "continues" in about:
        yield "session", about["continues"]["session"]
    elif kind == "session.branched":
        yield "session", about["parent"]
        if "asked" in about:
            yield "invocation", about["asked"]
    elif kind == "input.received" and "asked" in about:
        yield "invocation", about["asked"]
    elif kind == "source.merged":
        yield "source", about["from"]
        yield "source", about["into"]
    elif kind == "probe.recorded":
        for name in about["fragments"]:
            yield "fragment", name
    elif kind == "model.requested":
        for name in about.get("inputs", ()):
            yield "event", name
    elif kind == "handle.issued":
        target = about["target"]
        for name in ("fragment", "snapshot", "trace"):
            if name in target:
                yield name, target[name]
        # The handle of a claim is issued before the claim: `_check_references` looks behind it, too.
    elif kind == "check.recorded":
        target = about["target"]
        for name in ("source", "snapshot"):
            if name in target:
                yield name, target[name]
        if "bibliography" in target:
            yield "entry", (target["bibliography"], target["entry"])
        if "call" in about.get("method", {}):
            yield "call", about["method"]["call"]
    elif kind == "human.decided":
        for name in ("plan", "release"):
            if name in about:
                yield name, about[name]
        for name in ("on", "replaces"):
            if name in about:
                yield "event", about[name]
        if "against" in about:
            yield "check", about["against"]
    elif kind == "release.signed":
        said = about["statement"]
        for name in [*said["overrides"], *(entry["decision"] for part in ("signed", "signedAgainstAuditor", "acknowledged", "retracted") for entry in said[part]),
                     *([said["signedPlan"]] if "signedPlan" in said else [])]:
            yield "event", name
        for entry in said["signedAgainstAuditor"]:
            yield "check", entry["against"]


def _defines(event: dict):
    kind, about = event["type"], event["data"]
    if kind in _CLAIMS:
        yield "claim", (about["claim"], about["version"])
    elif kind in ("config.recorded", "policy.recorded"):
        yield kind.split(".")[0], about["hash"]
    elif kind in STARTS and "session" in event:
        yield "session", event["session"]
    elif kind == "fragments.segmented":
        for part in about["fragments"]:
            yield "fragment", part["id"]
    elif kind == "source.registered":
        for name in (about["source"], *about["aliases"]):
            yield "source", name
    elif kind == "snapshot.stored":
        yield "snapshot", about["content"]["sha256"]
    else:
        for name, field in (("plan.recorded", "plan"), ("search.performed", "trace"), ("check.recorded", "check"), ("tool.called", "invocation"), ("model.requested", "call"),
                            ("audit.started", "audit"), ("release.started", "release"), ("escalation.raised", "escalation")):
            if kind == name:
                yield field, about[field]


def entries(bundle: Bundle, about: dict) -> list | None:
    """The entries of a bibliography, or None if they are not there."""
    found = bundle.blobs.json(about["entries"]["sha256"])
    return found if type(found) is list else None


def _check_references(bundle: Bundle, add) -> None:
    known, hidden, stubs, hashes, sizes = {kind: set() for kind in _DEFINED_BY}, set(), set(), set(), {}
    named = []  # (seq, claim) of the handles of claims
    colleagues, answered = set(), {}
    for event in bundle.events:
        if not is_full(event):
            hidden.add(event["type"])
            stubs.add(event["hash"])
            continue
        for kind, value in dict.fromkeys(references(event)):
            if kind == "event":
                if value not in hashes:
                    add("refers_to_hidden" if value in stubs else "refers_to_nothing", seq=event["seq"], detail=f"event {value}")
                continue
            if kind == "entry" and value[1] < sizes.get(value[0], 0):
                continue
            if kind == "session" and event["type"] in SHARED and value not in known[kind] and hidden & set(STARTS):
                continue  # a fact about a source, from a session of another document (6.3)
            if value not in known[kind]:
                add("refers_to_hidden" if hidden & set(_DEFINED_BY[kind]) else "refers_to_nothing", seq=event["seq"], detail=f"{kind} {value}")
        for kind, value in _defines(event):
            known[kind].add(value)
        hashes.add(event["hash"])
        if event["type"] == "bibliography.recorded":
            about = event["data"]
            found = entries(bundle, about)
            sizes[about["bibliography"]] = about["count"] if found is None else len(found)
            if found is not None and len(found) != about["count"]:
                add("refers_to_nothing", seq=event["seq"], detail=f"{about['count']} entries are counted and {len(found)} are there")
        if event["type"] == "tool.called" and event["data"]["tool"] == "ask_colleague":
            colleagues.add(event["data"]["invocation"])
        elif event["type"] == "tool.completed" and event["data"]["invocation"] in colleagues:
            answered[event["data"]["invocation"]] = event["seq"]
        if event["type"] == "handle.issued" and event["data"]["target"]["kind"] == "claim":
            named.append((event["seq"], event["data"]["target"]["claim"]))
    for invocation in _without_conversation(bundle, answered):
        add("refers_to_hidden", seq=answered[invocation], detail=f"the conversation of the question {invocation}")
    for seq, claim in named:
        if (claim, 1) not in known["claim"]:
            add("refers_to_hidden" if hidden & set(_CLAIMS) else "refers_to_nothing", seq=seq, detail=f"claim {claim}")


def _without_conversation(bundle: Bundle, answered: dict) -> list:
    """The questions to a colleague that were answered in this history, and of which nothing full says who answered (6.2)."""
    if bundle.profile == "check-bib" or not answered:
        return []
    history, first = bundle.history(bundle.head["document"]["branch"]), {}
    for event in bundle.full:
        if event["type"] == "input.received" and event["data"].get("asked") in answered:
            first.setdefault(event["data"]["asked"], event)
    answers = [event for event in bundle.full if event["type"] in ("model.responded", "session.paused")]
    here = {event["data"]["invocation"] for event in history.of("tool.completed")}

    def is_there(invocation: str) -> bool:
        question = first.get(invocation)
        return (question is not None and question.get("session") in history.asked
                and any(event.get("session") == question["session"] and question["seq"] < event["seq"] < answered[invocation] for event in answers))

    return [invocation for invocation in answered if invocation in here and not is_there(invocation)]


def _left(bundle: Bundle) -> int | None:
    """The first position behind which the history had left a session that has no end in it, so that this session may have gone on."""
    if bundle.profile == "check-bib":
        return None
    branch = bundle.head["document"]["branch"]
    history, last = bundle.history(branch), {}
    for event in bundle.full:
        session = event.get("session")
        if session in history.sessions and session != branch and history.holds(event):
            last[session] = event["seq"], event["type"] == "session.ended" or last.get(session, (0, False))[1]
    return min((at for at, ended in last.values() if not ended), default=None)


def _is_foreign(bundle: Bundle, start: dict) -> bool:
    """Whether a session that is there belongs to another branch."""
    if bundle.profile == "check-bib":
        return False
    history = bundle.history(bundle.head["document"]["branch"])
    return start.get("session") not in history.sessions and start.get("session") not in history.asked

def check(bundle: Bundle, add) -> None:
    own, branches = bundle.head.get("document", {}).get("id"), set()
    of_document = ("document.created", "document.branch_selected")
    stubs, left = [event for event in bundle.events if not is_full(event)], _left(bundle)
    for event in bundle.events:
        kind, doc = event["type"], event["doc"]
        if kind in STARTS and (not is_full(event) or _is_foreign(bundle, event)):
            branches.add(doc)
        if is_full(event):
            continue
        never = kind in NEVER_HIDDEN or kind in ("project.initialized", "glossary.updated") or (kind in of_document and doc == own)
        if bundle.profile == "check-bib" or never or (doc is not None and doc == own and doc not in branches and not (left is not None and event["seq"] > left)):
            add("stub_not_allowed", seq=event["seq"], detail=kind)
    _check_references(bundle, add)
    if stubs:
        add("hidden_events", detail=str(len(stubs)))


def hidden(bundle: Bundle) -> list:
    """The stubs by document and type, for the answer."""
    own = bundle.head.get("document", {}).get("id")
    counts = Counter(("none" if event["doc"] is None else "this" if event["doc"] == own else "other", event["type"]) for event in bundle.events if not is_full(event))
    order = ("this", "other", "none")
    return [{"document": document, "type": kind, "count": counts[document, kind]} for document, kind in sorted(counts, key=lambda key: (order.index(key[0]), key[1]))]


# ---- 6.4

def check_end(bundle: Bundle, add) -> None:
    events, last = bundle.events, len(bundle.events) - 1
    if bundle.profile == "check-bib":
        ends = [event["seq"] for event in bundle.index.of("session.ended") if "session" not in event]
        if not ends:
            add("no_closing_event")
        elif ends[-1] != last:
            add("events_after_end", seq=ends[-1] + 1)
    else:
        own, branch = bundle.head["document"]["id"], bundle.head["document"]["branch"]
        if bundle.profile == "release":
            signed = signature(bundle, bundle.head["release"]["id"])
            command = signed.get("command")
            end = signed["seq"] + (command["count"] - 1 - command["index"] if command else 0)
            if end != last:
                add("events_after_end", seq=end + 1)
        ended = any(event.get("session") == branch for event in bundle.index.of("session.ended"))
        if not ended and (bundle.profile == "draft" or any(not is_full(event) and event["doc"] == own for event in events)):
            add("no_closing_event", "opens")
    for event in bundle.index.of("ledger.recovered"):
        if "lost" in event["data"]:
            add("events_lost", seq=event["seq"], detail=f"from {event['data']['lost']['from']}")
        if "unprovenEnd" in event["data"]:
            add("unproven_end", seq=event["seq"])
